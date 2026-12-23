/** Runs in the isolated world: page scripts cannot see or feed it. */
export function startWorkflowRecorder(skipSens: boolean) {
  if (window.__nsmWorkflowRecorderActive) {
    window.__nsmWorkflowRecorderSkipSensitive = skipSens;
    return;
  }
  window.__nsmWorkflowRecorderActive = true;
  window.__nsmWorkflowRecorderSkipSensitive = skipSens;

  const SENS_RE =
    /(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|cvv|cvc|cc[_-]?num|card[_-]?num|otp|one[_-]?time|pin)/i;

  /** Drawn as dots by a style or a font, see shared/sensitive.ts. */
  function isMasked(el: Element) {
    const style = window.getComputedStyle(el) as CSSStyleDeclaration & { webkitTextSecurity?: string };
    if (style.webkitTextSecurity && style.webkitTextSecurity !== 'none') return true;
    return /text-security|password|dotsfont/i.test(style.fontFamily || '');
  }

  function isSensitive(el: Element) {
    if (!el || !el.tagName) return false;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password' || isMasked(el)) return true;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.includes('password') || ac.startsWith('cc-') || ac === 'one-time-code') return true;
    const attrs = `${el.getAttribute('name') || ''} ${el.getAttribute('id') || ''} ${el.getAttribute('aria-label') || ''}`;
    return SENS_RE.test(attrs);
  }

  /** A label or another field that shows the text of a password field again. */
  function repeatsSecret(text: string) {
    const fields = [...document.querySelectorAll<HTMLInputElement>('input, textarea')];
    return fields.some((field) => field.value.length > 3 && isSensitive(field) && text.includes(field.value));
  }

  function buildSelector(el: Element) {
    if (!el || !el.tagName) return '';
    // Not el.id: in a form that may be a field named "id".
    const ownId = el.getAttribute('id');
    if (ownId && !/^\d/.test(ownId)) {
      return `#${CSS.escape(ownId)}`;
    }
    for (const attr of ['data-testid', 'data-test-id', 'data-qa', 'data-cy', 'name', 'aria-label']) {
      const v = el.getAttribute(attr);
      if (v && v.length < 80) {
        return `${el.tagName.toLowerCase()}[${attr}="${v.replace(/"/g, '\\"')}"]`;
      }
    }
    const parts: string[] = [];
    let cur: Element | null = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 4 && cur !== document.body) {
      const node: Element = cur;
      let seg = cur.tagName.toLowerCase();
      const id = cur.getAttribute('id');
      if (id && !/^\d/.test(id)) {
        parts.unshift(`#${CSS.escape(id)}`);
        break;
      }
      const parent: Element | null = node.parentElement;
      if (parent) {
        const sameTag = [...parent.querySelectorAll(`:scope > ${CSS.escape(node.localName)}`)];
        if (sameTag.length > 1) {
          seg += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
        }
      }
      parts.unshift(seg);
      cur = parent;
      depth++;
    }
    return parts.join(' > ');
  }

  function getElementLabel(el: HTMLElement) {
    const text = (
      el.getAttribute?.('aria-label') ||
      el.getAttribute?.('placeholder') ||
      (!isSensitive(el) && ![...el.querySelectorAll('*')].some(isMasked) && (el.innerText || (el as HTMLInputElement).value)) ||
      el.getAttribute?.('name') ||
      el.getAttribute?.('id') ||
      el.tagName?.toLowerCase() ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (repeatsSecret(text)) return el.tagName.toLowerCase();
    // The step is replayed by whole words.
    return text.length > 80 ? text.slice(0, 81).replace(/ \S*$/, '') : text;
  }

  const onClick = (e: MouseEvent) => {
    if (!window.__nsmWorkflowRecorderActive || !e.isTrusted) return;
    const from = e.target as HTMLElement | null;
    const target =
      from?.closest?.<HTMLElement>('button, a, input, select, textarea, [role="button"], [onclick]') || from;
    if (!target || target.getAttribute?.('id')?.startsWith('nsm-')) return;
    const rect = target.getBoundingClientRect();
    chrome.runtime
      .sendMessage({
        type: 'WORKFLOW_RECORDER_STEP',
        step: {
          type: 'click',
          selector: buildSelector(target),
          label: getElementLabel(target),
          tag: target.tagName?.toLowerCase() || '',
          coordinate: [Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2)],
          url: location.href,
          ts: Date.now(),
        },
      })
      .catch(() => {});
  };

  const onChange = (e: Event) => {
    if (!window.__nsmWorkflowRecorderActive || !e.isTrusted) return;
    const target = e.target as HTMLInputElement | null;
    if (!target || !target.tagName) return;
    const sens = isSensitive(target) || repeatsSecret(String(target.value ?? ''));
    if (sens && window.__nsmWorkflowRecorderSkipSensitive) return;
    const val =
      target.type === 'checkbox' || target.type === 'radio'
        ? Boolean(target.checked)
        : sens
          ? '[REDACTED]'
          : String(target.value ?? '');
    chrome.runtime
      .sendMessage({
        type: 'WORKFLOW_RECORDER_STEP',
        step: {
          type: 'input',
          selector: buildSelector(target),
          label: getElementLabel(target),
          value: val,
          url: location.href,
          ts: Date.now(),
        },
      })
      .catch(() => {});
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!window.__nsmWorkflowRecorderActive || !e.isTrusted) return;
    if (e.key === 'Enter' || e.key === 'Escape') {
      chrome.runtime
        .sendMessage({
          type: 'WORKFLOW_RECORDER_STEP',
          step: {
            type: 'key',
            key: e.key,
            url: location.href,
            ts: Date.now(),
          },
        })
        .catch(() => {});
    }
  };

  document.addEventListener('click', onClick, true);
  document.addEventListener('change', onChange, true);
  document.addEventListener('keydown', onKeyDown, true);

  window.__nsmTeardownWorkflowRecorder = () => {
    window.__nsmWorkflowRecorderActive = false;
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('change', onChange, true);
    document.removeEventListener('keydown', onKeyDown, true);
  };
}

export function stopWorkflowRecorder() {
  window.__nsmTeardownWorkflowRecorder?.();
}

export function clickBySelector(sel: string) {
  const el = document.querySelector<HTMLElement>(sel);
  if (!el) return false;
  el.scrollIntoView({ block: 'center', behavior: 'instant' });
  el.click();
  return true;
}

export function fillBySelector(sel: string, v: unknown) {
  const el = document.querySelector<HTMLInputElement>(sel);
  if (!el) return false;
  el.focus();
  if (el.type === 'checkbox' || el.type === 'radio') {
    el.checked = Boolean(v);
  } else {
    const proto =
      el.tagName.toLowerCase() === 'textarea'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, String(v));
    else el.value = String(v);
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}
