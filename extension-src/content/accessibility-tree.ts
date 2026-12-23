// Not Simple MCP v2.3 — Accessibility Tree, Stable Element Ref Engine, Framework Fiber Inspector & Hit-Test Guard (MAIN world)
import { hideProtected, isSensitiveField, REDACTED, redactText, secretTexts } from '../shared/sensitive.ts';

(function () {
  if (!window.__nsmElementMap) {
    window.__nsmElementMap = {};
  }
  if (!window.__nsmElementReverseMap) {
    window.__nsmElementReverseMap = new WeakMap();
  }
  if (typeof window.__nsmRefCounter !== 'number') {
    // Every document counts from its own place, so a ref of the previous page does not point at something on this one.
    window.__nsmRefCounter = 100_000 + Math.floor(Math.random() * 900_000);
  }

  // Track closed Shadow DOM roots created by page Web Components (excluding extension hosts)
  if (!window.__nsmClosedShadows) {
    const closedMap = new WeakMap();
    window.__nsmClosedShadows = closedMap;
    const origAttachShadow = Element.prototype.attachShadow;
    if (typeof origAttachShadow === 'function') {
      Element.prototype.attachShadow = function (init) {
        const root = origAttachShadow.call(this, init);
        const id = this && this.id ? String(this.id) : '';
        if (!id.startsWith('nsm-')) {
          try {
            closedMap.set(this, root);
          } catch {}
        }
        return root;
      };
    }
  }

  // A field named "id" or "children" takes the place of that property of its form.
  const idOf = (el: Element) => (typeof el.id === 'string' ? el.id : el.getAttribute('id') || '');
  const childrenOf = (el: Element): HTMLCollection => (el.tagName === 'FORM' ? Reflect.get(Element.prototype, 'children', el) : el.children);

  /** The element and everything it is in. A page can turn the way up into a circle. */
  function* upFrom<T extends Element>(el: T): Generator<T> {
    let cur: Element | null = el;
    for (let n = 0; cur?.nodeType === 1 && n < 512; n++) {
      yield cur as T;
      cur = cur.parentElement;
    }
  }

  function getShadowRootSafe(el: Element | null) {
    if (!el || typeof el !== 'object') return null;
    if (idOf(el).startsWith('nsm-')) return null;
    return el.shadowRoot || (window.__nsmClosedShadows && window.__nsmClosedShadows.get(el)) || null;
  }

  function queryLabelFor(el: Element, id: string): Element | null {
    if (!id) return null;
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&');
    const root = el && typeof el.getRootNode === 'function' ? (el.getRootNode() as ParentNode) : document;
    try {
      if (root && typeof root.querySelector === 'function') {
        const found = root.querySelector(`label[for="${escaped}"]`);
        if (found) return found;
      }
      return document.querySelector(`label[for="${escaped}"]`);
    } catch {
      return null;
    }
  }

  /** The text of the label a person reads next to a control, without the text of the control itself. */
  function labelTextOf(el: Element): string {
    const labels = (el as HTMLInputElement).labels;
    const byId = queryLabelFor(el, idOf(el));
    const found = labels?.length ? [...labels] : byId ? [byId] : [];
    return found.map(ownText).filter(Boolean).join(' ');
  }

  function ownText(label: Element): string {
    const clone = label.cloneNode?.(true) as Element | undefined;
    clone?.querySelectorAll('input, select, textarea, button').forEach((control) => control.remove());
    return redactText(label, (clone ?? label).textContent || '').replace(/\s+/g, ' ').trim();
  }

  /** The text of the elements aria-labelledby names. */
  function labelledByText(el: Element): string {
    const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    if (ids.length === 0) return '';
    const root = el.getRootNode() as Document | ShadowRoot;
    return ids
      .map((id) => root.getElementById?.(id))
      .map((source) => (source ? redactText(source, source.textContent || '').replace(/\s+/g, ' ').trim() : ''))
      .filter(Boolean)
      .join(' ');
  }

  /** What is visible of the layout: a pinch-zoomed page shows a part of it, and agents count from the corner of that part. */
  function visibleArea() {
    const seen = window.visualViewport;
    return seen
      ? { x: seen.offsetLeft, y: seen.offsetTop, width: seen.width, height: seen.height }
      : { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
  }

  /** Frames a person can see. Nothing here reads into them. */
  window.__nsmFrames = () =>
    [...document.querySelectorAll<HTMLIFrameElement>('iframe, frame')]
      .filter((frame) => isVisible(frame) && frame.offsetWidth > 1 && frame.offsetHeight > 1)
      .map((frame) => (/^https?:/.test(frame.src) ? frame.src.replace(/[?#].*$/, '').slice(0, 100) : 'a frame without an address'));

  window.__nsmIsSensitive = isSensitiveField;
  window.__nsmRedactText = redactText;
  window.__nsmHideProtected = hideProtected;

  function getOrAssignRef(el: Element): string {
    const existing = window.__nsmElementReverseMap.get(el);
    if (existing) {
      window.__nsmElementMap[existing] = new WeakRef(el);
      return existing;
    }
    const ref = `ref_${++window.__nsmRefCounter}`;
    window.__nsmElementMap[ref] = new WeakRef(el);
    window.__nsmElementReverseMap.set(el, ref);
    return ref;
  }
  const notHere = (ref: string) =>
    `${ref} is not on this page: a ref belongs to the page it was read from. Call read_page or find again and use the new ref.`;
  window.__nsmGetOrAssignRef = (el) => (el && typeof el === 'object' ? getOrAssignRef(el) : null);

  function getRole(el: Element): string {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    if (/^(?:true|plaintext-only|)$/.test(el.getAttribute('contenteditable') ?? 'no')) return 'textbox';
    const tag = el.tagName.toLowerCase();
    const roleMap: Record<string, string> = {
      a: 'link',
      button: 'button',
      input: (() => {
        const t = (el.getAttribute('type') || 'text').toLowerCase();
        if (t === 'submit' || t === 'button' || t === 'reset') return 'button';
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        if (t === 'range') return 'slider';
        if (t === 'search') return 'searchbox';
        return 'textbox';
      })(),
      select: 'combobox',
      textarea: 'textbox',
      img: 'img',
      h1: 'heading',
      h2: 'heading',
      h3: 'heading',
      h4: 'heading',
      h5: 'heading',
      h6: 'heading',
      ul: 'list',
      ol: 'list',
      li: 'listitem',
      nav: 'navigation',
      main: 'main',
      header: 'banner',
      footer: 'contentinfo',
      aside: 'complementary',
      form: 'form',
      table: 'table',
      tr: 'row',
      td: 'cell',
      th: 'columnheader',
      dialog: 'dialog',
      details: 'group',
      summary: 'button',
      option: 'option',
    };
    return roleMap[tag] || 'generic';
  }

  const NAMED_BY_CONTENT = ['button', 'a', 'summary', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'option'];
  const ROLES_NAMED_BY_CONTENT = [
    'button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'checkbox', 'radio', 'switch', 'heading',
  ];

  const getLabel = (el: Element) => hideProtected(readLabel(el));

  function readLabel(el: Element): string {
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? (el.getAttribute('type') || '').toLowerCase() : '';
    const isButton = tag === 'button' || type === 'button' || type === 'submit' || type === 'reset';
    const named = labelledByText(el) || el.getAttribute('aria-label')?.trim() || (!isButton && labelTextOf(el));
    if (named) return named;
    for (const attr of ['placeholder', 'title', 'alt']) {
      const text = el.getAttribute(attr)?.trim();
      if (text) return text;
    }
    const caption = type && isButton && el.getAttribute('value')?.trim();
    if (caption) return caption;
    // What is chosen in a list is its value, not its name.
    if (tag === 'select') return '';
    if (tag === 'label') return ownText(el).slice(0, 140);
    if (NAMED_BY_CONTENT.includes(tag) || ROLES_NAMED_BY_CONTENT.includes(el.getAttribute('role') || '')) {
      const txt = redactText(el, (el as HTMLElement).innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
      if (txt) return txt.slice(0, 140);
    }
    let directText = '';
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        directText += node.textContent;
      }
    }
    if (directText.trim()) return isSensitiveField(el) ? REDACTED : hideProtected(directText.trim()).slice(0, 120);
    return '';
  }

  /** What a person sees about the state of a control: a switched-off one looks different from one that can be used. */
  function statesOf(el: Element): string[] {
    const states: string[] = [];
    if (el.matches?.(':disabled') || el.getAttribute('aria-disabled') === 'true') states.push('disabled');
    if ((el as HTMLInputElement).readOnly === true || el.getAttribute('aria-readonly') === 'true') states.push('readonly');
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      states.push(`checked=${el.indeterminate ? 'mixed' : el.checked}`);
    }
    if (el.tagName.toLowerCase() === 'details') states.push(`expanded=${(el as HTMLDetailsElement).open}`);
    for (const name of ['checked', 'expanded', 'pressed', 'selected']) {
      const value = el.getAttribute(`aria-${name}`);
      if (value) states.push(`${name}=${value}`);
    }
    return states;
  }

  function isVisible(el: Element) {
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.opacity === '0'
    ) {
      return false;
    }
    const { offsetWidth, offsetHeight } = el as HTMLElement;
    return offsetWidth > 0 || offsetHeight > 0 || el.getClientRects().length > 0;
  }

  function isInteractive(el: Element) {
    const tag = el.tagName.toLowerCase();
    if (
      ['a', 'button', 'input', 'select', 'textarea', 'details', 'summary', 'option'].includes(
        tag
      )
    ) {
      return true;
    }
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (
      [
        'button',
        'link',
        'textbox',
        'checkbox',
        'radio',
        'combobox',
        'menuitem',
        'tab',
        'switch',
        'slider',
        'searchbox',
        'option',
      ].includes(role)
    ) {
      return true;
    }
    if (el.getAttribute('onclick') !== null || el.getAttribute('tabindex') !== null) {
      return true;
    }
    if (el.getAttribute('contenteditable') === 'true') {
      return true;
    }
    return false;
  }

  function isLandmarkOrSemantic(el: Element) {
    const tag = el.tagName.toLowerCase();
    if (
      [
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'nav',
        'main',
        'header',
        'footer',
        'section',
        'article',
        'aside',
        'form',
        'table',
        'ul',
        'ol',
        'li',
        'img',
        'label',
        'p',
        'dialog',
      ].includes(tag)
    ) {
      return true;
    }
    return el.getAttribute('role') !== null || Boolean(getLabel(el));
  }

  function extractFindMetadata(el: Element) {
    const wrapper = el.closest('label');
    const labelText = labelTextOf(el) || (wrapper && wrapper !== el ? ownText(wrapper) : '');
    let containerText = '';
    const container = el.closest('li, tr, [role="listitem"], [role="row"], fieldset, article, section');
    if (container && container !== el) {
      const txt = (container.textContent || '').trim().replace(/\s+/g, ' ');
      if (txt.length < 220) containerText = redactText(container, txt);
    }
    const testId =
      el.getAttribute('data-testid') ||
      el.getAttribute('data-test-id') ||
      el.getAttribute('data-cy') ||
      el.getAttribute('data-qa') ||
      '';
    return {
      placeholder: el.getAttribute('placeholder') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      labelText,
      title: el.getAttribute('title') || '',
      alt: el.getAttribute('alt') || '',
      containerText,
      idAttr: idOf(el) || el.getAttribute('name') || '',
      testId,
      tag: el.tagName.toLowerCase(),
    };
  }

  // ==================== REACT / VUE / SVELTE FIBER & MOBX INSPECTOR ====================

  const PROP_SECRET_RE = /(?:pass(?:word|wd)?|secret|token|api[_-]?key|jwt|bearer|authorization|cookie)/i;
  const JWT_RE = /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/;

  /** A page can put anything where a framework keeps a name. */
  const textOf = (value: unknown) => String(value || '').slice(0, 300);
  const nameOf = (value: unknown) => {
    const { displayName, name } = (value || {}) as { displayName?: unknown; name?: unknown };
    return textOf(displayName || name);
  };
  const classOf = (value: object) => (value.constructor?.name !== 'Object' && textOf(value.constructor?.name)) || '';

  function isMobxAdministration(obj: object) {
    try {
      if ('$mobx' in obj && obj.$mobx) return true;
      const syms = Object.getOwnPropertySymbols(obj);
      return syms.some((s) => String(s.description || s.toString()).toLowerCase().includes('mobx'));
    } catch {
      return false;
    }
  }

  /** What the page masks right now. Components keep it in their props, at any depth and under any name. */
  let secrets: string[] = [];
  function findSecrets(el: Element) {
    const fields = [el, ...document.querySelectorAll('input:not([type="hidden"]), textarea')] as HTMLInputElement[];
    const typed = fields.filter(isSensitiveField).map((field) => field.value);
    return [...typed, ...secretTexts(document.documentElement)].filter(Boolean);
  }
  const holdsSecret = (val: unknown) => secrets.some((s) => String(val) === s || (s.length > 3 && String(val).includes(s)));

  /** Reading may throw: a revoked proxy, a getter, the window of another site. */
  function summarizePropValue(read: () => unknown, depth = 0): unknown {
    try {
      return summarize(read(), depth);
    } catch {
      return '[unreadable]';
    }
  }

  function summarize(val: unknown, depth: number): unknown {
    if (val === null || val === undefined) return val;
    if (typeof val !== 'object' && holdsSecret(val)) return REDACTED;
    if (typeof val === 'boolean' || typeof val === 'number') return val;
    if (typeof val === 'string') {
      if (JWT_RE.test(val.trim())) return '[REDACTED_JWT]';
      return val.length > 140 ? val.slice(0, 140) + '…' : val;
    }
    if (typeof val === 'function') {
      return `[Function ${nameOf(val) || 'anonymous'}]`;
    }
    if (typeof val === 'symbol') return val.toString();
    if (typeof val === 'object') {
      const { $$typeof, type } = val as { $$typeof?: symbol; type?: unknown };
      if ($$typeof) return `[ReactElement ${nameOf(type) || type || ''}]`.trim();
      if (val instanceof Element) return `<${val.tagName.toLowerCase()}>`;
      if (Array.isArray(val)) {
        if (depth >= 2) return `[Array(${val.length})]`;
        return val.slice(0, 6).map((v) => summarizePropValue(() => v, depth + 1));
      }
      if (isMobxAdministration(val)) {
        const ctor = classOf(val) || 'MobXObservable';
        const keys = Object.keys(val).slice(0, 18);
        return `[MobX ${ctor} {${keys.join(', ')}}]`;
      }
      if (depth >= 2) return `[${classOf(val) || 'Object'}]`;
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(val).slice(0, 15)) {
        const read = () => (val as Record<string, unknown>)[k];
        if (k === 'children') {
          out.children = summarizePropValue(() => {
            const children = read();
            return typeof children === 'string' ? children : '[ReactChildren]';
          });
        } else if (PROP_SECRET_RE.test(k)) {
          out[k] = '[REDACTED]';
        } else {
          out[k] = summarizePropValue(read, depth + 1);
        }
      }
      return out;
    }
    return String(val);
  }

  /** `value` of a sensitive field is hidden even when it is not what the field shows. */
  function propsFor(el: Element, props: object): unknown {
    const out = summarizePropValue(() => props) as Record<string, unknown>;
    if (isSensitiveField(el)) {
      for (const key of Object.keys(out)) if (/value$/i.test(key)) out[key] = REDACTED;
    }
    return out;
  }

  interface FiberType {
    displayName?: string;
    name?: string;
    render?: FiberType;
    type?: FiberType;
  }
  interface DebugSource {
    fileName?: string;
    lineNumber?: number;
    columnNumber?: number;
  }
  type FiberProps = Record<string, unknown> & { __source?: DebugSource };
  interface Fiber {
    elementType?: FiberType | string;
    type?: FiberType | string;
    return?: Fiber;
    memoizedState?: { next?: unknown } | null;
    memoizedProps?: FiberProps;
    pendingProps?: FiberProps;
    _debugSource?: DebugSource;
    _debugOwner?: Fiber;
  }

  function getFiberComponentName(fiber: Fiber) {
    const t = fiber.elementType || fiber.type;
    if (!t || typeof t === 'string') return '';
    if (typeof t === 'function') return nameOf(t);
    if (typeof t === 'object') {
      if (t.displayName) return textOf(t.displayName);
      if (t.render) return nameOf(t.render) || 'ForwardRef';
      if (t.type) return nameOf(t.type) || 'Memo';
    }
    return '';
  }

  function extractDebugSource(fiber: Fiber) {
    const src =
      fiber._debugSource ||
      fiber.memoizedProps?.__source ||
      fiber.pendingProps?.__source ||
      fiber._debugOwner?._debugSource ||
      null;
    if (!src || !src.fileName) return null;
    const file = textOf(src.fileName).replace(/\\/g, '/');
    const line = Number(src.lineNumber) || null;
    const col = Number(src.columnNumber) || null;
    const formatted = line ? `${file}:${line}${col ? ':' + col : ''}` : file;
    return { fileName: file, lineNumber: line, columnNumber: col, formatted };
  }

  window.__nsmInspectFramework = (el) => {
    // The page may have put anything there; the element itself can be described without it.
    try {
      return el && typeof el === 'object' ? inspectFramework(el) : null;
    } catch {
      return null;
    }
  };

  /** The fiber React keeps on the element, or on the nearest one around it. */
  function fiberOf(el: Element): Fiber | null {
    for (const cur of upFrom(el)) {
      const key = Object.keys(cur).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      const fiber = key && (cur as unknown as Record<string, unknown>)[key];
      if (fiber && typeof fiber === 'object') return fiber;
    }
    return null;
  }

  function inspectFramework(el: Element): NsmFrameworkInfo | null {
    secrets = findSecrets(el);

    // 1. React 16-19 Fiber
    const fiber = fiberOf(el);
    if (fiber) {
      const componentStack: string[] = [];
      const mobxStores: NonNullable<NsmFrameworkInfo['mobxStores']> = [];
      const seenStores = new Set();
      let primaryComponent = null;
      let primarySource = extractDebugSource(fiber);
      let primaryProps = null;
      let hookCount = 0;

      let cur: Fiber | undefined = fiber;
      let guard = 0;
      while (cur && guard++ < 60) {
        const name = getFiberComponentName(cur);
        const src = extractDebugSource(cur);
        if (!primarySource && src) primarySource = src;

        if (name && !/^(?:Context|Provider|Consumer|Fragment|Suspense|StrictMode)$/.test(name)) {
          if (!primaryComponent) {
            primaryComponent = name;
            primaryProps = propsFor(el, cur.memoizedProps || cur.pendingProps || {});
            // Count hooks chain
            let hs: unknown = cur.memoizedState;
            let hg = 0;
            while (hs && typeof hs === 'object' && 'next' in hs && hg++ < 25) {
              hookCount++;
              hs = hs.next;
            }
          }
          if (componentStack.length < 10) {
            componentStack.push(src ? `${name} (${src.formatted})` : name);
          }
        }

        // Detect MobX stores in props
        const rawProps = cur.memoizedProps || {};
        if (rawProps && typeof rawProps === 'object') {
          for (const pk of Object.keys(rawProps)) {
            try {
              const pv = rawProps[pk];
              if (pv && typeof pv === 'object' && (isMobxAdministration(pv) || /store$/i.test(pk))) {
                const storeLabel = classOf(pv) || pk;
                if (!seenStores.has(storeLabel) && mobxStores.length < 8) {
                  const keys = Object.keys(pv).slice(0, 25);
                  seenStores.add(storeLabel);
                  mobxStores.push({ propName: pk, className: storeLabel, keys });
                }
              }
            } catch {}
          }
        }

        cur = cur.return;
      }

      return {
        framework: 'react',
        componentName: primaryComponent || '(host)',
        source: primarySource ? primarySource.formatted : null,
        sourceDetail: primarySource,
        componentStack,
        props: primaryProps,
        hooksCount: hookCount || undefined,
        mobxStores: mobxStores.length > 0 ? mobxStores : undefined,
      };
    }

    // 2. Vue 3 (__vueParentComponent) or Vue 2 (__vue__)
    interface VueComponent {
      type?: { name?: string; __name?: string; __file?: string };
      parent?: VueComponent;
      props?: object;
    }
    interface Vue2Component {
      $options?: { name?: string; _componentTag?: string; __file?: string };
      $props?: object;
    }
    type VueElement = Element & { __vueParentComponent?: VueComponent; __vue__?: Vue2Component };
    for (const vueEl of upFrom<VueElement>(el)) {
      const v3 = vueEl.__vueParentComponent;
      if (v3) {
        const stack: string[] = [];
        let vc: VueComponent | undefined = v3;
        let vg = 0;
        while (vc && vg++ < 15) {
          const vName = textOf(vc.type?.name || vc.type?.__name);
          const vFile = textOf(vc.type?.__file).replace(/\\/g, '/');
          if (vName || vFile) stack.push(vFile ? `${vName || 'Component'} (${vFile})` : vName);
          vc = vc.parent;
        }
        return {
          framework: 'vue',
          componentName: textOf(v3.type?.name || v3.type?.__name) || 'VueComponent',
          source: textOf(v3.type?.__file).replace(/\\/g, '/') || null,
          componentStack: stack,
          props: propsFor(el, v3.props || {}),
        };
      }
      if (vueEl.__vue__) {
        const v2 = vueEl.__vue__;
        return {
          framework: 'vue2',
          componentName: textOf(v2.$options?.name || v2.$options?._componentTag) || 'Vue2Component',
          source: textOf(v2.$options?.__file) || null,
          props: propsFor(el, v2.$props || {}),
        };
      }
    }

    // 3. Svelte (__svelte_meta)
    type SvelteElement = Element & {
      __svelte_meta?: { loc?: { file?: string; line?: number; char?: number } };
    };
    for (const svEl of upFrom<SvelteElement>(el)) {
      if (svEl.__svelte_meta?.loc) {
        const loc = svEl.__svelte_meta.loc;
        const file = textOf(loc.file).replace(/\\/g, '/');
        return {
          framework: 'svelte',
          componentName: file.split('/').pop()?.replace(/\.svelte$/, '') || 'SvelteComponent',
          source: loc.line ? `${file}:${loc.line}:${loc.char || 0}` : file,
        };
      }
    }

    return null;
  }

  // ==================== SHADOW-PIERCING HIT-TEST / OCCLUSION CHECKER ====================

  function deepElementFromPoint(x: number, y: number) {
    let hit = document.elementFromPoint(x, y);
    let guard = 0;
    while (hit && guard++ < 10) {
      const sr = getShadowRootSafe(hit);
      if (!sr || typeof sr.elementFromPoint !== 'function') break;
      const inner = sr.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  }

  function isRelatedInteractiveTarget(target: Element, hit: Element) {
    if (!target || !hit) return false;
    if (target === hit) return true;
    if (target.contains && target.contains(hit)) return true;
    if (hit.contains && hit.contains(target)) {
      const tag = hit.tagName ? hit.tagName.toLowerCase() : '';
      if (['label', 'button', 'a', 'summary'].includes(tag)) return true;
    }
    // Associated <label for="...">
    if (idOf(target) && hit.tagName?.toLowerCase() === 'label' && hit.getAttribute('for') === idOf(target)) {
      return true;
    }
    // Composed Shadow DOM containment check
    let cur: Element | null = hit;
    let depth = 0;
    while (cur && depth++ < 25) {
      if (cur === target) return true;
      const root: Node | null = cur.getRootNode ? cur.getRootNode() : null;
      cur = cur.parentElement || ((root as ShadowRoot | null)?.host ?? null);
    }
    return false;
  }

  /** The element at a point of the visible page, given in the coordinates of a screenshot. */
  window.__nsmElementAt = (x, y) => {
    const seen = visibleArea();
    return deepElementFromPoint(x + seen.x, y + seen.y);
  };

  window.__nsmCheckHitTest = function (ref, x, y) {
    const weak = ref && window.__nsmElementMap ? window.__nsmElementMap[ref] : null;
    const target = weak ? weak.deref() : null;
    if (!target || !target.isConnected) return { occluded: false };

    let hit = window.__nsmElementAt?.(x, y);
    // Ignore our own overlay host if momentarily visible
    if (hit && idOf(hit).startsWith('nsm-')) {
      const overlayEl = hit as HTMLElement;
      const prevPe = overlayEl.style ? overlayEl.style.pointerEvents : '';
      try {
        if (overlayEl.style) overlayEl.style.pointerEvents = 'none';
        hit = window.__nsmElementAt?.(x, y);
      } finally {
        if (overlayEl.style) overlayEl.style.pointerEvents = prevPe;
      }
    }
    if (!hit || isRelatedInteractiveTarget(target, hit)) {
      return { occluded: false };
    }

    const st = window.getComputedStyle(hit);
    const hitRef = getOrAssignRef(hit);
    return {
      occluded: true,
      point: [x, y],
      occludedBy: {
        ref: hitRef,
        tagName: hit.tagName ? hit.tagName.toLowerCase() : 'unknown',
        id: idOf(hit),
        className: typeof hit.className === 'string' ? hit.className.trim().slice(0, 100) : '',
        role: getRole(hit),
        text: getLabel(hit).slice(0, 80),
        position: st.position,
        zIndex: st.zIndex,
      },
    };
  };

  // ==================== ACCESSIBILITY TREE GENERATOR ====================

  window.__generateAccessibilityTree = function (
    filter = 'all',
    maxDepth = 15,
    maxChars = 50000,
    rootRefId = null,
    options = {}
  ) {
    try {
      const findDataMode = Boolean(options && options.findData);
      const snapshotMapMode = Boolean(options && options.snapshotMap);
      const readShadowRoots = options && options.shadowRoots !== false;
      const skipped = { outside: 0, deeper: 0, frames: window.__nsmFrames?.() ?? [] };
      const lines: string[] = [];
      const items: NsmFindItem[] = [];
      const refSignatures: Record<string, string> = {};
      let totalChars = 0;
      let truncated = false;
      let visitedNodes = 0;
      let shadowTruncated = false;
      const shadowDeadline = Date.now() + 1500;
      const MAX_TRAVERSE_NODES = 20000;

      function getChildElements(el: Element): ArrayLike<Element> {
        const tag = el.tagName ? el.tagName.toLowerCase() : '';
        if (tag === 'slot' && 'assignedElements' in el) {
          const assigned = (el as HTMLSlotElement).assignedElements();
          if (assigned && assigned.length > 0) return assigned;
        }
        if (readShadowRoots) {
          const sr = getShadowRootSafe(el);
          if (sr && sr.children && sr.children.length > 0) {
            if (visitedNodes > MAX_TRAVERSE_NODES || Date.now() > shadowDeadline) {
              shadowTruncated = true;
              return childrenOf(el);
            }
            return [...Array.prototype.slice.call(sr.children), ...childrenOf(el)];
          }
        }
        return childrenOf(el);
      }

      function includeElement(el: Element) {
        const tag = el.tagName ? el.tagName.toLowerCase() : '';
        if (['script', 'style', 'meta', 'link', 'title', 'noscript', 'svg', 'path'].includes(tag)) {
          return false;
        }
        if (idOf(el).startsWith('nsm-')) {
          return false;
        }
        if (el.getAttribute('aria-hidden') === 'true') return false;
        if (!isVisible(el)) return false;
        if (!isInteractive(el) && (filter === 'interactive' || !isLandmarkOrSemantic(el))) return false;
        if (rootRefId) return true;
        const near = isNear(el);
        if (near || !findDataMode) {
          if (!near) skipped.outside++;
          return near;
        }
        // Scrolling can bring it into view, unlike a skip link parked at -9999px.
        const rect = el.getBoundingClientRect();
        return rect.right + window.scrollX > 0 && rect.bottom + window.scrollY > 0;
      }

      function isNear(el: Element) {
        const rect = el.getBoundingClientRect();
        return rect.bottom >= -200 && rect.top <= window.innerHeight + 200 && rect.right >= -200 && rect.left <= window.innerWidth + 200;
      }

      function traverse(el: Element, depth: number) {
        if (depth > maxDepth || (truncated && !snapshotMapMode)) return;
        if (!el || !el.tagName) return;

        const shouldInclude = includeElement(el) || (depth === 0 && rootRefId !== null);
        if (shouldInclude) {
          const role = getRole(el);
          const label = getLabel(el);
          const ref = getOrAssignRef(el);
          const sensitive = isSensitiveField(el);

          let line = `${'  '.repeat(depth)}${role}`;
          if (label) {
            const cleanLabel = sensitive
              ? REDACTED
              : label.replace(/\s+/g, ' ').slice(0, 120).replace(/"/g, '\\"');
            line += ` "${cleanLabel}"`;
          }
          line += ` [${ref}]`;
          let box = '';
          if (options && options.boxes) {
            const rect = el.getBoundingClientRect();
            const { x, y } = visibleArea();
            box = ` @(${Math.round(rect.left - x)},${Math.round(rect.top - y)},${Math.round(rect.width)},${Math.round(rect.height)})`;
          }
          const head = line.length;

          const href = el.getAttribute('href');
          if (href && el.tagName.toLowerCase() === 'a') {
            line += ` href="${hideProtected(href).slice(0, 120)}"`;
          }
          const typeAttr = el.getAttribute('type');
          if (typeAttr) line += ` type="${typeAttr}"`;

          let itemValue = '';
          if (
            (el instanceof HTMLInputElement ||
              el instanceof HTMLTextAreaElement ||
              el instanceof HTMLSelectElement) &&
            el.value
          ) {
            if (sensitive) {
              line += ` value="[REDACTED]"`;
              itemValue = '[REDACTED]';
            } else {
              const shown =
                el instanceof HTMLSelectElement
                  ? [...el.selectedOptions].map((option) => (option.textContent || '').replace(/\s+/g, ' ').trim()).join(', ')
                  : String(el.value);
              line += ` value="${shown.slice(0, 80).replace(/"/g, '\\"')}"`;
              itemValue = shown.slice(0, 100);
            }
          }
          for (const state of statesOf(el)) line += ` ${state}`;

          // The next diff compares whole lists: neither boxes nor a shorter output are a change of the page.
          if (snapshotMapMode) refSignatures[ref] = line.trim();
          line = line.slice(0, head) + box + line.slice(head);
          if (!truncated) lines.push(line);
          if (findDataMode) {
            const meta = extractFindMetadata(el);
            items.push({
              ref,
              role,
              name: sensitive ? '' : label.replace(/\s+/g, ' ').slice(0, 100),
              value: itemValue,
              ...(isNear(el) ? {} : { offscreen: true }),
              ...meta,
            });
          }

          totalChars += line.length + 1;
          if (totalChars > maxChars) {
            truncated = true;
            if (!snapshotMapMode) return;
          }
        }

        visitedNodes++;
        if (depth === maxDepth && el.querySelector('a, button, input, select, textarea, [role], [tabindex]')) skipped.deeper++;
        const childEls = depth < maxDepth ? getChildElements(el) : [];
        if (childEls && childEls.length > 0 && depth < maxDepth) {
          for (let i = 0; i < childEls.length; i++) {
            if (truncated && !snapshotMapMode) break;
            traverse(childEls[i], shouldInclude ? depth + 1 : depth);
          }
        }
      }

      // Clean dead WeakRefs
      for (const [k, weak] of Object.entries(window.__nsmElementMap)) {
        if (!weak.deref()) delete window.__nsmElementMap[k];
      }

      let rootEl: Element = document.body || document.documentElement;
      if (rootRefId) {
        const weak = window.__nsmElementMap[rootRefId];
        if (!weak) {
          return {
            error: notHere(rootRefId),
            pageContent: '',
            viewport: { width: window.innerWidth, height: window.innerHeight },
          };
        }
        const deref = weak.deref();
        if (!deref) {
          return {
            error: `Element '${rootRefId}' is no longer attached to DOM.`,
            pageContent: '',
            viewport: { width: window.innerWidth, height: window.innerHeight },
          };
        }
        rootEl = deref;
      }

      if (rootEl) traverse(rootEl, 0);

      let pageContent = lines.join('\n');
      if (truncated) {
        pageContent +=
          '\n\n[Output truncated due to max_chars limit. Use filter="interactive", smaller depth, or ref_id to inspect a specific subtree.]';
      }
      if (shadowTruncated) {
        pageContent +=
          '\n\n[Some large Shadow DOM web components exceeded the traversal budget. Pass ref_id of a parent component to inspect inside it.]';
      }

      const result: NsmTreeResult = {
        pageContent: findDataMode ? '' : pageContent,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        url: location.href,
        title: document.title,
        skipped,
        ...(truncated ? { truncated } : {}),
        scroll: [Math.round(window.scrollX), Math.round(window.scrollY)],
      };
      if (findDataMode) result.items = items;
      if (snapshotMapMode) result.refSignatures = refSignatures;
      return result;
    } catch (err) {
      return {
        error: err instanceof Error && err.message ? err.message : String(err),
        pageContent: '',
        viewport: { width: window.innerWidth, height: window.innerHeight },
      };
    }
  };

  // Helper to resolve a ref_N element, scroll it into view, and return center coordinates
  window.__nsmResolveRef = function (ref, scrollIntoViewIfNeeded = true) {
    const weak = window.__nsmElementMap && window.__nsmElementMap[ref];
    if (!weak) {
      return { error: notHere(ref) };
    }
    const el = weak.deref();
    if (!el || !el.isConnected) {
      return { error: `Element ${ref} was removed from DOM. Call read_page again.` };
    }
    if (scrollIntoViewIfNeeded) {
      const r0 = el.getBoundingClientRect();
      const { x, y, width, height } = visibleArea();
      if (r0.top < y || r0.bottom > y + height || r0.left < x || r0.right > x + width) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      }
    }
    const rect = el.getBoundingClientRect();
    const seen = visibleArea();
    return {
      x: Math.round(rect.left + rect.width / 2 - seen.x),
      y: Math.round(rect.top + rect.height / 2 - seen.y),
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      tagName: el.tagName.toLowerCase(),
      role: getRole(el),
      label: getLabel(el),
    };
  };
})();
