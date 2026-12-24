// Not Simple MCP — Turbo Web Search, Parallel Extraction, DOM-to-Markdown & Semantic Tab Search Engine

import { NsmError } from '../../protocol/errors.ts';
import type { ToolArgs } from '../../protocol/tools/index.ts';
import { holdTab, type RunningCall, withTimeout } from './running-call.ts';
import type { TabGroupManager } from './tab-group-manager.ts';
import type { SecurityManager } from './security-manager.ts';
import type { Lifecycle } from '../shared/messages.ts';
import { fullAddress, hostOf } from './security/address.ts';
import { hasOpenDialog, QUICK_CHECK_MS, runInPage, tabWithoutSecret, withoutAnySecret } from './in-page.ts';
import { REDACTED } from '../shared/sensitive.ts';
import { ensureAccessibilityScript, NO_TEXT } from './tools/page-scripts.ts';
import { extractSerp, extractStructured, previewForSearch } from '../page/research.ts';
import type { ExtractMode, PageMetadata, StructuredPage } from '../page/research.ts';

interface ExtractArgs {
  mode?: ExtractMode;
  max_chars?: number;
  maxChars?: number;
  linkPattern?: string;
  cssSelectors?: Record<string, unknown> | null;
}

/** What a page gives when it is read with fetch instead of a script in the tab. */
type FetchedPage = StructuredPage & { viaFetchFallback: true; contentType?: string };

type ExtractedPage = StructuredPage & { viaFetchFallback?: true; contentType?: string; stillLoading?: true };

type PageResult = Partial<ExtractedPage> & {
  url: string;
  error?: string;
  finalUrl?: string;
  status: 'ok' | 'blocked' | 'error';
  tabId?: number;
};

const SEARCH_ENGINES: Record<string, (q: string) => string> = {
  google: (q: string) => `https://www.google.com/search?q=${encodeURIComponent(q)}&hl=en&num=12`,
  duckduckgo: (q: string) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
  bing: (q: string) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  yandex: (q: string) => `https://yandex.ru/search/?text=${encodeURIComponent(q)}`,
  github: (q: string) => `https://github.com/search?q=${encodeURIComponent(q)}&type=repositories`,
  npm: (q: string) => `https://www.npmjs.com/search?q=${encodeURIComponent(q)}`,
  stackoverflow: (q: string) => `https://stackoverflow.com/search?q=${encodeURIComponent(q)}`,
  youtube: (q: string) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
  reddit: (q: string) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
  wikipedia: (q: string) => `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}&fulltext=1`,
};

const MAX_URLS = 8;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

const NON_SCRIPTABLE_HOSTS = new Set([
  'chromewebstore.google.com',
  'chrome.google.com',
  'addons.mozilla.org',
  'microsoftedge.microsoft.com',
]);

