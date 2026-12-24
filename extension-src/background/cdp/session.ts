import { removeForeignExtensionFrames } from '../../page/foreign-frames.ts';
import { assertNoQuestion } from '../page-questions.ts';
import { assertPage, holderOf, inTab, putBack, withTimeout } from '../running-call.ts';
import { HeldState } from './held-state.ts';

const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : String(err));

/** The parameters of a CDP event or command; each reader names the fields it needs. */
export type CdpParams = Record<string, unknown>;
type EventListener = (method: string, params: CdpParams, tabId: number | undefined) => void;
type TabListener = (tabId: number) => void;

/** Owns chrome.debugger: attaching, sending commands and handing events to the modules of cdp/. */
export class CdpSession {
  readonly attachedTabs = new Set<number>();
  /** Why a page may not be shown to an agent, or null. */
  closedSite: (tab: chrome.tabs.Tab) => string | null = () => null;
  /** Synchronous check of a URL in `tabId` (no chrome.tabs.get). */
  closedUrl: (tabId: number, url: string) => string | null = () => null;
  /** Resolves `about:blank` in `tabId` to its opener URL synchronously (for log attribution at arrival). */
  resolveUrl: (tabId: number, url: string) => string = (_tabId, url) => url;
  /** Whether a session may read a console/network log entry from `url` (optionally hosted in `hostPageUrl` or targeting `targetUrls`). */
  canReadLog: (sessionId: string, tabId: number, url: string, hostPageUrl?: string, targetUrls?: string[]) => boolean = () => true;
  /** The person is asked before a dangerous button is pressed. */
  asksBeforeRisk = () => true;
  readonly held = new HeldState();
  private readonly usedAt = new Map<number, number>();
  private readonly attachPromises = new Map<number, Promise<void>>();
  private readonly autoMutedTabs = new Set<number>();
  private readonly mainUrls = new Map<number, string>();
  private readonly mainFrameIds = new Map<number, string>();
  private readonly navigatingFrames = new Map<number, Set<string>>();
  private readonly navigatingDocRequests = new Map<number, Map<string, string>>();
  private readyPromise: Promise<void> | null = null;
  private readyLoader: (() => Promise<unknown>) | null = null;
  private isReady = true;
  private readonly queuedEvents: { method: string; params: CdpParams; tabId: number | undefined }[] = [];
  private readonly eventListeners: EventListener[] = [];
  private readonly closedListeners: TabListener[] = [];
  private readonly detachedListeners: TabListener[] = [];

  constructor() {
    if (typeof chrome === 'undefined' || !chrome.debugger) return;

    chrome.debugger.onDetach?.addListener((source) => {
      if (source && typeof source.tabId === 'number') {
        this.left(source.tabId);
        this.restoreMuteIfNeeded(source.tabId);
      }
    });

    chrome.tabs?.onRemoved?.addListener((tabId) => {
      this.attachedTabs.delete(tabId);
      this.autoMutedTabs.delete(tabId);
      this.usedAt.delete(tabId);
      this.mainUrls.delete(tabId);
      this.mainFrameIds.delete(tabId);
      this.navigatingFrames.delete(tabId);
      this.navigatingDocRequests.delete(tabId);
      this.held.tabClosed(tabId);
      for (const listener of this.closedListeners) listener(tabId);
    });

    chrome.debugger.onEvent?.addListener((source, method, params) => {
      const eventParams = (params || {}) as CdpParams;
      if (!this.isReady) {
        if (this.queuedEvents.length < 2000) this.queuedEvents.push({ method, params: eventParams, tabId: source?.tabId });
        void this.beginReady();
        return;
      }
      this.dispatchEvent(method, eventParams, source?.tabId);
    });
  }

  /** Holds debugger events and attaches until sessions and settings have loaded after a service worker restart. */
  waitUntilReady(load: () => Promise<unknown>): void {
    this.isReady = false;
    this.readyLoader = load;
    this.readyPromise = null;
  }

