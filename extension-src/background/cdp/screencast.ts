import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { askOffscreen } from '../to-page.ts';
import type { CdpParams, CdpSession } from './session.ts';

interface EncodedVideo {
  byteLength: number;
  width: number;
  height: number;
  frameCount: number;
  durationMs: number;
  base64: string;
}

/** Tab video: CDP frames go to the encoder in the offscreen document. */
export class Screencast {
  private readonly session: CdpSession;
  private readonly screencasts = new Map<number, { active: boolean; format: string; sessionId: string }>();
  /** Stopped, and not given to its session yet. */
  private readonly finished = new Map<number, Map<string, ReturnType<Screencast['finish']>>>();

  constructor(session: CdpSession) {
    this.session = session;
    session.onTabEvent((tabId, method, params) => {
      if (method === 'Page.screencastFrame' && params.data) void this.forwardFrame(tabId, params).catch(() => {});
    });
    session.held.register('screen recording', this.screencasts, (tabId) => this.abort(tabId));
    session.onTabClosed((tabId) => this.forget(tabId));
    // In another group it can be the tab of another agent. Out of all groups: see TabGroupManager.
    globalThis.chrome?.tabs?.onUpdated?.addListener((tabId, { groupId = -1 }) => {
      if (groupId === -1) return;
      this.forget(tabId);
      if (!this.screencasts.has(tabId)) return;
      this.abort(tabId);
      session.sendCommand(tabId, 'Page.stopScreencast', {}).catch(() => {});
    });
  }

  /** A finished video needs no debugger, so it outlives a pause. The next agent on this tab must not get it. */
  forget(tabId: number, sessionId?: string) {
    if (sessionId === undefined) {
      this.finished.delete(tabId);
      return;
    }
    const bySession = this.finished.get(tabId);
    if (!bySession) return;
    bySession.delete(sessionId);
    if (bySession.size === 0) this.finished.delete(tabId);
  }

  private async forwardFrame(tabId: number, params: CdpParams) {
    const sc = this.screencasts.get(tabId);
    const ack = () =>
      chrome.debugger
        .sendCommand({ tabId }, 'Page.screencastFrameAck', { sessionId: params.sessionId })
        .catch(() => {});
    if (!sc || !sc.active) return void ack();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (sc.active && tab && !this.session.closedSite(tab)) {
      askOffscreen({ type: 'SCREENCAST_FRAME', tabId, data: params.data as string, format: sc.format }).catch(() => {});
    }
    ack();
  }

  private abort(tabId: number) {
    if (!this.screencasts.delete(tabId)) return;
    askOffscreen({ type: 'SCREENCAST_ABORT', tabId }).catch(() => {});
  }

  async startScreencast(
    tabId: number,
    {
      maxWidth = 1280,
      maxHeight = 800,
      quality = 82,
      fps = 25,
      everyNthFrame = 1,
    }: Partial<ToolArgs<'capture_page'>> = {},
    ensureOffscreen: (() => Promise<unknown>) | null = null,
    sessionId = 'default'
  ) {
    if (this.screencasts.has(tabId)) throw new Error(`Tab ${tabId} is already being recorded. Call screencast_stop first.`);
    const rec = { active: false, format: 'jpeg', sessionId };
    this.screencasts.set(tabId, rec);

    try {
      await this.session.ensureAttached(tabId);
      if (typeof ensureOffscreen === 'function') await ensureOffscreen();

      const enc = await askOffscreen({
        type: 'SCREENCAST_START',
        tabId,
        width: maxWidth,
        height: maxHeight,
        fps,
      });
      if (!enc || !enc.success) {
        throw new Error(enc?.error || 'Failed to initialize offscreen WebM screencast encoder');
      }
      if (this.screencasts.get(tabId) !== rec) {
        askOffscreen({ type: 'SCREENCAST_ABORT', tabId }).catch(() => {});
        throw new Error(`Screencast on tab ${tabId} was aborted before it started`);
      }

      rec.active = true;
      await this.session.sendCommand(tabId, 'Page.startScreencast', {
        format: 'jpeg',
        quality: Math.min(100, Math.max(30, Number(quality || 82))),
        maxWidth: Number(maxWidth || 1280),
        maxHeight: Number(maxHeight || 800),
        everyNthFrame: Math.max(1, Number(everyNthFrame || 1)),
      });
      if (this.screencasts.get(tabId) !== rec) {
        this.session.sendCommand(tabId, 'Page.stopScreencast', {}).catch(() => {});
        throw new Error(`Screencast on tab ${tabId} was aborted before it started`);
      }
    } catch (err) {
      if (this.screencasts.get(tabId) === rec) this.abort(tabId);
      throw err;
    }
    this.forget(tabId, sessionId);

    return { status: 'screencast_recording', tabId, maxWidth, maxHeight, fps };
  }

  /** A video cannot be made again: when `check` refuses it, the next call of its session gets the same one. */
  async stopScreencast(tabId: number, check: (video: { byteLength: number }) => void = () => {}, sessionId = 'default') {
    let bySession = this.finished.get(tabId);
    let making = bySession?.get(sessionId);
    if (!making) {
      const sc = this.screencasts.get(tabId);
      if (!sc || !sc.active || sc.sessionId !== sessionId) {
        throw new Error(`No active screencast recording on tab ${tabId}`);
      }
      // Kept from the first moment: what is forgotten while the video is made does not come back.
      making = this.finish(tabId, sc);
      bySession ??= new Map();
      this.finished.set(tabId, bySession);
      bySession.set(sessionId, making);
    }
    let video: Awaited<ReturnType<Screencast['finish']>>;
    try {
      video = await making;
    } catch (err) {
      if (this.finished.get(tabId)?.get(sessionId) === making) this.forget(tabId, sessionId);
      throw err;
    }
    check(video);
    if (this.finished.get(tabId)?.get(sessionId) === making) this.forget(tabId, sessionId);
    return video;
  }

  private async finish(tabId: number, sc: { active: boolean; format: string; sessionId: string }) {
    sc.active = false;
    await this.session.sendCommand(tabId, 'Page.stopScreencast', {}).catch(() => {});
    if (this.screencasts.get(tabId) === sc) this.screencasts.delete(tabId);

    const encoded = await askOffscreen<EncodedVideo>({
      type: 'SCREENCAST_STOP',
      tabId,
    });
    if (!encoded || !encoded.success) {
      throw new Error(encoded?.error || 'Failed to finalize WebM screencast');
    }
    return {
      status: 'screencast_stopped',
      tabId,
      mimeType: 'video/webm',
      byteLength: encoded.byteLength,
      width: encoded.width,
      height: encoded.height,
      frameCount: encoded.frameCount,
      durationMs: encoded.durationMs,
      base64: encoded.base64,
    };
  }
}
