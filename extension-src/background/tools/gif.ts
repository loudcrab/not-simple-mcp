import type { ToolArgs } from '../../../protocol/tools/index.ts';
import type { GifFrame } from '../../shared/messages.ts';
import type { CDPDebuggerManager } from '../cdp-manager.ts';
import type { TabGroupManager } from '../tab-group-manager.ts';
import { askOffscreen } from '../to-page.ts';
import { messageOf } from './page-scripts.ts';

interface EncodedGif {
  base64: string;
  frameCount: number;
  width: number;
  height: number;
  byteLength: number;
}

// The frames go to the encoder in one message, and Chrome refuses one over 64 MB.
const MAX_CHARS = 40 * 1024 * 1024;

interface Recording {
  active: boolean;
  sessionId: string;
  frames: GifFrame[];
  chars: number;
  missed: number;
  /** What to know about its frames, and why some are not there. */
  notes: Set<string>;
}

const noteOn = ({ missed, notes }: Recording) => {
  const full = missed ? [`The recording is full: ${missed} later steps are missing. Record a shorter flow, or export in parts.`] : [];
  return full.length || notes.size ? { note: [...full, ...notes].join(' ') } : {};
};

const withoutFrame = (err: unknown) => `Some steps have no frame. ${messageOf(err)}`;

const frameOf = (
  shot: { dataUrl: string },
  delay: number,
  label: string,
  coordinate: number[] | null = null,
  startCoordinate: number[] | null = null
): GifFrame => ({ dataUrl: shot.dataUrl, timestamp: Date.now(), delay, coordinate, startCoordinate, label });

export class GifRecorder {
  private readonly gifRecorders = new Map<number, Recording>();
  /** For the page that shows them. In memory, because the storage of the extension ends at 10 MB. */
  private readonly exported = new Map<string, { base64: string; filename: string }>();

  constructor(
    private readonly cdp: CDPDebuggerManager,
    private readonly ensureOffscreen: () => Promise<unknown>,
    private readonly tabGroups?: TabGroupManager
  ) {
    cdp.onTabClosed?.((tabId) => this.forget(tabId));
    // Moving a tab into another group (or out of its group) ends the recording so the next agent cannot take it over.
    globalThis.chrome?.tabs?.onUpdated?.addListener((tabId, { groupId }) => {
      if (groupId !== undefined) this.forget(tabId);
    });
  }

  /** Adds a frame when this tab is being recorded by this session. */
  async record(
    tabId: number,
    { label, coordinate, startCoordinate }: { label: string; coordinate?: number[]; startCoordinate?: number[] },
    sessionId?: string
  ) {
    const rec = this.gifRecorders.get(tabId);
    if (!rec || !rec.active || (sessionId && rec.sessionId !== sessionId)) return;
    if (rec.missed) {
      rec.missed++;
      return;
    }
    try {
      const shot = await this.cdp.captureScreenshot(tabId, { format: 'png' });
      if (this.gifRecorders.get(tabId) !== rec || !rec.active) return;
      if (rec.chars + shot.dataUrl.length > MAX_CHARS) {
        rec.missed++;
        return;
      }
      rec.chars += shot.dataUrl.length;
      rec.frames.push(frameOf(shot, 850, label, coordinate, startCoordinate));
      if (shot.note) rec.notes.add(shot.note);
    } catch (err) {
      if (this.gifRecorders.get(tabId) === rec) rec.notes.add(withoutFrame(err));
    }
  }

  /** Once: the page keeps it from then on. */
  take(gifId: string) {
    const gif = this.exported.get(gifId);
    this.exported.delete(gifId);
    return gif ?? null;
  }

  forget(tabId: number, sessionId?: string) {
    if (sessionId === undefined || this.gifRecorders.get(tabId)?.sessionId === sessionId) {
      this.gifRecorders.delete(tabId);
    }
  }

  async handle(tabId: number, args: ToolArgs<'gif_creator'>, sessionId = 'default') {
    const action = args.action;
    if (action === 'start_recording') {
      const shot = await this.cdp.captureScreenshot(tabId, { format: 'png' });
      this.gifRecorders.set(tabId, {
        active: true,
        sessionId,
        frames: [frameOf(shot, 900, 'Start recording')],
        chars: shot.dataUrl.length,
        missed: 0,
        notes: new Set(shot.note ? [shot.note] : []),
      });
      return { status: 'recording_started', tabId, frameCount: 1 };
    }

    if (action === 'stop_recording') {
      const rec = this.gifRecorders.get(tabId);
      if (!rec || rec.sessionId !== sessionId) return { status: 'not_recording', frameCount: 0 };
      const shot = await this.cdp.captureScreenshot(tabId, { format: 'png' }).catch((err) => void rec.notes.add(withoutFrame(err)));
      if (this.gifRecorders.get(tabId) !== rec) return { status: 'not_recording', frameCount: 0 };
      if (shot) {
        rec.frames.push(frameOf(shot, 1100, 'Completed'));
        if (shot.note) rec.notes.add(shot.note);
      }
      rec.active = false;
      return { status: 'recording_stopped', tabId, frameCount: rec.frames.length, ...noteOn(rec) };
    }

    if (action === 'clear') {
      this.forget(tabId, sessionId);
      return { status: 'cleared', tabId };
    }

    if (action === 'export') {
      const rec = this.gifRecorders.get(tabId);
      if (!rec || rec.sessionId !== sessionId || rec.frames.length === 0) {
        throw new Error('No GIF frames recorded for this tab. Call start_recording first.');
      }
      await this.ensureOffscreen();
      const filename = args.filename || `not-simple-mcp-${Date.now()}.gif`;

      const encoded = await askOffscreen<EncodedGif>({
        type: 'GENERATE_GIF',
        frames: rec.frames,
        options: args.options || {},
      });

      if (!encoded || !encoded.success) {
        throw new Error(encoded?.error || 'GIF encoding failed in offscreen document');
      }
      if (this.gifRecorders.get(tabId) !== rec) {
        throw new Error('No GIF frames recorded for this tab. Call start_recording first.');
      }

      if (args.download !== false) {
        const gifId = `gif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        this.exported.set(gifId, { base64: encoded.base64, filename });
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        const viewerUrl = chrome.runtime.getURL(`gif_viewer.html?id=${encodeURIComponent(gifId)}`);
        if (this.tabGroups?.openOwnTab) {
          await this.tabGroups.openOwnTab(sessionId, viewerUrl, {
            windowId: tab?.windowId,
            groupId: tab?.groupId,
            active: false,
          });
        } else {
          const viewerTab = await chrome.tabs.create({
            url: viewerUrl,
            windowId: tab?.windowId,
            active: false,
          });
          if (tab?.groupId && tab.groupId !== -1) {
            await chrome.tabs.group({ tabIds: [viewerTab.id as number], groupId: tab.groupId }).catch(() => {});
          }
        }
      }

      return {
        status: 'exported',
        filename,
        frameCount: encoded.frameCount,
        width: encoded.width,
        height: encoded.height,
        byteLength: encoded.byteLength,
        ...noteOn(rec),
        base64: args.includeBase64 ? encoded.base64 : undefined,
      };
    }

    throw new Error(`Unknown gif_creator action: ${action}`);
  }
}
