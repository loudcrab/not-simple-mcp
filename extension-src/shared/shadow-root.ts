/** The browser lets no other element have a shadow root, and asking about each one costs time on a large page. */
const HOST_RE = /-|^(?:article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/i;

/**
 * What an agent reads and presses. A closed root counts only in a component the page has defined: `customElements` is null
 * for a content script, so the panel of another extension stays out.
 * shortcut: an extension that defines its panel as a part of the page is not told apart, Chrome does not say who defined an element.
 */
export const pageShadowRootOf = (el: Element) =>
  el.shadowRoot || (String(el.localName).includes('-') && el.matches(':defined')) ? shadowRootOf(el) : null;

/** The shadow root of an element, a closed one too, whoever made it. The panels of the extension are not a part of the page. */
export function shadowRootOf(el: Element): ShadowRoot | null {
  if (!HOST_RE.test(el.tagName)) return null;
  if (el.getAttribute('id')?.startsWith('nsm-')) return null;
  try {
    return chrome.dom.openOrClosedShadowRoot(el as HTMLElement);
  } catch {
    // Not an HTML element.
    return el.shadowRoot || null;
  }
}
