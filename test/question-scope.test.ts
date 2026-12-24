// How many questions ordinary work costs, and where an answer for the session ends: this field or this button on this site.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApprovalDecision } from '../extension-src/shared/messages.ts';
import { isDangerous, withoutBadgeCount } from '../extension-src/background/security/risky-words.ts';
import { openBrowser } from './sites.ts';

const HTML = `<title>Inbox</title><main>
  <label>Message <textarea id="msg"></textarea></label><label>City <input id="city"></label><div id="note" contenteditable="true" aria-label="Note"></div>
  <label>Password <input type="password" id="pw"></label><textarea></textarea><textarea></textarea>
  <button id="send" type="button">Send</button><button id="post">Reply (3)</button><button id="pay">Pay $5</button><button id="open">Open</button>
  <input type="checkbox" id="copy" aria-label="Send me a copy"></main>`;
const NAMESAKES = '<button id="send">Send</button><a href="/sent" id="link">Send</a><textarea id="field" aria-label="Send"></textarea><nav inert><button id="closed">Send</button></nav>';
interface Env {
  document: Document;
  at: (id: string) => HTMLElement;
  refOf: (id: string) => string;
}
type Step = [tool: string, args: object | ((env: Env) => object)];

async function browser(answers: ApprovalDecision[] = []) {
  const env = openBrowser({ answer: () => answers.shift() ?? 'allow_session', sites: (url) => (url.endsWith('/namesakes') ? NAMESAKES : url.startsWith('http') ? HTML : undefined) });
  await env.permissions.saveSettings({ allowedDomains: ['a.example', 'b.example'] });
  const open = async (url: string) => {
    const tabId = await env.openTab(url);
    await env.call('read_page', { tabId, filter: 'all' });
    const { document, refOf } = env.pageOf(tabId);
    const at = (id: string) => document.getElementById(id) as HTMLElement;
    const page: Env = { document, at, refOf: (id) => refOf(`#${id}`) };
    const run = ([tool, args]: Step) =>
      env.call(tool, { tabId, ...(typeof args === 'function' ? args(page) : args) }).then(() => '', (err: Error) => err.message);
    return { ...env, ...page, tabId, run, open };
  };
  const first = await open('https://a.example/');
  env.questions.length = 0;
  return first;
}

const SENTENCES = ['Thanks, I will send the report tomorrow.', 'Could you reply before Friday?', 'The order arrived today.', 'We need to sign the form first.', 'Please approve the new layout.', 'Good morning, all is fine here.'];
const type = (text: string, id = 'msg'): Step => ['computer', ({ at }) => (at(id).focus(), { action: 'type', text })];
const fill = (value: string, id = 'msg'): Step => ['form_input', { selector: `#${id}`, value }];
const click = (id: string, text?: string): Step => ['computer', ({ at, refOf }) => {
  if (text) at(id).textContent = text;
  return { action: 'left_click', ref: refOf(id) };
}];
const enter = (id: string): Step => ['computer', ({ at }) => (at(id).focus(), { action: 'key', text: 'Enter' })];

const ONE: Record<string, Step[]> = {
  'typing sentences into one field': SENTENCES.map((text) => type(text)),
  'filling one field again and again': SENTENCES.map((text) => fill(text)),
  'one field, typed into and filled': [type(SENTENCES[0]), fill(SENTENCES[1]), ['smart_act', { instruction: 'fill message with order it' }]],
  'an editor that shows what was typed': SENTENCES.slice(0, 4).map((text): Step => ['form_input', ({ at }) => (at('note').textContent = text, { selector: '#note', value: text })]),
  'messages that are sent': ['message 1', ...SENTENCES].map((value): Step => ['form_input', ({ refOf }) => ({ selector: '#msg', value, submitRef: refOf('send') })]),
  'one button by three tools': [click('send'), ['smart_act', { instruction: 'click Send' }], ['smart_act', { instruction: 'click the Send button' }], enter('send'), ['form_input', ({ refOf }) => ({ selector: '#city', value: 'Riga', submitRef: refOf('send') })]],
  'a box that is ticked and clicked': [['form_input', { selector: '#copy', value: true }], ['smart_act', { instruction: 'uncheck Send me a copy' }], click('copy')],
  'a button with a counter': [3, 4, 5, 99].map((n) => click('post', `Reply (${n})`)).concat([click('post', 'Reply (99+)')]),
};
for (const [name, steps] of Object.entries(ONE)) {
  test(`one answer for the session is enough for ${name}`, async () => {
    const env = await browser();
    for (const step of steps) assert.equal(await env.run(step), '', JSON.stringify(step));
    assert.equal(env.questions.length, 1, env.questions.map((q) => q.summary).join('\n'));
  });
}

