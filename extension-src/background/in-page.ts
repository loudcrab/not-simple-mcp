import { inspectFramework } from '../page/framework.ts';
import { unmark } from '../page/read.ts';
import { inTab, putBack } from './running-call.ts';

async function run<Args extends unknown[], Result>(world: 'MAIN' | 'ISOLATED', tabId: number, func: (...args: Args) => Result, args: Args) {
  const frames = await inTab(tabId, func.name || 'A page script', () =>
    chrome.scripting.executeScript({ target: { tabId }, world, func, args })
  );
  return frames?.[0]?.result ?? undefined;
}

/** Runs a self-contained function from page/ in the tab and returns its result. Scripts of the page cannot change what it sees. */
export const runInPage = <Args extends unknown[], Result>(tabId: number, func: (...args: Args) => Result, ...args: Args) => run('ISOLATED', tabId, func, args);

/** The same among the scripts of the page, for what only they have. The page decides what comes back. */
export const runInPageWorld = <Args extends unknown[], Result>(tabId: number, func: (...args: Args) => Result, ...args: Args) => run('MAIN', tabId, func, args);

/** Puts content scripts into a page that was open before the extension. Chrome allows none on its own pages: not an error. */
export const injectFiles = (tabId: number, files: string[]): Promise<void> =>
  inTab(tabId, 'Adding the page scripts', () => chrome.scripting.executeScript({ target: { tabId }, files })).then(() => {}, () => {});

/** The guard of passwords in addresses, in every frame of the page. A frame that hangs must not hold the action of the agent. */
export const guardForms = (tabId: number): Promise<void> =>
  inTab(
    tabId,
    'Adding the form guard',
    () => chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/form-send-guard.js'], injectImmediately: true }),
    1000
  ).then(() => {}, () => {});

/** An element cannot be handed to the debugger or to the page's own world: they find it by an attribute that is there for a moment. */
export async function withMark<T>(tabId: number, use: (mark: string) => Promise<T>): Promise<T> {
  const mark = `nsm-${crypto.randomUUID()}`;
  try {
    return await use(mark);
  } finally {
    // Not through runInPage: also after the call has been stopped.
    await putBack(tabId, chrome.scripting.executeScript({ target: { tabId }, func: unmark, args: [mark] }));
  }
}

export const frameworkOf = (tabId: number, mark: string, isSecret: boolean) =>
  runInPageWorld(tabId, inspectFramework, mark, isSecret).catch(() => null);
