// Not Simple MCP — Smart Tab & TabGroup Orchestrator
// Handles multi-agent session confinement, color-coded Tab Groups, live status badges (⌛/🔔/✅/📌),
// lifecycle policies (auto | ephemeral | keep), isolated windows, child-tab auto-adoption & idle sweep.

import { NsmError } from '../../protocol/errors.ts';
import type { ToolArgs } from '../../protocol/tools/index.ts';
import { installClickGuard } from '../page/click-guard.ts';
import { localStore, once, sessionStore } from './storage.ts';
import type { Lifecycle, LifecycleSettings } from '../shared/messages.ts';
import { KeyedLock } from './keyed-lock.ts';
import type { AgentName, AgentState } from './notifications.ts';
import { runInPage } from './in-page.ts';
import { askedInPage } from './page-questions.ts';
import { hasRunningCall } from './running-call.ts';
import { siteOf } from './security/address.ts';

export type SessionStatus = 'idle' | 'running' | 'waiting' | 'completed';
export type GroupColor = 'blue' | 'cyan' | 'purple' | 'green' | 'orange' | 'red' | 'pink' | 'grey';

export interface AgentSession {
  sessionId: string;
  agentName: string;
  groupId: number;
  windowId: number;
  isolatedWindow: boolean;
  baseTitle: string;
  color: GroupColor;
  accentColor: string;
  status: SessionStatus;
  lifecycle: Lifecycle;
  sharedTabIds: number[];
  /** The tab the agent used last. */
  lastTabId?: number;
  /** It has worked since its end was last reported. */
  hasWorked?: boolean;
  /** It has left or said that it has finished, and has not called since. Silence alone may mean that it thinks. */
  agentDone?: boolean;
  /** The empty tab the group began with: the first page opens in it. */
  blankTabId?: number;
  /** What is set on its tabs and goes with the debugger, see HeldState.record. */
  heldState?: Record<number, string[]>;
  /** The sites an answer of the person holds for in each tab, see `SecurityManager.isNewSite`. */
  answeredSites?: Record<number, string[]>;
  /** Sites the person allowed for this agent in each tab (including allow_once), so existing logs stay readable. */
  logAllowedSites?: Record<number, string[]>;
  /** For a blank child tab opened by a page: the opener's URL, whose origin the blank document inherits until left. */
  blankOpenerUrl?: Record<number, string>;
  createdAt: number;
  lastActivityAt: number;
}

/** Sessions written by an older version lack the later fields. */
type LaterField = 'lifecycle' | 'isolatedWindow' | 'agentName' | 'sharedTabIds';
export type StoredSession = Omit<AgentSession, LaterField> & Partial<Pick<AgentSession, LaterField>>;

interface GroupOptions {
  createIfEmpty?: boolean;
  displayName?: string;
  color?: GroupColor | null;
  url?: string;
  active?: boolean;
  lifecycle?: Lifecycle | null;
  isolatedWindow?: boolean | null;
}

type SerializedTab = ReturnType<TabGroupManager['serializeTab']>;
export type TabContext = ReturnType<TabGroupManager['formatTabContext']>;
/** What a session without a tab group looks like. */
interface EmptyTabContext {
  sessionId: string;
  groupId: null;
  windowId: null;
  status: 'uninitialized';
  lifecycle: Lifecycle;
  tabs: SerializedTab[];
  message: string;
}
interface ClosedSession {
  sessionId: string;
  status?: 'closed';
  closedTabs: number;
  ungroupedTabs: number;
  /** Tabs with unsaved changes: they stay open, outside the group. */
  stayedOpen?: number[];
  message?: string;
}

const stayedOpenNote = (tabIds: number[]) =>
  tabIds.length === 0
    ? {}
    : {
        stayedOpen: tabIds,
        message: `Not closed because of unsaved changes: ${tabIds.join(', ')}. Ask the user, or discard them with navigate force=true and close again.`,
      };

const confinementError = (tabId: number, sessionId: string, groupId: number | null) =>
  new NsmError(
    'TAB_CONFINEMENT',
    `TabConfinementError: Tab ${tabId} does not belong to session '${sessionId}' (expected groupId=${groupId}). Call tabs_context_mcp or tabs_create_mcp first.`
  );

export const GROUP_COLORS: GroupColor[] = ['blue', 'cyan', 'purple', 'green', 'orange', 'red', 'pink', 'grey'];

export const GROUP_COLOR_HEX: Record<GroupColor, string> = {
  blue: '#38bdf8',
  cyan: '#22d3ee',
  purple: '#c084fc',
  green: '#34d399',
  orange: '#fb923c',
  red: '#f87171',
  pink: '#f472b6',
  grey: '#94a3b8',
};

export const DEFAULT_LIFECYCLE_SETTINGS: LifecycleSettings = {
  defaultLifecycle: 'auto',
  autoIdleTimeoutMinutes: 10,
  closeAutoGroupsOnDisconnect: false,
  defaultIsolatedWindow: false,
  guardUnfocusedWindows: true,
};

const STATUS_PREFIX_RE = /^(?:⌛|🔔|✅|📌)\s*/gu;
const IDLE_SWEEP_ALARM = 'tab-group-idle-sweep';
const IDLE_DELAY_MS = 18000;

const isLifecycle = (value: unknown): value is Lifecycle =>
  value === 'auto' || value === 'ephemeral' || value === 'keep';

export class TabGroupManager {
  readonly sessions = new Map<string, AgentSession>();
  /** Fast synchronous lookup of the session that currently owns a tab (for CDP event checks). */
  private readonly tabOwners = new Map<number, string>();
  /** Tabs currently being grouped by TabGroupManager itself for the same session. */
  private readonly ownMoves = new Set<number>();
  private readonly tabOwnerListeners: ((tabIds: number[]) => void)[] = [];
  private readonly completionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private colorCursor = 0;
  private readonly ownTabQueue = new KeyedLock<string>();
  private readonly groupQueue = new KeyedLock<string>();
  private readonly onTabsQuiet: (tabIds: number[], options: { ended: boolean }) => void;
  private readonly onIdleLimit: (idleMs: number, busyTabs: Set<number>) => void;
  private readonly closeTab: (tabId: number) => Promise<boolean>;
  private readonly onAgentState: (state: AgentState, session: AgentName, tabId?: number) => void;
  lifecycleSettings: LifecycleSettings = { ...DEFAULT_LIFECYCLE_SETTINGS };