const TWO: Record<string, [Step, Step]> = {
  'another field': [type(SENTENCES[0]), type(SENTENCES[0], 'city')],
  'another field without a name': [['computer', ({ document }) => (document.querySelectorAll('textarea')[1].focus(), { action: 'type', text: 'send it' })], ['computer', ({ document }) => (document.querySelectorAll('textarea')[2].focus(), { action: 'type', text: 'send it' })]],
  'another button': [click('send'), click('post')],
  'another sum on the button': [click('pay', 'Pay $5'), click('pay', 'Pay $500')],
  'a number that is no counter': [click('pay', 'Pay (5) now'), click('pay', 'Pay (500) now')],
  'the button, after typing': [type(SENTENCES[0]), click('send')],
  'typing, after the button': [click('send'), type(SENTENCES[0])],
  'the button, after the pointer was over it': [['smart_act', { instruction: 'hover Send' }], click('send')],
  'the button, after something was dragged to it': [['computer', ({ refOf }) => ({ action: 'left_click_drag', start_ref: refOf('open'), ref: refOf('send') })], click('send')],
  'a secret field of the same name': [type('send it'), ['computer', ({ at }) => (at('pw').setAttribute('aria-label', 'Message'), at('pw').focus(), { action: 'type', text: 'x' })]],
  'a password, after the button': [click('send'), ['form_input', ({ refOf }) => ({ selector: '#pw', value: 'x', submitRef: refOf('send') })]],
};
for (const [name, steps] of Object.entries(TWO)) {
  test(`an answer for the session does not hold for ${name}`, async () => {
    const env = await browser();
    for (const step of steps) assert.equal(await env.run(step), '', JSON.stringify(step));
    assert.equal(env.questions.length, 2, env.questions.map((q) => q.summary).join('\n'));
  });
}

test('nor for the same field and button on another site', async () => {
  const env = await browser();
  for (const step of [type(SENTENCES[0]), click('send')]) await env.run(step);
  const other = await env.open('https://b.example/');
  env.questions.length = 0;
  for (const step of [type(SENTENCES[0]), click('send')]) assert.equal(await other.run(step), '');
  assert.equal(env.questions.length, 2);
});

test('an answer for two fields holds for each of them', async () => {
  const env = await browser();
  await env.run(['form_input', { fields: [{ selector: '#msg', value: 'send it' }, { selector: '#city', value: 'order it' }] }]);
  assert.match(env.questions[0].summary, /Message, City/);
  for (const step of [type('send it'), fill('order it', 'city')]) await env.run(step);
  assert.equal(env.questions.length, 1);
});

test('a field that is not there yet: which one it will be nobody knows, so the answer is for this value', async () => {
  const env = await browser();
  const later = (value: string): Step => ['form_input', { fields: [{ selector: '#city', value: 'Riga' }, { query: 'Later', value }] }];
  for (const value of ['send it', 'send it', 'send all']) assert.match(await env.run(later(value)), /Field 2 of 2 \(Later\)/);
  assert.equal(env.questions.length, 2);
  assert.match(env.questions[1].detailPreview, /City: Riga\nLater: send all/);
  // By its name a field may be one for a secret, and a cookie of the same name another thing.
  await env.run(['form_input', { fields: [{ query: 'Session', value: 'send it at noon' }, { query: 'Access code', value: 'hunter2' }] }]);
  assert.match(env.questions[2].detailPreview, /Session: send it at noon\nAccess code: \[REDACTED\]/);
});

test('of several under one name the question says which one it is, and a longer answer is for that one', async () => {
  const meant: Step = ['smart_act', { instruction: 'click Send button' }];
  const others: [Step, target: string][] = [
    [click('link'), '"Send" (link)'],
    [click('closed'), '"Send" (button, menu)'],
    [click('field'), '"Send" (textarea)'],
    [['smart_act', { instruction: 'type "send it" into Send' }], '"Send" (textarea)'],
  ];
  for (const [other, target] of others) {
    const env = await (await browser()).open('https://a.example/namesakes');
    env.questions.length = 0;
    for (const step of [meant, click('send'), other]) assert.equal(await env.run(step), '', JSON.stringify(step));
    assert.equal(env.questions.length, 2);
    const shown = env.questions.map((q) => /target=(.*)/.exec(q.detailPreview)?.[1]);
    assert.deepEqual(shown, ['"Send" (button)', target]);
  }
});

