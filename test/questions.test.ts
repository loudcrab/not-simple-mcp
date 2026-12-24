import assert from 'node:assert/strict';
import test from 'node:test';
import type { Approval } from '../extension-src/background/security/approvals.ts';
import { holdSecret, releaseSecret } from '../extension-src/background/page-marks.ts';
import { isDangerous } from '../extension-src/background/security/risky-words.ts';
import { SecurityManager } from '../extension-src/background/security-manager.ts';
import type { ApprovalDecision } from '../extension-src/shared/messages.ts';
import type { ToolName } from '../protocol/tools/index.ts';
import { type BrowserOptions, openBrowser } from './browser.ts';

const settle = async () => {
  for (let i = 0; i < 120; i++) await new Promise((r) => setImmediate(r));
};

/** One page of a site the person has allowed, under the real policy. */
function openShop(html: string, options: BrowserOptions = {}) {
  const policy = new SecurityManager();
  const permissions: BrowserOptions['permissions'] = {
    loadSettings: policy.loadSettings.bind(policy),
    checkToolPermission: policy.checkToolPermission.bind(policy),
    checkSiteInTab: policy.checkSiteInTab.bind(policy),
    closedFor: policy.closedFor.bind(policy),
    asksBeforeRisk: policy.asksBeforeRisk.bind(policy),
  };
  const browser = openBrowser(html, { permissions, ...options });
  policy.own.allowedDomains = ['a.example'];
  const asked: Approval[] = [];
  policy.approvals.addSurface({ show: (approval) => asked.push(approval), hide: () => {} });

  /** Runs a call, answers what is asked and tells what was asked. */
  const run = async (tool: ToolName, args: object, decision: ApprovalDecision = 'deny', meanwhile = () => {}) => {
    asked.length = 0;
    const done = browser.call(tool as never, args as never).then(() => 'done', (err: Error) => err.message);
    await settle();
    for (const { requestId } of [...asked]) {
      meanwhile();
      policy.approvals.answer(requestId, decision);
    }
    return { outcome: await done, questions: asked.map(({ summary }) => summary.replace('Sensitive action on a.example: ', '')) };
  };
  return { ...browser, run };
}

test('an instruction in harmless words asks when the button it finds is not harmless', async () => {
  const { run, clicks } = openShop('<button id="confirm">Pay $99</button><button>Next</button>');
  const { outcome, questions } = await run('smart_act', { instruction: 'click confirm' });
  assert.equal(questions.length, 1);
  assert.match(questions[0], /Pay \$99/);
  assert.match(outcome, /User denied/);
  assert.deepEqual(clicks(), []);

  assert.deepEqual(await run('smart_act', { instruction: 'click confirm' }, 'allow_once'), { outcome: 'done', questions });
  assert.equal(clicks().length, 1);
  assert.deepEqual(await run('smart_act', { instruction: 'click next' }), { outcome: 'done', questions: [] });
});

test('a key that sends a form or presses a button asks like a click on that button', async () => {
  const { run, document, page } = openShop(`<form><label>Project name <input id="name"></label><input id="again"><button type="button">Help</button><button>Delete project</button></form>
    <button id="buy">Buy</button><input id="alone">`);
  const enter = { action: 'key', text: 'Enter' };
  const isAsked = async (tool: ToolName, args: object) => (await run(tool, args)).questions.length === 1;
  assert.equal(await isAsked('form_input', { fields: [{ query: 'project name', value: 'x' }], submitKey: 'Enter' }), true);
  assert.equal(await isAsked('form_input', { selector: '#again', value: 'x', submitKey: 'Enter' }), true);
  assert.equal(await isAsked('form_input', { selector: '#again', value: 'x', submitKey: 'Tab' }), false);
  assert.equal(await isAsked('form_input', { selector: '#again', value: 'x', submitRef: page.refOf('#buy') }), true);
  for (const [id, args, expected] of [
    ['buy', enter, true], ['buy', { action: 'key', text: 'Space' }, true], ['buy', { action: 'key', text: 'Tab' }, false],
    ['again', enter, true], ['again', { action: 'key', text: 'Space' }, false], ['alone', enter, false],
  ] as const) {
    document.getElementById(id)?.focus();
    assert.equal(await isAsked('computer', args), expected, `${args.text} in ${id}`);
  }
  document.getElementById('again')?.focus();
  assert.equal(await isAsked('smart_act', { instruction: 'press Enter key' }), true);
});