  private beginReady(): Promise<void> | null {
    if (this.isReady) return null;
    if (!this.readyPromise && this.readyLoader) {
      const load = this.readyLoader;
      const p: Promise<void> = Promise.resolve()
        .then(load)
        .then(
          () => undefined,
          () => undefined
        )
        .finally(() => {
          if (this.readyPromise !== p) return;
          this.isReady = true;
          this.readyPromise = null;
          while (this.queuedEvents.length > 0) {
            const ev = this.queuedEvents.shift()!;
            this.dispatchEvent(ev.method, ev.params, ev.tabId);
          }
        });
      this.readyPromise = p;
    }
    return this.readyPromise;
  }

  /** Latest main-frame URL known from debugger events (or initial tab attach), synchronous. */
  mainUrl(tabId: number): string {
    return this.mainUrls.get(tabId) || '';
  }

  mainFrameIdOf(tabId: number): string | undefined {
    return this.mainFrameIds.get(tabId);
  }

  /** True between the start of a main-frame navigation and the new document's frameNavigated. */
  isNavigating(tabId: number): boolean {
    return (this.navigatingFrames.get(tabId)?.size ?? 0) > 0;
  }

  private markNavigating(tabId: number, frameId?: string, requestId?: string) {
    const key = frameId || '';
    let frames = this.navigatingFrames.get(tabId);
    if (!frames) {
      frames = new Set();
      this.navigatingFrames.set(tabId, frames);
    }
    frames.add(key);
    if (requestId) {
      let reqs = this.navigatingDocRequests.get(tabId);
      if (!reqs) {
        reqs = new Map();
        this.navigatingDocRequests.set(tabId, reqs);
      }
      if (reqs.size >= 64) reqs.delete(reqs.keys().next().value!);
      reqs.set(requestId, key);
    }
  }

  private clearNavigatingFrame(tabId: number, frameId?: string) {
    if (!frameId) {
      this.navigatingFrames.delete(tabId);
      this.navigatingDocRequests.delete(tabId);
      return;
    }
    const frames = this.navigatingFrames.get(tabId);
    if (frames) {
      frames.delete(frameId);
      if (frames.size === 0) this.navigatingFrames.delete(tabId);
    }
  }

  private trackNavigation(tabId: number, method: string, params: CdpParams) {
    const mainId = this.mainFrameIds.get(tabId);
    if (method === 'Page.frameStartedLoading' || method === 'Page.frameRequestedNavigation' || method === 'Page.frameStartedNavigating') {
      const frameId = params.frameId as string | undefined;
      if (!frameId || !mainId || frameId === mainId) this.markNavigating(tabId, frameId);
      return;
    }
    if (method === 'Network.requestWillBeSent') {
      const { type, requestId, loaderId, frameId } = params as { type?: string; requestId?: string; loaderId?: string; frameId?: string };
      if (type === 'Document' && (!frameId || !mainId || frameId === mainId) && (loaderId === requestId || (frameId && frameId === mainId))) {
        this.markNavigating(tabId, frameId, requestId);
      }
      return;
    }
    if (method === 'Network.loadingFailed') {
      const requestId = params.requestId as string | undefined;
      const reqs = this.navigatingDocRequests.get(tabId);
      if (requestId && reqs?.has(requestId)) {
        const fid = reqs.get(requestId)!;
        reqs.delete(requestId);
        if (this.mainUrls.has(tabId)) this.clearNavigatingFrame(tabId, fid || undefined);
      }
      return;
    }
    if (method === 'Page.frameNavigated') {
      const { frame } = params as { frame?: { id?: string; url?: string; parentId?: string } };
      if (!frame) return;
      if (frame.parentId) {
        if (frame.id) this.clearNavigatingFrame(tabId, frame.id);
        return;
      }
      if (frame.id) this.mainFrameIds.set(tabId, frame.id);
      if (typeof frame.url === 'string') this.mainUrls.set(tabId, frame.url);
      this.clearNavigatingFrame(tabId);
      return;
    }
    if (method === 'Page.frameDetached') {
      const frameId = params.frameId as string | undefined;
      if (frameId) this.clearNavigatingFrame(tabId, frameId);
      return;
    }
    if (method === 'Page.navigatedWithinDocument') {
      const { frameId, url } = params as { frameId?: string; url?: string };
      if (url && (!mainId || !frameId || frameId === mainId)) this.mainUrls.set(tabId, url);
      return;
    }
    if (method === 'Page.frameStoppedLoading') {
      const frameId = params.frameId as string | undefined;
      if (this.mainUrls.has(tabId)) {
        if (!frameId || (mainId && frameId === mainId)) this.clearNavigatingFrame(tabId);
        else this.clearNavigatingFrame(tabId, frameId);
      }
      return;
    }
    if ((method === 'Page.loadEventFired' || method === 'Page.domContentEventFired') && this.mainUrls.has(tabId)) {
      this.clearNavigatingFrame(tabId);
    }
  }

