// Not Simple MCP: stops a page an agent works on from opening an address with a password or a code in it.
// The value is found under up to 3 layers of %XX percent-encoding, '+' space encoding, or Base64.
// Put into a page when an agent first acts there, in the isolated world: other pages have none of it.
import type { ContentMessage } from '../shared/messages.ts';

(function () {
  if ('__nsmSendGuard' in window && window.__nsmSendGuard) return;

  const SENSITIVE_FIELD_RE =
    /(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|cvv|cvc|csc|cc[_-]?num|card[_-]?num|otp|one[_-]?time|pin[_-]?code)/i;

  function decodePercentOnce(str: string, plusAsSpace: boolean) {
    let out = plusAsSpace ? str.replace(/\+/g, ' ') : str;
    try {
      out = decodeURIComponent(out);
    } catch {
      out = out.replace(/%([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    }
    return out;
  }

  function buildCandidateVariants(urlStr: string) {
    const variants = new Set<string>();
    let raw = String(urlStr || '');
    let plus = raw;
    for (let i = 0; i <= 3; i++) {
      variants.add(raw);
      variants.add(plus);
      raw = decodePercentOnce(raw, false);
      plus = decodePercentOnce(plus, true);
    }
    return Array.from(variants);
  }

  function checkUrlExfiltration(destUrl: string, currentUrl: string | null, secretsList: string[]) {
    if (!destUrl || !Array.isArray(secretsList) || secretsList.length === 0) return false;
    let destParsed;
    let currParsed;
    try {
      destParsed = new URL(destUrl, currentUrl || 'https://localhost');
      currParsed = currentUrl ? new URL(currentUrl) : null;
    } catch {
      return false;
    }
    if (currParsed && destParsed.href === currParsed.href) return false;

    const destVariants = buildCandidateVariants(destParsed.href);
    const currVariants = currParsed ? buildCandidateVariants(currParsed.href) : [];

    for (const rawSecret of secretsList) {
      const secret = String(rawSecret || '').trim();
      if (secret.length < 6) continue;

      let b64 = '';
      try {
        b64 = typeof btoa === 'function' ? btoa(secret).replace(/=+$/, '') : '';
      } catch {}

      const needles = b64 && b64.length >= 8 ? [secret, b64] : [secret];
      for (const needle of needles) {
        const inDest = destVariants.some((v) => v.includes(needle));
        if (!inDest) continue;
        const alreadyInCurr = currVariants.some((v) => v.includes(needle));
        if (inDest && !alreadyInCurr) {
          // Block cross-origin leaks or query/hash exfiltration
          if (!currParsed || destParsed.origin !== currParsed.origin || destParsed.search || destParsed.hash) {
            return true;
          }
        }
      }
    }
    return false;
  }

  // Keep captured secrets strictly inside private closure (never readable via window.__nsmSendGuard)
  const capturedSecrets = new Map<string, { isPassword: boolean }>();

  function rememberSecret(field: TextField) {
    const clean = String(field.value || '').trim();
    if (clean.length < 6 || clean.length > 512) return;
    capturedSecrets.set(clean, { isPassword: isPasswordField(field) || capturedSecrets.get(clean)?.isPassword === true });
    const [oldest] = capturedSecrets.keys();
    if (capturedSecrets.size > 40) capturedSecrets.delete(oldest);
  }

  /** A code or a key typed on a site may be in an address of the same site, like a postal code in a search. A password may not. */
  function leaks(destination: string): boolean {
    const isSameSite = new URL(destination, location.href).origin === location.origin;
    const secrets = [...capturedSecrets].filter(([, { isPassword }]) => isPassword || !isSameSite).map(([value]) => value);
    return checkUrlExfiltration(destination, location.href, secrets);
  }

  const MAX_REPORTS = 5;
  function report(destination: string) {
    state.stops += 1;
    // A page can go on trying for ever.
    if (state.stops > MAX_REPORTS) return;
    chrome.runtime.sendMessage({ type: 'EXFILTRATION_BLOCKED_AUDIT', destination, url: location.href } satisfies ContentMessage).catch(() => {});
  }

  const state = {
    stops: 0,
    checkUrlExfiltration,
  };

  Object.defineProperty(window, '__nsmSendGuard', {
    value: state,
    configurable: false,
    enumerable: false,
    writable: false,
  });

  type TextField = HTMLInputElement | HTMLTextAreaElement;

  /** A person typed into it for an agent, see page/protected-field.ts. */
  const isProtected = (el: Element) => Boolean(window.__nsmProtectedFields?.includes(el as TextField));

  function isPasswordField(el: Element) {
    if (isProtected(el)) return true;
    const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
    return (el.getAttribute('type') || '').toLowerCase() === 'password' || autocomplete.includes('password') || autocomplete.startsWith('cc-');
  }

  function isSensitiveInput(node: EventTarget | null): node is TextField {
    const el = node as Element | null;
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return false;
    // The page itself has put it there, nobody typed it.
    if ((el.getAttribute('type') || '').toLowerCase() === 'hidden') return false;
    if (isPasswordField(el) || (el.getAttribute('autocomplete') || '').toLowerCase() === 'one-time-code') return true;
    const meta = `${el.getAttribute('name') || ''} ${el.getAttribute('id') || ''} ${el.getAttribute('aria-label') || ''}`;
    return SENSITIVE_FIELD_RE.test(meta);
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    const captureFrom = (root: ParentNode) =>
      root.querySelectorAll('input, textarea').forEach((field) => {
        if (isSensitiveInput(field)) rememberSecret(field);
      });
    // Filled before the agent came to this page.
    captureFrom(document);
    const captureSecret = (e: Event) => {
      if (isSensitiveInput(e.target)) rememberSecret(e.target);
    };
    document.addEventListener('change', captureSecret, true);
    document.addEventListener('blur', captureSecret, true);
    document.addEventListener(
      'submit',
      (e) => {
        const form = (e && e.target) as HTMLFormElement | null;
        if (!form || !form.querySelectorAll) return;
        captureFrom(form);
      },
      true
    );

    const submitBubbleTarget =
      typeof window !== 'undefined' && typeof window.addEventListener === 'function'
        ? window
        : document;
    submitBubbleTarget.addEventListener(
      'submit',
      (event) => {
        const e = event as SubmitEvent;
        if (!e || e.defaultPrevented) return;
        const form = e.target as HTMLFormElement | null;
        if (!form || !form.querySelectorAll) return;
        const submitter = e.submitter;
        const formAction =
          submitter && typeof submitter.getAttribute === 'function'
            ? submitter.getAttribute('formaction')
            : null;
        const formMethod =
          submitter && typeof submitter.getAttribute === 'function'
            ? submitter.getAttribute('formmethod')
            : null;
        const action = formAction || form.getAttribute('action') || location.href;
        const method = (formMethod || form.getAttribute('method') || 'get').toLowerCase();
        if (method === 'get') {
          try {
            const u = new URL(action, location.href);
            const fd = new FormData(form);
            for (const [k, v] of fd.entries()) {
              if (typeof v === 'string') u.searchParams.append(k, v);
            }
            // Of any length and to any site: an address is stored in the history and shown to every tool.
            const inAddress = window.__nsmProtectedFields?.some((field) => field.form === form && field.name && field.value);
            if (inAddress || leaks(u.href)) {
              e.preventDefault();
              e.stopImmediatePropagation();
              report(u.origin);
            }
          } catch {}
        }
      },
      false
    );
  }

  if (typeof window !== 'undefined' && window.navigation && window.navigation.addEventListener) {
    window.navigation.addEventListener('navigate', (ev) => {
      try {
        if (!ev.cancelable || !ev.destination?.url) return;
        if (leaks(ev.destination.url)) {
          ev.preventDefault();
          report(new URL(ev.destination.url).origin);
        }
      } catch {}
    });
  }
})();
