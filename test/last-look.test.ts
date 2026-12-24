// The page is looked at once more right before something is done to it, and before what was read there is given out.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApprovalDecision } from '../extension-src/shared/messages.ts';
import { openBrowser } from './sites.ts';

const A = 'https://a.example/';
const B = 'https://b.example/';
const MAIL = 'https://mail.google.com/mail/';
const html = (url: string) => `<title>t</title><p>${url === MAIL ? 'letter of the person' : 'plain'}</p><input id="name" aria-label="Name"><button id="go">Go</button>`;

async function browser(settings: object = {}) {
  /** What happens while the person thinks. */
  const person: { meanwhile(): unknown; answers: ApprovalDecision } = { meanwhile: () => {}, answers: 'allow_once' };
  /** What happens when a command reaches the page. */
  const page: { on(method: string, params?: Record<string, unknown>): void } = { on: () => {} };
  const env = openBrowser({
    answer: () => (person.meanwhile(), person.answers),
    sites: (url) => (url.startsWith('http') ? html(url) : undefined),
    debug: (method, params) => (page.on(method, params), method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {}),
  });
  await env.permissions.saveSettings({ allowedDomains: ['a.example', 'b.example'], ...settings });
  const tabId = await env.openTab(A);
  await env.call('read_page', { tabId, filter: 'all' });
  Object.assign(env.commands, { length: 0 });
  env.questions.length = 0;
  const goesTo = (url: string) => void env.fake.tabs.update(tabId, { url });
  /** The page goes on by itself when the extension has asked it something for the n-th time. */
  const leavesAfterLook = (n: number, url: string) => {
    const scripting = env.fake.scripting as unknown as { executeScript(what: unknown): Promise<unknown> };
    const { executeScript } = scripting;
    let looks = 0;
    scripting.executeScript = async (what) => {
      const out = await executeScript(what);
      if (++looks === n) goesTo(url);
      return out;
    };
  };
  const outcome = (tool: string, args: object) => env.call(tool, { tabId, ...args }).then((out) => JSON.stringify(out), (err: Error) => err.message);
  const sent = (method: string, type?: string) => env.commands.filter((c) => c.method === method && (!type || c.params?.type === type));
  const ref = env.pageOf(tabId).refOf('#name');
  return { ...env, tabId, person, page, goesTo, leavesAfterLook, outcome, sent, ref };
}

const script = { text: 'document.title' };

test('a part of the site that is closed is not touched when the page has gone there during the question', async () => {
  const { person, goesTo, outcome, sent, questions } = await browser({ blockedDomains: ['a.example/admin'] });
  person.meanwhile = () => goesTo(`${A}admin/users`);
  assert.match(await outcome('javascript_tool', script), /SecurityBlockedError/);
  assert.equal(questions.length, 1);
  assert.deepEqual(sent('Runtime.evaluate'), []);
});

test('a list of what is on the page is not given out from a site the page has gone to meanwhile', async () => {
  const { goesTo, outcome, tabId, pageOf } = await browser({ allowedDomains: ['a.example'] });
  pageOf(tabId).document.getElementById('name')!.addEventListener('change', () => goesTo(B));
  const told = await outcome('form_input', { fields: [{ selector: '#name', value: 'x' }, { query: 'City', value: 'Riga' }] });
  assert.match(told, /went from 'a\.example' to 'b\.example'/);
  assert.doesNotMatch(told, /button|Go/);
});

test('nor a site the person has closed while the question was open', async () => {
  const { person, permissions, outcome, sent } = await browser();
  person.meanwhile = () => void permissions.saveSettings({ blockedDomains: ['a.example'] });
  assert.match(await outcome('javascript_tool', script), /SecurityBlockedError/);
  assert.deepEqual(sent('Runtime.evaluate'), []);
  assert.match(await outcome('navigate', { url: A }), /SecurityBlockedError/);
});

for (const [where, url, error] of [['a closed site', MAIL, /BlockedError/], ['another site', B, /went from 'a\.example' to 'b\.example'/]] as const) {
  for (const look of [1, 2, 3, 4]) {
    test(`a page that goes to ${where} after look ${look} of the extension is not clicked`, async () => {
      const { leavesAfterLook, outcome, sent } = await browser();
      leavesAfterLook(look, url);
      assert.match(await outcome('computer', { action: 'left_click', coordinate: [1, 1] }), error);
      assert.deepEqual(sent('Input.dispatchMouseEvent', 'mousePressed'), []);
    });
  }

  test(`the rest of the keys does not go to ${where}`, async () => {
    const { page, goesTo, outcome, sent } = await browser();
    page.on = (_method, params) => params?.key === 'Enter' && params.type === 'keyUp' && goesTo(url);
    assert.match(await outcome('computer', { action: 'key', text: 'Enter a b' }), error);
    assert.deepEqual(sent('Input.dispatchKeyEvent').map((c) => `${c.params?.key} ${c.params?.type}`), ['Enter keyDown', 'Enter keyUp']);
  });

  test(`nothing is typed or filled in on ${where}`, async () => {
    for (const [tool, args] of [['computer', { action: 'type', text: 'x' }], ['form_input', { value: 'x' }], ['upload_image', { base64Data: 'UE5H' }]] as const) {
      const { leavesAfterLook, outcome, sent, pageOf, tabId, ref } = await browser();
      leavesAfterLook(2, url);
      assert.match(await outcome(tool, tool === 'computer' ? args : { ref, ...args }), error, tool);
      assert.deepEqual(sent('Input.insertText'), []);
      assert.equal(pageOf(tabId).document.querySelector('input')?.value, '');
    }
  });
}

test('a click that leads to another site is a click that worked', async () => {
  const { page, goesTo, outcome } = await browser();
  page.on = (_method, params) => params?.type === 'mouseReleased' && goesTo(B);
  assert.match(await outcome('computer', { action: 'left_click', coordinate: [1, 1] }), /"domainTransition":\{"from":"a\.example","to":"b\.example"\}/);
});

test('what was read is not given out when the site was closed meanwhile, or the page has gone to a closed one', async () => {
  const first = await browser();
  first.leavesAfterLook(1, MAIL);
  const out = await first.outcome('get_page_text', {});
  assert.match(out, /Error/);
  assert.doesNotMatch(out, /letter|plain/);

  const second = await browser();
  const { executeScript } = second.fake.scripting as unknown as { executeScript(what: unknown): Promise<unknown> };
  Object.assign(second.fake.scripting as object, {
    executeScript: async (what: unknown) => {
      void second.permissions.saveSettings({ blockedDomains: ['a.example'] });
      return executeScript(what);
    },
  });
  const read = await second.outcome('get_page_text', {});
  assert.match(read, /SecurityBlockedError/);
  assert.doesNotMatch(read, /plain/);
});

test('the names on a closed page are not in the error of a call that did not find its element', async () => {
  const { leavesAfterLook, outcome } = await browser();
  leavesAfterLook(1, MAIL);
  const out = await outcome('smart_act', { instruction: 'click Nothing like this' });
  assert.match(out, /SecurityBlockedError/);
  assert.doesNotMatch(out, /"Go"/);
});
