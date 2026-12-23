import type { CDPDebuggerManager } from './cdp-manager.ts';

type Cdp = Pick<CDPDebuggerManager, 'attachedTabs' | 'beforeUnloadState' | 'ensureAttached' | 'detach'>;

const CLOSE_TIMEOUT_MS = 3000;

/**
 * Closes a tab and says whether it is gone. A page with unsaved changes answers with a beforeunload dialog,
 * and then chrome.tabs.remove never settles: the dialog is dismissed, so the tab and its data stay.
 */
export async function closeTab(cdp: Cdp, tabId: number, timeoutMs = CLOSE_TIMEOUT_MS): Promise<boolean> {
  const wasAttached = cdp.attachedTabs.has(tabId);
  // Without the debugger the dialog waits for the person, and the timeout below reports the tab as open.
  await cdp.ensureAttached(tabId).catch(() => {});
  const unload = { force: false, triggered: false, message: '' };
  cdp.beforeUnloadState.set(tabId, unload);
  try {
    let settled = false;
    chrome.tabs.remove(tabId).catch(() => {}).finally(() => (settled = true));
    const deadline = Date.now() + timeoutMs;
    while (!settled && !unload.triggered && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    const closed = !unload.triggered && !(await chrome.tabs.get(tabId).catch(() => null));
    if (!closed && !wasAttached) await cdp.detach(tabId);
    return closed;
  } finally {
    cdp.beforeUnloadState.delete(tabId);
  }
}
