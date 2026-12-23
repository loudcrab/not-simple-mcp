import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import '../../shared/i18n.ts';
import { assertAllowed, type SessionCall } from '../dispatch.ts';
import { tabWithoutSecret } from '../in-page.ts';
import { activeTab } from '../own-windows.ts';
import { PendingAnswers } from '../pending-answers.ts';
import { fullAddress, hostOf } from '../security/address.ts';
import { tellPage } from '../to-page.ts';
import type { ToolContext } from './context.ts';
import { ensureVisualIndicator } from './page-scripts.ts';

const { t } = globalThis.NsmI18n;
const aboutTab = (question: 'ask_adopt' | 'ask_close_tab', { title, url = '' }: chrome.tabs.Tab) => t(question, { title: title || url, site: hostOf(url) || url });

interface ListedTab {
  tabId: number;
  title: string;
  url: string;
}

export class TabTools {
  readonly tabAsks = new PendingAnswers<'allow' | 'deny' | 'timeout'>();

  constructor(private readonly ctx: ToolContext) {}

  /** A page of a closed site stays in the list, but neither its title nor its address is for the agent. */
  private async forAgent<T extends object>(answer: T & { tab?: ListedTab; tabs?: ListedTab[] }): Promise<T> {
    const shown = async (tab: ListedTab) =>
      this.ctx.permissions.isUrlBlocked(tab.url) ? { ...tab, title: '', url: '', closedSite: true } : tabWithoutSecret(tab.tabId, tab);
    return { ...answer, ...(answer.tab ? { tab: await shown(answer.tab) } : {}), ...(answer.tabs ? { tabs: await Promise.all(answer.tabs.map(shown)) } : {}) };
  }

  async runTabsContext(args: ToolArgs<'tabs_context_mcp'>, { sessionId }: SessionCall) {
    await this.ctx.permissions.loadSettings();
    const context = await this.ctx.tabGroups.getOrCreateSessionTabContext(sessionId, {
      createIfEmpty: args.createIfEmpty !== false,
      displayName: args.displayName || 'Not Simple',
      color: args.color || null,
      lifecycle: args.lifecycle || null,
      isolatedWindow: args.isolatedWindow !== undefined ? Boolean(args.isolatedWindow) : null,
    });
    return this.forAgent(context);
  }

