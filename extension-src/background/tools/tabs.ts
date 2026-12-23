import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import type { PageMessage } from '../../shared/messages.ts';
import { assertAllowed, type SessionCall } from '../dispatch.ts';
import { PendingAnswers } from '../pending-answers.ts';
import { fullAddress, hostOf } from '../security/address.ts';
import { tellPage } from '../to-page.ts';
import type { ToolContext } from './context.ts';
import { ensureVisualIndicator } from './page-scripts.ts';

export class TabTools {
  readonly tabAsks = new PendingAnswers<'allow' | 'deny' | 'timeout'>();

  constructor(private readonly ctx: ToolContext) {}

  async runTabsContext(args: ToolArgs<'tabs_context_mcp'>, { sessionId }: SessionCall) {
    return this.ctx.tabGroups.getOrCreateSessionTabContext(sessionId, {
      createIfEmpty: args.createIfEmpty !== false,
      displayName: args.displayName || 'Not Simple',
      color: args.color || null,
      lifecycle: args.lifecycle || null,
      isolatedWindow: args.isolatedWindow !== undefined ? Boolean(args.isolatedWindow) : null,
    });
  }

  async runTabsCreate(args: ToolArgs<'tabs_create_mcp'>, { sessionId, startTs, call }: SessionCall) {
    const targetUrl = fullAddress(args.url || 'about:blank');
    if (targetUrl !== 'about:blank') {
      const perm = await this.ctx.permissions.checkToolPermission(
        sessionId,
        null,
        'navigate',
        targetUrl,
        { url: targetUrl },
        { call }
      );
      assertAllowed(perm);
    }
    await this.ctx.tabGroups.markRunning(sessionId);
    try {
      const created = await this.ctx.tabGroups.createTabInSession(sessionId, {
        url: targetUrl,
        active: Boolean(args.active),
        displayName: args.displayName,
        color: args.color,
        lifecycle: args.lifecycle,
        isolatedWindow: args.isolatedWindow !== undefined ? Boolean(args.isolatedWindow) : null,
      });
      this.ctx.permissions.recordAudit({
        sessionId,
        tabId: created.createdTabId,
        tool: 'tabs_create_mcp',
        domain: this.ctx.permissions.extractDomain(targetUrl),
        riskTier: targetUrl === 'about:blank' ? 'safe_read' : 'interact',
        decision: 'auto',
        status: 'ok',
        durationMs: Date.now() - startTs,
        summary: `tabs_create_mcp(${targetUrl})`,
      });
      return created;
    } finally {
      this.ctx.tabGroups.scheduleMarkCompleted(sessionId);
    }
  }

  async runTabsManage(args: ToolArgs<'tabs_manage_mcp'>, { sessionId, call }: SessionCall) {
    if (args.action === 'adopt_tab') {
      const perm = await this.ctx.permissions.checkToolPermission(sessionId, args.tabId, 'tabs_manage_mcp', null, args, { call });
      assertAllowed(perm);
    }
    return this.ctx.tabGroups.manageSessionGroup(sessionId, args);
  }

  async runUpdatePlan(args: ToolArgs<'update_plan'>, { sessionId, startTs, call }: SessionCall) {
    const domains = [...new Set((args.domains || []).map((site) => hostOf(fullAddress(site))))];
    if (domains.length === 0) throw new NsmError('INVALID_ARGS', 'InvalidArgsError: update_plan: domains has to name at least one site.');
    const perm = await this.ctx.permissions.checkToolPermission(sessionId, args.tabId || null, 'update_plan', null, { ...args, domains }, { call });
    assertAllowed(perm);
    await this.ctx.permissions.approvePlanDomains(sessionId, domains);
    this.ctx.traces.recordSpan({
      sessionId,
      tool: 'update_plan',
      startTs,
      endTs: Date.now(),
      status: 'ok',
    });
    return { status: 'plan_approved', sessionId, domains, approach: args.approach || '', approvedAt: Date.now() };
  }

