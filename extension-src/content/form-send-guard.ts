// Not Simple MCP v2.2 — Anti-Exfiltration URL & Form Send Guard (MAIN world)
// Blocks cross-origin navigations and GET redirects that leak sensitive tokens/passwords entered on the page,
// even when obfuscated with up to 3 layers of %XX percent-encoding, '+' space encoding, or Base64.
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
  const capturedSecrets: string[] = [];

  function rememberSecret(val: string) {
    const clean = String(val || '').trim();
    if (clean.length < 6 || clean.length > 512) return;
    if (!capturedSecrets.includes(clean)) {
      capturedSecrets.push(clean);
      if (capturedSecrets.length > 40) capturedSecrets.shift();
    }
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

  function isSensitiveInput(node: EventTarget | null): node is TextField {
    const el = node as Element | null;
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return false;
    if (window.__nsmProtectedFields?.includes(el as TextField)) return true;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password') return true;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.includes('password') || ac.startsWith('cc-') || ac === 'one-time-code') return true;
    const meta = `${el.getAttribute('name') || ''} ${el.getAttribute('id') || ''} ${el.getAttribute('aria-label') || ''}`;
    return SENSITIVE_FIELD_RE.test(meta);
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    const captureSecret = (e: Event) => {
      const t = e && e.target;
      if (isSensitiveInput(t) && t.value) {
        rememberSecret(t.value);
      }
    };
    document.addEventListener('change', captureSecret, true);
    document.addEventListener('blur', captureSecret, true);
    document.addEventListener(
      'submit',
      (e) => {
        const form = (e && e.target) as HTMLFormElement | null;
        if (!form || !form.querySelectorAll) return;
        form.querySelectorAll('input, textarea').forEach((inp) => {
          if (isSensitiveInput(inp) && inp.value) rememberSecret(inp.value);
        });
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
            if (inAddress || checkUrlExfiltration(u.href, location.href, capturedSecrets)) {
              e.preventDefault();
              e.stopImmediatePropagation();
              state.stops += 1;
              window.dispatchEvent(
                new CustomEvent('nsm-exfiltration-blocked', { detail: { destination: u.origin } })
              );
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
        if (checkUrlExfiltration(ev.destination.url, location.href, capturedSecrets)) {
          ev.preventDefault();
          state.stops += 1;
          window.dispatchEvent(
            new CustomEvent('nsm-exfiltration-blocked', {
              detail: { destination: new URL(ev.destination.url).origin },
            })
          );
        }
      } catch {}
    });
  }
})();