  async runTabsCreate(args: ToolArgs<'tabs_create_mcp'>, { sessionId, call, note }: SessionCall) {
    const targetUrl = fullAddress(args.url || 'about:blank');
    if (targetUrl !== 'about:blank') {
      Object.assign(note, { url: targetUrl, about: targetUrl });
      const perm = await this.ctx.permissions.checkToolPermission(
        sessionId,
        null,
        'navigate',
        targetUrl,
        { url: targetUrl },
        { call, note }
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
      note.tabId = created.createdTabId;
      if (targetUrl !== 'about:blank') {
        const { url = '' } = await chrome.tabs.get(created.createdTabId);
        const led = await this.ctx.permissions.checkUnexpectedDomainTransition(sessionId, created.createdTabId, targetUrl, url, undefined, call);
        if (!led.ok) throw new NsmError(led.code, led.error);
      }
      return this.forAgent(created);
    } finally {
      this.ctx.tabGroups.scheduleIdle(sessionId);
    }
  }

  async runTabsManage(args: ToolArgs<'tabs_manage_mcp'>, { sessionId, call, note }: SessionCall) {
    if (args.action === 'adopt_tab') {
      const tab = await this.userTab(sessionId, args.tabId);
      if (this.ctx.tabGroups.findSessionByTab(tab)?.sessionId === sessionId) return this.forAgent(await this.ctx.tabGroups.manageSessionGroup(sessionId, args));
      const perm = await this.ctx.permissions.checkToolPermission(sessionId, args.tabId, 'tabs_manage_mcp', null, args, { call, note, summary: aboutTab('ask_adopt', tab) });
      assertAllowed(perm);
    }
    if (args.action === 'close_tabs' && args.forceCloseShared) {
      for (const tabId of args.tabIds ?? (args.tabId === undefined ? [] : [args.tabId])) {
        if (!(await this.ctx.tabGroups.isTabOfPerson(sessionId, tabId))) continue;
        const summary = aboutTab('ask_close_tab', await chrome.tabs.get(tabId));
        assertAllowed(await this.ctx.permissions.checkToolPermission(sessionId, tabId, 'tabs_manage_mcp', null, { ...args, tabId }, { call, note, summary }));
      }
    }
    return this.forAgent(await this.ctx.tabGroups.manageSessionGroup(sessionId, args));
  }

  async runUpdatePlan(args: ToolArgs<'update_plan'>, { sessionId, startTs, call, note }: SessionCall) {
    const domains = [...new Set((args.domains || []).map((site) => hostOf(fullAddress(site))))];
    if (domains.length === 0) throw new NsmError('INVALID_ARGS', 'InvalidArgsError: update_plan: domains has to name at least one site.');
    const perm = await this.ctx.permissions.checkToolPermission(sessionId, args.tabId || null, 'update_plan', null, { ...args, domains }, { call, note });
    assertAllowed(perm);
    note.about = domains.join(', ');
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

  /** The tab the agent asks for, and no other instead of it. */
  private async userTab(sessionId: string, tabId: number | undefined): Promise<chrome.tabs.Tab> {
    if (tabId == null) throw new NsmError('INVALID_ARGS', 'InvalidArgsError: tabId is required.');
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new NsmError('INVALID_ARGS', `InvalidArgsError: Tab ${tabId} does not exist. tabs_context_mcp lists the tabs of the session, chrome_context those of the user.`);
    const owner = this.ctx.tabGroups.findSessionByTab(tab);
    if (owner && owner.sessionId !== sessionId) throw new NsmError('TAB_CONFINEMENT', `TabConfinementError: Tab ${tabId} belongs to another agent.`);
    return tab;
  }

  /** Without a number: a tab the hint names, or the one the person has in front. Either way they are asked on that very page. */
  private async guessUserTab(hint = ''): Promise<chrome.tabs.Tab> {
    const { tabGroups, permissions } = this.ctx;
    const isUsers = (tab: chrome.tabs.Tab) => Boolean(tab.id) && !tabGroups.findSessionByTab(tab) && !permissions.blockedBy(tab.url || '');
    const query = hint.toLowerCase();
    const named = query && (await chrome.tabs.query({})).find((tab) => isUsers(tab) && `${tab.title}\n${tab.url}`.toLowerCase().includes(query));
    const inFront = named || (await activeTab());
    if (!inFront || !isUsers(inFront)) {
      throw new NsmError('INVALID_ARGS', 'InvalidArgsError: No tab of the user matches the hint, and the one in front cannot be shared. Ask the user which tab to open, or pass its tabId.');
    }
    return inFront;
  }

  async handleRequestUserTab(args: ToolArgs<'request_user_tab'>, { sessionId, call }: SessionCall) {
    const targetTab = args.tabId != null ? await this.userTab(sessionId, args.tabId) : await this.guessUserTab(args.hint);
    const targetTabId = targetTab.id as number;
    this.ctx.permissions.assertNotBlocked(targetTab.url || '');
    const domain = this.ctx.permissions.extractDomain(targetTab.url || '');

    const session = this.ctx.tabGroups.sessions.get(sessionId);
    const agentName = session?.agentName || session?.baseTitle || sessionId;
    const accentColor = session?.accentColor || '#3B82F6';
    const requestId = `tabask_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const timeoutMs = Math.min(300, Math.max(15, Number(args.timeoutSec || 120))) * 1000;

    await ensureVisualIndicator(targetTabId);
    this.ctx.playSound('action_required');

    const answer = this.tabAsks.wait(requestId, timeoutMs, 'timeout', call);
    void tellPage(targetTabId, {
      type: 'SHOW_TAB_ASK',
      requestId,
      agentName,
      accentColor,
      hint: args.hint || `Allow ${agentName} to read and interact with "${targetTab.title || domain}"?`,
      position: args.position === 'bottom' ? 'bottom' : 'top',
    }).then(async (shown) => {
      if (shown) return;
      // Chrome allows no banner on this page: the popup, the side panel and a notification ask instead.
      const ask = { action: 'adopt_tab', tabId: targetTabId };
      const perm = await this.ctx.permissions
        .checkToolPermission(sessionId, targetTabId, 'tabs_manage_mcp', targetTab.url, ask, { call, summary: aboutTab('ask_adopt', targetTab) })
        .catch(() => null);

      this.tabAsks.answer(requestId, perm?.allowed ? 'allow' : 'deny');
    });
    const decision = await this.ctx.tabGroups.whileWaiting(sessionId, targetTabId, answer);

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
      ...(await tabWithoutSecret(targetTabId, { title: tab.title || '', url: tab.url || '' })),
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
