import { inTab } from './running-call.ts';

/** Runs a self-contained function from page/ in the tab's MAIN world and returns its result. */
export async function runInPage<Args extends unknown[], Result>(
  tabId: number,
  func: (...args: Args) => Result,
  ...args: Args
): Promise<Awaited<Result> | undefined> {
  const frames = await inTab(tabId, func.name || 'A page script', () =>
    chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args })
  );
  return frames?.[0]?.result ?? undefined;
}
