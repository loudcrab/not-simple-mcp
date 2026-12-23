// Every export here runs inside the page through executeScript: it may use only its own arguments and page globals.

export function hasAccessibilityTree() {
  // The rule for secrets remembers them, for the time after a "show" button of the page.
  document.querySelectorAll('input[type="password" i]').forEach((field) => window.__nsmIsSensitive?.(field));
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
  const body = document.body || document.documentElement;
  const root = window.__nsmMainPart();
  const texts = window.__nsmTexts(root);
  const lengthOf = (parts: [Element, string][]) => parts.reduce((sum, [, part]) => sum + part.length, 0);
  const text = (window.__nsmTextOf(root, texts) || window.__nsmRedactText?.(root, root.textContent || '') || '').replace(/\n{3,}/g, '\n\n').trim();
  return {
    title: document.title,
    url: location.href,
    text: text.length > limit ? text.slice(0, limit) + '\n...[truncated]' : text,
    length: text.length,
    /** The element that was read, and how many characters of the page are outside it. */
    from: root.tagName.toLowerCase(),
    outsideChars: root === body ? 0 : Math.max(0, lengthOf(window.__nsmTexts(body)) - lengthOf(texts)),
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
  // Masked text counts as not there, or an agent could guess it.
  if (txt && !window.__nsmTexts(document.body).some(([el, text]) => text.includes(txt) && window.__nsmRedactText?.(el, text).includes(txt))) return false;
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
