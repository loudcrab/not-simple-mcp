import { inspectFramework } from '../page/framework.ts';
import { hideInResult } from '../page/protected-field.ts';
import { unmark } from '../page/read.ts';
import { hideMembers, REDACTED } from '../shared/sensitive.ts';
import { addressForLog, heldDocument, loadPageMarks, tabsWithSecret } from './page-marks.ts';
import { inTab, putBack } from './running-call.ts';

async function run<Args extends unknown[], Result>(world: 'MAIN' | 'ISOLATED', tabId: number, func: (...args: Args) => Result, args: Args) {
  const held = heldDocument(tabId);
  const frames = await inTab(tabId, func.name || 'A page script', () =>
    chrome.scripting.executeScript({ target: { tabId }, world, func, args })
  );
  const result = frames?.[0]?.result ?? undefined;
  return withoutSecret(tabId, result, held);
}

/** Holds aside binary `{ base64, mimeType }` blobs so IPC never copies megabytes of images or PDFs through the page. */
function detachBinary(value: unknown, kept: { target: Record<string, unknown>; base64: string }[]): unknown {
  if (Array.isArray(value)) return value.map((item) => detachBinary(item, kept));
  if (!value || typeof value !== 'object') return value;
  const copy: Record<string, unknown> = {};
  const obj = value as Record<string, unknown>;
  const hasBinary = typeof obj.base64 === 'string' && typeof obj.mimeType === 'string';
  for (const [k, v] of Object.entries(obj)) {
    if (hasBinary && k === 'base64') copy[k] = '';
    else copy[k] = detachBinary(v, kept);
  }
  if (hasBinary) kept.push({ target: copy, base64: obj.base64 as string });
  return copy;
}

function attachBinary(value: unknown, orig: unknown): unknown {
  if (Array.isArray(value) && Array.isArray(orig)) return value.map((item, i) => attachBinary(item, orig[i]));
  if (!value || typeof value !== 'object' || !orig || typeof orig !== 'object') return value;
  const v = value as Record<string, unknown>;
  const o = orig as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const hasBinary = typeof o.base64 === 'string' && typeof o.mimeType === 'string';
  for (const [k, item] of Object.entries(v)) {
    out[k] = hasBinary && k === 'base64' ? o.base64 : attachBinary(item, o[k]);
  }
  return out;
}

export const QUICK_CHECK_MS = 800;

let dialogOpen: (tabId: number) => boolean = () => false;
/** Tabs that just failed a quick check inside the current call, so the exit pass does not wait on them a second time. */
const unresponsiveAt = new Map<number, number>();

export function setDialogCheck(check: (tabId: number) => boolean) {
  dialogOpen = check;
}

export const hasOpenDialog = (tabId: number) => dialogOpen(tabId);
export const recentlyUnresponsive = (tabId: number) => Date.now() - (unresponsiveAt.get(tabId) ?? 0) < 500;

/** For everything that comes from a page: it may show the value a person typed anywhere, and only that very document knows it. */
export async function withoutSecret<Result>(tabId: number, result: Result, held?: string, timeoutMs?: number): Promise<Result> {
  await loadPageMarks();
  held ??= heldDocument(tabId);
  if (!held || !result) return result;
  if (dialogOpen(tabId)) throw new Error('The page is showing a dialog and cannot check the answer.');
  const kept: { target: Record<string, unknown>; base64: string }[] = [];
  const payload = typeof result === 'object' ? detachBinary(result, kept) : result;
  const target = { tabId, documentIds: [held] };
  const clean = () => chrome.scripting.executeScript({ target, func: hideInResult, args: [payload] });
  const frames = await inTab(tabId, 'Checking the answer of the page', clean, timeoutMs).catch(() => null);
  if (!frames?.[0]?.result) throw new Error('The action ran, but the page changed before its answer could be checked for the value the person typed. Look at the page again.');
  unresponsiveAt.delete(tabId);
  const checked = frames[0].result;
  return (kept.length ? attachBinary(checked, result) : checked) as Result;
}

/** For a tab in an answer: its title and address come from Chrome, so its page has not looked at them yet. */
export const tabWithoutSecret = <Tab extends { title: string; url: string }>(
  tabId: number,
  tab: Tab,
  timeoutMs = QUICK_CHECK_MS,
  onFallback?: () => void
): Promise<Tab> =>
  withoutSecret(tabId, tab, undefined, timeoutMs).catch(() => {
    unresponsiveAt.set(tabId, Date.now());
    onFallback?.();
    return {
      ...tab,
      title: tab.title ? REDACTED : '',
      url: tab.url ? addressForLog(tabId, tab.url) : '',
    };
  });

/** For what Chrome keeps of all pages, as its history: those that hold a value now are among them. */
export async function withoutAnySecret<Result>(result: Result, timeoutMs = QUICK_CHECK_MS): Promise<{ checked: boolean; result: Result }> {
  await loadPageMarks();
  const tabs = tabsWithSecret();
  if (tabs.length === 0) return { checked: true, result };
  if (tabs.some(dialogOpen)) return { checked: false, result };
  const deadline = Date.now() + timeoutMs;
  let current = result;
  for (const tabId of tabs) {
    const left = deadline - Date.now();
    if (left <= 0) {
      unresponsiveAt.set(tabId, Date.now());
      return { checked: false, result };
    }
    try {
      current = await withoutSecret(tabId, current, undefined, left);
    } catch {
      unresponsiveAt.set(tabId, Date.now());
      return { checked: false, result };
    }
  }
  return { checked: true, result: current };
}

/** Final exit check for session-level answers against every secret tab that can answer without stalling. */
export async function withoutResponsiveSecrets<Result>(result: Result, timeoutMs = QUICK_CHECK_MS): Promise<Result> {
  await loadPageMarks();
  const tabs = tabsWithSecret().filter((tabId) => !dialogOpen(tabId) && !recentlyUnresponsive(tabId));
  if (tabs.length === 0 || !result) return result;
  const deadline = Date.now() + timeoutMs;
  let current = result;
  for (const tabId of tabs) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    current = await withoutSecret(tabId, current, undefined, left).catch(() => {
      unresponsiveAt.set(tabId, Date.now());
      return current;
    });
  }
  return current;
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

/** Not on a page that holds what a person typed: components keep it under any name, and long texts are cut there. */
export async function frameworkOf(tabId: number, mark: string, secret: PageSecret): Promise<{ framework?: NsmFrameworkInfo; componentNote?: string }> {
  const notRead = (why: string) => ({ componentNote: `The React, Vue or Svelte component was not read: ${why}` });
  if (heldDocument(tabId)) return notRead('the page holds a value that the person typed, and a component may show it.');
  return runInPageWorld(tabId, inspectFramework, mark, secret).then((info) => (info ? { framework: hideMembers(info) } : {}), (err: Error) => notRead(err.message));
}
