import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { describeNode } from '../../page/read.ts';
import type { PageMessage, Sticker, StickerSessionResult } from '../../shared/messages.ts';
import type { StickerController } from '../audits-and-inspect.ts';
import type { SessionInfo } from '../dispatch.ts';
import { runInPage, withoutSecret } from '../in-page.ts';
import { PendingAnswers } from '../pending-answers.ts';
import { holderOf, inTab } from '../running-call.ts';
import { tellPage } from '../to-page.ts';
import type { ToolContext } from './context.ts';
import { ensureAccessibilityScript, ensureVisualIndicator } from './page-scripts.ts';

/** Notes the user pins to elements for the agent. */
export class Stickers {
  private readonly tabStickers = new Map<number, Sticker[]>();
  readonly sessions = new PendingAnswers<StickerSessionResult>();

  constructor(private readonly ctx: ToolContext) {}

  async recordStickerFromPage(tabId: number | undefined, sticker: Sticker) {
    if (typeof tabId !== 'number' || !sticker) return null;
    const enriched = { ...(await withoutSecret(tabId, sticker)) };
    if (sticker.selector && typeof chrome !== 'undefined' && chrome.scripting) {
      const meta = await runInPage(tabId, describeNode, sticker.selector).catch(() => null);
      if (meta?.ref) enriched.ref = meta.ref;
      if (meta?.framework) enriched.framework = meta.framework;
    }
    const list = this.tabStickers.get(tabId) || [];
    const idx = list.findIndex((s) => s.id === enriched.id);
    if (idx >= 0) list[idx] = enriched;
    else list.push(enriched);
    this.tabStickers.set(tabId, list);
    return enriched;
  }

  forget(tabId: number) {
    this.tabStickers.delete(tabId);
  }

  /** The user opens note mode from the menu or the panel; nobody waits for the result. */
  start(tabId: number) {
    return this.handleAction(tabId, { action: 'start_stickers', waitForDone: false });
  }

  controller(session: SessionInfo): StickerController {
    return {
      ensureVisualIndicator,
      handleAction: (tabId, args) => this.handleAction(tabId, args, session),
    };
  }

  async handleAction(tabId: number, args: Partial<ToolArgs<'page_annotate'>>, session?: SessionInfo) {
    const action = args.action;
    if (action === 'list_stickers') {
      const list = this.tabStickers.get(tabId) || [];
      const filtered = args.status ? list.filter((s) => s.status === args.status) : list;
      return {
        tabId,
        totalCount: list.length,
        openCount: list.filter((s) => s.status === 'open').length,
        resolvedCount: list.filter((s) => s.status === 'resolved').length,
        stickers: filtered,
      };
    }
    if (action === 'resolve_sticker') {
      const list = this.tabStickers.get(tabId) || [];
      const target = list.find(
        (s) => s.id === args.stickerId || String(s.index) === String(args.stickerId || args.index)
      );
      if (!target) {
        throw new Error(`Sticker '${args.stickerId || args.index}' not found on tab ${tabId}`);
      }
      target.status = 'resolved';
      target.resolutionNote = args.resolutionNote || args.note || 'Resolved';
      target.resolvedAt = Date.now();
      await tellPage(tabId, { type: 'NSM_SYNC_STICKERS', stickers: list });
      return { status: 'resolved', tabId, sticker: target };
    }
    if (action === 'clear_stickers') {
      const count = this.tabStickers.get(tabId)?.length || 0;
      this.tabStickers.delete(tabId);
      await tellPage(tabId, { type: 'NSM_CLEAR_STICKERS' });
      return { status: 'cleared_stickers', tabId, cleared: count };
    }
    if (action === 'start_stickers') {
      await chrome.tabs.update(tabId, { active: true }).catch(() => {});
      await ensureAccessibilityScript(tabId);
      await ensureVisualIndicator(tabId);
      this.ctx.playSound('action_required');
      const requestId = `stk_sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const existingStickers = this.tabStickers.get(tabId) || [];
      const start: PageMessage = {
        type: 'NSM_START_STICKER_MODE',
        requestId,
        prompt: args.prompt || '',
        freezeAnimations: Boolean(args.freezeAnimations),
        accentColor: session?.accentColor || '#3B82F6',
        existingStickers,
      };

      if (args.waitForDone === false) {
        await inTab(tabId, start.type, () => chrome.tabs.sendMessage(tabId, start));
        return { status: 'sticker_mode_started', tabId, requestId };
      }
      const timeoutMs = Math.min(600, Math.max(15, Number(args.timeoutSec || 300))) * 1000;
      const answer = this.sessions.wait(requestId, timeoutMs, { status: 'timeout' }, holderOf(tabId));
      chrome.tabs.sendMessage(tabId, start).catch(() => {
        this.sessions.answer(requestId, {
          status: 'error',
          error: 'Cannot inject visual sticker overlay on this page.',
        });
      });
      const doneRes = await (session ? this.ctx.tabGroups.whileWaiting(session.sessionId, tabId, answer) : answer);

      const list = this.tabStickers.get(tabId) || [];
      return {
        status: doneRes?.status || 'done',
        tabId,
        count: list.length,
        stickers: list,
      };
    }
    throw new Error(`Unsupported sticker action: ${action}`);
  }
}