export function isNonScriptableUrl(rawUrl = '') {
  try {
    const u = new URL(rawUrl);
    if (u.hostname === 'chrome.google.com') return u.pathname.startsWith('/webstore');
    if (u.hostname === 'microsoftedge.microsoft.com') return u.pathname.startsWith('/addons');
    return NON_SCRIPTABLE_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

/** Inner lists first: they are text already when the outer one is numbered. */
function listsToMd(html: string): string {
  const innermost = /<(ol|ul)\b([^>]*)>((?:(?!<[ou]l\b)[\s\S])*?)<\/\1>/gi;
  for (let before = ''; before !== html; ) {
    before = html;
    html = html.replace(innermost, (_, tag: string, attrs: string, body: string) => {
      let number = Number(/\bstart=["']?(-?\d+)/i.exec(attrs)?.[1] ?? 1);
      return body.replace(/<li\b[^>]*>/gi, () => (tag.toLowerCase() === 'ol' ? `\n${number++}. ` : '\n- '));
    });
  }
  return html;
}

export function parseHtmlToStructured(html = '', originUrl = '', args: ExtractArgs = {}): FetchedPage {
  const mode = args.mode || 'all';
  const maxChars = Number(args.max_chars || args.maxChars || 25000);
  const linkPattern = args.linkPattern ? String(args.linkPattern).toLowerCase() : '';
  const truncated: string[] = [];

  function first<T>(name: string, list: T[], max: number) {
    if (list.length > max) truncated.push(`${name}: the first ${max} of ${list.length}`);
    return list.slice(0, max);
  }

  const toAbs = (href: string) => {
    try {
      return new URL(href, originUrl).href;
    } catch {
      return href || '';
    }
  };

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  const getMetaContent = (attrName: string, attrVal: string) => {
    const re1 = new RegExp(`<meta[^>]+${attrName}=["']${attrVal}["'][^>]+content=["']([^"']*)["']`, 'i');
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+${attrName}=["']${attrVal}["']`, 'i');
    const m = html.match(re1) || html.match(re2);
    return m ? decodeHtmlEntities(m[1]).trim() : '';
  };

  const metadata: PageMetadata = {};
  if (mode === 'metadata' || mode === 'all') {
    metadata.title = title;
    metadata.url = originUrl;
    metadata.description =
      getMetaContent('name', 'description') || getMetaContent('property', 'og:description');
    metadata.ogImage = getMetaContent('property', 'og:image');
    const headings: { level: string; text: string }[] = [];
    for (const hm of html.matchAll(/<(h[1-3])\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      const txt = decodeHtmlEntities(hm[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      if (txt) headings.push({ level: hm[1].toLowerCase(), text: txt.slice(0, 140) });
    }
    metadata.headings = first('headings', headings, 40);
    const jsonLd: unknown[] = [];
    for (const jm of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        jsonLd.push(JSON.parse(jm[1].trim()));
      } catch {}
    }
    if (jsonLd.length > 0) metadata.jsonLd = first('jsonLd', jsonLd, 5);
  }

  let links: { text: string; url: string }[] = [];
  if (mode === 'links' || mode === 'all') {
    const seen = new Set();
    for (const am of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const href = toAbs(decodeHtmlEntities(am[1].trim()));
      if (!href || href.startsWith('javascript:') || href.startsWith('mailto:') || seen.has(href)) continue;
      const text = decodeHtmlEntities(am[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      if (linkPattern && !href.toLowerCase().includes(linkPattern) && !text.toLowerCase().includes(linkPattern)) {
        continue;
      }
      seen.add(href);
      links.push({ text: text.slice(0, 140), url: href });
    }
    links = first('links', links, 120);
  }

  let markdown = '';
  if (mode === 'markdown' || mode === 'text' || mode === 'all') {
    let cleaned = html
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ');

    if (mode !== 'text') {
      cleaned = listsToMd(cleaned)
        .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, inner) => `\n\n${'#'.repeat(Number(lvl))} ${inner}\n\n`)
        .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|section|article|tr)>/gi, '\n\n');
    }
    markdown = decodeHtmlEntities(cleaned.replace(/<[^>]+>/g, ' '))
      .replace(/[ \t]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (!markdown && metadata.description) {
      markdown = `# ${title}\n\n${metadata.description}`.trim();
    }
    if (markdown.length > maxChars) {
      markdown = `${markdown.slice(0, maxChars)}\n\n...[truncated, ${markdown.length} characters in all]`;
    }
  }

  const out: FetchedPage = { url: originUrl, title, viaFetchFallback: true };
  if (mode === 'markdown' || mode === 'text' || mode === 'all') out.markdown = markdown;
  if (mode === 'metadata' || mode === 'all') out.metadata = metadata;
  if (mode === 'links' || mode === 'all') out.links = links;
  if (mode === 'tables' || mode === 'all') out.tables = [];
  if (truncated.length) out.truncated = truncated;
  return out;
}

export async function fetchNonScriptableStructured(url: string, args: ExtractArgs = {}): Promise<FetchedPage> {
  const resp = await fetch(url, {
    credentials: 'omit',
    headers: { Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8' },
  });
  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  const bodyText = await resp.text();
  if (contentType.includes('application/json') || contentType.includes('text/plain')) {
    const limit = Number(args.max_chars || args.maxChars || 25000);
    return {
      url: resp.url || url,
      title: resp.url || url,
      viaFetchFallback: true,
      contentType,
      markdown: bodyText.length > limit ? `${bodyText.slice(0, limit)}\n...[truncated, ${bodyText.length} characters in all]` : bodyText,
      ...(resp.ok ? {} : { httpStatus: resp.status }),
    };
  }
  return { ...parseHtmlToStructured(bodyText, resp.url || url, args), ...(resp.ok ? {} : { httpStatus: resp.status }) };
}

/** An address that answers with an error page is a failure; its text stays in the result. */
const outcomeOf = ({ httpStatus }: ExtractedPage): Pick<PageResult, 'status' | 'error'> =>
  httpStatus ? { status: 'error', error: `The page answered with HTTP ${httpStatus}` } : { status: 'ok' };

/** The session's group, for tabs that are closed again. A group made here starts with a blank tab, and `release` closes it. */
async function groupForWork(tabGroupManager: TabGroupManager, sessionId: string, options: { displayName: string; lifecycle: Lifecycle | null }) {
  const existing = await tabGroupManager.getOrCreateSessionTabContext(sessionId, { ...options, createIfEmpty: false });
  if (existing.groupId !== null) return { ctx: existing, release: async () => {} };
  const ctx = await tabGroupManager.getOrCreateSessionTabContext(sessionId, options);
  return { ctx, release: () => chrome.tabs.remove(ctx.tabs[0].id).catch(() => {}) };
}

async function waitForTabReady(tabId: number, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return null;
    if (tab.status === 'complete' && tab.url && tab.url !== 'about:blank') {
      await new Promise((r) => setTimeout(r, 250));
      return tab;
    }
    await new Promise((r) => setTimeout(r, 140));
  }
  return chrome.tabs.get(tabId).catch(() => null);
}

/**
 * Self-contained Readability-style DOM -> Clean Markdown, Tables, Links & Metadata Extractor
 */
export async function extractPageStructured(tabId: number, args: ExtractArgs = {}): Promise<ExtractedPage> {
  const mode = args.mode || 'all'; // 'markdown' | 'text' | 'links' | 'tables' | 'metadata' | 'all'
  const maxChars = typeof args.max_chars === 'number'
    ? args.max_chars
    : typeof args.maxChars === 'number'
      ? args.maxChars
      : 25000;
  const linkPattern = args.linkPattern ? String(args.linkPattern).toLowerCase() : '';
  const cssSelectors = args.cssSelectors && typeof args.cssSelectors === 'object' ? args.cssSelectors : null;

  const tabInfo = await chrome.tabs.get(tabId).catch(() => null);
  try {
    if (tabInfo?.url && isNonScriptableUrl(tabInfo.url)) {
      return await fetchNonScriptableStructured(tabInfo.url, { mode, maxChars, linkPattern });
    }
  } catch {}

  try {
    await ensureAccessibilityScript(tabId);
    const extracted = await runInPage(tabId, extractStructured, { mode, maxChars, linkPattern, cssSelectors });
    if (!extracted) throw new Error('Failed to extract page content');
    if ('error' in extracted) throw new NsmError('INVALID_ARGS', extracted.error);
    if (extracted.markdown === '') extracted.notShown = NO_TEXT;
    return tabInfo?.status === 'loading' ? { ...extracted, stillLoading: true } : extracted;
  } catch (err) {
    const msg = String((err as Error)?.message || err || '');
    if (/cannot be scripted|extensions gallery|Cannot access contents/i.test(msg)) {
      const tabInfo = await chrome.tabs.get(tabId).catch(() => null);
      if (tabInfo?.url && /^https?:/i.test(tabInfo.url)) {
        return await fetchNonScriptableStructured(tabInfo.url, { mode, maxChars, linkPattern });
      }
    }
    throw err;
  }
}

/** Reads the results of a search page. A page nothing can be read from is an error: the agent must not take it for "nothing found". */
/** The engines are not asked about, and some have an address for each country. */
const nameOfEngine = (url: string) => /([^.]+)\.(?:com?\.[a-z]{2}|[a-z]+)$/.exec(hostOf(url))?.[1];

async function readSerp(assertLed: (url: string) => void, tabId: number, engine: string, searchUrl: string, maxResults: number) {
  let serp: ReturnType<typeof extractSerp> | undefined;
  // Some engines draw the results after the page has loaded.
  for (let attempt = 0; attempt < 10; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 300));
    await ensureAccessibilityScript(tabId);
    serp = await runInPage(tabId, extractSerp, engine, maxResults);
    assertLed(serp?.searchUrl || '');
    // A human check or a consent page has its own address, and its links look like results.
    if (serp && engine !== 'custom' && new URL(serp.searchUrl).pathname !== new URL(searchUrl).pathname) break;
    if (serp && (serp.results.length > 0 || serp.nothingFound)) return serp;
  }
  throw new Error(
    `web_search could not read any result on "${serp?.pageTitle || 'a page without a title'}" (${serp?.searchUrl || searchUrl}). ` +
      'The page may ask for a human check or consent, may have changed, or found nothing. Try another engine, or repeat with closeAfter=false and look at the tab.'
  );
}

export async function handleParallelExtract(
  tabGroupManager: TabGroupManager,
  securityManager: SecurityManager,
  call: RunningCall,
  args: ToolArgs<'parallel_extract'>
) {
  const { sessionId } = call;
  const urls = Array.isArray(args.urls) ? args.urls.filter(Boolean) : [];
  if (urls.length === 0) {
    throw new Error('urls array (1-8 URLs) is required for parallel_extract');
  }
  if (urls.length > MAX_URLS) {
    throw new NsmError('INVALID_ARGS', `parallel_extract takes up to ${MAX_URLS} URLs in one call, got ${urls.length}. Split the list.`);
  }

  const concurrency = Math.min(5, Math.max(1, Number(args.concurrency || 3)));
  const closeAfter = args.closeAfter !== false;
  const timeoutMs = Math.min(30000, Math.max(3000, Number(args.timeoutMs || 15000)));
  const mode = args.mode || 'markdown';
  const maxChars = Number(args.maxCharsPerPage || args.max_chars || 15000);

  const startedAt = Date.now();
  const { ctx, release } = await groupForWork(tabGroupManager, sessionId, {
    displayName: args.displayName || 'Research',
    lifecycle: args.lifecycle || null,
  });

  const pages: PageResult[] = [];
  const written: { idx: number; url: string }[] = [];
  urls.forEach((raw, idx) => {
    try {
      written.push({ idx, url: fullAddress(raw) });
    } catch (err) {
      pages[idx] = { url: raw, status: 'error', error: messageOf(err) };
    }
  });
  let queue: typeof written = [];
  async function worker() {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { idx, url } = next;
      call.throwIfStopped();
      let createdTabId: number | null = null;
      try {
        if (isNonScriptableUrl(url)) {
          const fetched = await fetchNonScriptableStructured(url, {
            mode,
            maxChars,
            linkPattern: args.linkPattern,
          });
          securityManager.assertLed(sessionId, url, fetched.url);
          pages[idx] = {
            finalUrl: fetched.url || url,
            ...outcomeOf(fetched),
            ...fetched,
          };
          continue;
        }

        const created = await chrome.tabs.create({
          windowId: ctx.windowId,
          url,
          active: false,
        });
        const tabId = (createdTabId = created.id as number);
        await tabGroupManager.markAgentOpenedTab(createdTabId);
        await chrome.tabs.group({ tabIds: [createdTabId], groupId: ctx.groupId });

        const loadedTab = await call.race(waitForTabReady(createdTabId, timeoutMs));
        if (!loadedTab?.url || loadedTab.url === 'about:blank') {
          throw new Error(`The page did not open in ${timeoutMs / 1000}s`);
        }
        securityManager.assertLed(sessionId, url, loadedTab.url);
        const extracted = await withTimeout('Reading the page', timeoutMs, holdTab(createdTabId, call, () => extractPageStructured(tabId, {
          mode,
          maxChars,
          linkPattern: args.linkPattern,
          cssSelectors: args.cssSelectors,
        })));
        // The page may have moved on by itself since it was checked.
        securityManager.assertLed(sessionId, url, extracted.url || '');
        if (!closeAfter) securityManager.settleSite(sessionId, tabId, loadedTab.url);

        pages[idx] = {
          finalUrl: loadedTab.url,
          ...outcomeOf(extracted),
          tabId: closeAfter ? undefined : createdTabId,
          ...extracted,
        };
      } catch (err) {
        const isBlocked = err instanceof NsmError && (err.code === 'SECURITY_BLOCKED' || err.code === 'DOMAIN_TRANSITION_PAUSED');
        pages[idx] = { url, status: isBlocked ? 'blocked' : 'error', error: messageOf(err) };
      } finally {
        if (closeAfter && createdTabId) {
          await chrome.tabs.remove(createdTabId).catch(() => {});
        }
      }
    }
  }

  try {
    const refusals = await securityManager.checkPages(sessionId, ctx.tabs[0]?.tabId, 'parallel_extract', written.map((w) => w.url), {}, { call });
    queue = written.filter(({ idx, url }, i) => {
      const error = refusals[i];
      if (error) pages[idx] = { url, status: 'blocked', error };
      return !error;
    });
    await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, () => worker()));
  } finally {
    await release();
  }

  const succeeded = pages.filter((p) => p.status === 'ok').length;
  return {
    totalRequested: urls.length,
    succeeded,
    failed: urls.length - succeeded,
    durationMs: Date.now() - startedAt,
    pages,
  };
}

const engineOf = (args: ToolArgs<'web_search'>) => String(args.engine || 'duckduckgo').toLowerCase();

/** The page a search opens. */
export function searchAddress(args: ToolArgs<'web_search'>): string {
  const query = String(args.query || '').trim();
  if (!query) throw new Error('query is required for web_search');
  const engine = engineOf(args);
  // Only a call that names the engine is asked about as one that opens a new site.
  if (args.customUrlTemplate && engine !== 'custom') throw new NsmError('INVALID_ARGS', 'customUrlTemplate needs engine "custom"');
  if (engine === 'custom') {
    if (!args.customUrlTemplate?.includes('{query}')) {
      throw new NsmError('INVALID_ARGS', 'engine "custom" needs customUrlTemplate, an address with {query} in it, for example https://example.com/search?q={query}');
    }
    return fullAddress(args.customUrlTemplate.replaceAll('{query}', encodeURIComponent(query)));
  }
  if (SEARCH_ENGINES[engine]) return SEARCH_ENGINES[engine](query);
  throw new Error(`Unsupported search engine '${engine}'. Supported: ${Object.keys(SEARCH_ENGINES).join(', ')}, custom`);
}

export async function handleWebSearch(
  tabGroupManager: TabGroupManager,
  securityManager: SecurityManager,
  call: RunningCall,
  args: ToolArgs<'web_search'>
) {
  const { sessionId } = call;
  const query = args.query.trim();
  const engine = engineOf(args);
  const searchUrl = searchAddress(args);

  const closeAfter = args.closeAfter !== false;
  const maxResults = Math.min(20, Math.max(1, Number(args.maxResults || 10)));
  const openTopN = Math.min(5, Math.max(0, Number(args.openTopN || 0)));

  let targetTabId = typeof args.tabId === 'number' ? args.tabId : null;
  let createdTempTab = false;

  const { ctx, release } = await groupForWork(tabGroupManager, sessionId, {
    displayName: args.displayName || `Search: ${query.slice(0, 18)}`,
    lifecycle: args.lifecycle || null,
  });

  let serp;
  let extractedPages: PageResult[] | undefined;
  try {
    if (targetTabId) {
      await chrome.tabs.update(targetTabId, { url: searchUrl });
    } else {
      const newTab = await chrome.tabs.create({
        windowId: ctx.windowId,
        url: searchUrl,
        active: Boolean(args.active),
      });
      targetTabId = newTab.id as number;
      createdTempTab = true;
      await tabGroupManager.markAgentOpenedTab(targetTabId);
      await chrome.tabs.group({ tabIds: [targetTabId], groupId: ctx.groupId });
    }

    const tabId = targetTabId;
    try {
      const loadedTab = await call.race(waitForTabReady(tabId, 12000));
      const assertLed = (url: string) => {
        if (engine !== 'custom' && nameOfEngine(url) === nameOfEngine(searchUrl)) securityManager.assertNotBlocked(url);
        else securityManager.assertLed(sessionId, searchUrl, url);
      };
      assertLed(loadedTab?.url || '');
      serp = await call.race(holdTab(tabId, call, () => readSerp(assertLed, tabId, engine, searchUrl, maxResults)));
      securityManager.settleSite(sessionId, tabId, serp.searchUrl);
    } finally {
      if (closeAfter && createdTempTab) await chrome.tabs.remove(tabId).catch(() => {});
    }

    if (openTopN > 0 && serp.results.length > 0) {
      const topUrls = serp.results.slice(0, openTopN).map((r) => r.url);
      const par = await handleParallelExtract(tabGroupManager, securityManager, call, {
        urls: topUrls,
        mode: args.extractMode || 'markdown',
        maxCharsPerPage: args.maxCharsPerPage || 12000,
        closeAfter: true,
      });
      extractedPages = par.pages;
    }
  } finally {
    await release();
  }

  return {
    engine,
    query,
    searchUrl: serp.searchUrl || searchUrl,
    resultCount: serp.results.length,
    results: serp.results,
    extractedPages,
  };
}

export async function handleSemanticTabSearch(
  tabGroupManager: TabGroupManager,
  securityManager: SecurityManager,
  call: RunningCall,
  args: ToolArgs<'semantic_tab_search'>
) {
  const { sessionId } = call;
  const query = String(args.query || '').trim().toLowerCase();
  if (!query) throw new Error('query is required for semantic_tab_search');

  const tokens = query
    .split(/[\s,._\-/]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  let tabsToScan: { id?: number; tabId?: number; url?: string; title?: string; groupId?: number }[] = [];
  if (args.scope === 'all_tabs') {
    tabsToScan = await chrome.tabs.query({});
  } else {
    const ctx = await tabGroupManager.getOrCreateSessionTabContext(sessionId, { createIfEmpty: false });
    tabsToScan = ctx.tabs || [];
  }

  const matches = [];
  const unread: number[] = [];
  const notAllowed: number[] = [];
  let scannedTabs = 0;
  for (const t of tabsToScan) {
    call.throwIfStopped();
    const tabId = t.id || t.tabId;
    const address = t.url || '';
    if (!tabId || securityManager.blockedBy(address)) continue;
    // Whoever allowed a search over all tabs has answered for them.
    const isNew = (now: string) => args.scope !== 'all_tabs' && securityManager.isNewSite(sessionId, tabId, now);
    if (args.scope !== 'all_tabs') await tabGroupManager.assertTabConfinement(sessionId, tabId);
    if (isNew(address)) {
      notAllowed.push(tabId);
      continue;
    }
    let tabAnswered = true;
    const { title, url } = await tabWithoutSecret(tabId, { title: t.title || '', url: address }, QUICK_CHECK_MS, () => {
      tabAnswered = false;
    });

    // One tab that does not answer must not cost the search the others.
    const canRead = tabAnswered && !hasOpenDialog(tabId);
    const read = canRead ? ensureAccessibilityScript(tabId).then(() => runInPage(tabId, previewForSearch, tokens)) : undefined;
    const page = read ? await withTimeout('Reading the tab', 1000, read).catch(() => undefined) : undefined;
    const snippetData = page || { title, headings: '', excerpt: '' };
    // The tab may have moved on since the list was made.
    if (securityManager.blockedBy(page?.url || address) || isNew(page?.url || address)) continue;
    if (page) scannedTabs++;
    else unread.push(tabId);

    const checked = await withoutAnySecret({
      title: snippetData.title || title,
      url,
      headings: snippetData.headings || '',
      excerpt: snippetData.excerpt || '',
      bodyPreview: page?.bodyPreview || '',
    });
    if (!checked.checked) {
      if (!unread.includes(tabId)) unread.push(tabId);
      continue;
    }
    const clean = checked.result;
    const visible = (s: string) => s.split(REDACTED).join(' ').toLowerCase();
    const hay = visible(`${clean.title} ${clean.url} ${clean.headings} ${clean.bodyPreview}`);
    let score = 0;
    if (hay.includes(query)) score += 50;
    for (const tok of tokens) {
      if (visible(clean.title).includes(tok)) score += 20;
      if (visible(clean.url).includes(tok)) score += 15;
      if (hay.includes(tok)) score += 10;
    }

    if (score > 0) {
      matches.push({
        tabId,
        title: clean.title,
        url: clean.url,
        groupId: t.groupId,
        score,
        excerpt: clean.excerpt,
      });
    }
  }

  matches.sort((a, b) => b.score - a.score);
  return {
    query: args.query,
    scannedTabs,
    ...(unread.length ? { notRead: { tabIds: unread, note: 'These tabs did not answer or cannot be read: only their title and address were searched.' } } : {}),
    ...(notAllowed.length ? { notAllowed: { tabIds: notAllowed, note: 'These tabs went to a site the user has not allowed yet and were not searched. Any other call on such a tab asks the user.' } } : {}),
    matchCount: matches.length,
    matches: matches.slice(0, Number(args.limit || 15)),
  };
}