test('typing asks wherever the password field is, and where the field cannot be seen', async () => {
  type Shop = ReturnType<typeof openShop>;
  const typeInto = async (field: string, place: (field: string, browser: Shop) => void, args: object = { action: 'type', text: 'x' }) => {
    const browser = openShop('<shop-login></shop-login><com-vault></com-vault><div id="panel"></div><iframe></iframe>');
    place(field, browser);
    return (await browser.run('computer', args)).questions;
  };
  const inRoot = (selector: string, mode: ShadowRootMode) => (field: string, { document, page }: Shop) => {
    page.window.customElements.define('shop-login', class extends page.window.HTMLElement {});
    const root = (document.querySelector(selector) as Element).attachShadow({ mode });
    root.innerHTML = field;
    root.querySelector('input')?.focus();
  };
  const inFrame = (isOtherSite: boolean) => (field: string, { document }: Shop) => {
    const frame = document.querySelector('iframe') as HTMLIFrameElement;
    const inside = frame.contentDocument as Document;
    inside.body.innerHTML = field;
    // jsdom gives the focus inside a frame to nobody.
    Object.defineProperty(inside, 'activeElement', { value: inside.querySelector('input') });
    if (isOtherSite) Object.defineProperty(frame, 'contentDocument', { value: null });
    frame.focus();
  };
  const password = '<input type="password" aria-label="Passphrase">';
  const plain = '<input aria-label="City">';

  const seen = { 'an open root': inRoot('#panel', 'open'), 'a closed root of a component of the page': inRoot('shop-login', 'closed'), 'a frame of the same site': inFrame(false) };
  for (const [where, place] of Object.entries(seen)) {
    const questions = await typeInto(password, place);
    assert.equal(questions.length, 1, where);
    assert.match(questions[0], /Passphrase/, where);
    assert.deepEqual(await typeInto(plain, place), [], where);
  }

  const unseen = { 'a frame of another site': inFrame(true), 'a closed root of anything else': inRoot('#panel', 'closed'), 'a component the page has not defined': inRoot('com-vault', 'closed') };
  for (const [where, place] of Object.entries(unseen)) {
    for (const args of [{ action: 'type', text: 'x' }, { action: 'key', text: 'Enter' }]) {
      const questions = await typeInto(plain, place, args);
      assert.equal(questions.length, 1, `${where}: ${args.action}`);
      assert.match(questions[0], /field the extension cannot see/, where);
    }
    assert.deepEqual(await typeInto(plain, place, { action: 'key', text: 'Tab' }), [], where);
  }
});

test('an answer about a field that cannot be seen holds for typing, Enter and Space in it, and never for a click', async () => {
  const shop = () => {
    const { run, document, page } = openShop('<button id="pay">Pay $99</button><iframe src="https://card.example/number?id=1"></iframe><iframe src="https://chat.example/box"></iframe>');
    const frames = [...document.querySelectorAll('iframe')];
    for (const frame of frames) Object.defineProperty(frame, 'contentDocument', { value: null });
    const asked = async (args: object, decision: ApprovalDecision = 'deny') => (await run('computer', args, decision)).questions;
    return { asked, card: frames[0], chat: frames[1], click: { action: 'left_click', ref: page.refOf('#pay') } };
  };
  const type = (text: string) => ({ action: 'type', text });
  const press = (text: string) => ({ action: 'key', text });

  const first = shop();
  first.card.focus();
  const [question] = await first.asked(type('4242'), 'allow_session');
  assert.match(question, /typing, Enter and Space in a field the extension cannot see \(card\.example\)/);
  for (const args of [type('12/30'), press('Enter'), press('Space')]) assert.deepEqual(await first.asked(args), [], JSON.stringify(args));
  assert.match((await first.asked(first.click))[0], /Pay \$99/);
  first.chat.focus();
  assert.match((await first.asked(type('hello')))[0], /chat\.example/, 'another frame is another question');

  const second = shop();
  await second.asked(second.click, 'allow_session');
  assert.deepEqual(await second.asked(second.click), []);
  second.card.focus();
  for (const args of [type('4242'), press('Enter')]) assert.equal((await second.asked(args)).length, 1, JSON.stringify(args));
});

