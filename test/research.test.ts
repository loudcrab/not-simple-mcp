import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openBrowser, type Site } from './browser.ts';

const sample = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'serp', `${name}.html`), 'utf8');
const article = '<title>Doc</title><main><h1>Doc</h1><p>Body</p></main>';

interface Found {
  resultCount: number;
  results: { title: string; url: string; domain: string; snippet: string }[];
  extractedPages?: { status: string; title: string; markdown: string }[];
}
interface Extracted {
  succeeded: number;
  failed: number;
  pages: { url: string; status: string; error?: string; markdown?: string }[];
}

function browserWith(engine: Site | string, pages: Record<string, Site | string> = {}) {
  return openBrowser({ sites: (url) => pages[url] ?? (/search|duckduckgo|find\?/.test(url) ? engine : url === 'about:blank' ? undefined : article) });
}

test('a search in a working session leaves its mode and its tabs as they were', async () => {
  const { call, openTab, tabGroups, tabs } = browserWith(sample('duckduckgo'));
  await openTab('https://work.example/');
  const before = [...tabs.keys()];
  await call('web_search', { query: 'browser automation' });
  assert.equal(tabGroups.sessions.get('s')?.lifecycle, 'auto');
  assert.deepEqual([...tabs.keys()], before);
});

test('a search without a session leaves no tab behind, with and without opening results', async () => {
  for (const openTopN of [0, 2]) {
    const { call, tabs } = browserWith(sample('duckduckgo'));
    const found = await call<Found>('web_search', { query: 'browser automation', openTopN });
    assert.equal(found.resultCount, 3);
    assert.deepEqual(found.extractedPages?.map((p) => [p.status, p.markdown]) ?? [], Array(openTopN).fill(['ok', '# Doc\n\nBody']));
    assert.deepEqual([...tabs.values()].map((t) => t.url), []);
  }
});

test('closeAfter=false leaves the search tab and no blank one', async () => {
  const { call, tabs } = browserWith(sample('duckduckgo'));
  await call('web_search', { query: 'browser automation', closeAfter: false });
  assert.deepEqual([...tabs.values()].map((t) => t.title), ['browser automation at DuckDuckGo']);
});

test('a search in a tab of another session is refused before any tab opens', async () => {
  const { call, openTab, tabs } = browserWith(sample('duckduckgo'));
  await openTab('https://own.example/');
  const foreign = await openTab('https://work.example/', 'other');
  await assert.rejects(call('web_search', { query: 'x', tabId: foreign }), /TabConfinementError/);
  assert.equal(tabs.size, 2);
  assert.equal(tabs.get(foreign)?.url, 'https://work.example/');
});

test('results of the saved pages are the found pages themselves', async () => {
  const results = async (engine: string) =>
    (await browserWith(sample(engine)).call<Found>('web_search', { query: 'browser automation', engine })).results;

  const wikipedia = await results('wikipedia');
  assert.deepEqual(wikipedia.map((r) => r.url).slice(0, 2), [
    'https://en.wikipedia.org/wiki/Headless_browser',
    'https://en.wikipedia.org/wiki/Selenium_(software)',
  ]);
  assert.match(wikipedia[0].snippet, /^A headless browser is a web browser without/);

  const bing = await results('bing');
  assert.deepEqual(bing.map((r) => r.url).slice(0, 2), ['https://www.google.com/chrome/', 'https://www.firefox.com/en-US/']);
  assert.equal(bing[0].domain, 'www.google.com');

  assert.equal((await results('duckduckgo'))[0].url, 'https://www.browserstack.com/guide/best-browser-automation-tool');
});

test('a page without results is an answer, a page that cannot be read is an error', async () => {
  const search = (engine: string, page: Site | string) => browserWith(page).call<Found>('web_search', { query: 'x', engine });
  assert.equal((await search('wikipedia', sample('wikipedia-none'))).resultCount, 0);
  assert.equal((await search('duckduckgo', sample('duckduckgo-none'))).resultCount, 0);

  const languages = '<title>New layout</title><main><a href="https://ab.wikipedia.org/wiki/Special:Search">Abkhaz</a></main>';
  await assert.rejects(search('wikipedia', languages), /could not read .*"New layout"/);
  await assert.rejects(
    search('stackoverflow', { html: sample('stackoverflow-check'), url: 'https://stackoverflow.com/nocaptcha?s=1' }),
    /could not read .*"Human verification - Stack Overflow"/
  );
});

