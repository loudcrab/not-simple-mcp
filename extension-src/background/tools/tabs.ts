import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import '../../shared/i18n.ts';
import { assertAllowed, type SessionCall } from '../dispatch.ts';
import { tabWithoutSecret, withoutAnySecret } from '../in-page.ts';
import { REDACTED } from '../../shared/sensitive.ts';
import { activeTab } from '../own-windows.ts';
import { fullAddress, hostOf } from '../security/address.ts';
import { cut } from '../security/classify.ts';
import type { ToolContext } from './context.ts';
import { ensureVisualIndicator } from './page-scripts.ts';

const { t } = globalThis.NsmI18n;
const shownTab = ({ id, title = '', url = '' }: chrome.tabs.Tab) => tabWithoutSecret(id as number, { title, url });
async function aboutTab(question: 'ask_adopt' | 'ask_close_tab', tab: chrome.tabs.Tab) {
  const { title, url } = await shownTab(tab);
  return t(question, { title: cut(title || url), site: hostOf(tab.url) || cut(url) });
}

interface ListedTab {
  tabId: number;
  title: string;
  url: string;
}

export class TabTools {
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
        this.ctx.permissions.settleSite(sessionId, created.createdTabId, targetUrl);
        const { url = '' } = await chrome.tabs.get(created.createdTabId);
        const led = await this.ctx.permissions.checkSiteInTab(sessionId, created.createdTabId, url, { call, cameFrom: targetUrl });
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
      const perm = await this.ctx.permissions.checkToolPermission(sessionId, args.tabId, 'tabs_manage_mcp', null, args, { call, note, summary: await aboutTab('ask_adopt', tab) });
      assertAllowed(perm);
    }
    if (args.action === 'close_tabs' && args.forceCloseShared) {
      for (const tabId of args.tabIds ?? (args.tabId === undefined ? [] : [args.tabId])) {
        if (!(await this.ctx.tabGroups.isTabOfPerson(sessionId, tabId))) continue;
        const summary = await aboutTab('ask_close_tab', await chrome.tabs.get(tabId));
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
    const isOnce = perm.decision === 'allow_once';
    if (isOnce) await this.ctx.permissions.approvePlanOnce(sessionId, domains);
    this.ctx.traces.recordSpan({
      sessionId,
      tool: 'update_plan',
      startTs,
      endTs: Date.now(),
      status: 'ok',
    });

    return { status: 'plan_approved', sessionId, domains, approach: args.approach || '', approvedAt: Date.now(), ...(isOnce && { note: 'The user allowed it once: each of these sites opens one time without another question.' }) };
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

  /** Without a number: a tab the hint names, or the one the person has in front. Either way the question names it. */
  private async guessUserTab(hint = ''): Promise<chrome.tabs.Tab> {
    const { tabGroups, permissions } = this.ctx;
    const isUsers = (tab: chrome.tabs.Tab) => Boolean(tab.id) && !tabGroups.findSessionByTab(tab) && !permissions.blockedBy(tab.url || '');
    const query = hint.toLowerCase();
    const candidates = query ? (await chrome.tabs.query({})).filter(isUsers) : [];
    // Before the search, as in chrome_context: what it finds would tell what is hidden.
    const perTab = await Promise.all(candidates.map(shownTab));
    const checked = candidates.length ? await withoutAnySecret(perTab) : { checked: true, result: perTab };
    const shown = checked.checked ? checked.result : [];
    const named = candidates.find((_, i) => shown[i] && `${shown[i].title}\n${shown[i].url}`.split(REDACTED).join(' ').toLowerCase().includes(query));
    const inFront = named || (await activeTab());
    if (!inFront || !isUsers(inFront)) {
      throw new NsmError('INVALID_ARGS', 'InvalidArgsError: No tab of the user matches the hint, and the one in front cannot be shared. Ask the user which tab to open, or pass its tabId.');
    }
    return inFront;
  }

  async handleRequestUserTab(args: ToolArgs<'request_user_tab'>, { sessionId, call, note }: SessionCall) {
    const asked = args.tabId != null ? await this.userTab(sessionId, args.tabId) : await this.guessUserTab(args.hint);
    const tabId = asked.id as number;
    this.ctx.permissions.assertNotBlocked(asked.url || '');
    // Draws the panel that points to the question: a page of the person may have no script of ours yet.
    await ensureVisualIndicator(tabId);
    const perm = await this.ctx.permissions.checkToolPermission(sessionId, tabId, 'tabs_manage_mcp', asked.url, { action: 'adopt_tab', tabId }, {
      call,
      note,
      summary: await aboutTab('ask_adopt', asked),
      detail: args.hint && `hint: ${args.hint}`,
    });
    if (!perm.allowed) throw new NsmError('TAB_SHARE_DECLINED', `TabShareDeclinedError: Tab ${tabId} was not shared. ${perm.error}`);

    const { tab } = await this.ctx.tabGroups.grantSharedTab(sessionId, tabId, {
      adoptIntoGroup: Boolean(args.adoptIntoGroup),
    });
    return {
      status: 'shared',
      sharedTabId: tab.id,
      ...(await shownTab(tab)),
      shared: true,
      note: `${perm.decision === 'auto' ? 'The user was not asked about this tab: a setting or an earlier answer allows it.' : 'The user shared this tab.'} Do not close it or navigate away from it unless explicitly asked.`,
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