test('the name of a button is found from its icon, its label and its web component', async () => {
  const layout = { '#icon': [0, 0, 20, 20], '#close': [0, 40, 20, 20], '#img': [0, 80, 20, 20], '#plain': [0, 120, 20, 20], '#from': [100, 0, 20, 20], '#bin': [100, 40, 20, 20] } as const;
  const { run, document } = openShop(
    `<button aria-label="Delete account"><svg id="icon"></svg></button><button id="close" aria-label="Remove user">×</button>
     <a href="#"><img id="img" alt="Buy now"></a><button id="plain">Open</button><div id="from">Card</div><div id="bin" title="Delete">bin</div><x-button id="host">Publish</x-button>`,
    { layout: layout as never }
  );
  const click = async (x: number, y: number) => (await run('computer', { action: 'left_click', coordinate: [x, y] })).questions.length;
  assert.deepEqual([await click(5, 5), await click(5, 45), await click(5, 85), await click(5, 125)], [1, 1, 1, 0]);
  assert.equal((await run('computer', { action: 'left_click_drag', start_coordinate: [105, 5], coordinate: [105, 45] })).questions.length, 1);

  const root = document.getElementById('host')?.attachShadow({ mode: 'open' });
  if (root) root.innerHTML = '<button><slot></slot></button>';
  root?.querySelector('button')?.focus();
  assert.equal((await run('computer', { action: 'key', text: 'Enter' })).questions.length, 1);
});

test('a password is asked about however it is typed, an ordinary field is not', async () => {
  const { run, document } = openShop('<label>Order number <input id="order"></label><label>Password <input id="pass" type="password"></label>');
  const type = { action: 'type', text: 'abc' };
  document.getElementById('order')?.focus();
  assert.deepEqual((await run('computer', type)).questions, []);
  document.getElementById('pass')?.focus();
  assert.equal((await run('computer', type)).questions.length, 1);
  assert.equal((await run('form_input', { fields: [{ query: 'password', value: 'abc' }] })).questions.length, 1);
});

test('a field for a card is asked about by the same rule that hides its value, a field that only has "card" in its name is not', async () => {
  const { run } = openShop(`<input name="ccnum"><input name="x1" autocomplete="billing cc-number"><label>Номер карты <input name="x2"></label><input name="cvv">
    <input name="discard_reason"><input name="postcard_text"><input name="cardholder">`);
  const isAsked = async (name: string) => (await run('form_input', { selector: `[name="${name}"]`, value: 'abc' })).questions.length === 1;
  for (const name of ['ccnum', 'x1', 'x2', 'cvv']) assert.equal(await isAsked(name), true, name);
  for (const name of ['discard_reason', 'postcard_text', 'cardholder']) assert.equal(await isAsked(name), false, name);
});

test('what is not found is named only after the permission', async () => {
  const { run } = openShop('<button>Secret name</button>', { url: 'https://new.example/' });
  const refused = await run('smart_act', { instruction: 'click other name' });
  assert.equal(refused.questions.length, 1);
  assert.doesNotMatch(refused.outcome, /Secret/);
  assert.match((await run('smart_act', { instruction: 'click other name' }, 'allow_once')).outcome, /could not find.*Secret name/);
});

test('an answer counts for the button and the site the person saw', async () => {
  const { run, document, clicks, chrome: fake } = openShop('<button id="b">Delete draft</button>');
  const button = document.getElementById('b') as HTMLElement;
  const act = (meanwhile: () => void) => run('smart_act', { instruction: 'click b' }, 'allow_once', meanwhile);
  assert.match((await act(() => (button.textContent = 'Delete everything'))).outcome, /asked about "Delete draft", and the page shows "Delete everything"/);
  assert.match((await act(() => button.remove())).outcome, /could not find "b"/);
  document.body.append(button);

  const { get } = fake.tabs;
  assert.match((await act(() => (fake.tabs.get = async () => ({ ...(await get()), url: 'https://other.example/' })))).outcome, /went from 'a\.example' to 'other\.example'/);
  fake.tabs.get = get;
  assert.deepEqual(clicks(), []);

  // The page drew the same button anew.
  const redraw = () => (document.body.innerHTML = '<button id="b">Delete everything</button>');
  assert.equal((await act(redraw)).outcome, 'done');
  assert.equal(clicks().length, 1);
});

