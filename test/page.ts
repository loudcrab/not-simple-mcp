import path from 'node:path';
import { buildSync } from 'esbuild';
import { type DOMWindow, JSDOM } from 'jsdom';
import './quick-digest.ts';

const sources = new Map<string, string>();
/** A content script as the build makes it, by its name in the extension: 'content/accessibility-tree.js'. */
function sourceOf(file: string): string {
  const entry = path.join(import.meta.dirname, '../extension-src', file.replace(/\.js$/, '.ts'));
  const known = sources.get(file) ?? buildSync({ entryPoints: [entry], bundle: true, write: false, format: 'iife' }).outputFiles[0].text;
  sources.set(file, known);
  return known;
}

export type World = 'MAIN' | 'ISOLATED';

/**
 * The world of the extension's scripts: the same document, its own globals. What scripts of the page put on `window` is not
 * there. Prototypes are shared here; in Chrome they are not.
 */
function isolatedWorld(window: DOMWindow, own: Record<PropertyKey, unknown>): object {
  // Chrome has it, jsdom does not: a test that needs it puts it on the window.
  const native = new Set<PropertyKey>(['PerformanceObserver', 'navigation', 'OffscreenCanvas']);
  for (let from: object | null = window; from; from = Object.getPrototypeOf(from)) for (const key of Reflect.ownKeys(from)) native.add(key);
  const world: object = new Proxy({}, {
    // Under another name `eval` would run its code outside of this world.
    has: (_, key) => key !== 'eval',
    set: (_, key, value) => { own[key] = value; return true; },
    get: (_, key) => {
      if (key === 'window' || key === 'self' || key === 'globalThis') return world;
      if (key in own) return own[key];
      if (!native.has(key)) return undefined;
      const value = Reflect.get(window, key);
      return typeof value === 'function' && /^[a-z]/.test(String(key)) ? value.bind(window) : value;
    },
  });
  return world;
}

/** selector → [x, y, width, height] in the document. Later elements lie on top, as without z-index. */
export type Layout = Record<string, [x: number, y: number, width: number, height: number]>;

/** jsdom has no layout: without this every element has the same visible box and no position. */
function applyLayout(window: DOMWindow, layout: Layout) {
  const { document } = window;
  const scroll = { x: 0, y: 0 };
  const boxOf = (el: Element) => Object.entries(layout).find(([selector]) => el.matches(selector))?.[1];
  const scrollTo = (x: number, y: number) => Object.assign(scroll, { x: Math.max(0, x), y: Math.max(0, y) });
  for (const [name, axis] of [['scrollX', 'x'], ['scrollY', 'y'], ['pageXOffset', 'x'], ['pageYOffset', 'y']] as const) {
    Object.defineProperty(window, name, { get: () => scroll[axis] });
  }
  Object.assign(window, {
    scrollTo,
    scrollBy: ({ left = 0, top = 0 }: ScrollToOptions) => scrollTo(scroll.x + left, scroll.y + top),
  });
  Object.assign(window.Element.prototype, {
    getBoundingClientRect(this: Element) {
      const [x, y, width, height] = boxOf(this) ?? [scroll.x, scroll.y, 0, 0];
      return new window.DOMRect(x - scroll.x, y - scroll.y, width, height);
    },
    scrollIntoView(this: Element) {
      const [x, y, width, height] = boxOf(this) ?? [0, 0, 0, 0];
      scrollTo(x + width / 2 - window.innerWidth / 2, y + height / 2 - window.innerHeight / 2);
    },
  });
  document.elementsFromPoint = (x, y) => {
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight || !Object.keys(layout).length) return [];
    const hit = [...document.querySelectorAll('*')].filter((el) => {
      const box = boxOf(el);
      if (!box || el.closest('[inert]') || window.getComputedStyle(el).pointerEvents === 'none') return false;
      const [left, top] = [box[0] - scroll.x, box[1] - scroll.y];
      return x >= left && x < left + box[2] && y >= top && y < top + box[3];
    });
    return [document.body, ...hit].reverse();
  };
  document.elementFromPoint = (x, y) => document.elementsFromPoint(x, y)[0] ?? null;
}

/** In Chrome `form.id` is the field named "id", when there is one; jsdom does not know that. */
function hideByFieldNames(document: Document) {
  for (const form of document.querySelectorAll('form')) {
    for (const field of [...form.elements]) {
      const name = field.getAttribute('name');
      if (name && name in form) Object.defineProperty(form, name, { configurable: true, get: () => field });
    }
  }
}

/** What jsdom leaves out and the page functions need. */
function addMissingApis(window: DOMWindow) {
  class DataTransfer {
    files: File[] = [];
    items = { add: (file: File) => this.files.push(file) };
  }
  class DragEvent extends window.MouseEvent {
    readonly dataTransfer: DataTransfer | null;
    constructor(type: string, init: MouseEventInit & { dataTransfer?: DataTransfer } = {}) {
      super(type, init);
      this.dataTransfer = init.dataTransfer ?? null;
    }
  }
  Object.assign(window, { DataTransfer, DragEvent, MessageChannel });
  window.document.elementFromPoint ??= () => null;
  const files = new WeakMap<object, unknown>();
  Object.defineProperty(window.HTMLInputElement.prototype, 'files', {
    get(this: HTMLInputElement) { return this.type === 'file' ? (files.get(this) ?? []) : null; },
    set(this: HTMLInputElement, list: unknown) { files.set(this, list); },
  });
  Object.defineProperty(window.HTMLElement.prototype, 'isContentEditable', {
    get(this: HTMLElement) {
      const host = this.closest('[contenteditable]');
      return Boolean(host) && host?.getAttribute('contenteditable') !== 'false';
    },
  });
}

