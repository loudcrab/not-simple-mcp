import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { httpStatus, listFrames, meetsCondition } from '../../page/read.ts';
import type { CDPDebuggerManager } from '../cdp-manager.ts';
import type { SessionInfo } from '../dispatch.ts';
import { QUICK_CHECK_MS, runInPage, tabWithoutSecret, withoutSecret } from '../in-page.ts';
import { assertNoSecret } from '../page-marks.ts';
import { holderOf } from '../running-call.ts';
import { siteInTab } from '../cdp/on-site.ts';
import { isHistoryStep, navigationTarget, siteOf } from '../security/address.ts';
import { tellPage } from '../to-page.ts';
import { containsPattern } from '../url-pattern.ts';
import type { ToolContext } from './context.ts';
import { ensureAccessibilityScript, messageOf, waitForTabLoad } from './page-scripts.ts';
import { framesNotRead } from './read.ts';

/** Pages of this tab keep their link to the windows they open, until the tab is closed. */
async function relaxCoop(tabId: number) {
  const id = 900000 + (tabId % 90000);
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: [
      {
        id,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          responseHeaders: [{ header: 'cross-origin-opener-policy', operation: 'set', value: 'same-origin-allow-popups' }],
        },
        condition: { tabIds: [tabId], resourceTypes: ['main_frame'] },
      },
    ],
  });
}

export class NavigationTools {
  constructor(private readonly ctx: ToolContext) {}

