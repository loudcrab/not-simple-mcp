import type { ToolArgs } from '../../../protocol/tools/index.ts';
import type { PageMessage, PickedElement, PickerResult } from '../../shared/messages.ts';
import { withoutSecret } from '../in-page.ts';
import type { RunningCall } from '../running-call.ts';
import { sessionStore } from '../storage.ts';
import { tellPage } from '../to-page.ts';
import { PendingAnswers } from '../pending-answers.ts';
import { forAgent } from '../cdp/image.ts';
import { onlyForFile, type ToolContext } from './context.ts';
import { describePicked, ensureAccessibilityScript, ensureVisualIndicator, messageOf } from './page-scripts.ts';

export interface UserPick {
  /** The agent that asked for it; none when the person picked something on their own, for any agent. */
  sessionId?: string;
  tabId: number;
  mode: string;
  status: string;
  ts: number;
  element?: PickedElement;
  imageId?: string;
  region?: number[];
  imageSize?: number[];
  cssPerPixel?: number;
  base64?: string;
  mimeType?: string;
  /** What to know about the picture, or why there is none. */
  note?: string;
}

export class PickerTools {
  readonly pickers = new PendingAnswers<PickerResult>();
  private lastUserPick?: UserPick;

  constructor(private readonly ctx: ToolContext) {}

  async last(): Promise<UserPick | null> {
    this.lastUserPick ??= (await sessionStore.get('nsmLastPick')).nsmLastPick;
    return this.lastUserPick ?? null;
  }

  /** The last pick meant for this agent. */
  async lastPick(sessionId: string) {
    const pick = await this.last();
    const isMeant = pick && (pick.sessionId === undefined || pick.sessionId === sessionId);
    return { status: isMeant ? 'ok' : 'empty', lastPick: isMeant ? pick : null };
  }

  /** Without a session the person has started the picker, on the tab they are looking at. */
  async pick(targetTabId: number, args: Omit<ToolArgs<'pick_from_page'>, 'tabId'>, sessionId?: string, call?: RunningCall) {
    const mode = args.mode === 'region' ? 'region' : 'element';
    await chrome.tabs.update(targetTabId, { active: true }).catch(() => {});
    await ensureAccessibilityScript(targetTabId);
    await ensureVisualIndicator(targetTabId);
    this.ctx.playSound('action_required');

    const requestId = `pick_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const timeoutMs = Math.min(600, Math.max(15, Number(args.timeoutSec || 180))) * 1000;
    const session = sessionId === undefined ? undefined : this.ctx.tabGroups.sessions.get(sessionId);

    const answer = this.pickers.wait(requestId, timeoutMs, { status: 'timeout', mode }, call);
    chrome.tabs
      .sendMessage(targetTabId, {
        type: 'NSM_START_PICKER',
        requestId,
        mode,
        prompt: args.prompt || '',
        accentColor: session?.accentColor || '#3B82F6',
      } satisfies PageMessage)
      .catch(() => {
        this.pickers.answer(requestId, {
          status: 'error',
          error: 'Cannot inject visual picker on this page (protected or non-scriptable tab).',
        });
      });
    const picked = await (sessionId === undefined ? answer : this.ctx.tabGroups.whileWaiting(sessionId, targetTabId, answer));
    if (picked.status === 'timeout') await tellPage(targetTabId, { type: 'NSM_STOP_PICKER' });
    call?.throwIfStopped();

    if (!picked || picked.status !== 'picked') {
      return {
        tabId: targetTabId,
        mode,
        status: picked?.status || 'cancelled',
        error: picked?.error,
      };
    }

    const out: UserPick = {
      ...(sessionId === undefined ? {} : { sessionId }),
      tabId: targetTabId,
      mode,
      status: 'picked',
      ts: Date.now(),
    };

    if (mode === 'element' && picked.element) {
      out.element = await withoutSecret(targetTabId, picked.element);
      if (picked.element.selector && !picked.element.inShadowDom) {
        const enriched = await describePicked(targetTabId, picked.element.selector);
        if (enriched?.ref) out.element.ref = enriched.ref;
        if (enriched?.framework) out.element.framework = enriched.framework;
      }
    }

    const cropRegion = mode === 'region' ? picked.region : args.includeCrop !== false ? picked.element?.region : null;
    if (Array.isArray(cropRegion) && cropRegion.length >= 4) {
      const [x0, y0, x1, y1] = cropRegion;
      const w = Math.max(12, Math.abs(x1 - x0));
      const h = Math.max(12, Math.abs(y1 - y0));
      const shot = await this.ctx.cdp
        .captureScreenshot(targetTabId, {
          format: 'png',
          ...(picked.fullViewport ? {} : { clip: { x: Math.min(x0, x1), y: Math.min(y0, y1), width: w, height: h }, scale: 2 }),
        })
        .catch((err) => void (out.note = messageOf(err)));
      if (shot?.base64) {
        if (shot.note) out.note = shot.note;
        out.imageId = this.ctx.images.add(shot);
        out.region = cropRegion;
        Object.assign(out, await forAgent(shot.base64, { scale: picked.fullViewport ? 1 : 2, fullSize: onlyForFile(args) }));
      }
    }

    this.lastUserPick = {
      ...out,
      base64: undefined,
    };
    await sessionStore.set({ nsmLastPick: this.lastUserPick }).catch(console.error);
    return out;
  }
}
