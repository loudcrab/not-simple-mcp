/** The browser lets no other element have a shadow root, and asking about each one costs time on a large page. */
const HOST_RE = /-|^(?:article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/;

/** The shadow root of an element, a closed one too. The panels of the extension are not a part of the page. */
export function shadowRootOf(el: Element): ShadowRoot | null {
  if (!HOST_RE.test(el.localName)) return null;
  if (el.getAttribute('id')?.startsWith('nsm-')) return null;
  try {
    return chrome.dom.openOrClosedShadowRoot(el as HTMLElement);
  } catch {
    // Not an HTML element.
    return el.shadowRoot || null;
  }
}