  private dispatchEvent(method: string, params: CdpParams, tabId: number | undefined) {
    if (typeof tabId === 'number') this.trackNavigation(tabId, method, params);
    for (const listener of this.eventListeners) listener(method, params, tabId);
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

  private left(tabId: number) {
    this.attachedTabs.delete(tabId);
    this.usedAt.delete(tabId);
    this.mainUrls.delete(tabId);
    this.mainFrameIds.delete(tabId);
    this.navigatingFrames.delete(tabId);
    this.navigatingDocRequests.delete(tabId);
    for (const listener of this.detachedListeners) listener(tabId);
    this.held.drop(tabId);
  }

  /** An attachment outlives the service worker that made it. Whatever it kept is unknown to this one, so it starts anew. */
  async detachLeftovers(): Promise<void> {
    const targets = await chrome.debugger.getTargets().catch(() => []);
    // Chrome refuses to end the attachment of somebody else.
    await Promise.allSettled(targets.flatMap(({ tabId, attached }) => (attached && tabId && !this.attachedTabs.has(tabId) ? [chrome.debugger.detach({ tabId })] : [])));
  }

  async ensureAttached(tabId: number): Promise<void> {
    const wait = this.beginReady();
    if (wait) await wait;
    this.usedAt.set(tabId, Date.now());
    if (this.attachedTabs.has(tabId)) return;
    if (this.attachPromises.has(tabId)) {
      return this.attachPromises.get(tabId);
    }

    const promise = (async () => {
      try {
        await withTimeout('Attaching the debugger', 10_000, chrome.debugger.attach({ tabId }, '1.3'));
      } catch (err) {
        const msg = messageOf(err);
        // Chrome says so only about an attachment of this extension: one from before a restart of the service worker.
        if (/already attached/i.test(msg)) {
          await chrome.debugger.detach({ tabId });
          await chrome.debugger.attach({ tabId }, '1.3');
        } else if (msg.includes('chrome-extension://')) {
          await this.stripExtensionInterference(tabId);
        } else {
          throw err;
        }
      }

      this.attachedTabs.add(tabId);

      // Mute background tab before enabling focus emulation so video/audio doesn't autoplay audibly
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab?.url && !this.mainUrls.has(tabId)) this.mainUrls.set(tabId, tab.url);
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
    this.left(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
  }

  /** The tabs nobody has needed the debugger on for `idleMs`, apart from `busy`. */
  protected unusedTabs(idleMs: number, busy: Set<number>): number[] {
    const since = Date.now() - idleMs;
    return [...this.attachedTabs].filter((tabId) => !busy.has(tabId) && !holderOf(tabId) && (this.usedAt.get(tabId) ?? 0) <= since);
  }

  /** Fails when the call that holds the tab stops, a dialog opens or `timeoutMs` passes. */
  async sendCommand<T = unknown>(tabId: number, method: string, params: CdpParams = {}, timeoutMs?: number): Promise<T> {
    // A key that is down has to come up again, wherever the page has gone.
    if (method.startsWith('Input.') && params.type !== 'keyUp') {
      await assertPage(tabId);
      assertNoQuestion(tabId);
    }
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
        this.left(tabId);
        await this.ensureAttached(tabId);
        return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
      }
      throw err;
    }
  }
}
