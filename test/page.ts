import path from 'node:path';
import { buildSync } from 'esbuild';
import { type DOMWindow, JSDOM } from 'jsdom';

const TREE = path.join(import.meta.dirname, '../extension-src/content/accessibility-tree.ts');
const treeSource = buildSync({ entryPoints: [TREE], bundle: true, write: false, format: 'iife' }).outputFiles[0].text;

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
  document.elementFromPoint = (x, y) => {
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return null;
    const hit = [...document.querySelectorAll('*')].filter((el) => {
      const box = boxOf(el);
      if (!box) return false;
      const [left, top] = [box[0] - scroll.x, box[1] - scroll.y];
      return x >= left && x < left + box[2] && y >= top && y < top + box[3];
    });
    return hit.at(-1) ?? document.body;
  };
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
  Object.defineProperty(proto, 'innerText', { get(this: HTMLElement) { return this.textContent; } });
  Object.assign(window.performance, { getEntriesByType: () => [] });
  window.Element.prototype.scrollIntoView = () => {};
  addMissingApis(window);
  if (layout) applyLayout(window, layout);
  hideByFieldNames(window.document);
  // tsx keeps function names through a helper that does not exist inside a page.
  window.eval('globalThis.__name = (f) => f');
  const loadTree = () => window.eval(treeSource);
  if (!bare) loadTree();
  return {
    window,
    loadTree,
    document: window.document,
    refOf: (selector: string) => window.eval(`__nsmGetOrAssignRef(document.querySelector(${JSON.stringify(selector)}))`) as string,
    run: <Args extends unknown[], Result>(func: (...args: Args) => Result, ...args: Args): Result =>
      (window.eval(`(${func})`) as (...a: Args) => Result)(...args),
  };
}

export type Page = ReturnType<typeof openPage>;

const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null));

/** A `chrome` where one tab shows `page`: injected functions really run in it. */
export function chromeWith(page: Page, tab: Partial<chrome.tabs.Tab> = {}) {
  const shown = { id: 1, windowId: 1, active: true, status: 'complete', url: page.window.location.href, title: page.document.title, ...tab };
  const fake = {
    tabs: { get: async () => shown, query: async () => [shown], sendMessage: async () => {}, update: async () => shown },
    windows: { get: async () => ({ id: 1, state: 'normal' }) },
    scripting: {
      executeScript: async ({ func, args = [] }: { func?: (...a: unknown[]) => unknown; args?: unknown[] }) => {
        // Chrome sends JSON both ways, and a function that throws gives an empty result, not an error.
        try {
          return [{ result: func ? asJson(await page.run(func, ...(asJson(args) as unknown[]))) : null }];
        } catch {
          return [{ result: null }];
        }
      },
    },
  };
  Object.assign(globalThis, { chrome: fake });
  return fake;
}
