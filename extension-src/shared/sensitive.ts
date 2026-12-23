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
  /(?:^|[\s_\-.])(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|bearer|credit[_-]?card|card[_-]?num(?:ber)?|cc[_-]?num|cvv|cvc|csc|ssn|social[_-]?sec|pin[_-]?code|security[_-]?code)(?:$|[\s_\-.])/i;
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
  }
  return isMaskedByStyle(el);
}

/** `text` was read from `root`; everything in it that comes from a sensitive element is replaced. */
export function redactText(root: Element, text: string): string {
  if (!text) return text;
  if (isSensitiveField(root)) return REDACTED;
  const secrets = new Set<string>();
  for (const el of root.querySelectorAll?.<HTMLElement>('*') ?? []) {
    if (!isSensitiveField(el)) continue;
    // Rendered text and markup text break lines differently, so they are compared line by line.
    for (const line of `${el.innerText || ''}\n${el.textContent || ''}`.split('\n')) {
      if (line.trim()) secrets.add(line.trim());
    }
  }
  return [...secrets]
    .sort((a, b) => b.length - a.length)
    .reduce((out, secret) => out.split(secret).join(REDACTED), text);
}