  async handleNavigate(session: SessionInfo, tabId: number, args: ToolArgs<'navigate'>) {
    const target = navigationTarget(args);
    const force = Boolean(args.force);
    // Only a reload has a way of its own around the cache.
    const skipsCache = Boolean(args.ignoreCache) && target !== 'reload';

    let cdpAttached = false;
    try {
      await this.ctx.cdp.ensureAttached(tabId);
      cdpAttached = true;
    } catch (err) {
      const wish = args.initScript ? 'initScript' : args.clearInitScripts ? 'clearInitScripts' : skipsCache && 'ignoreCache';
      if (wish) throw new Error(`The page was not opened: ${wish} needs the debugger, and it cannot be used on the page that is open now: ${messageOf(err)}. Open the address without ${wish} first, then repeat the call.`);
    }
    holderOf(tabId)?.throwIfStopped();
    if (args.relaxCoop) {
      await relaxCoop(tabId).catch((err: unknown) => {
        throw new Error(`The page was not opened: relaxCoop could not be set: ${messageOf(err)}`);
      });
    }

    let initScriptMeta: Awaited<ReturnType<CDPDebuggerManager['addInitScript']>> | null = null;
    if (args.clearInitScripts) await this.ctx.cdp.clearInitScripts(tabId);
    if (args.initScript) {
      await assertNoSecret(tabId, target);
      initScriptMeta = await this.ctx.cdp.addInitScript(tabId, args.initScript, isHistoryStep(target) ? await siteInTab(tabId) : siteOf(target));
    }

    this.ctx.cdp.beforeUnloadState.set(tabId, {
      force,
      triggered: false,
      message: '',
    });

    try {
      if (skipsCache) await this.ctx.cdp.sendCommand(tabId, 'Network.setCacheDisabled', { cacheDisabled: true });
      if (target === 'back' || target === 'forward') {
        await this.stepInHistory(tabId, target, cdpAttached);
      } else if (target === 'reload') {
        if (cdpAttached) {
          await this.ctx.cdp.reloadTab(tabId, { ignoreCache: Boolean(args.ignoreCache) });
        } else {
          await chrome.tabs.reload(tabId, { bypassCache: Boolean(args.ignoreCache) });
        }
      } else {
        if (cdpAttached) {
          const { errorText = '', isDownload } = await this.ctx.cdp.sendCommand<{ errorText?: string; isDownload?: boolean }>(tabId, 'Page.navigate', { url: target });
          const blocked = this.blockedByPage(tabId, force);
          if (blocked) return blocked;
          if (isDownload || /ERR_ABORTED|DOWNLOAD/i.test(errorText)) {
            await new Promise((r) => setTimeout(r, 400));
            const dls = this.ctx.downloads.getRecentForTab(tabId, Date.now() - 3000, (dl) =>
              this.ctx.permissions.canSeeDownload(session.sessionId, tabId, target, dl)
            );
            if (isDownload || dls.length > 0) {
              return {
                status: 'download_started',
                tabId,
                url: target,
                message: 'URL responded with a file download instead of a document navigation.',
                downloads: await withoutSecret(tabId, dls),
              };
            }
          }
          if (errorText) {
            const why = /ERR_ABORTED/.test(errorText) ? ' (the server answered without a page, or another navigation took over)' : '';
            throw new Error(`${target} was not opened: ${errorText}${why}.`);
          }
        } else {
          await chrome.tabs.update(tabId, { url: target });
        }
      }

      await new Promise((r) => setTimeout(r, 250));
      const blocked = this.blockedByPage(tabId, force);
      if (blocked) return blocked;

      const updatedTab = await waitForTabLoad(tabId, 12000);
      const tree = await this.ctx.cdp
        .sendCommand<{ frameTree: { frame: { unreachableUrl?: string } } }>(tabId, 'Page.getFrameTree')
        .catch(() => null);
      const failed = tree?.frameTree?.frame.unreachableUrl;
      if (failed) throw new Error(`${failed} could not be loaded: Chrome shows its error page.`);
      const code = await runInPage(tabId, httpStatus).catch(() => undefined);
      const isLoading = updatedTab?.status === 'loading';
      if (updatedTab) {
        await this.ctx.tabGroups.injectMinimizedClickGuardIfNeeded(tabId, updatedTab.windowId);
      }

      const shown = await tabWithoutSecret(tabId, { url: updatedTab?.url || target, title: updatedTab?.title || '' });
      await tellPage(tabId, {
        type: 'SHOW_AGENT_INDICATORS',
        label: `${session.agentName || 'Not Simple MCP'}: ${shown.title || target}`,
        accentColor: session.accentColor || '#38bdf8',
        agentName: session.agentName || session.baseTitle,
      });

      await this.ctx.gif.record(tabId, { label: `Navigate → ${target.slice(0, 45)}` }, session.sessionId);

      return {
        status: code && code >= 400 ? 'http_error' : target === 'reload' ? 'reloaded' : 'navigated',
        tabId,
        ...shown,
        ...(code ? { httpStatus: code } : {}),
        ...(isLoading ? { stillLoading: true, message: 'The page has not finished loading after 12 s: use wait_for before you read it.' } : {}),
        ...(args.ignoreCache ? { ignoreCache: true } : {}),
        ...(initScriptMeta ? { initScript: initScriptMeta } : {}),
      };
    } finally {
      if (skipsCache) await this.ctx.cdp.undo(tabId, 'Network.setCacheDisabled', { cacheDisabled: false });
      this.ctx.cdp.beforeUnloadState.delete(tabId);
    }
  }

  /** The page asked about unsaved changes, and the navigation was not forced. */
  private blockedByPage(tabId: number, force: boolean) {
    const state = this.ctx.cdp.beforeUnloadState.get(tabId);
    if (!state?.triggered || force) return null;
    return {
      status: 'navigate_beforeunload_blocked',
      message:
        state.message ||
        'Navigation was blocked by a beforeunload dialog (unsaved changes). Retry with force=true to proceed.',
      tabId,
    };
  }

