import { hasAccessibilityTree } from '../../page/read.ts';
import { runInPage } from '../in-page.ts';
import { holderOf } from '../running-call.ts';

export const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : String(err));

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
  await chrome.scripting
    .executeScript({
      target: { tabId },
      world: 'MAIN',
      files: ['content/accessibility-tree.js'],
    })
    .catch(() => {});
}

export async function ensureVisualIndicator(tabId: number) {
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) return;
  await chrome.scripting
    .executeScript({
      target: { tabId },
      files: ['shared/i18n.js', 'content/cursor-motion.js', 'content/agent-visual-indicator.js'],
    })
    .catch(() => {});
}
