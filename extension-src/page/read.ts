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

export function readVisibleText(limit: number) {
  const root =
    document.querySelector<HTMLElement>('article') ||
    document.querySelector<HTMLElement>('main') ||
    document.querySelector<HTMLElement>('[role="main"]') ||
    document.body ||
    document.documentElement;
  const raw = root.innerText || root.textContent || '';
  const text = (window.__nsmRedactText?.(root, raw) ?? raw).replace(/\n{3,}/g, '\n\n').trim();
  return {
    title: document.title,
    url: location.href,
    text: text.length > limit ? text.slice(0, limit) + '\n...[truncated]' : text,
    length: text.length,
  };
}

export function meetsCondition(sel: string | null, st: string, txt: string | null) {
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

/** The ref and framework source of an element the user picked. */
export function describeNode(sel: string) {
  const node = document.querySelector(sel);
  if (!node) return null;
  return {
    ref: typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(node) : null,
    framework: typeof window.__nsmInspectFramework === 'function' ? window.__nsmInspectFramework(node) : null,
  };
}