test('dangerous words are whole words', () => {
  for (const text of ['Pay', 'Delete all', 'deleteAll', 'btn-delete-row', 'Checkout', 'Check out', 'Place order', 'Send', 'Drop table', 'Confirm the payment', 'PAY NOW', 'pay99', 'Удалить', 'Оплатить заказ', 'Отправить', 'Подтвердите', 'купить']) {
    assert.equal(isDangerous(text), true, text);
  }
  for (const text of ['dropdown', 'drop-down', 'dropDown', 'Drop zone', 'sender', 'reorder', 'Order by', 'Sort order', 'Payload', 'Deleted items', 'transferred', 'wireless', 'Emerge', 'Отправитель', 'Отправления', 'Удалённый доступ', 'Покупка', 'Неоплаченные']) {
    assert.equal(isDangerous(text), false, text);
  }
});

test('Enter and Space do not follow a key that may have moved the focus: they would press what nobody has named', async () => {
  const { run, document, keys } = openShop('<input id="name"><textarea id="note"></textarea><button id="help">Help</button><button id="del">Delete account</button>');
  const press = async (id: string, args: object) => {
    document.getElementById(id)?.focus();
    return run('computer', { action: 'key', ...args });
  };
  const refused = { outcome: /InvalidArgsError.*Nothing was pressed.*call of its own/, questions: [] };
  for (const text of ['Tab Enter', 'x shift+Tab ctrl+Return', 'Escape space']) {
    for (const id of ['name', 'help']) {
      const { outcome, questions } = await press(id, { text });
      assert.match(outcome, refused.outcome, `${text} in ${id}`);
      assert.deepEqual(questions, refused.questions);
    }
  }
  // A button passes the focus on, a list moves it with the arrows.
  for (const args of [{ text: 'ArrowDown Enter' }, { text: 'Enter Space' }, { text: 'Enter', repeat: 2 }]) assert.match((await press('help', args)).outcome, refused.outcome);
  assert.match((await run('form_input', { selector: '#name', value: 'x', submitKey: 'Tab Enter' })).outcome, refused.outcome);
  assert.equal((document.getElementById('name') as HTMLInputElement).value, '');
  assert.deepEqual(keys(), []);

  for (const args of [{ text: 'ArrowDown Enter' }, { text: 'a Space b Enter' }, { text: 'Enter', repeat: 3 }]) assert.equal((await press('note', args)).outcome, 'done', args.text);
  for (const text of ['Enter Tab', 'Tab Tab']) assert.equal((await press('help', { text })).outcome, 'done', text);
  assert.equal((await run('form_input', { selector: '#name', value: 'x', submitKey: 'ArrowDown Enter' })).outcome, 'done');
});

/** Two buttons in the same place: the later one lies on top. */
const COVERED = '<input id="name"><button id="open">Open</button><button id="top">Delete account</button>';
const here = [0, 100, 100, 40];