  async handleRequestUserTab(args: ToolArgs<'request_user_tab'>, { sessionId, call }: SessionCall) {
    let targetTab: chrome.tabs.Tab | null = null;
    if (typeof args.tabId === 'number') {
      targetTab = await chrome.tabs.get(args.tabId).catch(() => null);
    } else if (args.hint) {
      const q = String(args.hint).toLowerCase();
      const all = await chrome.tabs.query({});
      targetTab =
        all.find(
          (t) =>
            !String(t.url || '').startsWith('chrome://') &&
            (String(t.title || '').toLowerCase().includes(q) || String(t.url || '').toLowerCase().includes(q))
        ) || null;
    }
    if (!targetTab) {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      targetTab = activeTab || null;
    }
    if (!targetTab || !targetTab.id) {
      throw new Error('No candidate user tab found to share.');
    }
    const targetTabId = targetTab.id;

    const blockedScheme = this.ctx.permissions.isBlockedScheme(targetTab.url || '');
    if (blockedScheme) {
      throw new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: Tab #${targetTab.id} uses protected scheme '${blockedScheme}'.`);
    }
    const domain = this.ctx.permissions.extractDomain(targetTab.url || '');
    const blockedDomain = this.ctx.permissions.isUrlBlocked(targetTab.url);
    if (blockedDomain) {
      throw new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: Tab #${targetTab.id} domain '${domain}' is blocked (${blockedDomain}).`);
    }

    if (this.ctx.permissions.getSettings().preset === 'autopilot') {
      const { tab } = await this.ctx.tabGroups.grantSharedTab(sessionId, targetTabId, {
        adoptIntoGroup: Boolean(args.adoptIntoGroup),
      });
      return {
        status: 'shared',
        sharedTabId: tab.id,
        title: tab.title || '',
        url: tab.url || '',
        note: 'The user shared this tab. Do not close it or navigate away from it unless explicitly asked.',
      };
    }

    const session = this.ctx.tabGroups.sessions.get(sessionId);
    const agentName = session?.agentName || session?.baseTitle || sessionId;
    const accentColor = session?.accentColor || '#3B82F6';
    const requestId = `tabask_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const timeoutMs = Math.min(300, Math.max(15, Number(args.timeoutSec || 120))) * 1000;

    await ensureVisualIndicator(targetTabId);
    this.ctx.playSound('action_required');
    this.ctx.tabGroups.reportWaiting(sessionId, targetTabId);

    const answer = this.tabAsks.wait(requestId, timeoutMs, 'timeout', call);
    chrome.tabs
      .sendMessage(targetTabId, {
        type: 'SHOW_TAB_ASK',
        requestId,
        agentName,
        accentColor,
        hint: args.hint || `Allow ${agentName} to read and interact with "${targetTab.title || domain}"?`,
        position: args.position === 'bottom' ? 'bottom' : 'top',
      } satisfies PageMessage)
      .catch(async () => {
        // Fallback to Popup / Side Panel / OS Notification approval queue if page is non-scriptable
        const perm = await this.ctx.permissions.checkToolPermission(
          sessionId,
          targetTabId,
          'tabs_manage_mcp',
          targetTab.url,
          { action: 'adopt_tab', tabId: targetTabId },
          { call }
        );
        this.tabAsks.answer(requestId, perm.allowed ? 'allow' : 'deny');
      });
    const decision = await answer;

    await tellPage(targetTabId, { type: 'HIDE_TAB_ASK' });

    if (decision !== 'allow') {
      throw new NsmError('TAB_SHARE_DECLINED', `TabShareDeclinedError: User declined sharing tab #${targetTab.id} (${decision}).`);
    }

    const { tab } = await this.ctx.tabGroups.grantSharedTab(sessionId, targetTabId, {
      adoptIntoGroup: Boolean(args.adoptIntoGroup),
    });
    return {
      status: 'shared',
      sharedTabId: tab.id,
      title: tab.title || '',
      url: tab.url || '',
      shared: true,
      note: 'The user shared this tab. Do not close it or navigate away from it unless explicitly asked.',
    };
  }

  async handleResizeWindow(tab: chrome.tabs.Tab, args: ToolArgs<'resize_window'>) {
    const width = Number(args.width);
    const height = Number(args.height);
    if (!width || !height) throw new Error('width and height are required');
    const updated = await chrome.windows.update(tab.windowId, {
      width: Math.round(width),
      height: Math.round(height),
    });
    return { windowId: updated.id, width: updated.width, height: updated.height };
  }
}
