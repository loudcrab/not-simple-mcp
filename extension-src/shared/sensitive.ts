// Which fields and texts of a page must never reach an agent. Bundled into the content scripts.

export const REDACTED = '[REDACTED]';

const SENSITIVE_AUTOCOMPLETE = new Set([
  'cc-number',
  'cc-csc',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year',
  'new-password',
  'current-password',
  'one-time-code',
]);
const SENSITIVE_NAME_RE =
  /(?:^|[\s_\-.])(?:pass(?:word|wd|phrase)?|secret|token|api[\s_-]?key|access[\s_-]?key|private[\s_-]?key|client[\s_-]?secret|auth[\s_-]?token|bearer|credit[\s_-]?card|card[\s_-]?num(?:ber)?|cc[\s_-]?num|cvv|cvc|csc|ssn|social[\s_-]?sec(?:urity)?|pin[\s_-]?code|security[\s_-]?code)(?:$|[\s_\-.:*,()])/i;
/** Names in data and code: accessToken, csrfmiddlewaretoken, XSRF-TOKEN, PHPSESSID, X-Amz-Signature. */
const SECRET_END_RE =
  /(?:token|secret|password|passwd|pwd|passcode|passphrase|cookie|authorization|jwt|sess(?:ion)?_?id|-signature|api_?key|(?:^|[_-])(?:sid|auth|otp|sig))s?_*\d*$/i;
/** What is said about a secret is not one: token_type, passwordRequired. */
const ABOUT_SECRET_RE =
  /[_-](?:type|count|limit|usage|length|url|uri|endpoint|expir\w*|ttl|age|required|enabled|policy|status|name|label|placeholder)$/i;
const CC_DIGITS_RE = /^(?:\d[ -]*?){13,19}$/;
/** Fonts that draw every character as a dot. */
const MASKING_FONT_RE = /text-security|password|dotsfont/i;

/** The name of a header, a parameter or a field says that its value is a password, a token or a key. */
export function isSecretName(name: string): boolean {
  const words = name.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/[[\]]/g, '_');
  return (SENSITIVE_NAME_RE.test(words) || SECRET_END_RE.test(words)) && !ABOUT_SECRET_RE.test(words);
}

/** The text is drawn as dots: the page treats it as a password whatever the element is. */
export function isMaskedByStyle(el: Element): boolean {
  const style = window.getComputedStyle(el) as CSSStyleDeclaration & { webkitTextSecurity?: string };
  const { webkitTextSecurity: security, fontFamily } = style;
  return Boolean(security && security !== 'none') || MASKING_FONT_RE.test(fontFamily || '');
}

export function isSensitiveField(el: Element): boolean {
  const tag = el.tagName ? el.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea') {
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password' || type === 'hidden') return true;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase().trim();
    if (ac && SENSITIVE_AUTOCOMPLETE.has(ac)) return true;
    const idName = `${el.getAttribute('name') || ''} ${el.getAttribute('id') || ''} ${el.getAttribute('aria-label') || ''}`;
    if (SENSITIVE_NAME_RE.test(idName)) return true;
    const val = ((el as HTMLInputElement).value || '').trim();
    if (val && CC_DIGITS_RE.test(val)) return true;
    // Also the plain copy of a password field that a "show" button of the page brings up.
    if (window.__nsmProtectedFields?.some((field) => field === el || (val && field.value.trim() === val))) return true;
  }
  return isMaskedByStyle(el);
}

/** What the person typed into a protected field, also the way it looks in an address, the longest first. */
function protectedTexts(): string[] {
  // shortcut: a value of up to 3 characters is hidden in fields only, or it would hide half of the page.
  const values = (window.__nsmProtectedFields ?? []).map((field) => field.value.trim()).filter((value) => value.length > 3);
  const inAddress = (value: string) => [encodeURIComponent(value), encodeURI(value), new URLSearchParams([['', value]]).toString().slice(1)];
  return [...new Set(values.flatMap((value) => [value, ...inAddress(value)]))].sort((a, b) => b.length - a.length);
}

export const hideProtected = (text: string): string => protectedTexts().reduce((out, secret) => out.split(secret).join(REDACTED), text);

/** Every line of text that a sensitive element inside `root` or a protected field holds, the longest first. */
export function secretTexts(root: Element): string[] {
  const secrets = new Set(protectedTexts());
  for (const el of root.querySelectorAll?.<HTMLElement>('*') ?? []) {
    if (!isSensitiveField(el)) continue;
    // Rendered text and markup text break lines differently, so they are compared line by line.
    for (const line of `${el.innerText || ''}\n${el.textContent || ''}`.split('\n')) {
      if (line.trim()) secrets.add(line.trim());
    }
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

/** `text` was read from `root`; everything in it that comes from a sensitive element is replaced. */
export function redactText(root: Element, text: string): string {
  if (!text) return text;
  if (isSensitiveField(root)) return REDACTED;
  return secretTexts(root).reduce((out, secret) => out.split(secret).join(REDACTED), text);
}
