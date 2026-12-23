// Every export here runs inside the page through executeScript: it may use only its own arguments and page globals.

export function hasAccessibilityTree() {
  return typeof window.__generateAccessibilityTree === 'function';
}

export function generateTree(
  filter: string,
  depth: number,
  maxChars: number,
  rootRef: string | null,
  options: NsmTreeOptions
) {
  return window.__generateAccessibilityTree(filter, depth, maxChars, rootRef, options);
}

/** What the server answered to the page that is shown; nothing for pages that did not come from one. */
export function httpStatus() {
  const [entry] = (performance.getEntriesByType?.('navigation') ?? []) as PerformanceNavigationTiming[];
  return entry?.responseStatus || undefined;
}

/** Addresses of the visible frames, which no reading function looks into. */
export function listFrames() {
  return window.__nsmFrames?.() ?? [];
}

export function readVisibleText(limit: number) {
  // Several articles are a list of them: the first one is not the page.
  const articles = document.querySelectorAll<HTMLElement>('article');
  const body = document.body || document.documentElement;
  const root =
    (articles.length === 1 && articles[0]) ||
    document.querySelector<HTMLElement>('main') ||
    document.querySelector<HTMLElement>('[role="main"]') ||
    body;
  const raw = root.innerText || root.textContent || '';
  const text = (window.__nsmRedactText?.(root, raw) ?? raw).replace(/\n{3,}/g, '\n\n').trim();
  return {
    title: document.title,
    url: location.href,
    text: text.length > limit ? text.slice(0, limit) + '\n...[truncated]' : text,
    length: text.length,
    /** The element that was read, and how many characters of the page are outside it. */
    from: root.tagName.toLowerCase(),
    outsideChars: root === body ? 0 : Math.max(0, (body.innerText || '').length - raw.length),
    frames: window.__nsmFrames?.() ?? [],
  };
}

export function meetsCondition(sel: string | null, st: string, txt: string | null): boolean | { error: string } {
  if (sel) {
    try {
      document.querySelector(sel);
    } catch {
      return { error: `'${sel}' is not a valid CSS selector.` };
    }
  }
  if (txt) {
    const raw = document.body?.innerText || '';
    if (!raw.includes(txt)) return false;
    // Masked text counts as not there, or an agent could guess it.
    if (!(window.__nsmRedactText?.(document.body, raw) ?? raw).includes(txt)) return false;
  }
  if (sel) {
    const el = document.querySelector<HTMLElement>(sel);
    if (st === 'attached') return Boolean(el);
    if (st === 'hidden') {
      if (!el) return true;
      const cs = window.getComputedStyle(el);
      return cs.display === 'none' || cs.visibility === 'hidden' || el.offsetHeight === 0;
    }
    // visible
    if (!el) return false;
    const cs = window.getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && (el.offsetWidth > 0 || el.offsetHeight > 0);
  }
  return true;
}

/** An element the user picked; `mark` stays on it, see `withMark`. */
export function describeNode(sel: string, mark: string) {
  const node = document.querySelector(sel);
  if (!node) return null;
  window.__nsmMark?.(node, mark);
  return { ref: window.__nsmGetOrAssignRef?.(node) ?? null, secret: window.__nsmSecretFor?.(node) ?? { isField: true, texts: [] } };
}

export function unmark(mark: string) {
  for (const el of window.__nsmMarks?.get(mark) ?? []) el.removeAttribute(mark);
  window.__nsmMarks?.delete(mark);
}
