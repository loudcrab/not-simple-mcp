import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { holdTab, RunningCall } from '../extension-src/background/running-call.ts';
import { settle, startWorker } from './worker.ts';

/** Addresses that lead somewhere else. */
const redirects: Record<string, string> = { 'https://short.test/': 'https://mail.google.com/' };
const land = (url: string) => redirects[url] ?? url;

const worker = await startWorker(({ fake, tabs, addTab }) => {
  fake.debugger.sendCommand = async (...[target, method, params]: unknown[]) => {
    const tab = tabs.get((target as { tabId: number }).tabId);
    if (method === 'Page.navigate' && tab) tab.url = land((params as { url: string }).url);
    const to = method === 'Runtime.evaluate' && /^location = "(.+)"$/.exec((params as { expression: string }).expression);
    if (to && tab) tab.url = to[1];
    return {};
  };
  fake.tabs.create = async (props) => ({ ...addTab({ ...props, url: land(props.url ?? 'about:blank') }) });
  fake.scripting.executeScript = async (...[{ target, func }]: { target?: { tabId: number }; func?: { name: string } }[]) => {
    const url = tabs.get(target?.tabId ?? 0)?.url;
    if (func?.name === 'extractStructured') return [{ result: { url, title: 'A page', markdown: `text of ${url}` } }];
    if (func?.name === 'previewForSearch') return [{ result: { title: 'A page', headings: '', excerpt: `text of ${url}` } }];
    return [{ result: undefined }];
  };
});
const { call, answer, questions, tabs, addTab, ask } = worker;
const openUrls = () => [...tabs.values()].map((t) => t.url);

let count = 0;
let session = '';
let tabId = 0;
beforeEach(async () => {
  session = `s${++count}`;
  tabId = Number((await call(session, 'tabs_create_mcp')).createdTabId);
});

test('an address without https:// is checked and opened as the full one', async () => {
  await assert.rejects(call(session, 'navigate', { tabId, url: 'mail.google.com' }), /mail\.google\.com' is blocked/);
  await assert.rejects(call(session, 'tabs_create_mcp', { url: 'mail.google.com' }), /mail\.google\.com' is blocked/);
  for (const url of ['file:/C:/x', 'chrome:settings', 'ms-settings:x']) await assert.rejects(call(session, 'navigate', { tabId, url }), /Protected scheme/, url);
  assert.deepEqual(questions(), []);
  assert.equal(tabs.get(tabId)?.url, 'about:blank');

  const going = call(session, 'navigate', { tabId, url: 'new.test/page' });
  assert.equal((await answer('allow_once')).domain, 'new.test');
  assert.equal((await going).url, 'https://new.test/page');
});

test('a new site is not opened without an answer', async () => {
  const going = call(session, 'navigate', { tabId, url: 'new.test' });
  await answer('deny');
  await assert.rejects(going, /User denied/);
  assert.equal(tabs.get(tabId)?.url, 'about:blank');
});

test('a tab gets a real address or none', async () => {
  const before = openUrls();
  await assert.rejects(call(session, 'tabs_create_mcp', { url: 'not a url' }), /InvalidArgsError: 'not a url' is not an address/);
  assert.deepEqual(openUrls(), before);
  const local = await call(session, 'tabs_create_mcp', { url: 'localhost:3000' });
  assert.equal(tabs.get(Number(local.createdTabId))?.url, 'http://localhost:3000/');
});

test('parallel_extract asks once for all new sites and refuses only the blocked address', async () => {
  const reading = call(session, 'parallel_extract', { urls: ['one.test', 'mail.google.com', 'not a url', 'https://two.test/x', 'short.test'] });
  const asked = await answer('allow_once');
  assert.equal(asked.domain, 'one.test, two.test, short.test');
  const { succeeded, pages } = (await reading) as { succeeded: number; pages: { url: string; status: string; markdown?: string }[] };
  assert.deepEqual(questions(), []);
  assert.equal(succeeded, 2);
  assert.deepEqual(pages.map((p) => [p.url, p.status, p.markdown]), [
    ['https://one.test/', 'ok', 'text of https://one.test/'],
    ['https://mail.google.com/', 'blocked', undefined],
    ['not a url', 'error', undefined],
    ['https://two.test/x', 'ok', 'text of https://two.test/x'],
    ['https://short.test/', 'blocked', undefined],
  ]);
});

test('a refusal keeps new sites closed and known ones readable', async () => {
  const reading = call(session, 'parallel_extract', { urls: ['new.test', 'localhost:3000'] });
  assert.equal((await answer('deny')).domain, 'new.test');
  const { pages } = (await reading) as { pages: { status: string }[] };
  assert.deepEqual(pages.map((p) => p.status), ['blocked', 'ok']);
});

test('web_search asks before it opens a site of its own template', async () => {
  const searching = call(session, 'web_search', { query: 'x', engine: 'Custom', customUrlTemplate: 'find.test/?q={query}' });
  assert.equal((await answer('deny')).domain, 'find.test');
  await assert.rejects(searching, /User denied/);
});

test('a permission for the session is for that tool on that site', async () => {
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { allowedDomains: ['a.test', 'b.test'] } });
  await call(session, 'navigate', { tabId, url: 'a.test' });
  const script = (text: string) => call(session, 'javascript_tool', { tabId, action: 'javascript_exec', text });
  const first = script('1');
  assert.equal((await answer('allow_session')).toolName, 'javascript_tool');
  await first;
  await script('2');
  await call(session, 'navigate', { tabId, url: 'b.test' });
  const elsewhere = script('3');
  assert.equal((await answer('deny')).domain, 'b.test');
  await assert.rejects(elsewhere, /User denied/);
});