  /** Not chrome.tabs.goBack: like the button of the browser, it skips pages on which nobody clicked. */
  private async stepInHistory(tabId: number, direction: 'back' | 'forward', cdpAttached: boolean) {
    if (!cdpAttached) {
      await (direction === 'back' ? chrome.tabs.goBack(tabId) : chrome.tabs.goForward(tabId));
      return;
    }
    const { currentIndex, entries } = await this.ctx.cdp.sendCommand<{ currentIndex: number; entries: { id: number; url: string }[] }>(tabId, 'Page.getNavigationHistory');
    const entry = entries[currentIndex + (direction === 'back' ? -1 : 1)];
    if (!entry) throw new Error(`There is no page to go ${direction} to in the history of this tab.`);
    this.ctx.permissions.assertNotBlocked(entry.url);
    await this.ctx.cdp.sendCommand(tabId, 'Page.navigateToHistoryEntry', { entryId: entry.id });
  }

  async handleWaitFor(tabId: number, args: ToolArgs<'wait_for'>) {
    const timeoutMs = Math.min(45000, Math.max(500, Number(args.timeoutMs || 15000)));
    const selector = args.selector || null;
    const state = args.state || 'visible'; // 'visible' | 'attached' | 'hidden'
    const text = args.text || null;
    const urlPattern = args.urlPattern || null;
    const networkIdle = Boolean(args.networkIdle);
    const idleMs = Math.min(5000, Math.max(200, Number(args.idleMs || 500)));

    if (!selector && !text && !urlPattern && !networkIdle) {
      throw new Error('Specify at least one condition: selector, text, urlPattern, or networkIdle=true');
    }

    const startedAt = Date.now();
    let idleSince: number | null = null;
    if (selector || text) await ensureAccessibilityScript(tabId);
    // Requests are counted only while the debugger is attached; those sent before that end before the page is complete.
    if (networkIdle) await this.ctx.cdp.ensureAttached(tabId);

    while (Date.now() - startedAt < timeoutMs) {
      holderOf(tabId)?.throwIfStopped();
      let ok = true;

      if (urlPattern) {
        const t = await chrome.tabs.get(tabId).catch(() => null);
        const remaining = Math.max(100, timeoutMs - (Date.now() - startedAt));
        const { url } = await tabWithoutSecret(tabId, { title: '', url: t?.url || '' }, Math.min(QUICK_CHECK_MS, remaining));
        if (!containsPattern(url, urlPattern)) ok = false;
      }

      if (ok && (selector || text)) {
        // The page can have changed since the last look.
        const checkRes = await (text ? ensureAccessibilityScript(tabId) : Promise.resolve())
          .then(() => runInPage(tabId, meetsCondition, selector, state, text))
          .catch(() => false);
        if (typeof checkRes === 'object') throw new Error(checkRes.error);
        if (!checkRes) ok = false;
      }

      if (ok && networkIdle) {
        const loaded = (await chrome.tabs.get(tabId)).status === 'complete';
        if (loaded && this.ctx.cdp.getInFlightCount(tabId) === 0) {
          if (!idleSince) idleSince = Date.now();
          if (Date.now() - idleSince < idleMs) ok = false;
        } else {
          idleSince = null;
          ok = false;
        }
      }

      if (ok) {
        return { matched: true, elapsedMs: Date.now() - startedAt };
      }

      if (Date.now() - startedAt >= timeoutMs) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const frames = selector || text ? framesNotRead(await runInPage(tabId, listFrames).catch(() => [])) : '';
    throw new NsmError('TIMEOUT', `wait_for timed out after ${timeoutMs}ms. ${frames}`.trim());
  }

  async handleDialog(tabId: number, args: ToolArgs<'handle_dialog'>) {
    const action = args.action || 'get_last';
    if (action === 'set_policy') {
      return this.ctx.cdp.setDialogPolicy(tabId, { accept: args.accept, promptText: args.promptText });
    }
    if (action === 'respond') {
      return this.ctx.cdp.respondToDialog(tabId, { accept: args.accept, promptText: args.promptText });
    }
    if (action === 'get_last') {
      return { tabId, dialog: await this.ctx.cdp.getLastDialog(tabId) };
    }
    throw new Error(`Unknown handle_dialog action: ${action}`);
  }
}
