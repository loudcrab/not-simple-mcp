import { removeForeignExtensionFrames } from '../../page/foreign-frames.ts';
import { assertNoQuestion } from '../page-questions.ts';
import { inTab, putBack, withTimeout } from '../running-call.ts';

const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : String(err));

/** The parameters of a CDP event or command; each reader names the fields it needs. */
export type CdpParams = Record<string, unknown>;
type EventListener = (method: string, params: CdpParams, tabId: number | undefined) => void;
type TabListener = (tabId: number) => void;

/** Owns chrome.debugger: attaching, sending commands and handing events to the modules of cdp/. */
export class CdpSession {
  readonly attachedTabs = new Set<number>();
  private readonly attachPromises = new Map<number, Promise<void>>();
  private readonly autoMutedTabs = new Set<number>();
  private readonly eventListeners: EventListener[] = [];
  private readonly closedListeners: TabListener[] = [];
  private readonly detachedListeners: TabListener[] = [];
  private readonly attachSteps: ((tabId: number) => Promise<unknown>)[] = [];

  constructor() {
    if (typeof chrome === 'undefined' || !chrome.debugger) return;

    chrome.debugger.onDetach?.addListener((source) => {
      if (source && typeof source.tabId === 'number') {
        this.attachedTabs.delete(source.tabId);
        for (const listener of this.detachedListeners) listener(source.tabId);
        this.restoreMuteIfNeeded(source.tabId);
      }
    });

    chrome.tabs?.onRemoved?.addListener((tabId) => {
      this.attachedTabs.delete(tabId);
      this.autoMutedTabs.delete(tabId);
      for (const listener of this.closedListeners) listener(tabId);
    });

    chrome.debugger.onEvent?.addListener((source, method, params) => {
      for (const listener of this.eventListeners) listener(method, (params || {}) as CdpParams, source?.tabId);
    });
  }

  onEvent(listener: EventListener): void {
    this.eventListeners.push(listener);
  }

  onTabEvent(listener: (tabId: number, method: string, params: CdpParams) => void): void {
    this.onEvent((method, params, tabId) => {
      if (typeof tabId === 'number') listener(tabId, method, params);
    });
  }

  /** The tab is gone: drop everything kept for it. */
  onTabClosed(listener: TabListener): void {
    this.closedListeners.push(listener);
  }

  onDetached(listener: TabListener): void {
    this.detachedListeners.push(listener);
  }

  /** Runs at the end of every attach, before the command that needed it. */
  onAttach(step: (tabId: number) => Promise<unknown>): void {
    this.attachSteps.push(step);
  }

  async ensureAttached(tabId: number): Promise<void> {
    if (this.attachedTabs.has(tabId)) return;
    if (this.attachPromises.has(tabId)) {
      return this.attachPromises.get(tabId);
    }

    const promise = (async () => {
      try {
        await withTimeout('Attaching the debugger', 10_000, chrome.debugger.attach({ tabId }, '1.3'));
      } catch (err) {
        const msg = messageOf(err);
        if (
          (msg.includes('Already attached') || msg.includes('already attached')) &&
          !/another debugger/i.test(msg)
        ) {
          this.attachedTabs.add(tabId);
          return;
        }
        if (msg.includes('chrome-extension://')) {
          await this.stripExtensionInterference(tabId);
        } else {
          throw err;
        }
      }

      this.attachedTabs.add(tabId);

      // Mute background tab before enabling focus emulation so video/audio doesn't autoplay audibly
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab && !tab.active && !tab.mutedInfo?.muted) {
          await chrome.tabs.update(tabId, { muted: true });
          this.autoMutedTabs.add(tabId);
        }
      } catch {}

      await Promise.allSettled(
        (
          [
            ['Runtime.enable', {}],
            ['Network.enable', { maxPostDataSize: 65536 }],
            ['Page.enable', {}],
            ['DOM.enable', {}],
            ['Performance.enable', {}],
            ['Emulation.setFocusEmulationEnabled', { enabled: true }],
          ] as const
        ).map(([method, params]) =>
          withTimeout(method, 5000, chrome.debugger.sendCommand({ tabId }, method, params as CdpParams))
        )
      );

      for (const step of this.attachSteps) await step(tabId);
    })();

    this.attachPromises.set(tabId, promise);
    try {
      await promise;
    } finally {
      this.attachPromises.delete(tabId);
    }
  }

  private async stripExtensionInterference(tabId: number) {
    const myOrigin = `chrome-extension://${chrome.runtime.id}`;
    await chrome.scripting
      .executeScript({
        target: { tabId, allFrames: true },
        injectImmediately: true,
        args: [myOrigin],
        func: removeForeignExtensionFrames,
      })
      .catch(() => {});

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      await new Promise((r) => setTimeout(r, 75 * (attempt + 1)));
      try {
        await chrome.debugger.attach({ tabId }, '1.3');
        return;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('Failed to attach debugger after stripping extension iframes');
  }

  private async restoreMuteIfNeeded(tabId: number) {
    if (this.autoMutedTabs.has(tabId)) {
      this.autoMutedTabs.delete(tabId);
      await chrome.tabs.update(tabId, { muted: false }).catch(() => {});
    }
  }

  async detach(tabId: number): Promise<void> {
    await this.restoreMuteIfNeeded(tabId);
    if (!this.attachedTabs.has(tabId)) return;
    this.attachedTabs.delete(tabId);
    for (const listener of this.detachedListeners) listener(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
  }

  /** Fails when the call that holds the tab stops, a dialog opens or `timeoutMs` passes. */
  async sendCommand<T = unknown>(tabId: number, method: string, params: CdpParams = {}, timeoutMs?: number): Promise<T> {
    if (method.startsWith('Input.')) assertNoQuestion(tabId);
    return inTab(tabId, method, () => this.sendRaw<T>(tabId, method, params), timeoutMs);
  }

  /** Undoes a setting of the page, also after a stop. Once the debugger is gone Chrome has undone it, and it must not come back for this. */
  async undo(tabId: number, method: string, params: CdpParams = {}): Promise<void> {
    if (this.attachedTabs.has(tabId)) await putBack(tabId, this.sendRaw(tabId, method, params));
  }

  /** For answering a dialog: runs whatever state the call that opened it is in. */
  async sendRaw<T = unknown>(tabId: number, method: string, params: CdpParams = {}): Promise<T> {
    await this.ensureAttached(tabId);
    try {
      return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
    } catch (err) {
      if (/not attached/i.test(messageOf(err))) {
        this.attachedTabs.delete(tabId);
        await this.ensureAttached(tabId);
        return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
      }
      throw err;
    }
  }
}
