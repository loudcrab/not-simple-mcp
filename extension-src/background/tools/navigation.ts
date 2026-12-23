import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { meetsCondition } from '../../page/read.ts';
import type { CDPDebuggerManager } from '../cdp-manager.ts';
import type { SessionInfo } from '../dispatch.ts';
import { runInPage } from '../in-page.ts';
import { holderOf } from '../running-call.ts';
import { tellPage } from '../to-page.ts';
import type { ToolContext } from './context.ts';
import { waitForTabLoad } from './page-scripts.ts';

export class NavigationTools {
  constructor(private readonly ctx: ToolContext) {}

  async handleNavigate(session: SessionInfo, tabId: number, args: ToolArgs<'navigate'>) {
    const rawUrl = String(args.url || (args.reload ? 'reload' : '')).trim();
    const force = Boolean(args.force);
    if (!rawUrl) throw new Error('url is required for navigate');

    let cdpAttached = false;
    try {
      await this.ctx.cdp.ensureAttached(tabId);
      cdpAttached = true;
    } catch {}

    let initScriptMeta: Awaited<ReturnType<CDPDebuggerManager['addInitScript']>> | null = null;
    if (cdpAttached && args.clearInitScripts) {
      await this.ctx.cdp.clearInitScripts(tabId).catch(() => {});
    }
    if (cdpAttached && args.initScript) {
      initScriptMeta = await this.ctx.cdp.addInitScript(tabId, args.initScript);
    }

    this.ctx.cdp.beforeUnloadState.set(tabId, {
      force,
      triggered: false,
      message: '',
    });

    try {
      if (rawUrl.toLowerCase() === 'back') {
        await chrome.tabs.goBack(tabId);
      } else if (rawUrl.toLowerCase() === 'forward') {
        await chrome.tabs.goForward(tabId);
      } else if (rawUrl.toLowerCase() === 'reload' || args.reload === true) {
        if (cdpAttached) {
          await this.ctx.cdp.reloadTab(tabId, { ignoreCache: Boolean(args.ignoreCache) });
        } else {
          await chrome.tabs.reload(tabId, { bypassCache: Boolean(args.ignoreCache) });
        }
      } else {
        const normalizedUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl)
          ? rawUrl
          : `https://${rawUrl}`;
        if (args.relaxCoop && typeof chrome !== 'undefined' && chrome.declarativeNetRequest?.updateSessionRules) {
          const ruleId = 900000 + (tabId % 90000);
          await chrome.declarativeNetRequest
            .updateSessionRules({
              removeRuleIds: [ruleId],
              addRules: [
                {
                  id: ruleId,
                  priority: 1,
                  action: {
                    type: 'modifyHeaders',
                    responseHeaders: [
                      {
                        header: 'cross-origin-opener-policy',
                        operation: 'set',
                        value: 'same-origin-allow-popups',
                      },
                    ],
                  },
                  condition: {
                    tabIds: [tabId],
                    resourceTypes: ['main_frame'],
                  },
                },
              ],
            })
            .catch(() => {});
        }
        if (cdpAttached) {
          const navRes = await this.ctx.cdp.sendCommand<{ errorText?: string }>(tabId, 'Page.navigate', { url: normalizedUrl });
          if (navRes?.errorText && /ERR_ABORTED|DOWNLOAD/i.test(String(navRes.errorText))) {
            await new Promise((r) => setTimeout(r, 400));
            const dls = this.ctx.downloads.getRecentForTab(tabId, Date.now() - 3000);
            if (dls.length > 0) {
              return {
                status: 'download_started',
                tabId,
                url: normalizedUrl,
                message: 'URL responded with a file download instead of a document navigation.',
                downloads: dls,
              };
            }
          }
        } else {
          await chrome.tabs.update(tabId, { url: normalizedUrl });
        }
      }

      await new Promise((r) => setTimeout(r, 250));
      const unloadState = this.ctx.cdp.beforeUnloadState.get(tabId);
      if (unloadState && unloadState.triggered && !force) {
        return {
          status: 'navigate_beforeunload_blocked',
          message:
            unloadState.message ||
            'Navigation was blocked by a beforeunload dialog (unsaved changes). Retry with force=true to proceed.',
          tabId,
        };
      }

      const updatedTab = await waitForTabLoad(tabId, 12000);
      if (updatedTab) {
        await this.ctx.tabGroups.injectMinimizedClickGuardIfNeeded(tabId, updatedTab.windowId);
      }

      await tellPage(tabId, {
        type: 'SHOW_AGENT_INDICATORS',
        label: `${session.agentName || 'Not Simple MCP'}: ${updatedTab?.title || rawUrl}`,
        accentColor: session.accentColor || '#38bdf8',
        agentName: session.agentName || session.baseTitle,
      });

      await this.ctx.gif.record(tabId, { label: `Navigate → ${rawUrl.slice(0, 45)}` });

      return {
        status: rawUrl.toLowerCase() === 'reload' || args.reload ? 'reloaded' : 'navigated',
        tabId,
        url: updatedTab?.url || rawUrl,
        title: updatedTab?.title || '',
        ...(args.ignoreCache ? { ignoreCache: true } : {}),
        ...(initScriptMeta ? { initScript: initScriptMeta } : {}),
      };
    } finally {
      this.ctx.cdp.beforeUnloadState.delete(tabId);
    }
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

    while (Date.now() - startedAt < timeoutMs) {
      holderOf(tabId)?.throwIfStopped();
      let ok = true;

      if (urlPattern) {
        const t = await chrome.tabs.get(tabId).catch(() => null);
        if (!t || !String(t.url || '').includes(urlPattern)) ok = false;
      }

      if (ok && (selector || text)) {
        const checkRes = await runInPage(tabId, meetsCondition, selector, state, text).catch(() => false);
        if (!checkRes) ok = false;
      }

      if (ok && networkIdle) {
        const inFlight = this.ctx.cdp.getInFlightCount(tabId);
        if (inFlight === 0) {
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

      await new Promise((r) => setTimeout(r, 150));
    }

    throw new NsmError('TIMEOUT', `wait_for timed out after ${timeoutMs}ms`);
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
      return { tabId, dialog: this.ctx.cdp.getLastDialog(tabId) };
    }
    throw new Error(`Unknown handle_dialog action: ${action}`);
  }
}
