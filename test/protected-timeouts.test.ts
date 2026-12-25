import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { openExtensionPage } from './extension-page.ts';
import { executeIn, type Injection, openPage } from './page.ts';
import { settle, startWorker } from './worker.ts';

const VALUE = 'Zoë & 77/quiet lamp';
const SITE = 'https://bank.example';
const HTML = `<main><h1>Bank</h1><form><label for="f1">Secret</label><input id="f1"></form></main>`;

let page: ReturnType<typeof openPage>;
let hangTabId: number | null = null;
let failTabId: number | null = null;
let releaseHang: (() => void)[] = [];

const worker = await startWorker(({ fake, addTab, documentOf, tabs }) => {
  fake.scripting.executeScript = (async ({ target, ...injection }: Injection) => {
    if (!tabs.has(target.tabId)) throw new Error(`No tab with id: ${target.tabId}`);
    if (target.documentIds && !target.documentIds.includes(documentOf(target.tabId))) throw new Error('No document with this id');
    if (target.tabId === failTabId) throw new Error('The page did not answer');
    if (target.tabId === hangTabId) {
      await new Promise<void>((resolve) => releaseHang.push(resolve));
    }
    return executeIn(page, injection);
  }) as never;
  fake.tabs.create = async (props) => ({ ...addTab({ ...props, url: props.url && props.url !== 'about:blank' ? props.url : `${SITE}/login`, title: 'Bank Login' }) });
});

const { ask, call, tabs, fire, fake } = worker;
const windowTabs = () => [...tabs.values()].filter((t) => t.url?.includes('protected-input.html'));

let session = 0;
let me = '';
let tabId = 0;

beforeEach(async () => {
  hangTabId = null;
  failTabId = null;
  releaseHang.splice(0).forEach((r) => r());
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot' } });
  page = openPage(HTML, `${SITE}/login`, undefined, { bare: true });
  for (const id of [...tabs.keys()]) {
    tabs.delete(id);
    await fire('tabs.onRemoved', id, {});
  }
  me = `agent${++session}`;
  tabId = (await call(me, 'tabs_create_mcp')).createdTabId as number;
});

async function fillIn(value = VALUE) {
  const result = call(me, 'protected_input', { tabId, selector: '#f1' }).then((out) => out, (err: Error) => err.message);
  for (let i = 0; i < 20 && windowTabs().length === 0; i++) await settle();
  const [shown] = windowTabs();
  assert.ok(shown);
  const form = await openExtensionPage('protected-input', {
    search: new URL(shown.url as string).search,
    reply: (message) => ask(message, { url: shown.url }),
    executeScript: (injection) => fake.scripting.executeScript(...([injection] as unknown as [])),
  });
  (form.document.getElementById('value') as HTMLInputElement).value = value;
  form.document.getElementById('form')?.dispatchEvent(new form.window.Event('submit', { cancelable: true }));
  await form.settle();
  await result;
}

test('ordinary work without a typed value keeps full titles, URLs, and full URLs in trace and dialogs', async () => {
  const fullUrl = `${SITE}/account/orders?page=2&sort=date`;
  Object.assign(tabs.get(tabId)!, { title: 'My Orders — Bank', url: fullUrl });
  const news = { id: '7', title: 'Daily News', url: 'https://news.example/article/42', filename: 'C:/report.pdf' };
  Object.assign(fake, { history: { search: async () => [news] }, bookmarks: { search: async () => [news], getRecent: async () => [news] }, downloads: { ...fake.downloads, search: async () => [news] } });

  const ctx = (await call(me, 'tabs_context_mcp')) as { tabs: { title: string; url: string }[] };
  assert.deepEqual(ctx.tabs[0], { ...ctx.tabs[0], title: 'My Orders — Bank', url: fullUrl });

  const hist = (await call(me, 'chrome_context', { action: 'search_history', query: 'News' })) as { count: number; items: { title: string; url: string }[] };
  assert.equal(hist.count, 1);
  assert.equal(hist.items[0].url, news.url);

  await call(me, 'handle_dialog', { tabId, action: 'set_policy', accept: true });
  await fire('debugger.onEvent', { tabId }, 'Page.javascriptDialogOpening', { type: 'alert', message: 'Saved', url: fullUrl });
  const dlg = (await call(me, 'handle_dialog', { tabId, action: 'get_last' })) as { dialog: { url: string; message: string } };
  assert.equal(dlg.dialog.url, fullUrl);

  const trace = (await call(me, 'session_trace', { action: 'export_jsonl' })) as { jsonl: string };
  assert.ok(trace.jsonl.includes(fullUrl), `trace should keep full URL when no secret was typed: ${trace.jsonl}`);
});

