import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { describeNode } from '../../page/read.ts';
import type { PageMessage, PickedElement, PickerResult } from '../../shared/messages.ts';
import { runInPage } from '../in-page.ts';
import type { RunningCall } from '../running-call.ts';
import { tellPage } from '../to-page.ts';
import { PendingAnswers } from '../pending-answers.ts';
import type { ToolContext } from './context.ts';
import { ensureAccessibilityScript, ensureVisualIndicator } from './page-scripts.ts';

export interface UserPick {
  tabId: number;
  mode: string;
  status: string;
  ts: number;
  element?: PickedElement;
  imageId?: string;
  region?: number[];
  base64?: string;
  mimeType?: string;
}

export class PickerTools {
  readonly pickers = new PendingAnswers<PickerResult>();
  lastUserPick: UserPick | null = null;

  constructor(private readonly ctx: ToolContext) {}

  async handlePickFromPage(sessionId: string, args: ToolArgs<'pick_from_page'>, call?: RunningCall) {
    const mode = args.mode || 'element';
    if (mode === 'get_last') {
      return {
        status: this.lastUserPick ? 'ok' : 'empty',
        lastPick: this.lastUserPick,
      };
    }

    let targetTabId = typeof args.tabId === 'number' ? args.tabId : null;
    if (targetTabId) {
      await this.ctx.tabGroups.assertTabConfinement(sessionId, targetTabId);
    } else {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!activeTab?.id) throw new Error('No active Chrome tab available for interactive picker');
      targetTabId = activeTab.id;
    }

    await chrome.tabs.update(targetTabId, { active: true }).catch(() => {});
    await ensureAccessibilityScript(targetTabId);
    await ensureVisualIndicator(targetTabId);
    this.ctx.playSound('action_required');

    const requestId = `pick_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const timeoutMs = Math.min(600, Math.max(15, Number(args.timeoutSec || 180))) * 1000;
    const session = this.ctx.tabGroups.sessions.get(sessionId);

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
    // Without a call the person has started the picker.
    const picked = await (call ? this.ctx.tabGroups.whileWaiting(sessionId, targetTabId, answer) : answer);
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
      tabId: targetTabId,
      mode,
      status: 'picked',
      ts: Date.now(),
    };

    if (mode === 'element' && picked.element) {
      out.element = picked.element;
      if (picked.element.selector && !picked.element.inShadowDom) {
        const enriched = await runInPage(targetTabId, describeNode, picked.element.selector).catch(() => null);
        if (enriched?.ref) out.element.ref = enriched.ref;
        if (enriched?.framework) out.element.framework = enriched.framework;
      }
    }

    const cropRegion = mode === 'region' ? picked.region : args.includeCrop !== false ? picked.element?.region : null;
    if (Array.isArray(cropRegion) && cropRegion.length >= 4 && this.ctx.cdp.captureScreenshot) {
      const [x0, y0, x1, y1] = cropRegion;
      const w = Math.max(12, Math.abs(x1 - x0));
      const h = Math.max(12, Math.abs(y1 - y0));
      const shot = await this.ctx.cdp
        .captureScreenshot(targetTabId, {
          format: 'png',
          clip: picked.fullViewport ? undefined : { x: Math.min(x0, x1), y: Math.min(y0, y1), width: w, height: h, scale: 2 },
        })
        .catch(() => null);
      if (shot?.base64) {
        out.imageId = this.ctx.images.add(shot);
        out.region = cropRegion;
        out.base64 = shot.base64;
        out.mimeType = 'image/png';
      }
    }

    this.lastUserPick = {
      ...out,
      base64: undefined,
    };
    return out;
  }
}
