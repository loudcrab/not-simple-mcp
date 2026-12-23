// Every export here runs inside the page through executeScript: it may use only its own arguments and page globals.

type TextField = HTMLInputElement | HTMLTextAreaElement;

/** The field a person is going to fill. The ref stays this very element and never means another one. */
export function findTextField(ref: string | null, selector: string | null): { error: string } | { error?: undefined; ref: string; label: string } {
  const found = ref ? window.__nsmElementMap?.[ref]?.deref() : document.querySelector(selector || '');
  const el = found instanceof HTMLLabelElement ? found.control : found;
  const takesText =
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement && ['text', 'password', 'email', 'tel', 'number', 'search', 'url'].includes(el.type));
  if (!takesText || !el.isConnected || el.disabled || el.readOnly) return { error: `${ref || selector} is not a text field that can be filled` };
  const id = window.__nsmGetOrAssignRef?.(el) || '';
  const resolved = window.__nsmResolveRef(id, true);
  return { ref: id, label: 'label' in resolved ? resolved.label : '' };
}

/** Writes what the person typed into the element they were shown, and into nothing else. From here on tools treat it as a password. */
export function fillProtectedField(ref: string, origin: string, value: string): boolean {
  const el = window.__nsmElementMap?.[ref]?.deref() as TextField | undefined;
  if (location.origin !== origin || !el?.isConnected || el.disabled || el.readOnly) return false;
  (window.__nsmProtectedFields ??= []).push(el);
  // Dots in every picture, also when the page has a button that shows the password.
  el.style.setProperty('-webkit-text-security', 'disc', 'important');
  // Chrome puts the text of other fields back after a reload, when nothing guards it any more.
  if (el.type !== 'password') el.setAttribute('autocomplete', 'off');
  for (const type of ['copy', 'cut', 'dragstart']) el.addEventListener(type, (event) => event.preventDefault());
  el.focus();
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  // Past the setter a framework puts on the element, or it would not notice the change.
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

/** `result` of another page function without the value, wherever that function found it. */
export function hideInResult(result: unknown): unknown {
  const clean = (value: unknown): unknown => {
    if (typeof value === 'string') return window.__nsmHideProtected ? window.__nsmHideProtected(value) : '';
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)]));
    return value;
  };
  return clean(result);
}