test('a permission to click does not cover a click that always needs an answer', async () => {
  const going = call(session, 'navigate', { tabId, url: 'shop.test' });
  await answer('allow_once');
  await going;
  const click = (text: string) => call(session, 'computer', { tabId, action: 'type', text });
  const typing = click('hello');
  await answer('allow_session');
  await typing;
  await click('hello again');
  const paying = click('pay now');
  assert.match((await answer('deny')).summary, /Sensitive action/);
  await assert.rejects(paying, /User denied/);
});

test('a plan names real sites, and its approval opens those', async () => {
  for (const domains of [[], undefined]) await assert.rejects(call(session, 'update_plan', { domains, approach: 'x' }), /InvalidArgsError|domains/);
  await assert.rejects(call(session, 'update_plan', { domains: ['not a site'], approach: 'x' }), /is not an address/);
  const planning = call(session, 'update_plan', { domains: ['https://plan.test/start', 'other.test'], approach: 'x' });
  await answer('allow_once');
  assert.deepEqual((await planning).domains, ['plan.test', 'other.test']);
  await call(session, 'navigate', { tabId, url: 'plan.test' });
  assert.deepEqual(questions(), []);
});

test('a search through all tabs leaves blocked sites out', async () => {
  addTab({ url: 'https://mail.google.com/mail', title: 'Inbox' });
  addTab({ url: 'https://news.test/', title: 'News' });
  const searching = call(session, 'semantic_tab_search', { query: 'page', scope: 'all_tabs', limit: 100 });
  assert.match((await answer('allow_once')).summary, /text of all open tabs/);
  const urls = ((await searching).matches as { url: string }[]).map((m) => m.url);
  assert.ok(urls.includes('https://news.test/'));
  assert.ok(!urls.some((url) => url.includes('mail.google.com')));
});

test('a script on a blank page cannot lead to a new site unasked', async () => {
  const running = call(session, 'javascript_tool', { tabId, action: 'javascript_exec', text: 'location = "https://far.test/"' });
  await answer('allow_once');
  await settle();
  assert.match((await answer('deny')).summary, /blank page → far\.test/);
  await assert.rejects(running, /DomainTransitionPausedError/);
});

