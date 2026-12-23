// Not Simple MCP — Turbo Web Search, Parallel Extraction, DOM-to-Markdown & Semantic Tab Search Engine

import type { ToolArgs } from '../../protocol/tools/index.ts';
import type { RunningCall } from './running-call.ts';
import type { TabGroupManager } from './tab-group-manager.ts';
import type { SecurityManager } from './security-manager.ts';
import { runInPage } from './in-page.ts';
import { ensureAccessibilityScript } from './tools/page-scripts.ts';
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

type ExtractedPage = Partial<StructuredPage> & { viaFetchFallback?: true; contentType?: string; error?: string };

type PageResult = ExtractedPage & {
  url: string;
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
  wikipedia: (q: string) => `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`,
};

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

export function parseHtmlToStructured(html = '', originUrl = '', args: ExtractArgs = {}): FetchedPage {
  const mode = args.mode || 'all';
  const maxChars = Number(args.max_chars || args.maxChars || 25000);
  const linkPattern = args.linkPattern ? String(args.linkPattern).toLowerCase() : '';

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
      if (headings.length >= 40) break;
    }
    metadata.headings = headings;
    const jsonLd: unknown[] = [];
    for (const jm of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        jsonLd.push(JSON.parse(jm[1].trim()));
      } catch {}
      if (jsonLd.length >= 5) break;
    }
    if (jsonLd.length > 0) metadata.jsonLd = jsonLd;
  }

  const links: { text: string; url: string }[] = [];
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
      if (links.length >= 120) break;
    }
  }

  let markdown = '';
  if (mode === 'markdown' || mode === 'text' || mode === 'all') {
    let cleaned = html
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ');

    if (mode !== 'text') {
      cleaned = cleaned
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
      markdown = markdown.slice(0, maxChars) + '\n\n...[truncated]';
    }
  }

  const out: FetchedPage = { url: originUrl, title, viaFetchFallback: true };
  if (mode === 'markdown' || mode === 'text' || mode === 'all') out.markdown = markdown;
  if (mode === 'metadata' || mode === 'all') out.metadata = metadata;
  if (mode === 'links' || mode === 'all') out.links = links;
  if (mode === 'tables' || mode === 'all') out.tables = [];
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
      markdown: bodyText.length > limit ? bodyText.slice(0, limit) + '\n...[truncated]' : bodyText,
    };
  }
  return parseHtmlToStructured(bodyText, resp.url || url, args);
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

  try {
    const tabInfo = await chrome.tabs.get(tabId).catch(() => null);
    if (tabInfo?.url && isNonScriptableUrl(tabInfo.url)) {
      return await fetchNonScriptableStructured(tabInfo.url, { mode, maxChars, linkPattern });
    }
  } catch {}

  try {
    await ensureAccessibilityScript(tabId);
    const extracted = await runInPage(tabId, extractStructured, { mode, maxChars, linkPattern, cssSelectors });
    return extracted || { error: 'Failed to extract page content' };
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

/**
 * Extracts structured SERP items from popular search engines or falls back generically.
 */
async function extractSerpResults(tabId: number, engine: string, maxResults = 10) {
  return (await runInPage(tabId, extractSerp, engine, maxResults)) || { pageTitle: '', searchUrl: '', results: [] };
}

export async function handleParallelExtract(
  tabGroupManager: TabGroupManager,
  securityManager: SecurityManager,
  call: RunningCall,
  args: ToolArgs<'parallel_extract'>
) {
  const { sessionId } = call;
  const urls = Array.isArray(args.urls) ? args.urls.filter(Boolean).slice(0, 8) : [];
  if (urls.length === 0) {
    throw new Error('urls array (1-8 URLs) is required for parallel_extract');
  }

  const concurrency = Math.min(5, Math.max(1, Number(args.concurrency || 3)));
  const closeAfter = args.closeAfter !== false;
  const timeoutMs = Math.min(30000, Math.max(3000, Number(args.timeoutMs || 15000)));
  const mode = args.mode || 'markdown';
  const maxChars = Number(args.maxCharsPerPage || args.max_chars || 15000);

  const startedAt = Date.now();
  const ctx = await tabGroupManager.getOrCreateSessionTabContext(sessionId, {
    createIfEmpty: true,
    displayName: args.displayName || 'Research',
    lifecycle: args.lifecycle || null,
  });

  const pages = new Array<PageResult>(urls.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < urls.length) {
      call.throwIfStopped();
      const idx = nextIdx++;
      const targetUrl = String(urls[idx]).trim();
      const normalizedUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(targetUrl)
        ? targetUrl
        : `https://${targetUrl}`;

      let createdTabId: number | null = null;
      try {
        // Security check per URL
        const perm = await securityManager.checkToolPermission(
          sessionId,
          ctx.tabs[0]?.tabId,
          'parallel_extract',
          normalizedUrl,
          args,
          { call }
        );
        if (!perm.allowed) {
          pages[idx] = { url: normalizedUrl, status: 'blocked', error: perm.error };
          continue;
        }

        if (isNonScriptableUrl(normalizedUrl)) {
          const fetched = await fetchNonScriptableStructured(normalizedUrl, {
            mode,
            maxChars,
            linkPattern: args.linkPattern,
          });
          pages[idx] = {
            finalUrl: fetched.url || normalizedUrl,
            status: 'ok',
            ...fetched,
          };
          continue;
        }

        const created = await chrome.tabs.create({
          windowId: ctx.windowId,
          url: normalizedUrl,
          active: false,
        });
        createdTabId = created.id as number;
        await tabGroupManager.markAgentOpenedTab(createdTabId);
        await chrome.tabs.group({ tabIds: [createdTabId], groupId: ctx.groupId });

        const loadedTab = await call.race(waitForTabReady(createdTabId, timeoutMs));
        const extracted = await extractPageStructured(createdTabId, {
          mode,
          maxChars,
          linkPattern: args.linkPattern,
          cssSelectors: args.cssSelectors,
        });

        pages[idx] = {
          url: normalizedUrl,
          finalUrl: loadedTab?.url || extracted.url || normalizedUrl,
          title: loadedTab?.title || extracted.title || '',
          status: 'ok',
          tabId: closeAfter ? undefined : createdTabId,
          ...extracted,
        };
      } catch (err) {
        pages[idx] = {
          url: normalizedUrl,
          status: 'error',
          error: (err as Error)?.message || String(err),
        };
      } finally {
        if (closeAfter && createdTabId) {
          await chrome.tabs.remove(createdTabId).catch(() => {});
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, () => worker()));

  const succeeded = pages.filter((p) => p?.status === 'ok').length;
  return {
    totalRequested: urls.length,
    succeeded,
    failed: urls.length - succeeded,
    durationMs: Date.now() - startedAt,
    pages,
  };
}

export async function handleWebSearch(
  tabGroupManager: TabGroupManager,
  securityManager: SecurityManager,
  call: RunningCall,
  args: ToolArgs<'web_search'>
) {
  const { sessionId } = call;
  const query = String(args.query || '').trim();
  if (!query) throw new Error('query is required for web_search');

  const engine = String(args.engine || 'duckduckgo').toLowerCase();
  let searchUrl = '';
  if (engine === 'custom' && args.customUrlTemplate) {
    searchUrl = String(args.customUrlTemplate).replace('{query}', encodeURIComponent(query));
  } else if (SEARCH_ENGINES[engine]) {
    searchUrl = SEARCH_ENGINES[engine](query);
  } else {
    throw new Error(
      `Unsupported search engine '${engine}'. Supported: ${Object.keys(SEARCH_ENGINES).join(', ')}, custom`
    );
  }

  const closeAfter = args.closeAfter !== false;
  const maxResults = Math.min(20, Math.max(1, Number(args.maxResults || 10)));
  const openTopN = Math.min(5, Math.max(0, Number(args.openTopN || 0)));

  let targetTabId = typeof args.tabId === 'number' ? args.tabId : null;
  let createdTempTab = false;

  const ctx = await tabGroupManager.getOrCreateSessionTabContext(sessionId, {
    createIfEmpty: true,
    displayName: args.displayName || `Search: ${query.slice(0, 18)}`,
    lifecycle: args.lifecycle || (closeAfter && !targetTabId ? 'ephemeral' : null),
  });

  if (targetTabId) {
    await tabGroupManager.assertTabConfinement(sessionId, targetTabId);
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

  let serp;
  try {
    await call.race(waitForTabReady(targetTabId, 12000));
    serp = await extractSerpResults(targetTabId, engine, maxResults);
  } finally {
    if (closeAfter && createdTempTab && targetTabId) {
      await chrome.tabs.remove(targetTabId).catch(() => {});
    }
  }

  let extractedPages: PageResult[] | undefined;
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
  for (const t of tabsToScan) {
    call.throwIfStopped();
    const tabId = t.id || t.tabId;
    const url = t.url || '';
    if (!tabId || url.startsWith('chrome://') || url.startsWith('chrome-extension://')) continue;

    let snippetData: { title: string; headings: string; excerpt: string; bodyPreview?: string } = { title: t.title || '', headings: '', excerpt: '' };
    try {
      await ensureAccessibilityScript(tabId);
      snippetData = (await runInPage(tabId, previewForSearch, tokens)) || snippetData;
    } catch {}

    const hay = `${snippetData.title} ${url} ${snippetData.headings} ${snippetData.bodyPreview || ''}`.toLowerCase();
    let score = 0;
    if (hay.includes(query)) score += 50;
    for (const tok of tokens) {
      if (snippetData.title.toLowerCase().includes(tok)) score += 20;
      if (url.toLowerCase().includes(tok)) score += 15;
      if (hay.includes(tok)) score += 10;
    }

    if (score > 0) {
      matches.push({
        tabId,
        title: snippetData.title || t.title || '',
        url,
        groupId: t.groupId,
        score,
        excerpt: snippetData.excerpt,
      });
    }
  }

  matches.sort((a, b) => b.score - a.score);
  return {
    query: args.query,
    scannedTabs: tabsToScan.length,
    matchCount: matches.length,
    matches: matches.slice(0, Number(args.limit || 15)),
  };
}
