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
