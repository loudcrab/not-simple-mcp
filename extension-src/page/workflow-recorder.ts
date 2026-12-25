/** Runs in the isolated world: page scripts cannot see or feed it. `leftOutText` tells the person about a secret, with {name} in it. */
export function startWorkflowRecorder(badgeText: string, leftOutText: string) {
  if (window.__nsmWorkflowRecorderActive) return;
  window.__nsmWorkflowRecorderActive = true;

  const badge = document.createElement('div');
  badge.id = 'nsm-recording';
  badge.setAttribute('role', 'status');
  badge.textContent = `● ${badgeText}`;
  badge.style.cssText =
    'all:initial;position:fixed;top:12px;left:12px;z-index:2147483647;padding:6px 12px;border-radius:999px;background:#b91c1c;color:#fff;font:600 13px system-ui,sans-serif;pointer-events:none';
  document.documentElement.append(badge);

  /** The field with typed text that no change event has reported yet. */
  let typedIn: EventTarget | null = null;
  /** The same field once Enter has sent its text. */
  let sentByEnter: EventTarget | null = null;
  let enterDown = false;

  /** Without the script that knows what is secret nothing typed is kept. */
  const isSensitive = (el: Element) => window.__nsmIsSensitive?.(el) ?? true;

  /** The page may repeat in its address what a person typed for an agent. */
  const address = () => window.__nsmHideProtected?.(location.href) ?? '';

  /** A label or another field that shows the text of a password field again. */
  function repeatsSecret(text: string) {
    if ((window.__nsmHideProtected?.(text) ?? '') !== text) return true;
    const fields = [...document.querySelectorAll<HTMLInputElement>('input:not([type="hidden"]), textarea')];
    return fields.some((field) => field.value.length > 3 && isSensitive(field) && text.includes(field.value));
  }

  function buildSelector(el: Element) {
    if (!el || !el.tagName) return '';
    // Not el.id: in a form that may be a field named "id".
    const ownId = el.getAttribute('id');
    if (ownId && !/^\d/.test(ownId) && !repeatsSecret(ownId)) {
      return `#${CSS.escape(ownId)}`;
    }
    for (const attr of ['data-testid', 'data-test-id', 'data-qa', 'data-cy', 'name', 'aria-label']) {
      const v = el.getAttribute(attr);
      if (v && v.length < 80 && !repeatsSecret(v)) {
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
      if (id && !/^\d/.test(id) && !repeatsSecret(id)) {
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
    const own = el.innerText || (el as HTMLInputElement).value;
    const text = (
      el.getAttribute?.('aria-label') ||
      el.getAttribute?.('placeholder') ||
      (window.__nsmRedactText?.(el, own) === own && own) ||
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
    if (!target || target === window.__nsmPanels) return;
    // Enter in a form or on a button "clicks" it, and Enter itself is already recorded.
    if (enterDown && e.detail === 0) return;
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
          url: address(),
          ts: Date.now(),
        },
      })
      .catch(() => {});
  };

  const onInput = (e: Event) => {
    if (!e.isTrusted) return;
    typedIn = e.target;
    sentByEnter = null;
  };

  const onChange = (e: Event) => {
    if (!window.__nsmWorkflowRecorderActive || !e.isTrusted) return;
    typedIn = null;
    if (sentByEnter !== e.target) sendValue(e.target as HTMLInputElement | null);
    sentByEnter = null;
  };

  function sendValue(target: HTMLInputElement | null) {
    if (!target || !target.tagName) return;
    const leftOut = isSensitive(target) || repeatsSecret(String(target.value ?? ''));
    const label = getElementLabel(target);
    if (leftOut) badge.textContent = `● ${badgeText}. ${leftOutText.split('{name}').join(label)}`;
    const value = target.type === 'checkbox' || target.type === 'radio' ? Boolean(target.checked) : String(target.value ?? '');
    chrome.runtime
      .sendMessage({
        type: 'WORKFLOW_RECORDER_STEP',
        step: {
          type: 'input',
          selector: buildSelector(target),
          label,
          ...(leftOut ? { leftOut } : { value }),
          url: address(),
          ts: Date.now(),
        },
      })
      .catch(() => {});
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (!window.__nsmWorkflowRecorderActive || !e.isTrusted) return;
    if (e.key === 'Enter') {
      enterDown = true;
      setTimeout(() => (enterDown = false));
      // The change event comes after Enter has sent the form: too late for a replay.
      if (typedIn && typedIn === e.target) {
        sendValue(e.target as HTMLInputElement);
        sentByEnter = typedIn;
        typedIn = null;
      }
    }
    if (e.key === 'Enter' || e.key === 'Escape') {
      chrome.runtime
        .sendMessage({
          type: 'WORKFLOW_RECORDER_STEP',
          step: {
            type: 'key',
            key: e.key,
            url: address(),
            ts: Date.now(),
          },
        })
        .catch(() => {});
    }
  };

  document.addEventListener('click', onClick, true);
  document.addEventListener('input', onInput, true);
  document.addEventListener('change', onChange, true);
  document.addEventListener('keydown', onKeyDown, true);

  window.__nsmTeardownWorkflowRecorder = () => {
    window.__nsmWorkflowRecorderActive = false;
    badge.remove();
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('input', onInput, true);
    document.removeEventListener('change', onChange, true);
    document.removeEventListener('keydown', onKeyDown, true);
  };
}

export function stopWorkflowRecorder() {
  window.__nsmTeardownWorkflowRecorder?.();
}

export function refOfSelector(sel: string) {
  const el = document.querySelector(sel);
  return el && window.__nsmGetOrAssignRef?.(el);
}
