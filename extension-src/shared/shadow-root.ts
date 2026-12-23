/** The shadow root of an element, a closed one too. The panels of the extension are not a part of the page. */
export function shadowRootOf(el: Element): ShadowRoot | null {
  if (el.getAttribute('id')?.startsWith('nsm-')) return null;
  try {
    return chrome.dom.openOrClosedShadowRoot(el as HTMLElement);
  } catch {
    // Not an HTML element.
    return el.shadowRoot || null;
  }
}