  constructor({
    onTabsQuiet,
    onIdleLimit,
    closeTab,
    onAgentState,
  }: {
    /** No call for a while, or the end: then whatever is held on these tabs can go. */
    onTabsQuiet?: (tabIds: number[], options: { ended: boolean }) => void;
    /** Every minute: what nobody has used for `idleMs` can go, wherever it is. `busyTabs` belong to agents that have called since. */
    onIdleLimit?: (idleMs: number, busyTabs: Set<number>) => void;
    /** False when the tab stayed open. */
    closeTab?: (tabId: number) => Promise<boolean>;
    /**
     * Only what the agent did itself; a group closed or stopped by the person is not reported.
     * 'finished' is the end of its session or connection: silence may just as well mean that it thinks.
     */
    onAgentState?: (state: AgentState, session: AgentName, tabId?: number) => void;
  } = {}) {
    this.onAgentState = onAgentState || (() => {});
    this.onTabsQuiet = onTabsQuiet || (() => {});
    this.onIdleLimit = onIdleLimit || (() => {});
    this.closeTab = closeTab || ((tabId) => chrome.tabs.remove(tabId).then(() => true));
  }

  readonly init = once(async () => {
    await this.loadLifecycleSettings();
    await this.restoreFromStorage();

    try {
      if (chrome.alarms?.create) {
        await chrome.alarms.create(IDLE_SWEEP_ALARM, { periodInMinutes: 1 });
      }
    } catch (e) {
      console.warn('[TabGroupManager] Failed to create idle alarm:', e);
    }
  });

  private readonly loadLifecycleSettings = once(async () => {
    this.lifecycleSettings = { ...DEFAULT_LIFECYCLE_SETTINGS, ...(await localStore.get('nsmLifecycleSettings')).nsmLifecycleSettings };
  });

  async saveLifecycleSettings(partial: Partial<LifecycleSettings> = {}) {
    await this.loadLifecycleSettings();
    const before = this.lifecycleSettings;
    this.lifecycleSettings = {
      ...this.lifecycleSettings,
      ...partial,
    };
    await localStore.set({ nsmLifecycleSettings: this.lifecycleSettings }).catch((err) => {
      this.lifecycleSettings = before;
      throw err;
    });
    return this.lifecycleSettings;
  }

  async restoreFromStorage() {
    const { nsmSessions = {} } = await sessionStore.get('nsmSessions');
    for (const [sessionId, info] of Object.entries(nsmSessions)) {
      try {
        const grp = await chrome.tabGroups.get(info.groupId);
        if (grp) {
          this.sessions.set(sessionId, {
            lifecycle: 'auto',
            isolatedWindow: false,
            agentName: info.baseTitle || sessionId,
            sharedTabIds: Array.isArray(info.sharedTabIds) ? info.sharedTabIds : [],
            ...info,
            windowId: grp.windowId,
          });
        }
      } catch {
        // Group no longer exists
      }
    }
  }

  async persistToStorage() {
    try {
      await sessionStore.set({ nsmSessions: Object.fromEntries(this.sessions) });
    } catch {}
  }

  async markAgentOpenedTab(tabId: number) {
    try {
      await sessionStore.set({ [`sessionOpenedTab.${tabId}` as const]: true });
    } catch {}
  }

  /** One of the session that the person shared or that was taken over from them. */
  async isTabOfPerson(sessionId: string, tabId: number) {
    const { isShared } = await this.assertTabConfinement(sessionId, tabId);
    return isShared || !(await this.isAgentOpenedTab(tabId));
  }

  async isAgentOpenedTab(tabId: number) {
    try {
      const key = `sessionOpenedTab.${tabId}` as const;
      return Boolean((await sessionStore.get(key))[key]);
    } catch {
      return false;
    }
  }

  private async forgetAgentOpenedTab(tabId: number) {
    this.tabOwners.delete(tabId);
    for (const session of this.sessions.values()) {
      delete session.answeredSites?.[tabId];
      delete session.logAllowedSites?.[tabId];
      delete session.blankOpenerUrl?.[tabId];
    }
    await sessionStore.remove(`sessionOpenedTab.${tabId}`).catch(() => {});
  }

  onTabOwnerChanged(listener: (tabIds: number[]) => void) {
    this.tabOwnerListeners.push(listener);
  }

  private notifyTabOwnerChanged(tabIds: number[]) {
    if (!tabIds.length) return;
    for (const listener of this.tabOwnerListeners) listener(tabIds);
  }

