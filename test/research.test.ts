import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseHtmlToStructured } from '../extension-src/background/research-engine.ts';
import { openBrowser, type Site } from './sites.ts';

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

test('a wrong selector is an error that names it, for one page, for several and in a batch', async () => {
  const { call, commands, openTab } = openBrowser({ sites: () => '<article><h1>Shop</h1></article>' });
  const tabId = await openTab('https://a.example/');
  const cssSelectors = { title: 'h1', price: 'div[' };
  const named = /price.*'div\['.*not a valid CSS selector/;
  await assert.rejects(call('extract_markdown', { tabId, cssSelectors }), named);
  const { succeeded, failed, pages } = await call<Extracted>('parallel_extract', { urls: ['https://a.example/1', 'https://a.example/2'], cssSelectors });
  assert.deepEqual([succeeded, failed, pages.map((p) => p.status)], [0, 2, ['error', 'error']]);
  for (const { error } of pages) assert.match(error ?? '', named);
  const steps = [{ tool: 'extract_markdown', arguments: { cssSelectors } }, { tool: 'computer', arguments: { action: 'left_click', coordinate: [5, 5], cssPerPixel: 1 } }];
  const { results } = await call<{ results: { status: string; error?: string }[] }>('browser_batch', { tabId, steps, screenshotOnFailure: false });
  assert.deepEqual(results.map((r) => r.status), ['error']);
  assert.match(results[0].error ?? '', named);
  assert.deepEqual(commands.filter((c) => c.method === 'Input.dispatchMouseEvent'), []);
});

test('a page that has not finished loading is read and says so', async () => {
  const { call, fake, openTab } = openBrowser({ sites: () => '<article>Loading…</article>' });
  const tabId = await openTab('https://slow.example/');
  type Read = { markdown: string; stillLoading?: boolean };
  assert.equal((await call<Read>('extract_markdown', { tabId })).stillLoading, undefined);
  const { get } = fake.tabs;
  fake.tabs.get = async (id: number) => ({ ...(await get(id)), status: 'loading' });
  const read = await call<Read>('extract_markdown', { tabId });
  assert.deepEqual([read.markdown, read.stillLoading], ['Loading…', true]);
  const { pages } = await call<{ pages: (Read & { status: string })[] }>('parallel_extract', { urls: ['https://slow.example/2'], timeoutMs: 3000 });
  assert.deepEqual(pages.map((p) => [p.status, p.stillLoading]), [['ok', true]]);
});

const times = (count: number, html: (i: number) => string) => Array.from({ length: count }, (_, i) => html(i)).join('');
test('what an extract leaves out is counted, in a page and in one read without a tab', async () => {
  const big = (links: number, rows: number, headings: number, data: number, fields: number) =>
    `<main>${times(links, (i) => `<a href="/${i}">Link ${i}</a>`)}${times(headings, (i) => `<h2>Part ${i}</h2>`)}<table>${times(rows, (i) => `<tr><td>Row ${i}</td></tr>`)}</table>${times(fields, () => '<b class="price">1</b>')}</main>${times(data, () => '<script type="application/ld+json">{"a":1}</script>')}`;
  type Read = { links: object[]; tables: object[][]; markdown: string; metadata: { headings: object[]; jsonLd: object[] }; extractedFields: Record<string, object[]>; truncated?: string[] };
  const read = async (html: string, args: object = {}) => {
    const { call, openTab } = openBrowser({ sites: () => html });
    return call<Read>('extract_markdown', { tabId: await openTab('https://a.example/'), mode: 'all', cssSelectors: { price: '.price' }, ...args });
  };
  const cut = await read(big(200, 100, 60, 7, 70));
  assert.deepEqual([cut.links.length, cut.tables[0].length, cut.metadata.headings.length, cut.metadata.jsonLd.length, cut.extractedFields.price.length], [120, 80, 40, 5, 50]);
  assert.deepEqual(cut.truncated, ['headings: the first 40 of 60', 'jsonLd: the first 5 of 7', 'extractedFields.price: the first 50 of 70', 'links: the first 120 of 200', 'rows of table 1: the first 80 of 100']);
  assert.match(cut.markdown, /Row 59 \|\n+40 more rows/);
  assert.equal((await read(big(120, 60, 40, 5, 50))).truncated, undefined);
  assert.doesNotMatch((await read(big(1, 60, 1, 1, 1))).markdown, /more rows/);
  // Only what was asked for is spoken about.
  assert.equal((await read(big(200, 100, 60, 7, 1), { mode: 'markdown' })).truncated, undefined);
  assert.match((await read(big(200, 1, 1, 1, 1), { mode: 'markdown', maxChars: 100 })).markdown, /\[truncated, \d{4} characters in all\]$/);

  const fetched = parseHtmlToStructured(big(200, 1, 60, 7, 1), 'https://a.example/');
  assert.deepEqual(fetched.truncated, ['headings: the first 40 of 60', 'jsonLd: the first 5 of 7', 'links: the first 120 of 200']);
  assert.equal(parseHtmlToStructured(big(1, 1, 1, 1, 1), 'https://a.example/').truncated, undefined);
});
