import { hideInResult } from '../page/protected-field.ts';
import { heldDocument } from './page-marks.ts';
import { inTab } from './running-call.ts';

async function run<Args extends unknown[], Result>(world: 'MAIN' | 'ISOLATED', tabId: number, func: (...args: Args) => Result, args: Args) {
  const held = heldDocument(tabId);
  const frames = await inTab(tabId, func.name || 'A page script', () =>
    chrome.scripting.executeScript({ target: { tabId }, world, func, args })
  );
  const result = frames?.[0]?.result ?? undefined;
  return withoutSecret(tabId, result, held);
}

/** For everything that comes from a page: it may show the value a person typed anywhere, and only that very document knows it. */
export async function withoutSecret<Result>(tabId: number, result: Result, held = heldDocument(tabId)): Promise<Result> {
  if (!held || !result) return result;
  const target = { tabId, documentIds: [held] };
  const clean = () => chrome.scripting.executeScript({ target, world: 'MAIN', func: hideInResult, args: [result] });
  const frames = await inTab(tabId, 'Checking the answer of the page', clean).catch(() => null);
  if (!frames?.[0]?.result) throw new Error('The action ran, but the page changed before its answer could be checked for the value the person typed. Look at the page again.');
  return frames[0].result as Result;
}

/** Runs a self-contained function from page/ in the tab's MAIN world and returns its result. */
export const runInPage = <Args extends unknown[], Result>(tabId: number, func: (...args: Args) => Result, ...args: Args) => run('MAIN', tabId, func, args);

/** The same where scripts of the page cannot change what the function sees. */
export const runIsolated = <Args extends unknown[], Result>(tabId: number, func: (...args: Args) => Result, ...args: Args) => run('ISOLATED', tabId, func, args);

/** Puts content scripts into a page that was open before the extension. Chrome allows none on its own pages: not an error. */
export const injectFiles = (tabId: number, files: string[], world: 'MAIN' | 'ISOLATED' = 'ISOLATED'): Promise<void> =>
  inTab(tabId, 'Adding the page scripts', () => chrome.scripting.executeScript({ target: { tabId }, world, files })).then(() => {}, () => {});
