// Not Simple MCP — Smart Tab & TabGroup Orchestrator
// Handles multi-agent session confinement, color-coded Tab Groups, live status badges (⌛/🔔/✅/📌),
// lifecycle policies (auto | ephemeral | keep), isolated windows, child-tab auto-adoption & idle sweep.

export class TabConfinementError extends Error {
  constructor(tabId, sessionId, groupId) {
    super(
      `TabConfinementError: Tab ${tabId} does not belong to session '${sessionId}' (expected groupId=${groupId}). Call tabs_context_mcp or tabs_create_mcp first.`
    );
    this.name = 'TabConfinementError';
    this.tabId = tabId;
    this.sessionId = sessionId;
    this.groupId = groupId;
  }
}

export const GROUP_COLORS = ['blue', 'cyan', 'purple', 'green', 'orange', 'red', 'pink', 'grey'];

export const GROUP_COLOR_HEX = {
  blue: '#38bdf8',
  cyan: '#22d3ee',
  purple: '#c084fc',
  green: '#34d399',
  orange: '#fb923c',
  red: '#f87171',
  pink: '#f472b6',
  grey: '#94a3b8',
};

export const DEFAULT_LIFECYCLE_SETTINGS = {
  defaultLifecycle: 'auto', // 'auto' | 'ephemeral' | 'keep'
  autoIdleTimeoutMinutes: 10,
  closeAutoGroupsOnDisconnect: false,
  defaultIsolatedWindow: false,
  guardUnfocusedWindows: true,
};

const STATUS_PREFIX_RE = /^(?:⌛|🔔|✅|📌)\s*/gu;
const IDLE_SWEEP_ALARM = 'tab-group-idle-sweep';
const COMPLETION_DELAY_MS = 18000;

export class TabGroupManager {
  constructor({ onSessionCompleted } = {}) {
    /** @type {Map<string, { sessionId: string, agentName: string, groupId: number, windowId: number, isolatedWindow: boolean, baseTitle: string, color: string, status: 'idle'|'running'|'waiting'|'completed', lifecycle: 'auto'|'ephemeral'|'keep', createdAt: number, lastActivityAt: number }>} */
    this.sessions = new Map();
    /** @type {Map<string, ReturnType<typeof setTimeout>>} */
    this.completionTimers = new Map();
    /** @type {Map<string, ReturnType<typeof setTimeout>>} */
    this.disconnectTimers = new Map();
    this.colorCursor = 0;
    this.onSessionCompleted = onSessionCompleted || (() => {});
    this.lifecycleSettings = { ...DEFAULT_LIFECYCLE_SETTINGS };
    this.initialized = false;
    this.initPromise = null;
  }

