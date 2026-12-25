import { describeNode, hasAccessibilityTree } from '../../page/read.ts';
import { frameworkOf, injectFiles, runInPage, withMark } from '../in-page.ts';
import { holderOf } from '../running-call.ts';

export const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : String(err));

export const NO_TEXT = 'The page shows no text now: it is hidden, still loading, or drawn as a picture. Use wait_for, or look at a screenshot.';

export async function waitForTabLoad(tabId: number, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    holderOf(tabId)?.throwIfStopped();
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t || t.status === 'complete') return t;
    await new Promise((r) => setTimeout(r, 150));
  }
  return chrome.tabs.get(tabId).catch(() => null);
}

export async function ensureAccessibilityScript(tabId: number) {
  if (await runInPage(tabId, hasAccessibilityTree).catch(() => false)) return;
  await injectFiles(tabId, ['content/accessibility-tree.js']);
  await runInPage(tabId, hasAccessibilityTree).catch(() => {});
}

/** The ref and the framework component of an element the person has picked. */
export const describePicked = (tabId: number, selector: string) =>
  withMark(tabId, async (mark) => {
    const node = await runInPage(tabId, describeNode, selector, mark);
    return node && { ref: node.ref, component: await frameworkOf(tabId, mark, node.secret) };
  }).catch(() => null);

export async function ensureVisualIndicator(tabId: number) {
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) return;
  await injectFiles(tabId, ['shared/i18n.js', 'content/cursor-motion.js', 'content/agent-visual-indicator.js']);
}
