// The extension's own small windows: only the person sees them and uses them.
import type { Approval, Approvals, ApprovalSurface } from './security/approvals.ts';
import { KeyedLock } from './keyed-lock.ts';

const APPROVAL_PAGE = 'approval.html';
const PAGES = [APPROVAL_PAGE, 'protected-input.html'];

/** Tools never list such a tab, share it or take it for the page the person looks at. */
export const isOwnWindow = (tab: chrome.tabs.Tab) => PAGES.some((page) => tab.url?.startsWith(chrome.runtime.getURL(page)));

/** The page the person looks at, also while one of our windows is in front of it. */
export async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || !isOwnWindow(tab)) return tab;
  const { tabs } = await chrome.windows.getLastFocused({ windowTypes: ['normal'], populate: true });
  return tabs?.find((t) => t.active);
}

/** One window for the whole queue. It lies outside of every page, so no page and no tool can cover or press its buttons. */
export class ApprovalWindow implements ApprovalSurface {
  private windowId: number | undefined;
  /** A question may be answered while its window still opens. */
  private readonly inOrder = new KeyedLock<string>();

  constructor(private readonly approvals: Approvals) {}

  registerListeners() {
    chrome.windows.onRemoved.addListener((id) => {
      if (id !== this.windowId) return;
      this.windowId = undefined;
      this.approvals.answerAll('deny');
    });
  }

  show() {
    return this.open({ drawAttention: true });
  }

  /** The person pressed for it in the panel of the page. */
  async bringToFront() {
    if (this.approvals.list().length > 0) await this.open({ focused: true });
  }

  private open(ifOpen: chrome.windows.UpdateInfo) {
    return this.inOrder.run('', async () => {
      // Told first: a click can come as soon as the window is in front.
      if (ifOpen.focused) chrome.runtime.sendMessage({ type: 'APPROVAL_WINDOW_RAISED' }).catch(() => {});
      const open = this.windowId !== undefined && (await chrome.windows.update(this.windowId, ifOpen).catch(() => null));
      if (open) return;
      this.windowId = (await chrome.windows.create({ url: APPROVAL_PAGE, type: 'popup', width: 440, height: 560, focused: true }))?.id;
    });
  }

  hide() {
    return this.inOrder.run('', async () => {
      const id = this.windowId;
      if (id === undefined || this.approvals.list().length > 0) return;
      // Forgotten first: a window closed by us refuses nothing.
      this.windowId = undefined;
      await chrome.windows.remove(id).catch(() => {});
    });
  }
}