  async init() {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      await this.loadLifecycleSettings();
      await this.restoreFromStorage();
      this.initialized = true;
      this.registerListeners();

      try {
        if (chrome.alarms?.create) {
          await chrome.alarms.create(IDLE_SWEEP_ALARM, { periodInMinutes: 1 });
        }
      } catch (e) {
        console.warn('[TabGroupManager] Failed to create idle alarm:', e);
      }
    })();
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  async loadLifecycleSettings() {
    try {
      const data = await chrome.storage?.local?.get('nsmLifecycleSettings');
      if (data?.nsmLifecycleSettings && typeof data.nsmLifecycleSettings === 'object') {
        this.lifecycleSettings = {
          ...DEFAULT_LIFECYCLE_SETTINGS,
          ...data.nsmLifecycleSettings,
        };
      }
    } catch {}
  }

  async saveLifecycleSettings(partial = {}) {
    await this.loadLifecycleSettings();
    this.lifecycleSettings = {
      ...this.lifecycleSettings,
      ...partial,
    };
    try {
      await chrome.storage?.local?.set({ nsmLifecycleSettings: this.lifecycleSettings });
    } catch {}
    return this.lifecycleSettings;
  }

  async restoreFromStorage() {
    try {
      const data = await chrome.storage?.session?.get(['nsmSessions']);
      const stored = data?.nsmSessions;
      if (stored && typeof stored === 'object') {
        for (const [sessionId, info] of Object.entries(stored)) {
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
    } catch (e) {
      console.warn('[TabGroupManager] restoreFromStorage error:', e);
    }
  }

  async persistToStorage() {
    try {
      const obj = {};
      for (const [k, v] of this.sessions.entries()) {
        obj[k] = v;
      }
      await chrome.storage?.session?.set({ nsmSessions: obj });
    } catch {}
  }

  async markAgentOpenedTab(tabId) {
    try {
      await chrome.storage?.session?.set({ [`sessionOpenedTab.${tabId}`]: true });
    } catch {}
  }

  async isAgentOpenedTab(tabId) {
    try {
      const key = `sessionOpenedTab.${tabId}`;
      const res = await chrome.storage?.session?.get(key);
      return Boolean(res && res[key]);
    } catch {
      return false;
    }
  }

  registerListeners() {
    if (typeof chrome === 'undefined') return;

    // 1. Auto-adopt child tabs created with openerTabId in a managed group
    chrome.tabs?.onCreated?.addListener(async (tab) => {
      try {
        if (!tab.id || !tab.openerTabId) return;
        const opener = await chrome.tabs.get(tab.openerTabId).catch(() => null);
        if (!opener || !opener.groupId || opener.groupId === -1) return;

        const session = this.findSessionByGroupId(opener.groupId);
        if (!session) return;

        await this.markAgentOpenedTab(tab.id);
        await chrome.tabs.group({
          tabIds: [tab.id],
          groupId: session.groupId,
        });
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

        const session = this.findSessionByGroupId(srcTab.groupId);
        if (!session) return;

        await this.markAgentOpenedTab(tabId);
        const newTab = await chrome.tabs.get(tabId).catch(() => null);
        if (newTab && newTab.windowId !== session.windowId) {
          await chrome.tabs.move(tabId, { windowId: session.windowId, index: -1 });
        }
        await chrome.tabs.group({
          tabIds: [tabId],
          groupId: session.groupId,
        });
        session.lastActivityAt = Date.now();
        await this.persistToStorage();
      } catch (e) {
        console.debug('[TabGroupManager] onCreatedNavigationTarget skipped:', e);
      }
    });

    // 3. Clean up session when its tab group is removed by user
    chrome.tabGroups?.onRemoved?.addListener(async (group) => {
      const session = this.findSessionByGroupId(group.id);
      if (session) {
        this.clearCompletionTimer(session.sessionId);
        this.clearDisconnectTimer(session.sessionId);
        this.sessions.delete(session.sessionId);
        await this.persistToStorage();
      }
    });

    // 4. Periodic idle sweep alarm
    chrome.alarms?.onAlarm?.addListener((alarm) => {
      if (alarm.name === IDLE_SWEEP_ALARM) {
        this.sweepIdleGroups().catch(() => {});
      }
    });
  }

  findSessionByGroupId(groupId) {
    for (const session of this.sessions.values()) {
      if (session.groupId === groupId) return session;
    }
    return null;
  }

  findSessionByTab(tab) {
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

  isSharedTab(sessionId, tabId) {
    const session = this.sessions.get(sessionId);
    return Boolean(session && Array.isArray(session.sharedTabIds) && session.sharedTabIds.includes(tabId));
  }

  async grantSharedTab(sessionId = 'default', tabId, { displayName = 'Not Simple', adoptIntoGroup = false } = {}) {
    await this.init();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error(`Tab ${tabId} does not exist.`);

    let session = this.sessions.get(sessionId);
    if (!session) {
      await this.getOrCreateSessionTabContext(sessionId, {
        createIfEmpty: true,
        displayName,
      });
      session = this.sessions.get(sessionId);
    }
    if (!Array.isArray(session.sharedTabIds)) session.sharedTabIds = [];
    if (!session.sharedTabIds.includes(tabId)) {
      session.sharedTabIds.push(tabId);
    }
    if (adoptIntoGroup && session.groupId) {
      if (tab.windowId !== session.windowId) {
        await chrome.tabs.move(tabId, { windowId: session.windowId, index: -1 }).catch(() => {});
      }
      await chrome.tabs.group({ tabIds: [tabId], groupId: session.groupId }).catch(() => {});
    }
    session.lastActivityAt = Date.now();
    await this.persistToStorage();
    return { tab, session };
  }

  async getSessionTabsWithShared(session) {
    if (!session) return [];
    const groupTabs =
      session.groupId && session.groupId !== -1
        ? await chrome.tabs.query({ groupId: session.groupId }).catch(() => [])
        : [];
    const seen = new Set(groupTabs.map((t) => t.id));
    const extras = [];
    if (Array.isArray(session.sharedTabIds)) {
      const aliveShared = [];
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

  async pickUnusedColor(windowId, preferredColor) {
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

  async findTargetWindowId() {
    try {
      const lastFocused = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
      if (lastFocused && lastFocused.id) return lastFocused.id;
    } catch {}
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
    if (wins.length > 0 && wins[0].id) return wins[0].id;
    const created = await chrome.windows.create({ focused: false });
    return created.id;
  }

  /**
   * Returns all tabs in a session's tab group, or creates a new session tab group if needed.
   */
  async getOrCreateSessionTabContext(
    sessionId = 'default',
    {
      createIfEmpty = true,
      displayName = 'Not Simple',
      color = null,
      url = 'about:blank',
      lifecycle = /** @type {string | null} */ (null),
      isolatedWindow = null,
    } = {}
  ) {
    await this.init();
    this.clearDisconnectTimer(sessionId);

    let session = this.sessions.get(sessionId);
    if (session) {
      const allTabs = await this.getSessionTabsWithShared(session);
      if (allTabs.length > 0) {
        session.lastActivityAt = Date.now();
        if (lifecycle && ['auto', 'ephemeral', 'keep'].includes(lifecycle)) {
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
        await this.persistToStorage();
        return this.formatTabContext(session, allTabs);
      } else {
        this.sessions.delete(sessionId);
      }
    }

    if (!createIfEmpty) {
      return {
        sessionId,
        groupId: null,
        windowId: null,
        status: 'uninitialized',
        lifecycle: lifecycle || this.lifecycleSettings.defaultLifecycle || 'auto',
        tabs: [],
        message: 'No active tab group for this session. Pass createIfEmpty=true or call tabs_create_mcp.',
      };
    }

    const useIsolatedWindow =
      isolatedWindow !== null ? Boolean(isolatedWindow) : Boolean(this.lifecycleSettings.defaultIsolatedWindow);
    const resolvedLifecycle =
      lifecycle && ['auto', 'ephemeral', 'keep'].includes(lifecycle)
        ? lifecycle
        : this.lifecycleSettings.defaultLifecycle || 'auto';

    let windowId;
    let newTab;

    if (useIsolatedWindow) {
      const createdWin = await chrome.windows.create({
        url: url || 'about:blank',
        focused: false,
        width: 1360,
        height: 860,
      });
      windowId = createdWin.id;
      newTab = createdWin.tabs?.[0] || (await chrome.tabs.query({ windowId }))[0];
    } else {
      windowId = await this.findTargetWindowId();
      newTab = await chrome.tabs.create({
        windowId,
        url: url || 'about:blank',
        active: false,
      });
    }

    await this.markAgentOpenedTab(newTab.id);

    const chosenColor = await this.pickUnusedColor(windowId, color);
    const cleanTitle = this.stripPrefix(displayName || 'Not Simple');

    const groupId = await chrome.tabs.group({
      tabIds: [newTab.id],
      createProperties: { windowId },
    });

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
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
    };
    this.sessions.set(sessionId, session);
    await this.persistToStorage();

    await this.injectMinimizedClickGuardIfNeeded(newTab.id, windowId);
    const updatedTab = await chrome.tabs.get(newTab.id).catch(() => newTab);
    return this.formatTabContext(session, [updatedTab]);
  }

  /**
   * Creates a new tab inside the session's tab group.
   */
  async createTabInSession(
    sessionId = 'default',
    { url = 'about:blank', active = false, displayName, color, lifecycle, isolatedWindow } = {}
  ) {
    await this.init();
    const ctx = await this.getOrCreateSessionTabContext(sessionId, {
      createIfEmpty: true,
      displayName,
      color,
      lifecycle,
      isolatedWindow,
    });

    // If the group was just created with a blank tab and url was provided, navigate the existing blank tab
    if (
      ctx.tabs.length === 1 &&
      (ctx.tabs[0].url === 'about:blank' || ctx.tabs[0].pendingUrl === 'about:blank') &&
      url &&
      url !== 'about:blank'
    ) {
      const tabId = ctx.tabs[0].id;
      await chrome.tabs.update(tabId, { url, active: Boolean(active) });
      const updated = await this.waitForTabComplete(tabId, 6000);
      await this.injectMinimizedClickGuardIfNeeded(tabId, ctx.windowId);
      const groupTabs = await chrome.tabs.query({ groupId: ctx.groupId });
      return {
        createdTabId: tabId,
        tab: this.serializeTab(updated || ctx.tabs[0]),
        ...this.formatTabContext(this.sessions.get(sessionId), groupTabs),
      };
    }

    const newTab = await chrome.tabs.create({
      windowId: ctx.windowId,
      url: url || 'about:blank',
      active: Boolean(active),
    });
    await this.markAgentOpenedTab(newTab.id);

    await chrome.tabs.group({
      tabIds: [newTab.id],
      groupId: ctx.groupId,
    });

    if (url && url !== 'about:blank') {
      await this.waitForTabComplete(newTab.id, 6000);
    }

    const session = this.sessions.get(sessionId);
    if (session) {
      session.lastActivityAt = Date.now();
      await this.persistToStorage();
    }

    await this.injectMinimizedClickGuardIfNeeded(newTab.id, ctx.windowId);
    const groupTabs = await chrome.tabs.query({ groupId: ctx.groupId });
    return {
      createdTabId: newTab.id,
      tab: this.serializeTab(newTab),
      ...this.formatTabContext(session, groupTabs),
    };
  }

  async waitForTabComplete(tabId, timeoutMs = 6000) {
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
   * Throws `TabConfinementError` if not.
   */
  async assertTabConfinement(sessionId = 'default', tabId) {
    await this.init();
    if (typeof tabId !== 'number') {
      throw new Error('tabId (number) is required.');
    }

    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) {
      throw new Error(`Tab ${tabId} does not exist.`);
    }

    let session = this.sessions.get(sessionId);
    if (!session) {
      if (tab.groupId && tab.groupId !== -1) {
        const existingByGroup = this.findSessionByGroupId(tab.groupId);
        if (existingByGroup) {
          session = existingByGroup;
        }
      }
    }

    if (!session) {
      throw new TabConfinementError(tabId, sessionId, null);
    }

    const isShared = Array.isArray(session.sharedTabIds) && session.sharedTabIds.includes(tabId);
    if (tab.groupId !== session.groupId && !isShared) {
      throw new TabConfinementError(tabId, session.sessionId, session.groupId);
    }

    session.lastActivityAt = Date.now();
    return { tab, session, isShared };
  }

  stripPrefix(title = '') {
    return String(title).replace(STATUS_PREFIX_RE, '').trim() || 'Not Simple';
  }

  async updateGroupBadge(sessionId, status, extraOptions = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.status = status;
    session.lastActivityAt = Date.now();

    let prefix = '';
    if (status === 'running') prefix = '⌛ ';
    else if (status === 'waiting') prefix = '🔔 ';
    else if (status === 'completed') prefix = session.lifecycle === 'keep' ? '📌 ' : '✅ ';
    else if (session.lifecycle === 'keep') prefix = '📌 ';

    const fullTitle = `${prefix}${session.baseTitle}`;
    const updateProps = { title: fullTitle };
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

  clearCompletionTimer(sessionId) {
    const timer = this.completionTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.completionTimers.delete(sessionId);
    }
  }

  clearDisconnectTimer(sessionId) {
    const timer = this.disconnectTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.disconnectTimers.delete(sessionId);
    }
  }

  async markRunning(sessionId) {
    this.clearCompletionTimer(sessionId);
    this.clearDisconnectTimer(sessionId);
    await this.updateGroupBadge(sessionId, 'running', { collapsed: false });
  }

  async markWaitingForAck(sessionId) {
    this.clearCompletionTimer(sessionId);
    await this.updateGroupBadge(sessionId, 'waiting', { collapsed: false });
  }

  scheduleMarkCompleted(sessionId, delayMs = COMPLETION_DELAY_MS) {
    this.clearCompletionTimer(sessionId);
    const session = this.sessions.get(sessionId);
    // Ephemeral sessions wait until explicit complete/close_group or disconnect unless timer fires
    const effectiveDelay = session?.lifecycle === 'ephemeral' ? Math.min(delayMs, 5000) : delayMs;
    const timer = setTimeout(() => {
      this.completionTimers.delete(sessionId);
      this.markCompletedNow(sessionId).catch(() => {});
    }, effectiveDelay);
    this.completionTimers.set(sessionId, timer);
  }

  async closeSessionGroup(sessionId) {
    this.clearCompletionTimer(sessionId);
    this.clearDisconnectTimer(sessionId);
    const session = this.sessions.get(sessionId);
    if (!session) return { sessionId, closedTabs: 0, ungroupedTabs: 0 };

    const groupTabs = await chrome.tabs.query({ groupId: session.groupId }).catch(() => []);
    const sharedSet = new Set(Array.isArray(session.sharedTabIds) ? session.sharedTabIds : []);
    const tabIds = Array.from(new Set([...groupTabs.map((t) => t.id).filter(Boolean), ...sharedSet]));
    this.onSessionCompleted(sessionId, tabIds);

    let closedTabs = 0;
    let ungroupedTabs = 0;
    for (const tab of groupTabs) {
      if (!tab.id) continue;
      if (sharedSet.has(tab.id)) {
        await chrome.tabs.ungroup(tab.id).catch(() => {});
        ungroupedTabs++;
        continue;
      }
      const openedByAgent = await this.isAgentOpenedTab(tab.id);
      if (openedByAgent) {
        await chrome.tabs.remove(tab.id).catch(() => {});
        closedTabs++;
      } else {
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
    return { sessionId, status: 'closed', closedTabs, ungroupedTabs };
  }

  async markCompletedNow(sessionId, { collapseIfInactive = true, forceLifecycle = null } = {}) {
    this.clearCompletionTimer(sessionId);
    const session = this.sessions.get(sessionId);
    if (!session) return;

    const effectiveLifecycle = forceLifecycle || session.lifecycle || 'auto';

    if (effectiveLifecycle === 'ephemeral') {
      return this.closeSessionGroup(sessionId);
    }

    const groupTabs = await chrome.tabs.query({ groupId: session.groupId }).catch(() => []);
    const hasActiveTab = groupTabs.some((t) => t.active);
    const shouldCollapse = effectiveLifecycle === 'keep' ? false : collapseIfInactive && !hasActiveTab;

    await this.updateGroupBadge(sessionId, 'completed', {
      collapsed: shouldCollapse ? true : undefined,
    });

    const tabIds = groupTabs.map((t) => t.id).filter(Boolean);
    this.onSessionCompleted(sessionId, tabIds);
  }

  async handleSessionDisconnected(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    await this.loadLifecycleSettings();

    if (session.lifecycle === 'ephemeral') {
      await this.closeSessionGroup(sessionId);
      return;
    }

    if (session.lifecycle === 'auto' && this.lifecycleSettings.closeAutoGroupsOnDisconnect) {
      this.clearDisconnectTimer(sessionId);
      const timer = setTimeout(() => {
        this.disconnectTimers.delete(sessionId);
        this.closeSessionGroup(sessionId).catch(() => {});
      }, 15000);
      this.disconnectTimers.set(sessionId, timer);
      return;
    }

    await this.markCompletedNow(sessionId, {
      collapseIfInactive: session.lifecycle !== 'keep',
    });
  }

  async cleanupCompletedGroups({ includeIdle = true } = {}) {
    let closedGroups = 0;
    let closedTabs = 0;
    for (const session of Array.from(this.sessions.values())) {
      if (session.lifecycle === 'keep') continue;
      if (session.status === 'completed' || (includeIdle && session.status === 'idle')) {
        const res = await this.closeSessionGroup(session.sessionId);
        closedGroups++;
        closedTabs += res.closedTabs || 0;
      }
    }
    return { closedGroups, closedTabs };
  }

  /**
   * Advanced group management tool handler (rename, recolor, collapse/expand, adopt/close tabs, lifecycle, present_result).
   */
  async manageSessionGroup(sessionId = 'default', actionParams = {}) {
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
      return this.cleanupCompletedGroups();
    }

    const session = this.sessions.get(sessionId);
    if (!session && action !== 'adopt_tab') {
      throw new Error(`Session '${sessionId}' has no active tab group. Call tabs_context_mcp first.`);
    }

    if (action === 'close_group') {
      return this.closeSessionGroup(sessionId);
    }

    if (action === 'set_lifecycle') {
      if (!['auto', 'ephemeral', 'keep'].includes(lifecycle)) {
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
      if (lifecycle && ['auto', 'ephemeral', 'keep'].includes(lifecycle)) {
        session.lifecycle = lifecycle;
      }
      await this.updateGroupBadge(sessionId, status || session.status, { color, collapsed });
    } else if (action === 'adopt_tab' && typeof tabId === 'number') {
      const ctx = await this.getOrCreateSessionTabContext(sessionId, {
        createIfEmpty: true,
        displayName: title || 'Not Simple',
        color,
        lifecycle,
      });
      const targetTab = await chrome.tabs.get(tabId).catch(() => null);
      if (targetTab && targetTab.windowId !== ctx.windowId) {
        await chrome.tabs.move(tabId, { windowId: ctx.windowId, index: -1 });
      }
      await chrome.tabs.group({ tabIds: [tabId], groupId: ctx.groupId });
    } else if (action === 'close_tabs') {
      const rawToClose = Array.isArray(tabIds) ? tabIds : typeof tabId === 'number' ? [tabId] : [];
      const forceCloseShared = Boolean(actionParams.forceCloseShared);
      const toClose = [];
      for (const id of rawToClose) {
        const { isShared } = await this.assertTabConfinement(sessionId, id);
        if (isShared && !forceCloseShared) {
          throw new Error(
            `Tab ${id} was shared by the user (request_user_tab). Do not close user-shared tabs unless explicitly requested (pass forceCloseShared=true).`
          );
        }
        toClose.push(id);
      }
      if (toClose.length > 0) {
        if (Array.isArray(session.sharedTabIds)) {
          session.sharedTabIds = session.sharedTabIds.filter((id) => !toClose.includes(id));
        }
        await chrome.tabs.remove(toClose);
      }
    } else if (action === 'complete') {
      const res = await this.markCompletedNow(sessionId, {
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
    return this.formatTabContext(updatedSession, groupTabs);
  }

  /**
   * Injects `__nsmBgClickGuard` when the window is minimized OR unfocused so `<a target="_blank">`
   * triggered by background agents opens inside the group without stealing window focus.
   * Human clicks inside a focused window (`e.isTrusted && document.hasFocus()`) are never intercepted.
   */
  async injectMinimizedClickGuardIfNeeded(tabId, windowId) {
    try {
      const win = await chrome.windows.get(windowId).catch(() => null);
      if (!win) return;
      const shouldGuard =
        win.state === 'minimized' ||
        (this.lifecycleSettings.guardUnfocusedWindows !== false && win.focused === false);
      if (!shouldGuard) return;

      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          if (window.__nsmBgClickGuard) return;
          window.__nsmBgClickGuard = true;
          document.addEventListener(
            'click',
            (e) => {
              if (e.isTrusted && document.hasFocus()) return;
              const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
              if (!a) return;
              const target = (a.getAttribute('target') || '').toLowerCase();
              if (target === '_blank' || e.ctrlKey || e.metaKey || e.button === 1) {
                e.preventDefault();
                e.stopImmediatePropagation();
                chrome.runtime.sendMessage({
                  type: 'OPEN_BG_TAB_FROM_GUARD',
                  url: a.href,
                });
              }
            },
            true
          );
        },
      });
    } catch {}
  }

  async sweepIdleGroups(maxIdleMs = null) {
    await this.loadLifecycleSettings();
    const effectiveMaxIdleMs =
      typeof maxIdleMs === 'number'
        ? maxIdleMs
        : Math.max(1, Number(this.lifecycleSettings.autoIdleTimeoutMinutes || 10)) * 60 * 1000;

    const now = Date.now();
    for (const [sessionId, session] of this.sessions.entries()) {
      // Pinned ('keep') groups are NEVER auto-swept
      if (session.lifecycle === 'keep') continue;
      if (now - session.lastActivityAt < effectiveMaxIdleMs) continue;
      await this.closeSessionGroup(sessionId);
    }
    await this.persistToStorage();
  }

  async listAllSessions() {
    await this.init();
    const list = [];
    for (const session of this.sessions.values()) {
      const tabs = await this.getSessionTabsWithShared(session);
      list.push(this.formatTabContext(session, tabs));
    }
    return list;
  }

  serializeTab(tab, sharedSet = null) {
    const isShared = Boolean(sharedSet && sharedSet.has(tab.id));
    return {
      tabId: tab.id,
      id: tab.id,
      title: tab.title || '',
      url: tab.url || tab.pendingUrl || '',
      active: Boolean(tab.active),
      status: tab.status || 'complete',
      groupId: tab.groupId,
      windowId: tab.windowId,
      ...(isShared ? { shared: true } : {}),
    };
  }

  formatTabContext(session, tabs) {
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
