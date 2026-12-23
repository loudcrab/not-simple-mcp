import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrowserOptions, openBrowser } from './browser.ts';

/** A tab where Chrome answers `replies[method]`. */
function open(replies: Record<string, unknown> = {}, options: BrowserOptions = {}) {
  const browser = openBrowser('<p>page</p>', { reply: (method) => replies[method], ...options });
  return { ...browser, go: (url: string, more = {}) => browser.call('navigate', { url, ...more }) };
}

test('an address that was not opened is an error with the reason of Chrome', async () => {
  for (const errorText of ['net::ERR_CONNECTION_REFUSED', 'net::ERR_NAME_NOT_RESOLVED', 'net::ERR_INTERNET_DISCONNECTED', 'net::ERR_ABORTED']) {
    await assert.rejects(open({ 'Page.navigate': { errorText } }).go('https://b.example/x'), new RegExp(`https://b\\.example/x was not opened: ${errorText}`));
  }
});

test('an error page after a reload or a step in the history is an error too', async () => {
  const failed = {
    'Page.getFrameTree': { frameTree: { frame: { unreachableUrl: 'https://a.example/' } } },
    'Page.getNavigationHistory': { currentIndex: 1, entries: [{ id: 7, url: 'https://a.example/' }, { id: 8, url: 'https://a.example/2' }] },
  };
  for (const url of ['reload', 'back', 'https://a.example/']) await assert.rejects(open(failed).go(url), /https:\/\/a\.example\/ could not be loaded/, url);
});

test('a page the server answered with an error is not "navigated"', async () => {
  for (const [responseStatus, status] of [[404, 'http_error'], [500, 'http_error'], [200, 'navigated'], [0, 'navigated']] as const) {
    const { go, page } = open();
    Object.assign(page.window.performance, { getEntriesByType: () => [{ responseStatus }] });
    const out = await go('https://a.example/');
    assert.deepEqual([out.status, out.httpStatus], [status, responseStatus || undefined]);
  }
});

test('a download and unsaved changes are still told apart from errors', async () => {
  assert.equal((await open({ 'Page.navigate': { errorText: 'net::ERR_ABORTED', isDownload: true } }).go('https://a.example/f.zip')).status, 'download_started');
  const browser = open({}, {
    reply: (method) => {
      if (method !== 'Page.navigate') return;
      browser.emit('Page.javascriptDialogOpening', { type: 'beforeunload', message: 'Leave?' });
      return { errorText: 'net::ERR_ABORTED' };
    },
  });
  const blocked = await browser.go('https://a.example/');
  assert.deepEqual([blocked.status, blocked.message], ['navigate_beforeunload_blocked', 'Leave?']);
});

test('back and forward go to the neighbour in the history, and say when there is none', async () => {
  const entries = [{ id: 11, url: 'https://a.example/1' }, { id: 12, url: 'https://a.example/2' }, { id: 13, url: 'https://a.example/3' }];
  const at = (currentIndex: number) => open({ 'Page.getNavigationHistory': { currentIndex, entries } });
  for (const [index, direction, entryId] of [[1, 'back', 11], [1, 'forward', 13], [2, 'back', 12]] as const) {
    const { go, commands } = at(index);
    await go(direction);
    assert.deepEqual(commands('Page.navigateToHistoryEntry'), [{ entryId }]);
  }
  const closed = open({ 'Page.getNavigationHistory': { currentIndex: 1, entries } }, {
    permissions: { assertNotBlocked: (url) => { if (url.endsWith('/1')) throw new Error('closed site'); } },
  });
  await assert.rejects(closed.go('back'), /closed site/);
  assert.deepEqual(closed.commands('Page.navigateToHistoryEntry'), []);
  await assert.rejects(at(0).go('back'), /no page to go back to/);
  await assert.rejects(at(2).go('forward'), /no page to go forward to/);
});

test('what needs the debugger is an error where it cannot attach, and the page is not left', async () => {
  const { go } = open();
  const left: string[] = [];
  Object.assign(chrome.debugger, { attach: async () => { throw new Error('Cannot attach to this target.'); } });
  Object.assign(chrome.tabs, { update: async (_id: number, { url }: { url: string }) => void left.push(url), reload: async () => void left.push('reload') });
  for (const wish of [{ initScript: 'window.FLAG = 1' }, { clearInitScripts: true }, { ignoreCache: true }]) {
    await assert.rejects(go('https://b.example/', wish), new RegExp(`not opened: ${Object.keys(wish)[0]} .*Cannot attach to this target`));
  }
  await assert.rejects(go('reload', { initScript: 'window.FLAG = 1' }), /initScript/);
  assert.deepEqual(left, []);
  assert.equal((await go('https://b.example/')).status, 'navigated');
  assert.equal((await go('reload', { ignoreCache: true })).ignoreCache, true);
  assert.deepEqual(left, ['https://b.example/', 'reload']);
});

test('ignoreCache goes past the cache for an address too, and only for that page', async () => {
  const cache = async (url: string, replies: Record<string, unknown> = {}) => {
    const { go, sent } = open(replies);
    const out = await go(url, { ignoreCache: true }).catch((err: Error) => ({ ignoreCache: err.message }));
    return [out.ignoreCache, ...sent.filter(({ method }) => /Page\.(?:navigate|reload)|setCacheDisabled/.test(method)).map(({ method, params }) => params.cacheDisabled ?? method)];
  };
  assert.deepEqual(await cache('https://b.example/'), [true, true, 'Page.navigate', false]);
  const refused = await cache('https://b.example/', { 'Page.navigate': { errorText: 'net::ERR_FAILED' } });
  assert.deepEqual(refused.slice(1), [true, 'Page.navigate', false]);
  const entries = [{ id: 1, url: 'https://a.example/1' }, { id: 2, url: 'https://a.example/2' }];
  assert.deepEqual(await cache('back', { 'Page.getNavigationHistory': { currentIndex: 1, entries } }), [true, true, 'Page.navigateToHistoryEntry', false]);
});

test('relaxCoop works for every way to a page, and is an error when Chrome refuses it', async () => {
  const rules: { addRules: { condition: { tabIds: number[] } }[] }[] = [];
  const entries = [{ id: 1, url: 'https://a.example/1' }, { id: 2, url: 'https://a.example/2' }];
  const { go, commands } = open({ 'Page.getNavigationHistory': { currentIndex: 1, entries } });
  Object.assign(chrome, { declarativeNetRequest: { updateSessionRules: async (rule: (typeof rules)[number]) => void rules.push(rule) } });
  for (const url of ['https://b.example/', 'reload', 'back']) await go(url, { relaxCoop: true });
  assert.deepEqual(rules.map((r) => r.addRules[0].condition.tabIds), [[1], [1], [1]]);
  await go('https://b.example/');
  assert.equal(rules.length, 3);

  Object.assign(chrome.declarativeNetRequest, { updateSessionRules: async () => { throw new Error('Rule limit exceeded.'); } });
  const before = commands('Page.navigate').length;
  await assert.rejects(go('https://b.example/', { relaxCoop: true }), /not opened: relaxCoop .*Rule limit exceeded/);
  assert.equal(commands('Page.navigate').length, before);
});