test('the question about typing says how far a longer answer goes, and names the field instead of the text', async () => {
  const env = await browser(['deny']);
  await env.run(type(SENTENCES[0]));
  const { summary, detailPreview } = env.questions[0];
  assert.equal(summary, 'Sensitive action on a.example: typing in "Message". A longer permission is for any text in every field "Message" in this part of the page.');
  assert.match(detailPreview, /text: Thanks, I will send the report tomorrow\./);
});

test('a counter that goes on while the person thinks changes nothing, another name does', async () => {
  for (const [now, outcome] of [['Reply (4)', /^$/], ['Reply to all', /asked about "Reply \(3\)", and the page shows "Reply to all"/]] as const) {
    let at: Env['at'] | undefined;
    const env = await browser();
    ({ at } = env);
    env.permissions.approvals.addSurface({ show: () => { at!('post').textContent = now; }, hide: () => {} });
    assert.match(await env.run(click('post')), outcome);
  }
});

test('a number in brackets is always shown, and for paying, deleting and sending it is part of the answer', async () => {
  // Always shown, including on Reply (3) and Pay (500).
  for (const [id, text, num] of [['post', 'Reply (3)', /3/], ['pay', 'Pay (500)', /500/], ['pay', 'Delete (3000)', /3000/], ['send', 'Send (250)', /250/]] as const) {
    const env = await browser(['deny']);
    await env.run(click(id, text));
    assert.match(env.questions[0].summary, num, text);
    assert.match(env.questions[0].detailPreview, num, text);
  }

  // Paying, deleting and sending ask separately when the number in brackets changes.
  for (const [first, second] of [['Pay (500)', 'Pay (5000)'], ['Delete (3)', 'Delete (3000)'], ['Send (10)', 'Send (250)'], ['Оплатить (500)', 'Оплатить (5000)']] as const) {
    const env = await browser();
    assert.equal(await env.run(click('pay', first)), '');
    assert.equal(await env.run(click('pay', second)), '');
    assert.equal(env.questions.length, 2, `${first} -> ${second}`);
  }

  // Changing the number while the person thinks stops the click for paying, deleting and sending.
  for (const [first, second] of [['Pay (500)', 'Pay (5000)'], ['Delete (3)', 'Delete (3000)'], ['Send (10)', 'Send (250)']] as const) {
    const env = await browser();
    env.permissions.approvals.addSurface({ show: () => { env.at('pay').textContent = second; }, hide: () => {} });
    assert.match(await env.run(click('pay', first)), /asked about/);
  }
});

test('the question about a button says how far a longer answer goes, and dialog titles tell two dialogs apart', async () => {
  const env = await browser(['deny']);
  await env.run(click('send'));
  assert.equal(
    env.questions[0].summary,
    'Sensitive action on a.example: "Send". A longer permission is for every "Send" button in this part of the page, for example in each row of a list.'
  );

  // Two dialogs with different titles: aria-label, aria-labelledby and heading.
  const DIALOGS = `<title>Shop</title><main>
    <div role="dialog" aria-label="Delete file?"><button id="d1">Delete</button></div>
    <div role="dialog" aria-label="Delete project?"><button id="d2">Delete</button></div>
    <dialog open aria-labelledby="t3"><span id="t3">Remove draft?</span><button id="d3">Delete</button></dialog>
    <dialog open><h2>Remove workspace?</h2><button id="d4">Delete</button></dialog></main>`;
  const d = openBrowser({ answer: () => 'allow_session', sites: (url) => (url.startsWith('http') ? DIALOGS : undefined) });
  await d.permissions.saveSettings({ allowedDomains: ['a.example'] });
  const tabId = await d.openTab('https://a.example/');
  await d.call('read_page', { tabId, filter: 'all' });
  const { refOf } = d.pageOf(tabId);
  d.questions.length = 0;
  for (const id of ['d1', 'd1', 'd2', 'd3', 'd4']) {
    await d.call('computer', { tabId, action: 'left_click', ref: refOf(`#${id}`) });
  }
  assert.equal(d.questions.length, 4);
  const targets = d.questions.map((q) => /target=(.*)/.exec(q.detailPreview)?.[1]);
  assert.deepEqual(targets, [
    '"Delete" (button, dialog "Delete file?")',
    '"Delete" (button, dialog "Delete project?")',
    '"Delete" (button, dialog "Remove draft?")',
    '"Delete" (button, dialog "Remove workspace?")',
  ]);
});

