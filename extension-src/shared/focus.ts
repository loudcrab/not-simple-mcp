import { pageShadowRootOf, shadowRootOf } from './shadow-root.ts';

/** What the keyboard types into: it may be inside a shadow root or a frame. `isHidden`: it is inside `el`, where an agent does not look. */
export function focusedElement(el = document.activeElement): { el: Element | null; isHidden: boolean } {
  if (!el) return { el, isHidden: false };
  const isFrame = /^i?frame$/.test(el.localName);
  const root = isFrame ? (el as HTMLIFrameElement).contentDocument : shadowRootOf(el);
  const inner = root?.activeElement;
  if (isFrame ? !root : inner && !pageShadowRootOf(el)) return { el, isHidden: true };
  return inner ? focusedElement(inner) : { el, isHidden: false };
}