  private dropTabFromSession(sessionId: string, tabId: number) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    delete session.answeredSites?.[tabId];
    delete session.logAllowedSites?.[tabId];
    delete session.blankOpenerUrl?.[tabId];
    if (Array.isArray(session.sharedTabIds) && session.sharedTabIds.includes(tabId)) {
      session.sharedTabIds = session.sharedTabIds.filter((id) => id !== tabId);
    }
  }

  private releaseSessionTabIds(session: AgentSession, extraTabIds: number[] = []): number[] {
    const ids = new Set<number>(extraTabIds);
    for (const id of session.sharedTabIds || []) ids.add(id);
    for (const id of Object.keys(session.answeredSites || {})) ids.add(Number(id));
    for (const [tabId, owner] of this.tabOwners) {
      if (owner === session.sessionId) ids.add(tabId);
    }
    const list = [...ids].filter((id) => Number.isFinite(id));
    for (const id of list) {
      if (this.tabOwners.get(id) === session.sessionId) this.tabOwners.delete(id);
    }
    return list;
  }

  private async groupForOwnSession<T>(sessionId: string, tabId: number, work: () => Promise<T>): Promise<T> {
    this.tabOwners.set(tabId, sessionId);
    this.ownMoves.add(tabId);
    try {
      return await work();
    } finally {
      this.ownMoves.delete(tabId);
    }
  }

  /** Call at the top level: the event may be what woke the service worker, so each handler loads the sessions first. */
  registerListeners() {
    // 1. Auto-adopt child tabs created with openerTabId in a managed group
    chrome.tabs?.onCreated?.addListener(async (tab) => {
      try {
        if (!tab.id || !tab.openerTabId) return;
        const opener = await chrome.tabs.get(tab.openerTabId).catch(() => null);
        if (!opener || !opener.groupId || opener.groupId === -1) return;

        await this.init();
        const session = this.findSessionByGroupId(opener.groupId);
        if (!session) return;

        this.answerAsIn(session, tab.id, tab.openerTabId, opener.url, tab.url || tab.pendingUrl);
        await this.markAgentOpenedTab(tab.id);
        await this.groupForOwnSession(session.sessionId, tab.id, () =>
          chrome.tabs.group({
            tabIds: [tab.id as number],
            groupId: session.groupId,
          })
        );
        session.lastActivityAt = Date.now();
        await this.persistToStorage();
      } catch (e) {
        console.debug('[TabGroupManager] onCreated auto-group skipped:', e);
      }
    });

    // 2. Auto-adopt popups / target="_blank" windows via webNavigation.onCreatedNavigationTarget
    chrome.webNavigation?.onCreatedNavigationTarget?.addListener(async (details) => {
      try {
        const { sourceTabId, tabId } = details;
        if (!sourceTabId || !tabId) return;
        const srcTab = await chrome.tabs.get(sourceTabId).catch(() => null);
        if (!srcTab || !srcTab.groupId || srcTab.groupId === -1) return;

        await this.init();
        const session = this.findSessionByGroupId(srcTab.groupId);
        if (!session) return;

        const newTab = await chrome.tabs.get(tabId).catch(() => null);
        this.answerAsIn(session, tabId, sourceTabId, srcTab.url, newTab?.url || newTab?.pendingUrl || details.url);
        await this.markAgentOpenedTab(tabId);
        if (newTab && newTab.windowId !== session.windowId) {
          await chrome.tabs.move(tabId, { windowId: session.windowId, index: -1 });
        }
        await this.groupForOwnSession(session.sessionId, tabId, () =>
          chrome.tabs.group({
            tabIds: [tabId],
            groupId: session.groupId,
          })
        );
        session.lastActivityAt = Date.now();
        await this.persistToStorage();
      } catch (e) {
        console.debug('[TabGroupManager] onCreatedNavigationTarget skipped:', e);
      }
    });

    // 3. Clean up session when its tab group is removed by user
    chrome.tabGroups?.onRemoved?.addListener(async (group) => {
      await this.init();
      const session = this.findSessionByGroupId(group.id);
      if (session) {
        this.clearCompletionTimer(session.sessionId);
        this.clearDisconnectTimer(session.sessionId);
        const released = this.releaseSessionTabIds(session);
        this.sessions.delete(session.sessionId);
        this.notifyTabOwnerChanged(released);
        this.onTabsQuiet(released, { ended: true });
        await this.persistToStorage();
      }
    });

    // Every change of groupId updates ownership and drops any prior session's dialog policy.
    chrome.tabs?.onUpdated?.addListener(async (tabId, { groupId }, tab) => {
      if (groupId === undefined) return;
      if (this.ownMoves.has(tabId)) return;
      await this.init();
      const prevOwnerId = this.tabOwners.get(tabId);
      const groupSession = groupId !== -1 ? this.findSessionByGroupId(groupId) : null;
      const nextSession = groupSession ?? (groupId === -1 ? this.findSessionByTab(tab) : null);

      if (nextSession) {
        if (prevOwnerId === nextSession.sessionId) return;
        for (const s of this.sessions.values()) {
          if (s.sessionId !== nextSession.sessionId) this.dropTabFromSession(s.sessionId, tabId);
        }
        this.tabOwners.set(tabId, nextSession.sessionId);
        this.notifyTabOwnerChanged([tabId]);
        if (prevOwnerId) this.onTabsQuiet([tabId], { ended: true });
        await this.persistToStorage();
        return;
      }

      if (groupId !== -1 && this.findSessionByTab(tab)) return;
      this.tabOwners.delete(tabId);
      this.notifyTabOwnerChanged([tabId]);
      this.onTabsQuiet([tabId], { ended: true });
      await this.forgetAgentOpenedTab(tabId);
    });
    chrome.tabs?.onRemoved?.addListener((tabId) => this.forgetAgentOpenedTab(tabId));

    // 4. Periodic idle sweep alarm
    chrome.alarms?.onAlarm?.addListener((alarm) => {
      if (alarm.name === IDLE_SWEEP_ALARM) {
        this.init()
          .then(() => this.sweepIdleGroups())
          .catch(() => {});
      }
    });
  }

  /** A tab that a page has opened comes with the answers of that page, not with one for its own site. */
  answerAsIn(session: AgentSession, tabId: number, openerTabId: number, openerUrl?: string, childUrl?: string) {
    this.tabOwners.set(tabId, session.sessionId);
    session.answeredSites = { ...session.answeredSites, [tabId]: session.answeredSites?.[openerTabId] ?? [] };
    const effectiveOpener = (openerUrl && siteOf(openerUrl) ? openerUrl : session.blankOpenerUrl?.[openerTabId]) || '';
    if (effectiveOpener && (!childUrl || /^about:blank(?:[?#]|$)/i.test(childUrl))) {
      session.blankOpenerUrl = { ...session.blankOpenerUrl, [tabId]: effectiveOpener };
    }
  }

  /** The person gives their tab together with the page in it. A tab the session has already is no gift. */
  private takeWithPage(session: AgentSession, tab: chrome.tabs.Tab) {
    if (typeof tab.id === 'number') this.tabOwners.set(tab.id, session.sessionId);
    if (this.findSessionByTab(tab) !== session) session.answeredSites = { ...session.answeredSites, [tab.id as number]: [siteOf(tab.url)] };
  }

  /** Synchronous lookup of the session owning `tabId` (no chrome.tabs.get). */
  findSessionByTabId(tabId: number): AgentSession | null {
    const owned = this.tabOwners.get(tabId);
    if (owned) {
      const session = this.sessions.get(owned);
      if (session) return session;
      this.tabOwners.delete(tabId);
    }
    for (const session of this.sessions.values()) {
      if (Array.isArray(session.sharedTabIds) && session.sharedTabIds.includes(tabId)) return session;
      if (session.answeredSites && tabId in session.answeredSites) return session;
      if (session.lastTabId === tabId) return session;
    }
    return null;
  }

  findSessionByGroupId(groupId: number) {
    for (const session of this.sessions.values()) {
      if (session.groupId === groupId) return session;
    }
    return null;
  }

  findSessionByTab(tab: chrome.tabs.Tab | null | undefined) {
    if (!tab) return null;
    if (tab.id) {
      for (const session of this.sessions.values()) {
        if (Array.isArray(session.sharedTabIds) && session.sharedTabIds.includes(tab.id)) {
          return session;
        }
      }
    }
    if (!tab.groupId || tab.groupId === -1) return null;
    return this.findSessionByGroupId(tab.groupId);
  }

  isSharedTab(sessionId: string, tabId: number) {
    const session = this.sessions.get(sessionId);
    return Boolean(session && Array.isArray(session.sharedTabIds) && session.sharedTabIds.includes(tabId));
  }

  async grantSharedTab(sessionId = 'default', tabId: number, { displayName = 'Not Simple', adoptIntoGroup = false } = {}) {
    await this.init();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error(`Tab ${tabId} does not exist.`);

    let session = this.sessions.get(sessionId);
    if (!session) {
      await this.getOrCreateSessionTabContext(sessionId, {
        createIfEmpty: true,
        displayName,
      });
      session = this.sessions.get(sessionId) as AgentSession;
    }
    if (!Array.isArray(session.sharedTabIds)) session.sharedTabIds = [];
    const prevOwnerId = this.tabOwners.get(tabId);
    if (prevOwnerId && prevOwnerId !== session.sessionId) {
      this.dropTabFromSession(prevOwnerId, tabId);
      this.notifyTabOwnerChanged([tabId]);
    }
    this.takeWithPage(session, tab);
    if (!session.sharedTabIds.includes(tabId)) {
      session.sharedTabIds.push(tabId);
    }
    if (adoptIntoGroup && session.groupId) {
      if (tab.windowId !== session.windowId) {
        await chrome.tabs.move(tabId, { windowId: session.windowId, index: -1 }).catch(() => {});
      }
      await this.groupForOwnSession(session.sessionId, tabId, () =>
        chrome.tabs.group({ tabIds: [tabId], groupId: session.groupId }).catch(() => {})
      );
    }
    session.lastActivityAt = Date.now();
    await this.persistToStorage();
    return { tab, session };
  }

  async getSessionTabsWithShared(session: AgentSession): Promise<chrome.tabs.Tab[]> {
    if (!session) return [];
    const groupTabs =
      session.groupId && session.groupId !== -1
        ? await chrome.tabs.query({ groupId: session.groupId })
        : [];
    const seen = new Set(groupTabs.map((t) => t.id));
    const extras: chrome.tabs.Tab[] = [];
    if (Array.isArray(session.sharedTabIds)) {
      const aliveShared: number[] = [];
      for (const sid of session.sharedTabIds) {
        const st = await chrome.tabs.get(sid).catch(() => null);
        if (st) {
          aliveShared.push(sid);
          if (!seen.has(sid)) extras.push(st);
        }
      }
      session.sharedTabIds = aliveShared;
    }
    return [...groupTabs, ...extras];
  }

  async pickUnusedColor(windowId: number, preferredColor?: GroupColor | null): Promise<GroupColor> {
    if (preferredColor && GROUP_COLORS.includes(preferredColor)) {
      return preferredColor;
    }
    try {
      const existingGroups = await chrome.tabGroups.query({ windowId });
      const usedColors = new Set(existingGroups.map((g) => g.color));
      for (let i = 0; i < GROUP_COLORS.length; i++) {
        const candidate = GROUP_COLORS[(this.colorCursor + i) % GROUP_COLORS.length];
        if (!usedColors.has(candidate)) {
          this.colorCursor = (this.colorCursor + i + 1) % GROUP_COLORS.length;
          return candidate;
        }
      }
    } catch {}
    const color = GROUP_COLORS[this.colorCursor % GROUP_COLORS.length];
    this.colorCursor = (this.colorCursor + 1) % GROUP_COLORS.length;
    return color;
  }

  async findTargetWindowId(): Promise<number> {
    try {
      const lastFocused = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
      if (lastFocused && lastFocused.id) return lastFocused.id;
    } catch {}
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
    if (wins.length > 0 && wins[0].id) return wins[0].id;
    const created = await chrome.windows.create({ focused: false });
    return created?.id as number;
  }

  /**
   * Returns all tabs in a session's tab group, or creates a new session tab group if needed.
   * Only `createIfEmpty: false` can end without a group.
   */
  async getOrCreateSessionTabContext(
    sessionId?: string,
    options?: Omit<GroupOptions, 'createIfEmpty'> & { createIfEmpty?: true }
  ): Promise<TabContext>;
  async getOrCreateSessionTabContext(
    sessionId: string | undefined,
    options: GroupOptions & { createIfEmpty: boolean }
  ): Promise<TabContext | EmptyTabContext>;
  async getOrCreateSessionTabContext(
    sessionId = 'default',
    options: GroupOptions = {}
  ): Promise<TabContext | EmptyTabContext> {
    const opened = await this.openSession(sessionId, options);
    if (opened) return this.formatTabContext(opened.session, opened.tabs);
    return {
      sessionId,
      groupId: null,
      windowId: null,
      status: 'uninitialized',
      lifecycle: options.lifecycle || this.lifecycleSettings.defaultLifecycle || 'auto',
      tabs: [],
      message: 'No active tab group for this session. Pass createIfEmpty=true or call tabs_create_mcp.',
    };
  }

  /** Two first calls at once must not make two groups. */
  private async openSession(sessionId: string, options: GroupOptions) {
    await this.init();
    return this.groupQueue.run(sessionId, () => this.findOrCreateGroup(sessionId, options));
  }

  /** Null when there is none and `createIfEmpty` is false. */
  private async findOrCreateGroup(
    sessionId: string,
    {
      createIfEmpty = true,
      displayName = 'Not Simple',
      color = null,
      url = 'about:blank',
      active = false,
      lifecycle = null,
      isolatedWindow = null,
    }: GroupOptions
  ): Promise<{ session: AgentSession; tabs: chrome.tabs.Tab[]; isNew: boolean } | null> {
    this.clearDisconnectTimer(sessionId);

    let session = this.sessions.get(sessionId);
    if (session) {
      const allTabs = await this.getSessionTabsWithShared(session);
      if (allTabs.length > 0) {
        this.noteCall(session);
        if (isLifecycle(lifecycle)) {
          session.lifecycle = lifecycle;
        }
        if (
          displayName &&
          displayName !== 'Not Simple' &&
          session.baseTitle === 'Not Simple'
        ) {
          session.baseTitle = this.stripPrefix(displayName);
          session.agentName = session.baseTitle;
        }
        await this.updateGroupBadge(session.sessionId, session.status);
        return { session, tabs: allTabs, isNew: false };
      } else {
        this.sessions.delete(sessionId);
      }
    }

    if (!createIfEmpty) return null;

    const useIsolatedWindow =
      isolatedWindow !== null ? Boolean(isolatedWindow) : Boolean(this.lifecycleSettings.defaultIsolatedWindow);
    const resolvedLifecycle =
      isLifecycle(lifecycle)
        ? lifecycle
        : this.lifecycleSettings.defaultLifecycle || 'auto';

    let windowId: number;
    let newTab: chrome.tabs.Tab;

    if (useIsolatedWindow) {
      const createdWin = await chrome.windows.create({
        url: url || 'about:blank',
        focused: false,
        width: 1360,
        height: 860,
      });
      windowId = createdWin?.id as number;
      newTab = createdWin?.tabs?.[0] || (await chrome.tabs.query({ windowId }))[0];
    } else {
      windowId = await this.findTargetWindowId();
      newTab = await chrome.tabs.create({
        windowId,
        url: url || 'about:blank',
        active,
      });
    }

    const newTabId = newTab.id as number;
    await this.markAgentOpenedTab(newTabId);

    const chosenColor = await this.pickUnusedColor(windowId, color);
    const cleanTitle = this.stripPrefix(displayName || 'Not Simple');

    const groupId = await this.groupForOwnSession(sessionId, newTabId, () =>
      chrome.tabs.group({
        tabIds: [newTabId],
        createProperties: { windowId },
      })
    );

    await chrome.tabGroups.update(groupId, {
      title: cleanTitle,
      color: chosenColor,
      collapsed: false,
    });

    session = {
      sessionId,
      agentName: cleanTitle,
      groupId,
      windowId,
      isolatedWindow: useIsolatedWindow,
      baseTitle: cleanTitle,
      color: chosenColor,
      accentColor: GROUP_COLOR_HEX[chosenColor] || '#38bdf8',
      status: 'idle',
      lifecycle: resolvedLifecycle,
      sharedTabIds: [],
      ...(url === 'about:blank' ? { blankTabId: newTabId } : {}),
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
    };
    this.sessions.set(sessionId, session);
    await this.persistToStorage();

    await this.injectMinimizedClickGuardIfNeeded(newTabId, windowId);
    const updatedTab = await chrome.tabs.get(newTabId).catch(() => newTab);
    return { session, tabs: [updatedTab], isNew: true };
  }

  /**
   * Creates a new tab inside the session's tab group.
   */
  async createTabInSession(
    sessionId = 'default',
    {
      url = 'about:blank',
      active = false,
      displayName,
      color,
      lifecycle,
      isolatedWindow,
    }: Omit<GroupOptions, 'createIfEmpty'> & { active?: boolean } = {}
  ) {
    const opened = await this.openSession(sessionId, { url, active, displayName, color, lifecycle, isolatedWindow });
    const { session, tabs, isNew } = opened as NonNullable<typeof opened>;
    const hasPage = Boolean(url) && url !== 'about:blank';
    const [first] = tabs;
    let tabId: number;
    if (isNew || (hasPage && tabs.length === 1 && first.id === session.blankTabId && (first.url || first.pendingUrl) === 'about:blank')) {
      tabId = first.id as number;
      // Taken before anything is awaited, or two calls would open their pages in it.
      delete session.blankTabId;
      if (!isNew) await chrome.tabs.update(tabId, { url, active: Boolean(active) });
    } else {
      const newTab = await chrome.tabs.create({ windowId: session.windowId, url: url || 'about:blank', active: Boolean(active) });
      tabId = newTab.id as number;
      await this.markAgentOpenedTab(tabId);
      await this.groupForOwnSession(session.sessionId, tabId, () => chrome.tabs.group({ tabIds: [tabId], groupId: session.groupId }));
    }

    const tab = hasPage ? await this.waitForTabComplete(tabId, 6000) : null;
    session.lastActivityAt = Date.now();
    session.lastTabId = tabId;
    await this.persistToStorage();

    await this.injectMinimizedClickGuardIfNeeded(tabId, session.windowId);
    const groupTabs = await chrome.tabs.query({ groupId: session.groupId });
    return {
      createdTabId: tabId,
      tab: this.serializeTab(tab ?? (await chrome.tabs.get(tabId))),
      ...this.formatTabContext(session, groupTabs),
    };
  }

  /** Opens a tab created by the extension itself inside the session's group and marks it as agent-opened. */
  async openOwnTab(
    sessionId: string,
    url: string,
    { windowId, groupId, active = false }: { windowId?: number; groupId?: number; active?: boolean } = {}
  ) {
    await this.init();
    const session = this.sessions.get(sessionId);
    const hasExplicitGroup = Boolean(groupId && groupId !== -1);
    const targetGroupId = hasExplicitGroup ? groupId : session?.groupId && session.groupId !== -1 ? session.groupId : undefined;
    const targetWindowId = hasExplicitGroup ? (windowId ?? session?.windowId) : (session?.windowId ?? windowId);
    const tab = await chrome.tabs.create({ url, windowId: targetWindowId, active });
    if (typeof tab.id === 'number') {
      await this.markAgentOpenedTab(tab.id);
      if (targetGroupId) {
        await this.groupForOwnSession(sessionId, tab.id, () =>
          chrome.tabs.group({ tabIds: [tab.id as number], groupId: targetGroupId }).catch(() => {})
        );
      } else {
        this.tabOwners.set(tab.id, sessionId);
      }
    }
    return tab;
  }

  /** The tab a call without tabId acts on: the only one the session opened itself, or a new one. Never a user's tab. */
  ownTabId(sessionId = 'default'): Promise<number> {
    // Two calls at once must not open two tabs.
    return this.ownTabQueue.run(sessionId, async () => {
      const { tabs } = await this.getOrCreateSessionTabContext(sessionId);
      const own: number[] = [];
      for (const tab of tabs) {
        if (!tab.shared && (await this.isAgentOpenedTab(tab.id))) own.push(tab.id);
      }
      if (own.length > 1) {
        throw new NsmError('INVALID_ARGS', `InvalidArgsError: navigate: tabId is required, the session has several tabs (${own.join(', ')}).`);
      }
      return own[0] ?? (await this.createTabInSession(sessionId)).createdTabId;
    });
  }

  /** The one tab the session has, its own or one of the person's. */
  async onlyTabId(sessionId = 'default'): Promise<number> {
    await this.init();
    const session = this.sessions.get(sessionId);
    const tabs = session ? await this.getSessionTabsWithShared(session) : [];
    if (tabs.length === 1) return tabs[0].id as number;
    const why = tabs.length ? `the session has several tabs (${tabs.map((t) => t.id).join(', ')})` : 'the session has no tab yet';
    throw new NsmError('INVALID_ARGS', `InvalidArgsError: tabId is required, ${why}.`);
  }

  /** The agent that did something last: who a person means who shares a tab without saying with whom. */
  async latestSessionId(): Promise<string | undefined> {
    await this.init();
    return [...this.sessions.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0]?.sessionId;
  }

  async waitForTabComplete(tabId: number, timeoutMs = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const t = await chrome.tabs.get(tabId).catch(() => null);
      if (!t || (t.status === 'complete' && t.url && t.url !== 'about:blank')) return t;
      await new Promise((r) => setTimeout(r, 120));
    }
    return chrome.tabs.get(tabId).catch(() => null);
  }

  /**
   * Verifies that `tabId` belongs to `sessionId`'s group.
   * Throws TAB_CONFINEMENT if not.
   */
  async assertTabConfinement(sessionId = 'default', tabId: number) {
    await this.init();
    if (typeof tabId !== 'number') {
      throw new Error('tabId (number) is required.');
    }

    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) {
      throw new Error(`Tab ${tabId} does not exist.`);
    }

    const session = this.sessions.get(sessionId);
    if (!session) {
      throw confinementError(tabId, sessionId, null);
    }

    const isShared = Array.isArray(session.sharedTabIds) && session.sharedTabIds.includes(tabId);
    if (tab.groupId !== session.groupId && !isShared) {
      throw confinementError(tabId, session.sessionId, session.groupId);
    }

    session.answeredSites ??= {};
    // A tab the person moved into the group comes with the page in it, one that a page has just opened does not.
    session.answeredSites[tabId] ??= session.answeredSites[tab.openerTabId ?? -1] ?? ((await this.isAgentOpenedTab(tabId)) ? [] : [siteOf(tab.url)]);
    this.tabOwners.set(tabId, session.sessionId);
    this.noteCall(session);
    session.lastTabId = tabId;
    return { tab, session, isShared };
  }

  private noteCall(session: AgentSession) {
    session.lastActivityAt = Date.now();
    session.agentDone = false;
  }

  stripPrefix(title = '') {
    return String(title).replace(STATUS_PREFIX_RE, '').trim() || 'Not Simple';
  }

  async updateGroupBadge(
    sessionId: string,
    status: SessionStatus,
    extraOptions: { color?: GroupColor; collapsed?: boolean } = {}
  ) {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.status = status;

    let prefix = '';
    if (status === 'running') prefix = '⌛ ';
    else if (status === 'waiting') prefix = '🔔 ';
    else if (status === 'completed') prefix = session.lifecycle === 'keep' ? '📌 ' : '✅ ';
    else if (session.lifecycle === 'keep') prefix = '📌 ';

    const fullTitle = `${prefix}${session.baseTitle}`;
    const updateProps: chrome.tabGroups.UpdateProperties = { title: fullTitle };
    if (extraOptions.color && GROUP_COLORS.includes(extraOptions.color)) {
      session.color = extraOptions.color;
      session.accentColor = GROUP_COLOR_HEX[extraOptions.color] || '#38bdf8';
      updateProps.color = extraOptions.color;
    }
    if (typeof extraOptions.collapsed === 'boolean') {
      updateProps.collapsed = extraOptions.collapsed;
    }

    try {
      await chrome.tabGroups.update(session.groupId, updateProps);
    } catch (e) {
      console.debug('[TabGroupManager] tabGroups.update failed:', e);
    }
    await this.persistToStorage();
  }

  clearCompletionTimer(sessionId: string) {
    const timer = this.completionTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.completionTimers.delete(sessionId);
    }
  }

  clearDisconnectTimer(sessionId: string) {
    const timer = this.disconnectTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.disconnectTimers.delete(sessionId);
    }
  }

  async markRunning(sessionId: string) {
    this.clearCompletionTimer(sessionId);
    this.clearDisconnectTimer(sessionId);
    const session = this.sessions.get(sessionId);
    if (session) {
      session.hasWorked = true;
      this.noteCall(session);
    }
    this.onAgentState('running', session ?? { sessionId, agentName: sessionId });
    await this.updateGroupBadge(sessionId, 'running', { collapsed: false });
  }

  /** The agent asks something on this tab and does nothing else until `answer` comes. */
  async whileWaiting<T>(sessionId: string, tabId: number, answer: Promise<T>): Promise<T> {
    await this.markWaitingForAck(sessionId, tabId);
    try {
      return await askedInPage(tabId, answer);
    } finally {
      await this.markAnswered(sessionId);
    }
  }

  /** The question has ended, whatever became of it. The call may end with it, so the way to idle is planned here. */
  async markAnswered(sessionId: string) {
    // "Stop all" ends the session before the question is put away.
    if (this.sessions.get(sessionId)?.status === 'completed') return;
    const shown = this.markRunning(sessionId);
    this.scheduleIdle(sessionId);
    await shown;
  }

  private reportFinished(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session?.hasWorked) return;
    session.hasWorked = false;
    this.onAgentState('finished', session, session.lastTabId);
  }

  /** With a tab, the question is on that page and the person is told where. */
  async markWaitingForAck(sessionId: string, tabId?: number) {
    this.clearCompletionTimer(sessionId);
    // An agent may ask for a tab of the person before it has one of its own.
    const session = this.sessions.get(sessionId) ?? { sessionId, agentName: sessionId };
    if (tabId !== undefined) this.onAgentState('waiting', session, tabId);
    await this.updateGroupBadge(sessionId, 'waiting', { collapsed: false });
  }

  /** A call has ended: the session turns idle unless another one comes. */
  scheduleIdle(sessionId: string, delayMs = IDLE_DELAY_MS) {
    this.clearCompletionTimer(sessionId);
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.lastActivityAt = Date.now();
    void this.persistToStorage();
    const timer = setTimeout(() => {
      this.completionTimers.delete(sessionId);
      // A short call has ended, a longer one goes on.
      if (hasRunningCall(sessionId)) this.scheduleIdle(sessionId, delayMs);
      else this.settleSession(sessionId, 'idle').catch(() => {});
    }, delayMs);
    this.completionTimers.set(sessionId, timer);
  }

  /** The person looks at the tab, hears it, has pinned it, or has opened it since the last call of the agent. */
  private async isUsedByPerson(tab: chrome.tabs.Tab, session: AgentSession): Promise<boolean> {
    if (tab.pinned || tab.audible || (tab.lastAccessed ?? 0) > session.lastActivityAt) return true;
    if (!tab.active || !session.isolatedWindow) return tab.active;
    // In the window of an agent some tab is always in front.
    return Boolean((await chrome.windows.get(tab.windowId).catch(() => null))?.focused);
  }

  /** `spareUsed` leaves the tabs a person uses open, outside the group: for every end that nobody has asked for by name. */
  async closeSessionGroup(sessionId: string, { spareUsed = false } = {}): Promise<ClosedSession> {
    this.clearCompletionTimer(sessionId);
    this.clearDisconnectTimer(sessionId);
    const session = this.sessions.get(sessionId);
    if (!session) return { sessionId, closedTabs: 0, ungroupedTabs: 0 };

    const groupTabs = await chrome.tabs.query({ groupId: session.groupId });
    const sharedSet = new Set(Array.isArray(session.sharedTabIds) ? session.sharedTabIds : []);
    const tabIds = this.releaseSessionTabIds(
      session,
      groupTabs.map((t) => t.id as number).filter(Boolean)
    );
    this.notifyTabOwnerChanged(tabIds);
    this.onTabsQuiet(tabIds, { ended: true });

    let closedTabs = 0;
    let ungroupedTabs = 0;
    const stayedOpen: number[] = [];
    for (const tab of groupTabs) {
      if (!tab.id) continue;
      if (sharedSet.has(tab.id)) {
        await chrome.tabs.ungroup(tab.id).catch(() => {});
        ungroupedTabs++;
        continue;
      }
      const openedByAgent = (await this.isAgentOpenedTab(tab.id)) && !(spareUsed && (await this.isUsedByPerson(tab, session)));
      if (openedByAgent && (await this.closeTab(tab.id).catch(() => true))) {
        closedTabs++;
      } else {
        if (openedByAgent) stayedOpen.push(tab.id);
        await chrome.tabs.ungroup(tab.id).catch(() => {});
        ungroupedTabs++;
      }
    }

    if (session.isolatedWindow && session.windowId) {
      const remaining = await chrome.tabs.query({ windowId: session.windowId }).catch(() => []);
      if (remaining.length === 0) {
        await chrome.windows.remove(session.windowId).catch(() => {});
      }
    }

    this.sessions.delete(sessionId);
    await this.persistToStorage();
    return { sessionId, status: 'closed', closedTabs, ungroupedTabs, ...stayedOpenNote(stayedOpen) };
  }

  async markCompletedNow(
    sessionId: string,
    options: { collapseIfInactive?: boolean; forceLifecycle?: Lifecycle | null; spareUsed?: boolean } = {}
  ): Promise<ClosedSession | undefined> {
    const session = this.sessions.get(sessionId);
    if (session) session.hasWorked = false;
    return this.settleSession(sessionId, 'completed', options);
  }

  private async settleSession(
    sessionId: string,
    status: 'idle' | 'completed',
    { collapseIfInactive = true, forceLifecycle = null, spareUsed = true }: { collapseIfInactive?: boolean; forceLifecycle?: Lifecycle | null; spareUsed?: boolean } = {}
  ): Promise<ClosedSession | undefined> {
    this.clearCompletionTimer(sessionId);
    const session = this.sessions.get(sessionId);
    if (!session) return;

    const effectiveLifecycle = forceLifecycle || session.lifecycle || 'auto';

    if (effectiveLifecycle === 'ephemeral' && status === 'completed') {
      return this.closeSessionGroup(sessionId, { spareUsed });
    }

    const groupTabs = await chrome.tabs.query({ groupId: session.groupId }).catch(() => []);
    const hasActiveTab = groupTabs.some((t) => t.active);
    const shouldCollapse = effectiveLifecycle === 'keep' ? false : collapseIfInactive && !hasActiveTab;

    await this.updateGroupBadge(sessionId, status, {
      collapsed: shouldCollapse ? true : undefined,
    });

    this.onTabsQuiet((await this.getSessionTabsWithShared(session)).map((t) => t.id as number), { ended: status === 'completed' });
  }

  async handleSessionDisconnected(sessionId: string) {
    await this.init();
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.reportFinished(sessionId);
    session.agentDone = true;

    if (session.lifecycle === 'auto' && this.lifecycleSettings.closeAutoGroupsOnDisconnect) {
      this.clearDisconnectTimer(sessionId);
      const timer = setTimeout(() => {
        this.disconnectTimers.delete(sessionId);
        this.closeSessionGroup(sessionId, { spareUsed: true }).catch(() => {});
      }, 15000);
      this.disconnectTimers.set(sessionId, timer);
      return;
    }

    await this.markCompletedNow(sessionId, {
      collapseIfInactive: session.lifecycle !== 'keep',
    });
  }

  /** The person means everything that is not at work; an agent must not close what another one still thinks about. */
  async cleanupCompletedGroups({ byAgent = false } = {}) {
    let closedGroups = 0;
    let closedTabs = 0;
    const stayedOpen: number[] = [];
    for (const session of Array.from(this.sessions.values())) {
      if (session.lifecycle === 'keep') continue;
      if (session.status === 'completed' || (!byAgent && session.status === 'idle')) {
        const res = await this.closeSessionGroup(session.sessionId, { spareUsed: byAgent });
        closedGroups++;
        closedTabs += res.closedTabs || 0;
        stayedOpen.push(...(res.stayedOpen || []));
      }
    }
    return { closedGroups, closedTabs, ...stayedOpenNote(stayedOpen) };
  }

  /**
   * Advanced group management tool handler (rename, recolor, collapse/expand, adopt/close tabs, lifecycle, present_result).
   */
  async manageSessionGroup(sessionId = 'default', actionParams: ToolArgs<'tabs_manage_mcp'>) {
    await this.init();
    const {
      action,
      title,
      color,
      collapsed,
      tabId,
      tabIds,
      status,
      lifecycle,
      focusWindow,
    } = actionParams;

    if (action === 'cleanup_completed') {
      return this.cleanupCompletedGroups({ byAgent: true });
    }

    const stayedOpen: number[] = [];
    const existing = this.sessions.get(sessionId);
    if (!existing && action !== 'adopt_tab') {
      throw new Error(`Session '${sessionId}' has no active tab group. Call tabs_context_mcp first.`);
    }

    // adopt_tab is the only branch that can run without a session, and it does not read this.
    const session = existing as AgentSession;
    if (existing) this.noteCall(existing);

    if (action === 'close_group') {
      this.reportFinished(sessionId);
      return this.closeSessionGroup(sessionId);
    }

    if (action === 'set_lifecycle') {
      if (!isLifecycle(lifecycle)) {
        throw new Error(`Invalid lifecycle '${lifecycle}'. Expected 'auto' | 'ephemeral' | 'keep'.`);
      }
      session.lifecycle = lifecycle;
      await this.updateGroupBadge(sessionId, session.status);
    } else if (action === 'present_result') {
      session.lifecycle = 'keep';
      await this.updateGroupBadge(sessionId, 'completed', { collapsed: false });
      const groupTabs = await chrome.tabs.query({ groupId: session.groupId }).catch(() => []);
      const targetTabId = typeof tabId === 'number' ? tabId : groupTabs[0]?.id;
      if (targetTabId) {
        await chrome.tabs.update(targetTabId, { active: true }).catch(() => {});
      }
      if (focusWindow && session.windowId) {
        await chrome.windows.update(session.windowId, { focused: true }).catch(() => {});
      }
      return this.formatTabContext(session, groupTabs);
    } else if (action === 'update_group') {
      if (title) {
        session.baseTitle = this.stripPrefix(title);
        session.agentName = session.baseTitle;
      }
      if (isLifecycle(lifecycle)) {
        session.lifecycle = lifecycle;
      }
      await this.updateGroupBadge(sessionId, status || session.status, { color, collapsed });
    } else if (action === 'adopt_tab') {
      if (typeof tabId !== 'number') throw new NsmError('INVALID_ARGS', 'InvalidArgsError: tabs_manage_mcp: tabId is required for adopt_tab.');
      const ctx = await this.getOrCreateSessionTabContext(sessionId, {
        createIfEmpty: true,
        displayName: title || 'Not Simple',
        color,
        lifecycle,
      });
      const targetTab = await chrome.tabs.get(tabId).catch(() => null);
      const prevOwnerId = this.tabOwners.get(tabId);
      if (prevOwnerId && prevOwnerId !== sessionId) {
        this.dropTabFromSession(prevOwnerId, tabId);
        this.notifyTabOwnerChanged([tabId]);
      }
      if (targetTab) this.takeWithPage(this.sessions.get(sessionId) as AgentSession, targetTab);
      if (targetTab && targetTab.windowId !== ctx.windowId) {
        await chrome.tabs.move(tabId, { windowId: ctx.windowId, index: -1 });
      }
      await this.groupForOwnSession(sessionId, tabId, () => chrome.tabs.group({ tabIds: [tabId], groupId: ctx.groupId }));
    } else if (action === 'close_tabs') {
      const rawToClose = Array.isArray(tabIds) && tabIds.length ? tabIds : typeof tabId === 'number' ? [tabId] : [];
      if (!rawToClose.length) throw new NsmError('INVALID_ARGS', 'close_tabs needs tabId or tabIds. Nothing was closed.');
      const forceCloseShared = Boolean(actionParams.forceCloseShared);
      const toClose: number[] = [];
      for (const id of rawToClose) {
        if ((await this.isTabOfPerson(sessionId, id)) && !forceCloseShared) {
          throw new Error(
            `Tab ${id} was shared by the user or taken over from them. Close it only when they want it gone: with forceCloseShared=true they are asked.`
          );
        }
        toClose.push(id);
      }
      const closed = await Promise.all(toClose.map((id) => this.closeTab(id)));
      stayedOpen.push(...toClose.filter((_, i) => !closed[i]));
      if (Array.isArray(session.sharedTabIds)) {
        const dropped = toClose.filter((id) => !stayedOpen.includes(id));
        session.sharedTabIds = session.sharedTabIds.filter((id) => !dropped.includes(id));
        for (const id of dropped) {
          if (this.tabOwners.get(id) === sessionId) this.tabOwners.delete(id);
        }
        this.notifyTabOwnerChanged(dropped);
      }
    } else if (action === 'complete') {
      this.reportFinished(sessionId);
      session.agentDone = true;
      const res = await this.markCompletedNow(sessionId, {
        spareUsed: false,
        collapseIfInactive: collapsed !== undefined ? collapsed : true,
        forceLifecycle: lifecycle || null,
      });
      if (res && res.status === 'closed') return res;
    }

    const updatedSession = this.sessions.get(sessionId);
    if (!updatedSession) {
      return { sessionId, status: 'closed', tabs: [] };
    }
    const groupTabs = await chrome.tabs.query({ groupId: updatedSession.groupId }).catch(() => []);
    return { ...this.formatTabContext(updatedSession, groupTabs), ...stayedOpenNote(stayedOpen) };
  }

  /**
   * Injects `__nsmBgClickGuard` when the window is minimized OR unfocused so `<a target="_blank">`
   * triggered by background agents opens inside the group without stealing window focus.
   * Human clicks inside a focused window (`e.isTrusted && document.hasFocus()`) are never intercepted.
   */
  async injectMinimizedClickGuardIfNeeded(tabId: number, windowId: number) {
    try {
      const win = await chrome.windows.get(windowId).catch(() => null);
      if (!win) return;
      const shouldGuard =
        win.state === 'minimized' ||
        (this.lifecycleSettings.guardUnfocusedWindows !== false && win.focused === false);
      if (!shouldGuard) return;

      await runInPage(tabId, installClickGuard);
    } catch {}
  }

  /** Closes what agents have left behind. Of one that is only silent nothing is closed: it may think, or its hub has lost the news of its end. */
  async sweepIdleGroups(maxIdleMs: number | null = null) {
    const effectiveMaxIdleMs =
      typeof maxIdleMs === 'number'
        ? maxIdleMs
        : Math.max(1, Number(this.lifecycleSettings.autoIdleTimeoutMinutes || 10)) * 60 * 1000;

    const busyTabs = new Set<number>();
    for (const session of [...this.sessions.values()]) {
      if (hasRunningCall(session.sessionId) || Date.now() - session.lastActivityAt < effectiveMaxIdleMs) {
        for (const tab of await this.getSessionTabsWithShared(session)) busyTabs.add(tab.id as number);
      } else if (session.agentDone && session.lifecycle !== 'keep') {
        await this.closeSessionGroup(session.sessionId, { spareUsed: true });
      }
    }
    this.onIdleLimit(effectiveMaxIdleMs, busyTabs);
  }

  async listAllSessions() {
    await this.init();
    const list: TabContext[] = [];
    for (const session of this.sessions.values()) {
      const tabs = await this.getSessionTabsWithShared(session);
      list.push(this.formatTabContext(session, tabs));
    }
    return list;
  }

  serializeTab(tab: chrome.tabs.Tab, sharedSet: Set<number> | null = null) {
    const isShared = Boolean(sharedSet && sharedSet.has(tab.id as number));
    return {
      tabId: tab.id as number,
      id: tab.id as number,
      title: tab.title || '',
      url: tab.url || tab.pendingUrl || '',
      active: Boolean(tab.active),
      status: tab.status || 'complete',
      groupId: tab.groupId,
      windowId: tab.windowId,
      ...(isShared ? { shared: true } : {}),
    };
  }

  formatTabContext(session: AgentSession, tabs: chrome.tabs.Tab[]) {
    const sharedSet = new Set(Array.isArray(session.sharedTabIds) ? session.sharedTabIds : []);
    return {
      sessionId: session.sessionId,
      agentName: session.agentName || session.baseTitle,
      groupId: session.groupId,
      windowId: session.windowId,
      isolatedWindow: Boolean(session.isolatedWindow),
      groupTitle: session.baseTitle,
      groupColor: session.color,
      accentColor: session.accentColor || GROUP_COLOR_HEX[session.color] || '#38bdf8',
      status: session.status,
      lifecycle: session.lifecycle || 'auto',
      sharedTabIds: Array.from(sharedSet),
      tabCount: tabs.length,
      tabs: tabs.map((t) => this.serializeTab(t, sharedSet)),
    };
  }
}