test('an answer for a field does not hold for a secret field of the same name and kind', async () => {
  const html = '<title>t</title><input id="word" aria-label="Send to"><input type="password" id="pw" aria-label="Send to">';
  const { call, openTab, permissions, questions } = openBrowser({ answer: () => 'allow_session', sites: (url) => (url.startsWith('http') ? html : undefined) });
  await permissions.saveSettings({ allowedDomains: ['a.example'] });
  const tabId = await openTab('https://a.example/');
  await call('read_page', { tabId, filter: 'all' });
  questions.length = 0;
  for (const selector of ['#word', '#pw']) await call('form_input', { tabId, selector, value: 'x' });
  assert.equal(questions.length, 2);
});

test('two clickable divs with long names sharing the first 100 characters ask separately', async () => {
  const LONG = 'Send the report of the week to everybody who is on the list of the department and to the head of it too: ';
  const html = `<title>t</title><div id="a" onclick="1">${LONG}Anna</div><div id="b" onclick="1">${LONG}Boris</div>`;
  const { call, openTab, pageOf, permissions, questions } = openBrowser({ answer: () => 'allow_session', sites: (url) => (url.startsWith('http') ? html : undefined) });
  await permissions.saveSettings({ allowedDomains: ['a.example'] });
  const tabId = await openTab('https://a.example/');
  await call('read_page', { tabId, filter: 'all' });
  const { refOf } = pageOf(tabId);
  questions.length = 0;
  for (const id of ['#a', '#b']) await call('computer', { tabId, action: 'left_click', ref: refOf(id) });
  assert.equal(questions.length, 2);
});

test('full dialog titles and structured answer keys prevent prefix truncation and delimiter collisions', async () => {
  const PREFIX = 'Are you sure you want to permanently remove all selected records from workspace: ';
  assert.ok(PREFIX.length >= 80);

  // P4-3: Two dialogs with >80-char shared prefix ask separately while shown detail cuts the long title.
  {
    const T1 = `${PREFIX}${'A'.repeat(200)} (staging)`;
    const T2 = `${PREFIX}${'B'.repeat(200)} (production)`;
    const html = `<title>App</title><main>
      <div role="dialog" id="dlg1" aria-label="${T1}"><button id="b1">Delete</button></div>
      <div role="dialog" id="dlg2" aria-label="${T2}"><button id="b2">Delete</button></div>
    </main>`;
    const env = openBrowser({ answer: () => 'allow_session', sites: (url) => (url.startsWith('http') ? html : undefined) });
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab('https://a.example/');
    await env.call('read_page', { tabId, filter: 'all' });
    const { refOf } = env.pageOf(tabId);
    env.questions.length = 0;
    await env.call('computer', { tabId, action: 'left_click', ref: refOf('#b1') });
    await env.call('computer', { tabId, action: 'left_click', ref: refOf('#b2') });
    assert.equal(env.questions.length, 2, 'dialogs with >80-char shared prefix must ask separately');
    assert.ok((env.questions[0].detailPreview?.length ?? 0) < T1.length, 'shown detail cuts the very long dialog title');
  }

  // P4-4: Changing a dialog title after char 80 while the user decides stops the click.
  {
    const html = `<title>App</title><main><div role="dialog" id="dlg" aria-label="${PREFIX}drafts"><button id="b1">Delete</button></div></main>`;
    const env = openBrowser({ answer: () => 'allow_once', sites: (url) => (url.startsWith('http') ? html : undefined) });
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab('https://a.example/');
    await env.call('read_page', { tabId, filter: 'all' });
    const { document, refOf } = env.pageOf(tabId);
    env.permissions.approvals.addSurface({
      show: () => document.getElementById('dlg')!.setAttribute('aria-label', `${PREFIX}PRODUCTION DATABASE`),
      hide: () => {},
    });
    await assert.rejects(env.call('computer', { tabId, action: 'left_click', ref: refOf('#b1') }), /PermissionDeniedError/);
  }

  // P4-5 & P4-6: Dialog titles with quotes or button names starting with quoted text cannot collide cover keys.
  for (const html of [
    `<title>App</title><main><div role="dialog"><button id="b1">"Delete project?" Delete</button></div><div role="dialog" aria-label="Delete project?"><button id="b2">Delete</button></div></main>`,
    `<title>App</title><main><div role="dialog" aria-label='Safe'><button id="b1">Delete" Pay $500</button></div><div role="dialog" aria-label='Safe" Delete'><button id="b2">Pay $500</button></div></main>`,
  ]) {
    const env = openBrowser({ answer: () => 'allow_session', sites: (url) => (url.startsWith('http') ? html : undefined) });
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab('https://a.example/');
    await env.call('read_page', { tabId, filter: 'all' });
    const { refOf } = env.pageOf(tabId);
    env.questions.length = 0;
    await env.call('computer', { tabId, action: 'left_click', ref: refOf('#b1') });
    await env.call('computer', { tabId, action: 'left_click', ref: refOf('#b2') });
    assert.equal(env.questions.length, 2, `key collision on ${html}`);
  }

  // Shadow-host button keeps full name past 100 chars (WARNING 1 part 16).
  {
    const LONG = 'Send the report of the week to everybody who is on the list of the department and to the head of it too: ';
    const html = `<title>t</title><my-btn id="h1">${LONG}Anna</my-btn><my-btn id="h2">${LONG}Boris</my-btn>`;
    const env = openBrowser({ answer: () => 'allow_session', sites: (url) => (url.startsWith('http') ? html : undefined) });
    await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
    const tabId = await env.openTab('https://a.example/');
    const { document } = env.pageOf(tabId);
    const refs: string[] = [];
    for (const id of ['h1', 'h2']) {
      const sr = document.getElementById(id)!.attachShadow({ mode: 'open' });
      sr.innerHTML = '<button></button>';
      refs.push(env.pageOf(tabId).run((el) => window.__nsmGetOrAssignRef!(el)!, sr.querySelector('button')!));
    }
    env.questions.length = 0;
    for (const ref of refs) await env.call('computer', { tabId, action: 'left_click', ref });
    assert.equal(env.questions.length, 2, 'shadow-host buttons with different endings past 100 chars must ask separately');
  }
});

