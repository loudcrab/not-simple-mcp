// What a longer answer of the person covers: what the question said, and nothing else the same tool can do.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApprovalDecision } from '../extension-src/shared/messages.ts';
import { openBrowser } from './sites.ts';

const LONG = 'Remove the member from the project and keep everything they have made so far';
const PAGE = `<title>P</title><button id="send">Send</button><button id="delete">Delete account</button>
  <button id="long1">${LONG} for a week</button><button id="long2">${LONG} for good</button><input type="file" id="file" aria-label="Report">`;
type Args = Record<string, unknown>;
type Env = Awaited<ReturnType<typeof browser>>;
type Step = [tool: string, args: Args | ((env: Env) => Args)];

/** One tab of the agent on a site the person knows, two tabs of the person, and a bookmark. */
async function browser(answers: ApprovalDecision[]) {
  const env = openBrowser({ sites: (url) => (url.startsWith('http') ? PAGE : undefined), answer: () => answers.shift() ?? 'deny' });
  await env.permissions.saveSettings({ allowedDomains: ['a.example', 'b.example'] });
  const mark = { id: '7', title: 'Mine', url: 'https://a.example/mark' };
  Object.assign(env.fake, {
    bookmarks: { search: async () => [mark], getRecent: async () => [mark], get: async () => [mark], remove: async () => {} },
    cookies: { getAll: async () => [] },
  });
  const tabId = await env.openTab('https://a.example/');
  const mine = [];
  for (const path of ['one', 'two']) mine.push((await env.fake.tabs.create({ url: `https://a.example/${path}` })).id as number);
  await env.call('read_page', { tabId, filter: 'all' });
  const refOf = (id: string) => env.pageOf(tabId).refOf(`#${id}`);
  /** The questions of one call; what the tool itself makes of the fake browser does not matter here. */
  const ask = async ([tool, args]: Step) => {
    env.questions.length = 0;
    const given = typeof args === 'function' ? args(self) : args;
    const failed = await env.call(tool, given).then(() => '', (err: Error) => err.message);
    assert.doesNotMatch(failed, /InvalidArgs|TabConfinement|Unknown/, failed);
    return env.questions.map((q) => q.summary);
  };
  const self = { ...env, tabId, mine, refOf, ask };
  return self;
}

const click = (id: string): Step => ['computer', ({ tabId, refOf }) => ({ tabId, action: 'left_click', ref: refOf(id) })];
const upload = (name: string): Step => ['file_upload', ({ tabId, refOf }) => ({ tabId, ref: refOf('file'), files: [{ name, mimeType: 'text/plain', base64: 'eA==' }] })];
const inTab = (tool: string, args: Args): Step => [tool, ({ tabId }) => ({ tabId, ...args })];
const script = (args: Args): Step => ['userscript_manager', { action: 'create', name: 'u', matches: ['https://a.example/*'], ...args }];
const plan = (...domains: string[]): Step => ['update_plan', { domains, approach: 'read' }];
const adopt = (n: number): Step => ['tabs_manage_mcp', ({ mine }) => ({ action: 'adopt_tab', tabId: mine[n] })];
const logpoint = (expression: string): Step => inTab('set_logpoints', { action: 'add', urlPattern: 'app.js', lineNumber: 3, expression });

