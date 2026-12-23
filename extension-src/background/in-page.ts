import { inTab } from './running-call.ts';

async function run<Args extends unknown[], Result>(world: 'MAIN' | 'ISOLATED', tabId: number, func: (...args: Args) => Result, args: Args) {
  const frames = await inTab(tabId, func.name || 'A page script', () =>
    chrome.scripting.executeScript({ target: { tabId }, world, func, args })
  );
  return frames?.[0]?.result ?? undefined;
}

/** Runs a self-contained function from page/ in the tab's MAIN world and returns its result. */
export const runInPage = <Args extends unknown[], Result>(tabId: number, func: (...args: Args) => Result, ...args: Args) => run('MAIN', tabId, func, args);

/** The same where scripts of the page cannot change what the function sees. */
export const runIsolated = <Args extends unknown[], Result>(tabId: number, func: (...args: Args) => Result, ...args: Args) => run('ISOLATED', tabId, func, args);

/** Puts content scripts into a page that was open before the extension. Chrome allows none on its own pages: not an error. */
export const injectFiles = (tabId: number, files: string[], world: 'MAIN' | 'ISOLATED' = 'ISOLATED'): Promise<void> =>
  inTab(tabId, 'Adding the page scripts', () => chrome.scripting.executeScript({ target: { tabId }, world, files })).then(() => {}, () => {});