test('numbers in brackets for paying, deleting and sending stay part of the answer in all twelve languages', () => {
  const cases: [lang: string, pay: string, del: string, send: string][] = [
    ['en', 'Pay (500)', 'Delete (3)', 'Send (10)'],
    ['ru', 'Оплатить (500)', 'Удалить (3)', 'Отправить (10)'],
    ['de', 'Bezahlen (500)', 'Löschen (3)', 'Senden (10)'],
    ['es', 'Pagar (500)', 'Eliminar (3)', 'Enviar (10)'],
    ['es-419', 'Pagar (500)', 'Borrar (3)', 'Enviar (10)'],
    ['fr', 'Payer (500)', 'Supprimer (3)', 'Envoyer (10)'],
    ['hi', 'भुगतान करें (500)', 'हटाएं (3)', 'भेजें (10)'],
    ['id', 'Bayar (500)', 'Hapus (3)', 'Kirim (10)'],
    ['it', 'Paga (500)', 'Elimina (3)', 'Invia (10)'],
    ['ja', '支払う (500)', '削除 (3)', '送信 (10)'],
    ['ko', '결제 (500)', '삭제 (3)', '전송 (10)'],
    ['pt-BR', 'Pagar (500)', 'Excluir (3)', 'Enviar (10)'],
  ];
  for (const [lang, pay, del, send] of cases) {
    for (const label of [pay, del, send]) {
      assert.equal(isDangerous(label), true, `${lang} not dangerous: ${label}`);
      assert.equal(withoutBadgeCount(label), label, `${lang} stripped bracketed number: ${label}`);
    }
  }
  for (const variant of [
    'Pay (500+)', 'Оплата (500)', 'Удаление (3)', 'Отправка (10)', 'Перевод (500)',
    'Kaufen (5)', 'Überweisen (500)', 'Absenden (5)', 'Cancella (3)', 'Apagar (3)',
    'Transférer (500)', 'मिटाएँ (3)', '보내기 (5)', '송금 (500)', '購入 (5)', '送る (5)',
  ]) {
    assert.equal(withoutBadgeCount(variant), variant, `variant stripped: ${variant}`);
  }
  for (const badge of ['Reply (3)', 'Ответить (3)', 'Approve (4)', 'Publish (2)', 'Merge (5)', 'Подтвердить (2)']) {
    assert.notEqual(withoutBadgeCount(badge), badge, `badge was not stripped: ${badge}`);
  }
});