const OTHER: Record<string, [allowed: Step, next: Step]> = {
  'another dangerous button': [click('send'), click('delete')],
  'a button whose long name ends in other words': [click('long1'), click('long2')],
  'another file': [upload('report.pdf'), upload('id_rsa')],
  'a userscript for other sites': [script({ css: 'p{}' }), script({ css: 'p{}', matches: ['<all_urls>'] })],
  'a userscript of the same name with other code': [script({ js: 'a()' }), script({ js: 'b()' })],
  'another long userscript with the same beginning and length': [script({ js: `${'a();'.repeat(2000)}good()` }), script({ js: `${'a();'.repeat(2000)}evil()` })],
  'a script on a site of the plan': [plan('a.example'), inTab('javascript_tool', { text: '1' })],
  'a plan with other sites': [plan('docs.example'), plan('shop.example')],
  'a plan with one more site': [plan('docs.example'), plan('docs.example', 'shop.example')],
  'a change after a read of the bookmarks': [['chrome_context', { action: 'search_bookmarks', query: 'x' }], ['chrome_context', { action: 'delete_bookmark', bookmarkId: '7' }]],
  'a change after a read of the storage': [inTab('storage_manager', { action: 'get_storage' }), inTab('storage_manager', { action: 'set_storage', key: 'theme', value: 'dark' })],
  'the secret values of the same cookies': [inTab('storage_manager', { action: 'get_cookies' }), inTab('storage_manager', { action: 'get_cookies', includeSecrets: true })],
  'another tab of the person': [adopt(0), adopt(1)],
  'an answer in place of a request that was to be blocked': [inTab('network_intercept', { action: 'block', urlPattern: '*app.js' }), inTab('network_intercept', { action: 'mock', urlPattern: '*app.js', body: 'x()' })],
  'another expression at the same line': [logpoint('a'), logpoint('b()')],
  'another script before the page': [inTab('navigate', { url: 'https://a.example/', initScript: 'a()' }), inTab('navigate', { url: 'https://a.example/', initScript: 'b()' })],
  'a tool of the page with other values': [inTab('execute_page_tool', { action: 'call', toolName: 'pay', arguments: { sum: 1 } }), inTab('execute_page_tool', { action: 'call', toolName: 'pay', arguments: { sum: 900 } })],
};
for (const [name, [allowed, next]] of Object.entries(OTHER)) {
  for (const decision of ['allow_session', 'allow_hour'] as const) {
    test(`${decision} does not cover ${name}`, async () => {
      const { ask } = await browser([decision]);
      assert.equal((await ask(allowed)).length, 1, 'the first call asks');
      assert.equal((await ask(next)).length, 1);
    });
  }
}

const SAME: Record<string, [allowed: Step, next: Step]> = {
  'the same button': [click('send'), click('send')],
  'the same file': [upload('report.pdf'), upload('report.pdf')],
  'the same sites of a plan': [plan('docs.example', 'api.example'), plan('docs.example')],
  'the same userscript': [script({ js: 'a()' }), script({ js: 'a()' })],
  'another search in the bookmarks': [['chrome_context', { action: 'search_bookmarks', query: 'x' }], ['chrome_context', { action: 'search_bookmarks', query: 'y' }]],
  'another key of the storage': [inTab('storage_manager', { action: 'get_storage', key: 'a' }), inTab('storage_manager', { action: 'get_storage', key: 'b' })],
  'another script on that site': [inTab('javascript_tool', { text: '1' }), inTab('javascript_tool', { text: '2' })],
  'another response on that site': [inTab('read_network_body', { requestId: '1' }), inTab('read_network_body', { requestId: '2' })],
};
for (const [name, [allowed, next]] of Object.entries(SAME)) {
  test(`This session covers ${name}`, async () => {
    const { ask } = await browser(['allow_session']);
    assert.equal((await ask(allowed)).length, 1, 'the first call asks');
    assert.deepEqual(await ask(next), []);
  });
}

test('where a permission is for the whole site, the question says so', async () => {
  const { ask } = await browser([]);
  const [js] = await ask(inTab('javascript_tool', { text: '1' }));
  assert.match(js, /on a\.example.*everything there that you can.*every script/);
  assert.deepEqual(await ask(inTab('read_network_body', { requestId: '1' })), ['Read HTTP responses on a.example']);
});

test('the question names the file, the kind of change in the network and that secrets are shown', async () => {
  const { ask } = await browser([]);
  assert.match((await ask(upload('report.pdf')))[0], /a\.example.*report\.pdf/);
  assert.match((await ask(inTab('network_intercept', { action: 'block', urlPattern: '*app.js' })))[0], /abort.*\*app\.js/);
  assert.match((await ask(inTab('network_intercept', { action: 'mock', urlPattern: '*app.js' })))[0], /fulfill.*\*app\.js/);
  assert.match((await ask(inTab('storage_manager', { action: 'get_cookies', includeSecrets: true })))[0], /with secret values/);
});

test('what was allowed is kept without its text: it may be a secret, or a long script', async () => {
  const { ask, areas } = await browser(['allow_session']);
  await ask(script({ js: 'const key = "hunter2"' }));
  assert.equal((areas.session.nsmGrants as object[]).length, 1);
  assert.doesNotMatch(JSON.stringify(areas.session), /hunter2/);
});