test('when a tab holding a typed value cannot be scripted, chrome_context does not fail, leaves out unchecked items, and reports how many', async () => {
  await fillIn();
  failTabId = tabId;
  const news = { id: '7', title: 'Daily News', url: 'https://news.example/article/42', filename: 'C:/report.pdf' };
  const leaked = { id: '8', title: `Secret ${VALUE}`, url: `${SITE}/${encodeURIComponent(VALUE)}`, filename: `C:/${VALUE}.pdf` };
  Object.assign(fake, {
    history: { search: async () => [news, leaked] },
    bookmarks: { search: async () => [news, leaked], getRecent: async () => [news, leaked], get: async () => [leaked], remove: async () => {} },
    downloads: { ...fake.downloads, search: async () => [news, leaked] },
  });
  const errors: Record<string, string> = {};
  const outputs: Record<string, Record<string, unknown>> = {};
  for (const args of [
    { action: 'search_history', query: 'News' },
    { action: 'search_bookmarks', query: 'News' },
    { action: 'search_downloads', query: 'report' },
    { action: 'delete_bookmark', bookmarkId: '7' },
  ]) {
    try {
      outputs[args.action] = (await call(me, 'chrome_context', args)) as Record<string, unknown>;
    } catch (e) {
      errors[args.action] = (e as Error).message;
    }
  }
  assert.deepEqual(errors, {}, `chrome_context failed when a secret tab could not answer: ${JSON.stringify(errors)}`);
  for (const act of ['search_history', 'search_bookmarks', 'search_downloads']) {
    assert.equal(outputs[act].count, 0, `${act} must not return unchecked items: ${JSON.stringify(outputs[act])}`);
    assert.equal(outputs[act].notChecked, 2, `${act} must say how many items could not be checked: ${JSON.stringify(outputs[act])}`);
    assert.equal(JSON.stringify(outputs[act]).includes(VALUE), false, `${act} must not leak value`);
  }
});

test('a tab with an open dialog or a hung tab never stalls another call past 1.2s and gives only its site', async () => {
  await fillIn();
  Object.assign(tabs.get(tabId)!, { title: `Secret ${VALUE}`, url: `${SITE}/secret/${encodeURIComponent(VALUE)}` });
  await fire('debugger.onEvent', { tabId }, 'Page.javascriptDialogOpening', { type: 'alert', message: 'Wait', url: `${SITE}/login` });
  hangTabId = tabId;
  const news = { id: '7', title: 'News', url: 'https://news.example/', filename: 'C:/news.pdf' };
  Object.assign(fake, { history: { search: async () => [news] } });

  const checkStall = async (label: string, fn: () => Promise<unknown>) => {
    const started = Date.now();
    const p = fn().then((value) => ({ status: 'done' as const, value }), (e: Error) => ({ status: 'err' as const, error: e.message }));
    const res = await Promise.race([p, new Promise<{ status: 'STALLED_OVER_1200MS' }>((r) => setTimeout(() => r({ status: 'STALLED_OVER_1200MS' }), 1200))]);
    const elapsed = Date.now() - started;
    releaseHang.splice(0).forEach((r) => r());
    await p;
    return { label, res, elapsed };
  };

  const results = [];
  const ctxRes = await checkStall('tabs_context_mcp', () => call(me, 'tabs_context_mcp'));
  results.push(ctxRes);
  const listRes = await checkStall('chrome_context.list_all_tabs', () => call(me, 'chrome_context', { action: 'list_all_tabs' }));
  results.push(listRes);
  results.push(await checkStall('chrome_context.search_history', () => call(me, 'chrome_context', { action: 'search_history', query: 'News' })));
  results.push(await checkStall('semantic_tab_search', () => call(me, 'semantic_tab_search', { query: 'News' })));
  await fire('debugger.onEvent', { tabId }, 'Page.javascriptDialogClosed', {});
  results.push(await checkStall('wait_for(urlPattern, 500ms)', () => call(me, 'wait_for', { tabId, urlPattern: '*never*', timeoutMs: 500 })));

  const stalled = results.filter((r) => r.res.status === 'STALLED_OVER_1200MS');
  assert.deepEqual(stalled, [], `Calls stalled >1.2s on dialog/hung secret tab: ${JSON.stringify(results)}`);

  // For the tab with an open dialog, only its site is given (no path/value, not empty).
  if (ctxRes.res.status === 'done') {
    const t = (ctxRes.res.value as { tabs: { title: string; url: string }[] }).tabs[0];
    assert.equal(t.title, '[REDACTED]');
    assert.equal(t.url, `${SITE}/[REDACTED]`);
  }
  if (listRes.res.status === 'done') {
    const t = (listRes.res.value as { tabs: { title: string; url: string }[] }).tabs[0];
    assert.equal(t.title, '[REDACTED]');
    assert.equal(t.url, `${SITE}/[REDACTED]`);
  }
});