test('after "Stop all" an agent asks again for what was allowed for the session', async () => {
  const script = () => call(session, 'javascript_tool', { tabId, text: '1' }).catch(() => {});
  const first = script();
  await answer('allow_session');
  await first;
  await script();
  assert.deepEqual(questions(), [], 'it holds for the session');
  await ask({ type: 'UI_EMERGENCY_STOP' });
  const next = script();
  await answer('deny');
  await next;
});

test('a link of a page does not open a blocked site in the group of the agent', async (t) => {
  t.after(() => ask({ type: 'UI_UPDATE_SECURITY', settings: { blockedDomains: [] } }));
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { blockedDomains: ['blocked.example'] } });
  const open = async (url: string) => (await ask({ type: 'OPEN_BG_TAB_FROM_GUARD', url }, { tab: tabs.get(tabId), url: 'https://shop.example/' })).ok;
  const before = openUrls();
  // Scripts of the page click links too, so without a call of an agent nothing opens.
  assert.equal(await open('https://shop.example/ad'), false);
  await holdTab(tabId, new RunningCall(session), async () => {
    for (const url of ['https://blocked.example/x', 'https://accounts.google.com/', 'javascript:alert(1)']) assert.equal(await open(url), false, url);
    assert.deepEqual(openUrls(), before);
    assert.equal(await open('https://shop.example/next'), true);
  });
  assert.deepEqual(openUrls(), [...before, 'https://shop.example/next']);
  // The agent looks for a text that never comes, and the page clicks a link of its own.
  const looking = call(session, 'wait_for', { tabId, text: 'never there', timeoutMs: 500 }).catch(() => {});
  await settle();
  assert.equal(await open('https://shop.example/ad'), false);
  await looking;
});

test('a tab that a link has opened for the agent is asked about when it is on a new site', async () => {
  const url = 'https://partner.example/';
  await holdTab(tabId, new RunningCall(session), () => ask({ type: 'OPEN_BG_TAB_FROM_GUARD', url }, { tab: tabs.get(tabId), url: 'https://shop.example/' }));
  const opened = [...tabs.values()].find((tab) => tab.url === url)?.id;
  const reading = assert.rejects(call(session, 'get_page_text', { tabId: opened }), /DomainTransitionPausedError/);
  const { summary } = await answer('deny');
  await reading;
  assert.match(summary, /partner\.example$/);
});

test('a recording leaves out what is done on a site the agent may not see, and says so', async () => {
  const step = (url: string) => ask({ type: 'WORKFLOW_RECORDER_STEP', step: { type: 'click', selector: '#send', label: 'Send', ts: 1 } }, { tab: { ...tabs.get(tabId), url }, url });
  const going = call(session, 'navigate', { tabId, url: 'https://shop.example/' });
  await answer('allow_once');
  await going;
  await call(session, 'workflow_recorder', { action: 'start', tabId, name: 'w' });
  assert.equal((await step('https://shop.example/')).ok, true);
  assert.equal((await step('https://partner.example/')).ok, false);
  assert.equal((await step('https://mail.google.com/')).ok, false);
  const { workflow, note } = await call(session, 'workflow_recorder', { action: 'stop', tabId });
  assert.deepEqual((workflow as { steps: { type: string }[] }).steps.map((s) => s.type), ['navigate', 'click']);
  assert.match(String(note), /partner\.example.*mail\.google\.com/);
});

test('"New group" of the popup opens a group and asks nobody: the person has just pressed it', async () => {
  const before = openUrls().length;
  assert.equal((await ask({ type: 'UI_NEW_GROUP' })).ok, true);
  assert.deepEqual(questions(), []);
  assert.deepEqual(openUrls().slice(before), ['https://example.com']);
  const { sessions } = (await ask({ type: 'UI_GET_STATE' })) as { sessions: { sessionId: string; status: string; tabCount: number }[] };
  assert.equal(sessions.at(-1)?.tabCount, 1);
});
