/**
 * The React, Vue or Svelte component around an element. They keep it on the element itself, where only the page's own world
 * sees it, so this is what the page says about itself. `target` is the element, or the mark that `withMark` put on it.
 * What props with secret names hold is still in the answer: whoever calls this takes it out with `hideMembers`.
 */
export function inspectFramework(target: Element | string, secret: PageSecret): NsmFrameworkInfo | null {
  /** The element and everything it is in. A page can turn the way up into a circle. */
  function* upFrom<T extends Element>(el: T): Generator<T> {
    let cur: Element | null = el;
    for (let n = 0; cur?.nodeType === 1 && n < 512; n++) {
      yield cur as T;
      cur = cur.parentElement;
    }
  }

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

  const holdsSecret = (val: unknown) => secret.texts.some((s) => String(val) === s || (s.length > 3 && String(val).includes(s)));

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
    if (typeof val !== 'object' && typeof val !== 'function' && holdsSecret(val)) return '[REDACTED]';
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
        } else {
          out[k] = summarizePropValue(read, depth + 1);
        }
      }
      return out;
    }
    return String(val);
  }

  /** A controlled input keeps what was typed in its props as well. */
  function propsFor(props: object): unknown {
    const out = summarizePropValue(() => props) as Record<string, unknown>;
    if (secret.isField) {
      for (const key of Object.keys(out)) if (/value$/i.test(key)) out[key] = '[REDACTED]';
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
    _debugStack?: { stack?: unknown };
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

  /** Newer versions of React keep only the stack of the place that made the element: its files are right, its lines are those of the compiled code. */
  function fileOfStack(fiber: Fiber) {
    const { stack } = fiber._debugStack || {};
    if (typeof stack !== 'string') return null;
    for (const frame of stack.slice(0, 5000).split('\n')) {
      const url = /(?:\(|at )(\S+):\d+:\d+\)?$/.exec(frame)?.[1];
      // Turbopack writes the path into the name of its file: node_modules_next_dist_….js.
      if (!url || /\/node_modules[/_]/.test(url)) continue;
      const file = textOf(url.replace(/^https?:\/\/[^/]+/, '').replace(/[?#].*$/, ''));
      return { fileName: file, lineNumber: null, columnNumber: null, formatted: file };
    }
    return null;
  }

  function extractDebugSource(fiber: Fiber) {
    const src =
      fiber._debugSource ||
      fiber.memoizedProps?.__source ||
      fiber.pendingProps?.__source ||
      fiber._debugOwner?._debugSource ||
      null;
    if (!src || !src.fileName) return fileOfStack(fiber);
    const file = textOf(src.fileName).replace(/\\/g, '/');
    const line = Number(src.lineNumber) || null;
    const col = Number(src.columnNumber) || null;
    const formatted = line ? `${file}:${line}${col ? ':' + col : ''}` : file;
    return { fileName: file, lineNumber: line, columnNumber: col, formatted };
  }

  /** The fiber React keeps on the element, or on the nearest one around it. */
  function fiberOf(el: Element): Fiber | null {
    for (const cur of upFrom(el)) {
      const key = Object.keys(cur).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      const fiber = key && (cur as unknown as Record<string, unknown>)[key];
      if (fiber && typeof fiber === 'object') return fiber;
    }
    return null;
  }

  function read(el: Element): NsmFrameworkInfo | null {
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
            primaryProps = propsFor(cur.memoizedProps || cur.pendingProps || {});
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
        ...(primarySource?.lineNumber
          ? {}
          : {
              sourceNote: primarySource
                ? 'The line is not known: React kept only the place in the compiled code. With some bundlers the file is the bundle.'
                : 'The page does not say where the source is: this is a production build, or its version of React does not keep it. Search the project for the name of the component.',
            }),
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
          props: propsFor(v3.props || {}),
        };
      }
      if (vueEl.__vue__) {
        const v2 = vueEl.__vue__;
        return {
          framework: 'vue2',
          componentName: textOf(v2.$options?.name || v2.$options?._componentTag) || 'Vue2Component',
          source: textOf(v2.$options?.__file) || null,
          props: propsFor(v2.$props || {}),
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

  function findMarked(mark: string): Element | null {
    let found = document.querySelector(`[${mark}]`);
    for (let inner = found; inner; inner = inner.shadowRoot?.querySelector(`[${mark}]`) ?? null) found = inner;
    return found;
  }

  // The page may have put anything there; the element itself can be described without it.
  try {
    const el = typeof target === 'string' ? findMarked(target) : target;
    return el && read(el);
  } catch {
    return null;
  }
}