/**
 * A page with the accessibility script loaded. Shown here: DOM, events, form controls, CSS selectors. Not shown: layout,
 * overlap and scrolling beyond the boxes of `layout`, what the browser does on its own (a key that submits a form, native
 * drag and drop) and focus of a real window. A `bare` page has no script yet: `loadTree` brings it.
 */
export function openPage(html: string, url = 'https://a.example/', layout?: Layout, { bare = false } = {}) {
  const { window } = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const proto = window.HTMLElement.prototype;
  // The options of a closed list have no box in Chrome.
  Object.defineProperty(proto, 'offsetWidth', { get(this: HTMLElement) { return this.tagName === 'OPTION' ? 0 : 100; } });
  Object.defineProperty(proto, 'offsetHeight', { get(this: HTMLElement) { return this.tagName === 'OPTION' ? 0 : 20; } });
  Object.defineProperty(proto, 'innerText', { configurable: true, get(this: HTMLElement) { return this.textContent; } });
  Object.assign(window.performance, { getEntriesByType: () => [] });
  window.Element.prototype.scrollIntoView = () => {};
  addMissingApis(window);
  // Without a layout nothing lies anywhere.
  window.document.elementFromPoint = () => null;
  if (layout) applyLayout(window, layout);
  hideByFieldNames(window.document);
  const closed = new WeakMap<Element, ShadowRoot>();
  const { attachShadow } = window.Element.prototype;
  window.Element.prototype.attachShadow = function (init) {
    const root = attachShadow.call(this, init);
    closed.set(this, root);
    return root;
  };
  // tsx keeps function names through a helper that does not exist inside a page.
  window.eval('globalThis.__name = (f) => f');
  const extension = {
    __name: (f: unknown) => f,
    chrome: { dom: { openOrClosedShadowRoot: (el: Element) => closed.get(el) ?? null }, runtime: { id: 'self', onMessage: { addListener() {} }, sendMessage: async (message: object): Promise<unknown> => void sent.push(message) } },
  };
  /** What the extension's scripts in the page have told the service worker. */
  const sent: object[] = [];
  const isolated = isolatedWorld(window, extension);
  const evaluate = (world: World, code: string): unknown =>
    world === 'MAIN' ? window.eval(code) : (window.eval(`(function (world) { with (world) { return eval(${JSON.stringify(code)}); } })`) as (w: object) => unknown)(isolated);
  const runIn = <Args extends unknown[], Result>(world: World, func: (...args: Args) => Result, ...args: Args): Result =>
    (evaluate(world, `(${func})`) as (...a: Args) => Result)(...args);
  const loadTree = () => evaluate('ISOLATED', sourceOf('content/accessibility-tree.js'));
  if (!bare) loadTree();
  return {
    window,
    loadTree,
    document: window.document,
    sent,
    /** What `chrome` is for the extension's scripts in the page. */
    chrome: extension.chrome,
    refOf: (selector: string) => evaluate('ISOLATED', `window.__nsmGetOrAssignRef(document.querySelector(${JSON.stringify(selector)}))`) as string,
    runIn,
    /** Runs a page function where the extension runs it. */
    run: <Args extends unknown[], Result>(func: (...args: Args) => Result, ...args: Args): Result => runIn('ISOLATED', func, ...args),
    inject: (file: string, world: World = 'ISOLATED') => evaluate(world, sourceOf(file)),
  };
}

export type Page = ReturnType<typeof openPage>;

const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null));

export interface Injection {
  target: { tabId: number; documentIds?: string[]; allFrames?: boolean };
  func?: (...args: unknown[]) => unknown;
  args?: unknown[];
  files?: string[];
  world?: World;
}
/** Chrome sends JSON both ways, and a function that throws gives an empty result, not an error. */
export async function executeIn(page: Page, { func, args = [], files = [], world = 'ISOLATED' }: Omit<Injection, 'target'>) {
  try {
    for (const file of files) page.inject(file, world);
    return [{ result: func ? asJson(await page.runIn(world, func, ...(asJson(args) as unknown[]))) : null }];
  } catch {
    return [{ result: null }];
  }
}

/** A `chrome` where one tab shows `page`: injected functions really run in it. */
export function chromeWith(page: Page, tab: Partial<chrome.tabs.Tab> = {}) {
  const shown = { id: 1, windowId: 1, active: true, status: 'complete', url: page.window.location.href, title: page.document.title, ...tab };
  const fake = {
    tabs: { get: async () => shown, query: async () => [shown], sendMessage: async () => {}, update: async () => shown },
    windows: { get: async () => ({ id: 1, state: 'normal' }) },
    runtime: { getPlatformInfo: async () => ({ os: 'win' }) },
    scripting: {
      executeScript: async (injection: Omit<Injection, 'target'>) => executeIn(page, injection),
    },
  };
  Object.assign(globalThis, { chrome: fake });
  return fake;
}
