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
  private readonly screencasts = new Map<number, { active: boolean; format: string }>();
  /** Stopped, and not given to the agent yet. */
  private readonly finished = new Map<number, ReturnType<Screencast['finish']>>();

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
  forget(tabId: number) {
    this.finished.delete(tabId);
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
    ensureOffscreen: (() => Promise<unknown>) | null = null
  ) {
    if (this.screencasts.has(tabId)) throw new Error(`Tab ${tabId} is already being recorded. Call screencast_stop first.`);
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

    this.screencasts.set(tabId, {
      active: true,
      format: 'jpeg',
    });

    await this.session.sendCommand(tabId, 'Page.startScreencast', {
      format: 'jpeg',
      quality: Math.min(100, Math.max(30, Number(quality || 82))),
      maxWidth: Number(maxWidth || 1280),
      maxHeight: Number(maxHeight || 800),
      everyNthFrame: Math.max(1, Number(everyNthFrame || 1)),
    }).catch((err: unknown) => {
      this.abort(tabId);
      throw err;
    });
    this.forget(tabId);

    return { status: 'screencast_recording', tabId, maxWidth, maxHeight, fps };
  }

  /** A video cannot be made again: when `check` refuses it, the next call gets the same one. */
  async stopScreencast(tabId: number, check: (video: { byteLength: number }) => void = () => {}) {
    // Kept from the first moment: what is forgotten while the video is made does not come back.
    const making = this.finished.get(tabId) ?? this.finish(tabId);
    this.finished.set(tabId, making);
    const video = await making;
    check(video);
    this.finished.delete(tabId);
    return video;
  }

  private async finish(tabId: number) {
    const sc = this.screencasts.get(tabId);
    if (!sc) {
      throw new Error(`No active screencast recording on tab ${tabId}`);
    }
    sc.active = false;
    await this.session.sendCommand(tabId, 'Page.stopScreencast', {}).catch(() => {});
    this.screencasts.delete(tabId);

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