test('an own search address is used, and a missing one is named', async () => {
  const page = '<main><a href="https://docs.example/a">Found page</a></main>';
  const { call } = browserWith(page);
  const customUrlTemplate = 'https://intra.example/find?q={query}';
  const found = await call<Found>('web_search', { query: 'a b', engine: 'custom', customUrlTemplate });
  assert.equal(found.results[0].url, 'https://docs.example/a');
  // It would open a new site under the name of a known engine.
  await assert.rejects(call('web_search', { query: 'a b', customUrlTemplate }), /engine "custom"/);
  await assert.rejects(call('web_search', { query: 'x', engine: 'custom' }), /customUrlTemplate/);
  await assert.rejects(call('web_search', { query: 'x', engine: 'custom', customUrlTemplate: 'https://intra.example/' }), /\{query\}/);
});

test('an error page is reported as an error and keeps its text', async () => {
  const { call, tabs } = browserWith('', { 'https://a.example/gone': { html: '<title>Gone</title><main>No such page</main>', status: 404 } });
  const { pages, succeeded, failed } = await call<Extracted>('parallel_extract', { urls: ['https://a.example/ok', 'https://a.example/gone'] });
  assert.deepEqual(pages.map((p) => p.status), ['ok', 'error']);
  assert.deepEqual([succeeded, failed], [1, 1]);
  assert.match(pages[1].error || '', /404/);
  assert.match(pages[1].markdown || '', /No such page/);
  assert.equal(tabs.size, 0);
});

test('more than eight addresses are refused, not cut', async () => {
  const { call } = browserWith('');
  const urls = Array.from({ length: 9 }, (_, i) => `https://a.example/${i}`);
  await assert.rejects(call('parallel_extract', { urls }), /up to 8 .*9/);
});

const MAIL = 'https://mail.google.com/mail/u/0/';
const inbox = '<title>Inbox</title><main><h1>Inbox</h1><p>invoice from the bank</p></main>';

/** Every page a script of the tools ran in. */
function readPages(env: ReturnType<typeof openBrowser>, before: (func: string, tabId: number) => unknown = () => {}) {
  const read: string[] = [];
  const inject = env.fake.scripting.executeScript as unknown as (injection: { func?: { name: string }; target: { tabId: number } }) => Promise<{ result?: unknown }[]>;
  Object.assign(env.fake.scripting, {
    executeScript: async (injection: Parameters<typeof inject>[0]) => {
      if (injection.func) await before(injection.func.name, injection.target.tabId);
      read.push(env.tabs.get(injection.target.tabId)?.url || '');
      return inject(injection);
    },
  });
  return read;
}

test('an address that leads to a protected site is not read', async () => {
  const sites = (url: string) => (url.includes('mail.google') || url === 'https://short.example/' ? { html: inbox, url: MAIL } : url === 'about:blank' ? undefined : article);
  const env = openBrowser({ sites });
  const read = readPages(env);
  const { pages } = await env.call<Extracted>('parallel_extract', { urls: ['https://short.example/', 'https://a.example/'] });
  assert.deepEqual(pages.map((p) => [p.status, p.markdown]), [['blocked', undefined], ['ok', '# Doc\n\nBody']]);
  assert.ok(!read.includes(MAIL), read.join());

  const search = env.call('web_search', { query: 'x', engine: 'custom', customUrlTemplate: 'https://mail.google.example/?q={query}' });
  await assert.rejects(search, (err: Error) => /SecurityBlockedError/.test(err.message) && !/Inbox/.test(err.message));
  assert.ok(!read.includes(MAIL), read.join());
});

test('a page that moves to a protected site while it is read gives nothing away', async () => {
  const env = openBrowser({ sites: (url) => (url === MAIL ? inbox : url === 'about:blank' ? undefined : article) });
  readPages(env, (func, tabId) => /extract/.test(func) && env.fake.tabs.update(tabId, { url: MAIL }));
  const { pages } = await env.call<Extracted>('parallel_extract', { urls: ['https://a.example/'] });
  assert.deepEqual([pages[0].status, pages[0].markdown], ['blocked', undefined]);
  await assert.rejects(env.call('web_search', { query: 'x' }), (err: Error) => /SecurityBlockedError/.test(err.message) && !/Inbox/.test(err.message));
});

test('a search over all tabs asks about their text and skips protected sites', async () => {
  const env = openBrowser({ sites: (url) => (url === MAIL ? inbox : '<title>Bills</title><p>invoice for June</p>') });
  for (const url of [MAIL, 'https://a.example/', 'https://moves.example/']) await env.fake.tabs.create({ url });
  const read = readPages(env, (_, tabId) => env.tabs.get(tabId)?.url === 'https://moves.example/' && env.fake.tabs.update(tabId, { url: MAIL }));
  const { matches } = await env.call<{ matches: { url: string; excerpt: string }[] }>('semantic_tab_search', { query: 'invoice', scope: 'all_tabs' });
  assert.deepEqual(matches.map((m) => [m.url, m.excerpt]), [['https://a.example/', 'invoice for June']]);
  assert.match(env.questions[0].summary, /text of all open tabs/);
  assert.ok(read.length > 0);
});
