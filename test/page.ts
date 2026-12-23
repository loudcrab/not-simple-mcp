import path from 'node:path';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';

const TREE = path.join(import.meta.dirname, '../extension-src/content/accessibility-tree.ts');
const treeSource = buildSync({ entryPoints: [TREE], bundle: true, write: false, format: 'iife' }).outputFiles[0].text;

/** A page with the accessibility script loaded, unless `bare`. jsdom has no layout: every element gets the same visible box. */
export function openPage(html: string, url = 'https://a.example/', { bare = false } = {}) {
  const { window } = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const proto = window.HTMLElement.prototype;
  Object.defineProperty(proto, 'offsetWidth', { get: () => 100 });
  Object.defineProperty(proto, 'offsetHeight', { get: () => 20 });
  Object.defineProperty(proto, 'innerText', { get(this: HTMLElement) { return this.textContent; } });
  window.Element.prototype.scrollIntoView = () => {};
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

/** A `chrome` where one tab shows `page`: injected functions really run in it. */
export function chromeWith(page: Page, tab: Partial<chrome.tabs.Tab> = {}) {
  const shown = { id: 1, windowId: 1, active: true, status: 'complete', url: page.window.location.href, title: page.document.title, ...tab };
  const fake = {
    tabs: { get: async () => shown, query: async () => [shown], sendMessage: async () => {}, update: async () => shown },
    windows: { get: async () => ({ id: 1, state: 'normal' }) },
    scripting: {
      executeScript: async ({ func, args = [] }: { func?: (...a: unknown[]) => unknown; args?: unknown[] }) => [
        { result: func ? await page.run(func, ...args) : undefined },
      ],
    },
  };
  Object.assign(globalThis, { chrome: fake });
  return fake;
}
