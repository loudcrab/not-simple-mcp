/** Frames of other extensions keep the debugger from attaching to the tab. */
export function removeForeignExtensionFrames(selfOrigin: string) {
  const dom = typeof chrome !== 'undefined' && chrome.dom ? chrome.dom : null;
  const roots: ParentNode[] = [document];
  while (roots.length > 0) {
    const root = roots.pop();
    if (!root || !root.querySelectorAll) continue;
    for (const el of root.querySelectorAll<HTMLElement & { src?: string }>('*')) {
      if (
        el instanceof HTMLIFrameElement ||
        el.tagName === 'IFRAME' ||
        el.tagName === 'EMBED' ||
        el.tagName === 'OBJECT'
      ) {
        const src = String(el.src || el.getAttribute('src') || el.getAttribute('data') || '');
        if (src.startsWith('chrome-extension://') && !src.startsWith(selfOrigin)) {
          el.remove();
          continue;
        }
      }
      try {
        const sr =
          dom && typeof dom.openOrClosedShadowRoot === 'function' ? dom.openOrClosedShadowRoot(el) : el.shadowRoot;
        if (sr) roots.push(sr);
      } catch {}
    }
  }
}
