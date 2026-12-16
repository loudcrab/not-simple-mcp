// Not Simple MCP — Turbo Web Search, Parallel Extraction, DOM-to-Markdown & Semantic Tab Search Engine

const SEARCH_ENGINES = {
  google: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}&hl=en&num=12`,
  duckduckgo: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
  bing: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  yandex: (q) => `https://yandex.ru/search/?text=${encodeURIComponent(q)}`,
  github: (q) => `https://github.com/search?q=${encodeURIComponent(q)}&type=repositories`,
  npm: (q) => `https://www.npmjs.com/search?q=${encodeURIComponent(q)}`,
  stackoverflow: (q) => `https://stackoverflow.com/search?q=${encodeURIComponent(q)}`,
  youtube: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
  reddit: (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
  wikipedia: (q) => `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`,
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

export function parseHtmlToStructured(html = '', originUrl = '', args = {}) {
  const mode = args.mode || 'all';
  const maxChars = Number(args.max_chars || args.maxChars || 25000);
  const linkPattern = args.linkPattern ? String(args.linkPattern).toLowerCase() : '';

  const toAbs = (href) => {
    try {
      return new URL(href, originUrl).href;
    } catch {
      return href || '';
    }
  };

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  const getMetaContent = (attrName, attrVal) => {
    const re1 = new RegExp(`<meta[^>]+${attrName}=["']${attrVal}["'][^>]+content=["']([^"']*)["']`, 'i');
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+${attrName}=["']${attrVal}["']`, 'i');
    const m = html.match(re1) || html.match(re2);
    return m ? decodeHtmlEntities(m[1]).trim() : '';
  };

  const metadata = {};
  if (mode === 'metadata' || mode === 'all') {
    metadata.title = title;
    metadata.url = originUrl;
    metadata.description =
      getMetaContent('name', 'description') || getMetaContent('property', 'og:description');
    metadata.ogImage = getMetaContent('property', 'og:image');
    const headings = [];
    for (const hm of html.matchAll(/<(h[1-3])\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      const txt = decodeHtmlEntities(hm[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      if (txt) headings.push({ level: hm[1].toLowerCase(), text: txt.slice(0, 140) });
      if (headings.length >= 40) break;
    }
    metadata.headings = headings;
    const jsonLd = [];
    for (const jm of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        jsonLd.push(JSON.parse(jm[1].trim()));
      } catch {}
      if (jsonLd.length >= 5) break;
    }
    if (jsonLd.length > 0) metadata.jsonLd = jsonLd;
  }

  let links = [];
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

  const out = { url: originUrl, title, viaFetchFallback: true };
  if (mode === 'markdown' || mode === 'text' || mode === 'all') out.markdown = markdown;
  if (mode === 'metadata' || mode === 'all') out.metadata = metadata;
  if (mode === 'links' || mode === 'all') out.links = links;
  if (mode === 'tables' || mode === 'all') out.tables = [];
  return out;
}

export async function fetchNonScriptableStructured(url, args = {}) {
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

async function waitForTabReady(tabId, timeoutMs = 15000) {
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
export async function extractPageStructured(tabId, args = {}) {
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

  let execRes;
  try {
    execRes = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [{ mode, maxChars, linkPattern, cssSelectors }],
      func: ({ mode: m, maxChars: limit, linkPattern: lPat, cssSelectors: selectors }) => {
      const originUrl = location.href;

      function toAbs(href) {
        try {
          return new URL(href, originUrl).href;
        } catch {
          return href || '';
        }
      }

      function isHidden(el) {
        if (!el || el.nodeType !== 1) return false;
        const tag = el.tagName.toLowerCase();
        if (['script', 'style', 'noscript', 'svg', 'iframe', 'template'].includes(tag)) return true;
        if (el.id && el.id.startsWith('nsm-')) {
          return true;
        }
        try {
          const st = window.getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden') return true;
        } catch {}
        return false;
      }

      // 1. Metadata & JSON-LD
      const metadata = {};
      if (m === 'metadata' || m === 'all') {
        const getMeta = (sel) => document.querySelector(sel)?.getAttribute('content')?.trim() || '';
        metadata.title = document.title;
        metadata.url = location.href;
        metadata.canonical = document.querySelector('link[rel="canonical"]')?.href || '';
        metadata.description =
          getMeta('meta[name="description"]') || getMeta('meta[property="og:description"]');
        metadata.ogImage = getMeta('meta[property="og:image"]');
        metadata.author = getMeta('meta[name="author"]') || getMeta('meta[property="article:author"]');
        metadata.publishedTime =
          getMeta('meta[property="article:published_time"]') ||
          document.querySelector('time[datetime]')?.getAttribute('datetime') ||
          '';
        metadata.selection = String(window.getSelection?.() || '').trim();
        metadata.headings = Array.from(document.querySelectorAll('h1, h2, h3'))
          .slice(0, 40)
          .map((h) => ({ level: h.tagName.toLowerCase(), text: (h.innerText || '').trim().slice(0, 140) }))
          .filter((h) => h.text);

        const jsonLd = [];
        document.querySelectorAll('script[type="application/ld+json"]').forEach((sc) => {
          try {
            jsonLd.push(JSON.parse(sc.textContent || ''));
          } catch {}
        });
        if (jsonLd.length > 0) metadata.jsonLd = jsonLd.slice(0, 5);
      }

      // 2. CSS Selector Schema Extraction (if requested)
      let extractedFields = null;
      if (selectors) {
        extractedFields = {};
        for (const [key, sel] of Object.entries(selectors)) {
          const nodes = Array.from(document.querySelectorAll(String(sel)));
          extractedFields[key] =
            nodes.length <= 1
              ? (nodes[0]?.innerText || nodes[0]?.textContent || '').trim()
              : nodes.slice(0, 50).map((n) => (n.innerText || n.textContent || '').trim());
        }
      }

      // 3. Links
      let links = [];
      if (m === 'links' || m === 'all') {
        const seen = new Set();
        document.querySelectorAll('a[href]').forEach((a) => {
          const href = toAbs(a.getAttribute('href'));
          if (!href || href.startsWith('javascript:') || href.startsWith('mailto:') || seen.has(href)) return;
          if (lPat && !href.toLowerCase().includes(lPat) && !(a.innerText || '').toLowerCase().includes(lPat)) {
            return;
          }
          seen.add(href);
          links.push({
            text: (a.innerText || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 140),
            url: href,
          });
        });
        links = links.slice(0, 120);
      }

      // 4. Tables
      const tables = [];
      if (m === 'tables' || m === 'all' || m === 'markdown') {
        document.querySelectorAll('table').forEach((tbl) => {
          if (isHidden(tbl)) return;
          const rows = [];
          tbl.querySelectorAll('tr').forEach((tr) => {
            const cells = Array.from(tr.querySelectorAll('th, td')).map((c) =>
              (c.innerText || c.textContent || '').replace(/\s+/g, ' ').trim()
            );
            if (cells.some(Boolean)) rows.push(cells);
          });
          if (rows.length > 0) tables.push(rows.slice(0, 80));
        });
      }

      // 5. Markdown Converter
      let markdown = '';
      if (m === 'markdown' || m === 'all' || m === 'text') {
        const root =
          document.querySelector('article') ||
          document.querySelector('main') ||
          document.querySelector('[role="main"]') ||
          document.body ||
          document.documentElement;

        if (m === 'text') {
          markdown = (root.innerText || root.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
        } else {
          const SKIP_ROLES = new Set(['navigation', 'banner', 'contentinfo', 'complementary']);
          const SKIP_TAGS = new Set(['nav', 'footer', 'aside', 'script', 'style', 'noscript', 'svg', 'button']);

          function tableToMd(tbl) {
            const rows = [];
            tbl.querySelectorAll('tr').forEach((tr) => {
              const cells = Array.from(tr.querySelectorAll('th, td')).map((c) =>
                (c.innerText || '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
              );
              if (cells.length) rows.push(cells);
            });
            if (!rows.length) return '';
            const colCount = Math.max(...rows.map((r) => r.length));
            const lines = [];
            const header = rows[0].concat(Array(colCount - rows[0].length).fill(''));
            lines.push('| ' + header.join(' | ') + ' |');
            lines.push('| ' + Array(colCount).fill('---').join(' | ') + ' |');
            for (let i = 1; i < rows.length && i < 60; i++) {
              const row = rows[i].concat(Array(colCount - rows[i].length).fill(''));
              lines.push('| ' + row.join(' | ') + ' |');
            }
            return '\n\n' + lines.join('\n') + '\n\n';
          }

          function nodeToMd(node, listDepth = 0) {
            if (!node) return '';
            if (node.nodeType === Node.TEXT_NODE) {
              return (node.textContent || '').replace(/\s+/g, ' ');
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return '';

            const tag = node.tagName.toLowerCase();
            if (SKIP_TAGS.has(tag) || isHidden(node)) return '';
            const role = (node.getAttribute('role') || '').toLowerCase();
            if (SKIP_ROLES.has(role) && node !== root) return '';

            if (tag === 'table') return tableToMd(node);
            if (tag === 'br') return '\n';
            if (tag === 'hr') return '\n---\n';

            if (tag === 'pre') {
              const codeEl = node.querySelector('code') || node;
              const cls = codeEl.className || '';
              const langMatch = String(cls).match(/language-([a-zA-Z0-9_-]+)/);
              const lang = langMatch ? langMatch[1] : '';
              return `\n\n\`\`\`${lang}\n${(codeEl.textContent || '').trim()}\n\`\`\`\n\n`;
            }

            if (tag === 'code') {
              return '`' + (node.textContent || '').trim() + '`';
            }

            const inner = () =>
              Array.from(node.childNodes)
                .map((c) => nodeToMd(c, tag === 'ul' || tag === 'ol' ? listDepth + 1 : listDepth))
                .join('');

            if (/^h[1-6]$/.test(tag)) {
              const lvl = '#'.repeat(Number(tag[1]));
              const txt = inner().trim();
              return txt ? `\n\n${lvl} ${txt}\n\n` : '';
            }
            if (tag === 'a') {
              const txt = inner().trim();
              const href = node.getAttribute('href');
              if (!txt) return '';
              if (!href || href.startsWith('#') || href.startsWith('javascript:')) return txt;
              return `[${txt}](${toAbs(href)})`;
            }
            if (tag === 'strong' || tag === 'b') {
              const txt = inner().trim();
              return txt ? ` **${txt}** ` : '';
            }
            if (tag === 'em' || tag === 'i') {
              const txt = inner().trim();
              return txt ? ` *${txt}* ` : '';
            }
            if (tag === 'blockquote') {
              const txt = inner().trim();
              return txt
                ? '\n\n' + txt.split('\n').map((l) => `> ${l.trim()}`).join('\n') + '\n\n'
                : '';
            }
            if (tag === 'li') {
              const txt = inner().trim();
              const indent = '  '.repeat(Math.max(0, listDepth - 1));
              return txt ? `\n${indent}- ${txt}` : '';
            }
            if (tag === 'ul' || tag === 'ol') {
              return `\n${inner()}\n`;
            }
            if (['p', 'section', 'article', 'div'].includes(tag)) {
              const txt = inner();
              if (tag === 'p') return txt.trim() ? `\n\n${txt.trim()}\n\n` : '';
              return txt;
            }
            return inner();
          }

          markdown = nodeToMd(root)
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        }

        if (markdown.length > limit) {
          markdown = markdown.slice(0, limit) + '\n\n...[truncated]';
        }
      }

      const out = { url: location.href, title: document.title };
      if (m === 'markdown' || m === 'text' || m === 'all') out.markdown = markdown;
      if (m === 'metadata' || m === 'all') out.metadata = metadata;
      if (m === 'links' || m === 'all') out.links = links;
      if (m === 'tables' || m === 'all') out.tables = tables;
        if (extractedFields) out.extractedFields = extractedFields;
        return out;
      },
    });
  } catch (err) {
    const msg = String(err?.message || err || '');
    if (/cannot be scripted|extensions gallery|Cannot access contents/i.test(msg)) {
      const tabInfo = await chrome.tabs.get(tabId).catch(() => null);
      if (tabInfo?.url && /^https?:/i.test(tabInfo.url)) {
        return await fetchNonScriptableStructured(tabInfo.url, { mode, maxChars, linkPattern });
      }
    }
    throw err;
  }

  return execRes?.[0]?.result || { error: 'Failed to extract page content' };
}

/**
 * Extracts structured SERP items from popular search engines or falls back generically.
 */
async function extractSerpResults(tabId, engine, maxResults = 10) {
  const execRes = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    args: [engine, maxResults],
    func: (eng, limit) => {
      const results = [];
      const seenUrls = new Set();

      function pushItem(title, url, snippet) {
        const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim();
        let cleanUrl = String(url || '').trim();
        if (!cleanTitle || !cleanUrl || cleanUrl.startsWith('javascript:')) return;
        // Unwrap DuckDuckGo /uddg= redirect links
        if (cleanUrl.includes('duckduckgo.com/l/?') && cleanUrl.includes('uddg=')) {
          try {
            const u = new URL(cleanUrl);
            const target = u.searchParams.get('uddg');
            if (target) cleanUrl = target;
          } catch {}
        }
        if (seenUrls.has(cleanUrl)) return;
        seenUrls.add(cleanUrl);
        let domain = '';
        try {
          domain = new URL(cleanUrl).hostname;
        } catch {}
        results.push({
          rank: results.length + 1,
          title: cleanTitle.slice(0, 180),
          url: cleanUrl,
          domain,
          snippet: String(snippet || '').replace(/\s+/g, ' ').trim().slice(0, 320),
        });
      }

      if (eng === 'google') {
        document.querySelectorAll('div.g, div[data-sokoban-container], div.MjjYud').forEach((card) => {
          const a = card.querySelector('a[href^="http"]');
          const h3 = card.querySelector('h3');
          if (!a || !h3) return;
          const snip =
            card.querySelector('div[data-sncf], .VwiC3b, span.aCOpRe')?.innerText || '';
          pushItem(h3.innerText, a.href, snip);
        });
      } else if (eng === 'duckduckgo') {
        document.querySelectorAll('.result, article[data-testid="result"]').forEach((card) => {
          const a = card.querySelector('a.result__a, a[data-testid="result-title-a"], h2 a');
          if (!a) return;
          const snip = card.querySelector('.result__snippet, [data-result="snippet"]')?.innerText || '';
          pushItem(a.innerText, a.href, snip);
        });
      } else if (eng === 'bing') {
        document.querySelectorAll('li.b_algo').forEach((card) => {
          const a = card.querySelector('h2 a');
          if (!a) return;
          const snip = card.querySelector('.b_caption p, p')?.innerText || '';
          pushItem(a.innerText, a.href, snip);
        });
      } else if (eng === 'yandex') {
        document.querySelectorAll('li.serp-item, .Organic').forEach((card) => {
          const a = card.querySelector('h2 a, a.OrganicTitle-Link');
          if (!a) return;
          const snip = card.querySelector('.OrganicTextContentSpan, .text-container')?.innerText || '';
          pushItem(a.innerText, a.href, snip);
        });
      } else if (eng === 'github') {
        document.querySelectorAll('[data-testid="results-list"] > div, .repo-list-item').forEach((card) => {
          const a = card.querySelector('a[href^="/"]');
          if (!a) return;
          const snip = card.querySelector('p, span')?.innerText || '';
          pushItem(a.innerText, a.href, snip);
        });
      } else if (eng === 'npm') {
        document.querySelectorAll('section').forEach((card) => {
          const a = card.querySelector('a[href^="/package/"]');
          if (!a) return;
          const snip = card.querySelector('p')?.innerText || '';
          pushItem(a.innerText, a.href, snip);
        });
      }

      // Generic high-signal fallback for any engine / custom search URL
      if (results.length < 3) {
        const host = location.hostname;
        document.querySelectorAll('main a[href], article a[href], h2 a[href], h3 a[href]').forEach((a) => {
          if (!a.href || !a.href.startsWith('http')) return;
          try {
            const u = new URL(a.href);
            if (eng === 'google' || eng === 'bing' || eng === 'duckduckgo') {
              if (u.hostname === host && !u.searchParams.has('uddg')) return;
            }
          } catch {}
          const parentText = (a.closest('div, li, article, section')?.innerText || '').trim();
          pushItem(a.innerText, a.href, parentText);
        });
      }

      return {
        pageTitle: document.title,
        searchUrl: location.href,
        results: results.slice(0, limit),
      };
    },
  });

  return execRes?.[0]?.result || { pageTitle: '', searchUrl: '', results: [] };
}

export async function handleParallelExtract(tabGroupManager, securityManager, sessionId, args = {}) {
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

  const pages = new Array(urls.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < urls.length) {
      const idx = nextIdx++;
      const targetUrl = String(urls[idx]).trim();
      const normalizedUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(targetUrl)
        ? targetUrl
        : `https://${targetUrl}`;

      let createdTabId = null;
      try {
        // Security check per URL
        const perm = await securityManager.checkToolPermission(
          sessionId,
          ctx.tabs[0]?.tabId,
          'parallel_extract',
          normalizedUrl,
          args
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
            url: normalizedUrl,
            finalUrl: fetched.url || normalizedUrl,
            title: fetched.title || '',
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
        createdTabId = created.id;
        await tabGroupManager.markAgentOpenedTab(createdTabId);
        await chrome.tabs.group({ tabIds: [createdTabId], groupId: ctx.groupId });

        const loadedTab = await waitForTabReady(createdTabId, timeoutMs);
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
          error: err?.message || String(err),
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

export async function handleWebSearch(tabGroupManager, securityManager, sessionId, args = {}) {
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
    targetTabId = newTab.id;
    createdTempTab = true;
    await tabGroupManager.markAgentOpenedTab(targetTabId);
    await chrome.tabs.group({ tabIds: [targetTabId], groupId: ctx.groupId });
  }

  let serp;
  try {
    await waitForTabReady(targetTabId, 12000);
    serp = await extractSerpResults(targetTabId, engine, maxResults);
  } finally {
    if (closeAfter && createdTempTab && targetTabId) {
      await chrome.tabs.remove(targetTabId).catch(() => {});
    }
  }

  let extractedPages = undefined;
  if (openTopN > 0 && serp.results.length > 0) {
    const topUrls = serp.results.slice(0, openTopN).map((r) => r.url);
    const par = await handleParallelExtract(tabGroupManager, securityManager, sessionId, {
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

export async function handleSemanticTabSearch(tabGroupManager, sessionId, args = {}) {
  const query = String(args.query || '').trim().toLowerCase();
  if (!query) throw new Error('query is required for semantic_tab_search');

  const tokens = query
    .split(/[\s,._\-/]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  let tabsToScan = [];
  if (args.scope === 'all_tabs') {
    tabsToScan = await chrome.tabs.query({});
  } else {
    const ctx = await tabGroupManager.getOrCreateSessionTabContext(sessionId, { createIfEmpty: false });
    tabsToScan = ctx.tabs || [];
  }

  const matches = [];
  for (const t of tabsToScan) {
    const tabId = t.id || t.tabId;
    const url = t.url || '';
    if (!tabId || url.startsWith('chrome://') || url.startsWith('chrome-extension://')) continue;

    let snippetData = { title: t.title || '', headings: '', excerpt: '' };
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: (toks) => {
          const bodyText = (document.body?.innerText || '').replace(/\s+/g, ' ');
          const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
            .map((h) => h.innerText)
            .join(' | ');
          let excerpt = bodyText.slice(0, 300);
          for (const tok of toks) {
            const pos = bodyText.toLowerCase().indexOf(tok);
            if (pos !== -1) {
              excerpt = bodyText.slice(Math.max(0, pos - 80), pos + 200);
              break;
            }
          }
          return { title: document.title, headings, excerpt, bodyPreview: bodyText.slice(0, 6000) };
        },
        args: [tokens],
      });
      if (res?.[0]?.result) snippetData = res[0].result;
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