test('a click by ref on a covered button is asked about as the button that lies on top', async () => {
  const layout: Record<string, number[]> = { '#name': [0, 0, 100, 20], '#open': here, '#top': here };
  const { run, page, document, clicks } = openShop(COVERED, { layout: layout as never });
  const ref = page.refOf('#open');
  for (const [tool, args] of [
    ['computer', { action: 'left_click', ref }],
    ['computer', { action: 'left_click', ref, skipHitTest: true }],
    ['smart_act', { instruction: 'click Open' }],
    ['form_input', { selector: '#name', value: 'x', submitRef: ref }],
  ] as const) {
    const { questions } = await run(tool, args);
    assert.equal(questions.length, 1, tool);
    assert.match(questions[0], /^"Delete account/);
  }
  assert.deepEqual(clicks(), []);
  assert.deepEqual(await run('computer', { action: 'left_click', ref }, 'allow_once'), {
    outcome: 'done',
    questions: ['"Delete account". A longer permission is for every "Delete account" button in this part of the page, for example in each row of a list.'],
  });
  assert.equal(clicks().length, 1);

  // What lies on top may be harmless, or belong to the button itself.
  document.getElementById('top')!.textContent = 'Next';
  assert.deepEqual((await run('computer', { action: 'left_click', ref })).questions, []);
  document.getElementById('open')!.innerHTML = '<b id="top">Delete</b> file';
  document.querySelector('button#top')?.remove();
  assert.deepEqual((await run('computer', { action: 'left_click', ref })).questions, [
    '"Delete file". A longer permission is for every "Delete file" button in this part of the page, for example in each row of a list.',
  ]);
});

test('a button that comes to lie on top after the question is not pressed', async () => {
  const layout: Record<string, number[]> = { '#name': [0, 0, 100, 20], '#open': here, '#top': [0, 300, 100, 40] };
  const { run, page, document, clicks } = openShop(COVERED, { layout: layout as never });
  document.getElementById('name')?.addEventListener('input', () => { layout['#top'] = here; });
  const { outcome, questions } = await run('form_input', { selector: '#name', value: 'x', submitRef: page.refOf('#open') });
  assert.deepEqual(questions, []);
  assert.match(outcome, /filled in, but the form was not submitted: ElementOccludedError.*would press "Delete account" now/);
  assert.deepEqual(clicks(), []);
});

test('"OK" in a dialog of the page is asked about by its text, as a button with these words would be', async () => {
  const { run, emit, sent } = openShop('<button>Go</button>');
  const answers = () => sent.filter((c) => c.method === 'Page.handleJavaScriptDialog').map((c) => c.params.accept);
  const shows = async (type: string, message: string) => {
    emit('Page.javascriptDialogOpening', { type, message, url: 'https://a.example/' });
    await settle();
    sent.length = 0;
  };
  const respond = (args: object = {}, decision: ApprovalDecision = 'deny') => run('handle_dialog', { action: 'respond', ...args }, decision);

  await shows('confirm', 'Delete the account for good?');
  const refused = await respond({ accept: true });
  assert.equal(refused.questions.length, 1);
  assert.match(refused.questions[0], /Delete the account for good\?/);
  assert.equal((await respond()).questions.length, 1, 'without accept it is a yes');
  assert.deepEqual(answers(), []);
  assert.deepEqual(await respond({ accept: false }), { outcome: 'done', questions: [] });
  assert.deepEqual(answers(), [false]);

  await shows('confirm', 'Delete the account for good?');
  assert.equal((await respond({}, 'allow_once')).outcome, 'done');
  assert.deepEqual(answers(), [true]);
  await shows('prompt', 'Type the name of the project');
  assert.equal((await respond({ promptText: 'delete all' })).questions.length, 1);
  assert.deepEqual((await respond({ promptText: 'my notes' })).questions, []);

  // The person reads that the text is hidden, and is asked all the same.
  const page = { tabId: 1, documentId: 'd1', origin: 'https://a.example' };
  holdSecret(page);
  await shows('confirm', 'Send hunter2 to ann@mail.example?');
  assert.match((await respond()).questions[0], /REDACTED/);
  await respond({ accept: false });
  releaseSecret(page);

  // Nothing is decided in an alert, and most questions are harmless.
  for (const [type, message] of [['alert', 'The file was removed: delete the copy too'], ['confirm', 'Leave the page?']]) {
    await shows(type, message);
    assert.deepEqual(await respond(), { outcome: 'done', questions: [] });
  }
});

test('a dialog that needs the answer of the person waits for it, also when the agent has set to accept all', async () => {
  const { run, emit, sent } = openShop('<button>Go</button>');
  const answers = () => sent.filter((c) => c.method === 'Page.handleJavaScriptDialog').map((c) => c.params.accept);
  await run('handle_dialog', { action: 'set_policy', accept: true });
  emit('Page.javascriptDialogOpening', { type: 'confirm', message: 'Leave the page?' });
  emit('Page.javascriptDialogClosed');
  emit('Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete the account for good?' });
  await settle();
  assert.deepEqual(answers(), [true]);
  assert.match((await run('read_page', {})).outcome, /DialogOpenError.*Delete the account/);
  assert.equal((await run('handle_dialog', { action: 'respond', accept: true })).questions.length, 1);
  await run('handle_dialog', { action: 'respond', accept: false });

  await run('handle_dialog', { action: 'set_policy', accept: false });
  emit('Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete the account for good?' });
  await settle();
  assert.deepEqual(answers(), [true, false, false]);
});
