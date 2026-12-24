// Every export here runs inside the page through executeScript: it may use only its own arguments and page globals.

export type ExtractMode = 'markdown' | 'text' | 'links' | 'tables' | 'metadata' | 'all';

export interface ExtractOptions {
  mode: ExtractMode;
  maxChars: number;
  linkPattern: string;
  cssSelectors: Record<string, unknown> | null;
}

export interface PageMetadata {
  title?: string;
  url?: string;
  canonical?: string;
  description?: string;
  ogImage?: string;
  author?: string;
  publishedTime?: string;
  selection?: string;
  headings?: { level: string; text: string }[];
  jsonLd?: unknown[];
}

export interface StructuredPage {
  url: string;
  title: string;
  markdown?: string;
  metadata?: PageMetadata;
  links?: { text: string; url: string }[];
  tables?: string[][][];
  extractedFields?: Record<string, string | string[]>;
  /** What is longer on the page than in this answer. */
  truncated?: string[];
  /** Set when there is no text to give. */
  notShown?: string;
  /** Set when the server answered with an error. */
  httpStatus?: number;
}

interface SerpItem {
  rank: number;
  title: string;
  url: string;
  domain: string;
  snippet: string;
}

export function extractStructured({ mode: m, maxChars: limit, linkPattern: lPat, cssSelectors: selectors }: ExtractOptions): StructuredPage | { error: string } {
  const originUrl = location.href;
  const truncated: string[] = [];

  function first<T>(name: string, list: T[], max: number) {
    if (list.length > max) truncated.push(`${name}: the first ${max} of ${list.length}`);
    return list.slice(0, max);
  }

  /** The rendered text without what is masked like a password. */
  function textOf(el: HTMLElement | null | undefined, orMarkup = false) {
    if (!el) return '';
    return window.__nsmTextOf(el) || (orMarkup && window.__nsmRedactText?.(el, el.textContent || '')) || '';
  }

  const roots = [document, ...window.__nsmShadowRoots()];
  /** Shadow roots of the page are looked into as well. */
  const findAll = (sel: string) => roots.flatMap((root) => [...root.querySelectorAll<HTMLElement>(sel)]);

  function toAbs(href: string | null) {
    try {
      return new URL(href as string, originUrl).href;
    } catch {
      return href || '';
    }
  }

  function isHidden(el: Element) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName.toLowerCase();
    if (['script', 'style', 'noscript', 'svg', 'iframe', 'template'].includes(tag)) return true;
    try {
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') return true;
    } catch {}
    return false;
  }

  // 1. Metadata & JSON-LD
  const metadata: PageMetadata = {};
  if (m === 'metadata' || m === 'all') {
    const getMeta = (sel: string) => document.querySelector(sel)?.getAttribute('content')?.trim() || '';
    metadata.title = document.title;
    metadata.url = location.href;
    metadata.canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href || '';
    metadata.description =
      getMeta('meta[name="description"]') || getMeta('meta[property="og:description"]');
    metadata.ogImage = getMeta('meta[property="og:image"]');
    metadata.author = getMeta('meta[name="author"]') || getMeta('meta[property="article:author"]');
    metadata.publishedTime =
      getMeta('meta[property="article:published_time"]') ||
      document.querySelector<HTMLElement>('time[datetime]')?.getAttribute('datetime') ||
      '';
    const selection = String(window.getSelection?.() || '').trim();
    metadata.selection = window.__nsmRedactText?.(document.body, selection) ?? selection;
    metadata.headings = first('headings', findAll('h1, h2, h3'), 40)
      .map((h) => ({ level: h.tagName.toLowerCase(), text: textOf(h).trim().slice(0, 140) }))
      .filter((h) => h.text);

    const jsonLd: unknown[] = [];
    document.querySelectorAll<HTMLElement>('script[type="application/ld+json"]').forEach((sc) => {
      try {
        jsonLd.push(JSON.parse(sc.textContent || ''));
      } catch {}
    });
    if (jsonLd.length > 0) metadata.jsonLd = first('jsonLd', jsonLd, 5);
  }

  // 2. CSS Selector Schema Extraction (if requested)
  let extractedFields: Record<string, string | string[]> | null = null;
  if (selectors) {
    extractedFields = {};
    for (const [key, sel] of Object.entries(selectors)) {
      let nodes: HTMLElement[];
      try {
        nodes = [...document.querySelectorAll<HTMLElement>(String(sel))];
        if (!nodes.length) nodes = findAll(String(sel));
      } catch {
        return { error: `cssSelectors.${key}: '${sel}' is not a valid CSS selector.` };
      }
      extractedFields[key] =
        nodes.length <= 1
          ? textOf(nodes[0], true).trim()
          : first(`extractedFields.${key}`, nodes, 50).map((n) => textOf(n, true).trim());
    }
  }

  // 3. Links
  let links: { text: string; url: string }[] = [];
  if (m === 'links' || m === 'all') {
    const seen = new Set();
    findAll('a[href]').forEach((a) => {
      const href = toAbs(a.getAttribute('href'));
      if (!href || href.startsWith('javascript:') || href.startsWith('mailto:') || seen.has(href)) return;
      const shownHref = window.__nsmHideProtected?.(href) ?? href;
      const shownText = textOf(a);
      if (lPat && !shownHref.toLowerCase().includes(lPat) && !shownText.toLowerCase().includes(lPat)) {
        return;
      }
      seen.add(href);
      const rawLabel = shownText || (window.__nsmHideProtected?.(a.getAttribute('aria-label') || '') ?? (a.getAttribute('aria-label') || ''));
      links.push({
        text: rawLabel.replace(/\s+/g, ' ').trim().slice(0, 140),
        url: shownHref,
      });
    });
    links = first('links', links, 120);
  }

  // 4. Tables
  const tables: string[][][] = [];
  if (m === 'tables' || m === 'all') {
    findAll('table').forEach((tbl) => {
      if (isHidden(tbl)) return;
      const rows: string[][] = [];
      tbl.querySelectorAll('tr').forEach((tr) => {
        const cells = Array.from(tr.querySelectorAll<HTMLElement>('th, td')).map((c) =>
          textOf(c, true).replace(/\s+/g, ' ').trim()
        );
        if (cells.some(Boolean)) rows.push(cells);
      });
      if (rows.length > 0) tables.push(first(`rows of table ${tables.length + 1}`, rows, 80));
    });
  }

  // 5. Markdown Converter
  let markdown = '';
  if (m === 'markdown' || m === 'all' || m === 'text') {
    const root = window.__nsmMainPart();

    if (m === 'text') {
      markdown = textOf(root).replace(/\n{3,}/g, '\n\n').trim();
    } else {
      const SKIP_ROLES = new Set(['navigation', 'banner', 'contentinfo', 'complementary']);
      const SKIP_TAGS = new Set(['nav', 'footer', 'aside', 'script', 'style', 'noscript', 'svg']);

      function tableToMd(tbl: Element) {
        const rows: string[][] = [];
        tbl.querySelectorAll('tr').forEach((tr) => {
          const cells = Array.from(tr.querySelectorAll<HTMLElement>('th, td')).map((c) =>
            textOf(c).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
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
        return '\n\n' + lines.join('\n') + (rows.length > 60 ? `\n\n${rows.length - 60} more rows` : '') + '\n\n';
      }

      /** Filled for a whole list at its first item. */
      const itemNumbers = new Map<Element, number>();

      /** `\v` stands on both sides of what the page shows on a line of its own. Blocks lie in each other, and all that end at one place end one line. */
      const breakLines = (text: string) => text.trim().replace(/(?<!\s)\s*\v\s*/g, (gap) => (gap.split('\n').length > 2 ? '\n\n' : '\n'));

      function nodeToMd(node: Node): string {
        if (node.nodeType === Node.TEXT_NODE) {
          return (node.textContent || '').replace(/\s+/g, ' ');
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return '';
        const text = elementToMd(node as Element);
        const { display } = window.getComputedStyle(node as Element);
        if (display === 'table-cell') return `${text} `;
        return /^(?:inline|contents|ruby|none|$)/.test(display) ? text : `\v${text}\v`;
      }

      function elementToMd(el: Element): string {
        const tag = el.tagName.toLowerCase();
        if (SKIP_TAGS.has(tag) || isHidden(el)) return '';
        // What stands on both sides of a button is not one word.
        if (tag === 'button') return ' ';
        if (window.__nsmIsSensitive?.(el)) return ' [REDACTED] ';
        const role = (el.getAttribute('role') || '').toLowerCase();
        if (SKIP_ROLES.has(role) && el !== root) return '';

        if (tag === 'table') return tableToMd(el);
        if (tag === 'br') return '\n';
        if (tag === 'hr') return '\n---\n';

        if (tag === 'pre') {
          const codeEl = el.querySelector('code') || el;
          const cls = codeEl.className || '';
          const langMatch = String(cls).match(/language-([a-zA-Z0-9_-]+)/);
          const lang = langMatch ? langMatch[1] : '';
          return `\n\n\`\`\`${lang}\n${window.__nsmRedactText?.(codeEl, codeEl.textContent || '') ?? (codeEl.textContent || '').trim()}\n\`\`\`\n\n`;
        }

        if (tag === 'code') {
          return '`' + (window.__nsmRedactText?.(el, el.textContent || '') ?? el.textContent ?? '').trim() + '`';
        }

        const inner = () => window.__nsmDrawnNodes(el).map(nodeToMd).join('');

        if (/^h[1-6]$/.test(tag)) {
          const lvl = '#'.repeat(Number(tag[1]));
          const txt = breakLines(inner()).replace(/\s*\n\s*/g, ' ');
          return txt ? `\n\n${lvl} ${txt}\n\n` : '';
        }
        if (tag === 'a') {
          const txt = inner().trim();
          const href = el.getAttribute('href');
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
          const txt = breakLines(inner());
          return txt
            ? '\n\n' + txt.split('\n').map((l: string) => `> ${l.trim()}`).join('\n') + '\n\n'
            : '';
        }
        if (tag === 'li') {
          const txt = breakLines(inner());
          const list = el.parentElement as HTMLOListElement;
          let marker = '- ';
          if (list?.tagName === 'OL') {
            if (!itemNumbers.has(el)) {
              const items = [...list.children].filter((item) => item.tagName === 'LI') as HTMLLIElement[];
              let number = list.reversed && !list.hasAttribute('start') ? items.length : list.start;
              for (const item of items) {
                if (item.hasAttribute('value')) number = item.value;
                itemNumbers.set(item, number);
                number += list.reversed ? -1 : 1;
              }
            }
            marker = `${itemNumbers.get(el)}. `;
          }
          // What follows inside the item, a nested list too, is indented under its text.
          return txt ? `\n${marker}${txt.replace(/\n/g, `\n${' '.repeat(marker.length)}`)}` : '';
        }
        if (tag === 'ul' || tag === 'ol') {
          return `\n${inner()}\n`;
        }
        if (tag === 'p' || tag === 'article') {
          const txt = inner().trim();
          return txt ? `\n\n${txt}\n\n` : '';
        }
        return inner();
      }

      markdown = breakLines(isHidden(root) || window.getComputedStyle(document.documentElement).display === 'none' ? '' : nodeToMd(root))
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }

    markdown = window.__nsmHideProtected?.(markdown) ?? markdown;
    if (markdown.length > limit) {
      markdown = `${markdown.slice(0, limit)}\n\n...[truncated, ${markdown.length} characters in all]`;
    }
  }

  const out: StructuredPage = { url: location.href, title: document.title };
  if (m === 'markdown' || m === 'text' || m === 'all') out.markdown = markdown;
  if (m === 'metadata' || m === 'all') out.metadata = metadata;
  if (m === 'links' || m === 'all') out.links = links;
  if (m === 'tables' || m === 'all') out.tables = tables;
  if (extractedFields) out.extractedFields = extractedFields;
  if (truncated.length) out.truncated = truncated;
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  if (navigation?.responseStatus >= 400) out.httpStatus = navigation.responseStatus;
  return out;
}

export function extractSerp(eng: string, limit: number) {
  const results: SerpItem[] = [];
  const seenUrls = new Set();

  function textOf(el: HTMLElement | null) {
    const raw = el?.innerText || '';
    return (el && window.__nsmRedactText?.(el, raw)) ?? raw;
  }

  function pushItem(title: string, url: string, snippet: string) {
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
    // Bing keeps the address in base64 behind the two characters "a1"
    if (/^https:\/\/www\.bing\.com\/ck\/a\?/.test(cleanUrl)) {
      try {
        const target = new URL(cleanUrl).searchParams.get('u') || '';
        if (target.startsWith('a1')) cleanUrl = atob(target.slice(2).replace(/-/g, '+').replace(/_/g, '/'));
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
    document.querySelectorAll<HTMLElement>('div.g, div[data-sokoban-container], div.MjjYud').forEach((card) => {
      const a = card.querySelector<HTMLAnchorElement>('a[href^="http"]');
      const h3 = card.querySelector<HTMLElement>('h3');
      if (!a || !h3) return;
      const snip =
        textOf(card.querySelector<HTMLElement>('div[data-sncf], .VwiC3b, span.aCOpRe'));
      pushItem(textOf(h3), a.href, snip);
    });
  } else if (eng === 'duckduckgo') {
    document.querySelectorAll<HTMLElement>('.result, article[data-testid="result"]').forEach((card) => {
      const a = card.querySelector<HTMLAnchorElement>('a.result__a, a[data-testid="result-title-a"], h2 a');
      if (!a) return;
      const snip = textOf(card.querySelector<HTMLElement>('.result__snippet, [data-result="snippet"]'));
      pushItem(textOf(a), a.href, snip);
    });
  } else if (eng === 'bing') {
    document.querySelectorAll<HTMLElement>('li.b_algo').forEach((card) => {
      const a = card.querySelector<HTMLAnchorElement>('h2 a');
      if (!a) return;
      const snip = textOf(card.querySelector<HTMLElement>('.b_caption p, p'));
      pushItem(textOf(a), a.href, snip);
    });
  } else if (eng === 'yandex') {
    document.querySelectorAll<HTMLElement>('li.serp-item, .Organic').forEach((card) => {
      const a = card.querySelector<HTMLAnchorElement>('h2 a, a.OrganicTitle-Link');
      if (!a) return;
      const snip = textOf(card.querySelector<HTMLElement>('.OrganicTextContentSpan, .text-container'));
      pushItem(textOf(a), a.href, snip);
    });
  } else if (eng === 'github') {
    document.querySelectorAll<HTMLElement>('[data-testid="results-list"] > div, .repo-list-item').forEach((card) => {
      const a = card.querySelector<HTMLAnchorElement>('a[href^="/"]');
      if (!a) return;
      const snip = textOf(card.querySelector<HTMLElement>('p, span'));
      pushItem(textOf(a), a.href, snip);
    });
  } else if (eng === 'npm') {
    document.querySelectorAll<HTMLElement>('section').forEach((card) => {
      const a = card.querySelector<HTMLAnchorElement>('a[href^="/package/"]');
      if (!a) return;
      const snip = textOf(card.querySelector<HTMLElement>('p'));
      pushItem(textOf(a), a.href, snip);
    });
  } else if (eng === 'wikipedia') {
    document.querySelectorAll<HTMLElement>('.mw-search-result').forEach((card) => {
      const a = card.querySelector<HTMLAnchorElement>('.mw-search-result-heading a');
      if (!a) return;
      const snip = textOf(card.querySelector<HTMLElement>('.searchresult'));
      pushItem(textOf(a), a.href, snip);
    });
  } else {
    // Engines without a branch above, and custom search pages
    document.querySelectorAll<HTMLAnchorElement>('main a[href], article a[href], h2 a[href], h3 a[href]').forEach((a) => {
      if (!a.href || !a.href.startsWith('http')) return;
      const parentText = textOf(a.closest<HTMLElement>('div, li, article, section')).trim();
      pushItem(textOf(a), a.href, parentText);
    });
  }

  return {
    pageTitle: document.title,
    searchUrl: location.href,
    results: results.slice(0, limit),
    nothingFound: Boolean(document.querySelector('.mw-search-nonefound, .no-results__message')),
  };
}

export function previewForSearch(toks: string[]) {
  const rawBody = window.__nsmTextOf(document.body).replace(/\s+/g, ' ');
  const bodyText = window.__nsmHideProtected?.(rawBody) ?? rawBody;
  const headings = Array.from(document.querySelectorAll<HTMLElement>('h1, h2, h3'))
    .map((h) => window.__nsmRedactText?.(h, h.innerText) ?? h.innerText)
    .join(' | ');
  let excerpt = bodyText.slice(0, 300);
  for (const tok of toks) {
    const pos = bodyText.toLowerCase().indexOf(tok);
    if (pos !== -1) {
      excerpt = bodyText.slice(Math.max(0, pos - 80), pos + 200);
      break;
    }
  }
  return { url: location.href, title: document.title, headings, excerpt, bodyPreview: bodyText.slice(0, 6000) };
}
