export interface DomRule {
  type?: string;
  selector?: string;
  value?: unknown;
  attr?: string;
  key?: string;
  storage?: string;
  persist?: boolean;
}

export function applyDomRules(ruleList: DomRule[], sId: string) {
  const page = window as unknown as Record<string, unknown>;
  function applyRule(r: DomRule) {
    let count = 0;
    if (r.type === 'setStorage' && r.key) {
      const targetStore = r.storage === 'session' ? sessionStorage : localStorage;
      targetStore.setItem(String(r.key), String(r.value ?? ''));
      return 1;
    }
    if (!r.selector) return 0;
    const nodes = document.querySelectorAll<HTMLInputElement>(r.selector);
    nodes.forEach((el) => {
      count++;
      if (r.type === 'hide') {
        el.style.setProperty('display', 'none', 'important');
      } else if (r.type === 'remove') {
        el.remove();
      } else if (r.type === 'click') {
        if (!el.dataset[`nsmClicked_${sId}`]) {
          el.dataset[`nsmClicked_${sId}`] = '1';
          el.click();
        }
      } else if (r.type === 'setText') {
        el.textContent = String(r.value ?? '');
      } else if (r.type === 'setAttr' && r.attr) {
        el.setAttribute(String(r.attr), String(r.value ?? ''));
      } else if (r.type === 'addClass' && r.value) {
        el.classList.add(...String(r.value).split(/\s+/).filter(Boolean));
      } else if (r.type === 'fill') {
        const proto =
          el.tagName.toLowerCase() === 'textarea'
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, String(r.value ?? ''));
        else el.value = String(r.value ?? '');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    return count;
  }

  /** One rule that fails does not stop the others. */
  function applyAll() {
    let applied = 0;
    const errors: string[] = [];
    for (const rule of (ruleList || []).filter(Boolean)) {
      try {
        applied += applyRule(rule);
      } catch (err) {
        errors.push(`rule ${rule.type} "${rule.selector || rule.key}": ${(err as Error).message}`);
      }
    }
    return { applied, errors };
  }

  const result = applyAll();
  if (ruleList.some((r) => r && r.persist) && !page[`__nsmRuleObserver_${sId}`]) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const obs = new MutationObserver(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        applyAll();
      }, 200);
    });
    obs.observe(document.documentElement || document.body, { childList: true, subtree: true });
    page[`__nsmRuleObserver_${sId}`] = obs;
  }
  return result;
}
