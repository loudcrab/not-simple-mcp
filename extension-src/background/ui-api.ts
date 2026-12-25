import type { RuntimeMessage } from '../shared/messages.ts';
import type { HubBridge } from './bridge.ts';
import type { CDPDebuggerManager } from './cdp-manager.ts';
import { nativeAllowed } from './hub-link.ts';
import { tabWithoutSecret } from './in-page.ts';
import { showSession } from './notifications.ts';
import type { ApprovalWindow } from './own-windows.ts';
import { loadPageMarks } from './page-marks.ts';
import { hostOf } from './security/address.ts';
import type { SecurityManager } from './security-manager.ts';
import { holderOf, RunningCall, stopCalls, stoppedByUser } from './running-call.ts';
import { loadSoundSettings, playSound, saveSoundSettings } from './sound.ts';
import { sessionStore } from './storage.ts';
import type { TabGroupManager } from './tab-group-manager.ts';
import type { TabUiOverlayManager } from './tab-ui-manager.ts';
import type { BrowserToolExecutor } from './tools.ts';
import type { UserscriptManager } from './userscript-manager.ts';
import type { SessionTraceManager, WorkflowManager } from './workflow-manager.ts';

interface UiApiDeps {
  tabGroupManager: TabGroupManager;
  cdpManager: CDPDebuggerManager;
  securityManager: SecurityManager;
  tabUiManager: TabUiOverlayManager;
  traceManager: SessionTraceManager;
  workflowManager: WorkflowManager;
  userscriptManager: UserscriptManager;
  toolExecutor: BrowserToolExecutor;
  bridge: HubBridge;
  approvalWindow: ApprovalWindow;
  emergencyStopAll(): Promise<{ stopped: true; ts: number; note: string; error: string }>;
}

type Sender = chrome.runtime.MessageSender;
type MessageOf<T, M = RuntimeMessage> = M extends { type: infer U } ? (T extends U ? M : never) : never;
type Handlers = { [T in RuntimeMessage['type']]: (msg: MessageOf<T>, sender: Sender) => unknown };

/** What each message is answered with; the pages take their types from here. */
export type UiApi = ReturnType<typeof createUiApi>;

async function requireActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) throw new Error('No active tab');
  return { ...tab, id: tab.id };
}

export function createUiApi(deps: UiApiDeps) {
  const { tabGroupManager, cdpManager, securityManager, tabUiManager, traceManager } = deps;
  const { workflowManager, userscriptManager, toolExecutor, bridge, approvalWindow, emergencyStopAll } = deps;

  async function uiState() {
    const soundSettings = await loadSoundSettings();
    await Promise.all([securityManager.loadSettings(), loadPageMarks()]);
    await tabGroupManager.init();
    await workflowManager.init();
    await userscriptManager.init();
    const [activeTab] = await chrome.tabs
      .query({ active: true, lastFocusedWindow: true })
      .catch((): chrome.tabs.Tab[] => []);
    const [rawSessions, usList, hasMgmtPerm, nativeHostAllowed, activeTabUrl] = await Promise.all([
      tabGroupManager.listAllSessions(),
      userscriptManager.list({ url: activeTab?.url || '' }),
      chrome.permissions.contains({ permissions: ['management'] }).catch(() => false),
      nativeAllowed(),
      activeTab?.id && activeTab.url ? tabWithoutSecret(activeTab.id, { title: '', url: activeTab.url }).then((t) => t.url) : Promise.resolve(activeTab?.url || ''),
    ]);
    const sessions = await Promise.all(
      rawSessions.map(async (session) => ({
        ...session,
        tabs: await Promise.all(session.tabs.map((tab) => tabWithoutSecret(tab.tabId, tab))),
      }))
    );
    return {
      name: 'Not Simple MCP',
      version: chrome.runtime.getManifest().version,
      updateVersion: (await sessionStore.get('nsmUpdateVersion')).nsmUpdateVersion,
      extensionId: chrome.runtime.id,
      bridge: bridge.view(),
      securitySettings: securityManager.getSettings(),
      ownAllowedDomains: securityManager.own.allowedDomains,
      ownBlockedDomains: securityManager.own.blockedDomains,
      lockedSettings: securityManager.locked,
      soundSettings,
      permissionMode: securityManager.getSettings().preset,
      lifecycleSettings: tabGroupManager.lifecycleSettings,
      pendingApprovals: securityManager.listPendingApprovals(),
      sessions,
      workflows: Array.from(workflowManager.workflows.values()).map((w) => ({
        id: w.id,
        name: w.name,
        stepCount: w.stepCount,
        leftOut: w.steps.filter((s) => s.leftOut).length,
        startUrl: w.startUrl,
      })),
      activeRecordings: workflowManager.getActiveRecordings(),
      schedules: Array.from(workflowManager.schedules.values()),
      userscripts: usList.scripts,
      userScriptsApiAvailable: usList.userScriptsApiAvailable,
      managementPermissionGranted: Boolean(hasMgmtPerm),
      nativeHostAllowed,
      activeTabId: activeTab?.id || null,
      activeTabUrl,
      lastUserPick: await toolExecutor.picker.last(),
      tracePillEnabled: Boolean(traceManager.showTracePill),
      traceSpanCount: traceManager.spans.length,
      auditLog: securityManager.getAuditLog({ limit: 80 }),
    };
  }

  function exportTrace(download: boolean) {
    const exported = traceManager.exportJsonl({ limit: 2000 });
    if (download) {
      chrome.downloads
        .download({
          url: 'data:application/jsonl;charset=utf-8,' + encodeURIComponent(exported.jsonl || ''),
          filename: `nsm-trace-${Date.now()}.jsonl`,
          saveAs: false,
        })
        .catch(() => {});
    }
    return { ok: true as const, ...exported };
  }

  const pageTab = (msg: { tabId?: number }, sender: Sender) => (msg.tabId || sender.tab?.id) as number;

  return {
    KEEPALIVE_PING() {
      bridge.ensureConnected();
      return { alive: true };
    },

    // ---- from content scripts
    async OPEN_BG_TAB_FROM_GUARD(msg, sender) {
      const srcTab = sender.tab;
      const targetUrl = String(msg.url || '');
      // Only what a call clicked: scripts of the page click links as well.
      const holder = holderOf(srcTab?.id ?? -1);
      if (!srcTab?.id || !holder || holder.onlyLooks) return { ok: false };
      if (!srcTab.groupId || srcTab.groupId === -1 || !/^https?:/i.test(targetUrl)) return { ok: false };
      await securityManager.loadSettings();
      if (securityManager.blockedBy(targetUrl)) {
        return { ok: false, error: 'Blocked destination URL' };
      }
      const newTab = await chrome.tabs.create({ windowId: srcTab.windowId, url: targetUrl, active: false });
      const newTabId = newTab.id as number;
      await tabGroupManager.markAgentOpenedTab(newTabId);
      const session = tabGroupManager.findSessionByTab(srcTab);
      if (session) tabGroupManager.answerAsIn(session, newTabId, srcTab.id);
      await chrome.tabs.group({ tabIds: [newTabId], groupId: srcTab.groupId });
      return { ok: true, tabId: newTabId };
    },
    async STOP_AGENT_FROM_PAGE(_msg, sender) {
      const srcTab = sender.tab;
      if (srcTab?.id) {
        await tabGroupManager.init();
        const session = tabGroupManager.findSessionByTab(srcTab);
        if (session) stopCalls(stoppedByUser(), session.sessionId);
        if (session) await tabGroupManager.markCompletedNow(session.sessionId, { collapseIfInactive: false });
        else await cdpManager.detach(srcTab.id);
        await tabUiManager.dismiss(srcTab.id, 'all').catch(() => {});
      }
      return { ok: true };
    },
    PERMISSION_PROMPT_DENY: (msg) => ({ ok: securityManager.handlePromptResponse(msg.requestId, 'deny') }),
    async PERMISSION_PROMPT_SHOW() {
      await approvalWindow.bringToFront();
      return { ok: true };
    },
    NSM_PICKER_RESULT: (msg) => ({ ok: toolExecutor.picker.pickers.answer(msg.requestId, msg) }),
    async NSM_STICKER_ADDED(msg, sender) {
      const sticker = await toolExecutor.stickers.recordStickerFromPage(sender.tab?.id, msg.sticker);
      return { ok: Boolean(sticker), sticker };
    },
    NSM_STICKER_SESSION_DONE: (msg) => ({ ok: toolExecutor.stickers.sessions.answer(msg.requestId, msg) }),
    async WORKFLOW_RECORDER_STEP(msg, sender) {
      const { tab } = sender;
      if (!tab?.id) return { ok: false };
      await Promise.all([securityManager.loadSettings(), tabGroupManager.init()]);
      const closed = securityManager.closedInTab(tab);
      return { ok: await workflowManager.recordIncomingStep(tab.id, msg.step, closed && `${hostOf(tab.url)} (${closed})`) };
    },
    EXFILTRATION_BLOCKED_AUDIT(msg, sender) {
      if (sender.tab?.id) toolExecutor.noteStoppedAddress(sender.tab.id, msg.destination);
      securityManager.recordAudit({
        sessionId: 'guard',
        agentName: 'FormSendGuard',
        tabId: sender.tab?.id ?? null,
        tool: 'url_exfiltration_guard',
        domain: securityManager.extractDomain(msg.destination || msg.url || ''),
        riskTier: 'blocked',
        decision: 'blocked_exfiltration',
        status: 'denied',
        summary: `Blocked secret exfiltration to ${msg.destination || 'external URL'}`,
      });
      playSound('error').catch(() => {});
      return { ok: true };
    },
    UI_DOWNLOAD_TRACE_FROM_PILL: () => exportTrace(true),
    TAB_UI_RESPONSE: (msg) => ({ ok: tabUiManager.handleTabResponse(msg.requestId, msg.payload || {}) }),
    TAB_UI_APPLY_MOCK_PRESET: (msg, sender) =>
      tabUiManager.applyMockPreset(pageTab(msg, sender), msg.presetId, Boolean(msg.autoReload)),
    TAB_UI_PROGRESS_ACTION: (msg, sender) => tabUiManager.handleProgressAction(pageTab(msg, sender), msg.action),
    TAB_UI_DISMISS_FROM_PAGE: async (msg, sender) => ({
      ok: true,
      res: await tabUiManager.dismiss(pageTab(msg, sender), msg.target || 'all'),
    }),

    // ---- from the extension's own pages
    UI_GET_STATE: uiState,
    UI_RESOLVE_APPROVAL: (msg) => ({ ok: securityManager.handlePromptResponse(msg.requestId, msg.decision) }),
    UI_GET_PROTECTED_INPUT: (msg) => ({ form: toolExecutor.protectedInput.formOf(msg.requestId) }),
    UI_PROTECTED_INPUT_DONE: (msg) => ({ ok: toolExecutor.protectedInput.done(msg.requestId, msg.filled) }),
    async DEVTOOLS_SELECTION_UPDATED(msg) {
      await toolExecutor.setDevToolsSelection(msg.tabId, msg.selection);
      return { ok: true };
    },
    async UI_START_STICKERS() {
      const tab = await requireActiveTab();
      const result = await toolExecutor.stickers.start(tab.id);
      return { ok: true, result };
    },
    async UI_USERSCRIPT_ACTION(msg) {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const payload = { ...(msg.payload || {}) };
      if (payload.action === 'run_now' && !payload.tabId && activeTab?.id) payload.tabId = activeTab.id;
      const result = await toolExecutor.userscripts.handleUserscriptManager(payload, activeTab?.url || '');
      return { ok: true as const, result };
    },
    UI_EXPORT_TRACE: (msg) => exportTrace(Boolean(msg.downloadDirect)),
    async UI_TOGGLE_TRACE_PILL(msg) {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const res = await toolExecutor.diagnostics.handleSessionTrace('ui', {
        action: 'toggle_pill',
        enabled: Boolean(msg.enabled),
        tabId: activeTab?.id,
      });
      return { ok: true, ...res };
    },
    UI_TAKE_GIF: (msg) => ({ ok: true as const, gif: toolExecutor.takeGif(msg.id) }),
    UI_START_PICKER: async (msg) => ({
      ok: true,
      result: await toolExecutor.picker.pick((await requireActiveTab()).id, { mode: msg.mode || 'element' }),
    }),
    async UI_SHARE_ACTIVE_TAB(msg) {
      const tab = await requireActiveTab();
      const sessionId = msg.sessionId || (await tabGroupManager.latestSessionId()) || 'nsm-default';
      await tabGroupManager.grantSharedTab(sessionId, tab.id);
      return { ok: true, tabId: tab.id, sessionId };
    },
    async UI_WORKFLOW_ACTION(msg) {
      // One call for a whole run: "Stop all" between two steps ends it too.
      const call = new RunningCall('ui-workflow');
      const result = await toolExecutor.workflows.handleWorkflowRecorder('ui-workflow', msg.payload || {}, call).finally(() => call.finish());
      return { ok: true, result };
    },
    async UI_PAUSE_SCHEDULE(msg) {
      await workflowManager.setSchedulePaused(msg.scheduleId, msg.paused);
      return { ok: true };
    },
    async UI_UPDATE_SECURITY(msg) {
      const securitySettings = await securityManager.saveSettings(msg.settings || {});
      if (msg.settings?.enableInteractiveTabUi === false) {
        await tabUiManager.cancelAll('disabled_by_user').catch(() => {});
      }
      await userscriptManager.syncRegisteredUserScripts().catch(() => {});
      return { ok: true, securitySettings };
    },
    UI_UPDATE_SOUND: async (msg) => ({ ok: true, soundSettings: await saveSoundSettings(msg.settings || {}) }),
    async UI_TEST_SOUND(msg) {
      await playSound(msg.kind || 'action_required', { tone: msg.tone, volume: msg.volume });
      return { ok: true };
    },
    async POPUP_SET_PERMISSION_MODE(msg) {
      const saved = await securityManager.setPreset(msg.mode);
      await userscriptManager.syncRegisteredUserScripts().catch(() => {});
      return { ok: true, mode: saved.preset };
    },
    UI_UPDATE_LIFECYCLE: async (msg) => ({
      ok: true,
      lifecycleSettings: await tabGroupManager.saveLifecycleSettings(msg.settings || {}),
    }),
    async UI_TOGGLE_PIN_SESSION(msg) {
      const session = tabGroupManager.sessions.get(msg.sessionId);
      if (!session) return { ok: false, error: 'Session not found' };
      const lifecycle = session.lifecycle === 'keep' ? 'auto' : 'keep';
      await tabGroupManager.manageSessionGroup(msg.sessionId, { action: 'set_lifecycle', lifecycle });
      return { ok: true, lifecycle };
    },
    async UI_FOCUS_SESSION(msg) {
      if (!(await showSession(tabGroupManager, msg.sessionId))) throw new Error('This agent has no open tab');
      return { ok: true };
    },
    async UI_NEW_GROUP() {
      const sessionId = `session_${Math.random().toString(36).slice(2, 6)}`;
      await tabGroupManager.createTabInSession(sessionId, { url: 'https://example.com', displayName: 'Not Simple', active: true });
      return { ok: true };
    },
    async UI_CLOSE_SESSION_GROUP(msg) {
      stopCalls(stoppedByUser(), msg.sessionId);
      return { ok: true, res: await tabGroupManager.closeSessionGroup(msg.sessionId) };
    },
    UI_CLEANUP_COMPLETED: async () => ({ ok: true, ...(await tabGroupManager.cleanupCompletedGroups()) }),
    async UI_EMERGENCY_STOP() {
      const stop = await emergencyStopAll();
      return { ok: !stop.error, ...stop };
    },
    UI_GET_AUDIT_LOG: (msg) => ({
      ok: true,
      auditLog: securityManager.getAuditLog({
        limit: msg.limit || 200,
        sessionId: msg.sessionId,
        riskTier: msg.riskTier,
      }),
    }),
    async UI_CLEAR_AUDIT_LOG() {
      await securityManager.clearAuditLog();
      return { ok: true };
    },
    async UI_NEW_PAIRING_CODE() {
      await bridge.newCode();
      return { ok: true as const };
    },
    async UI_OPEN_SIDEPANEL() {
      const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
      if (win?.id) await chrome.sidePanel.open({ windowId: win.id }).catch(() => {});
      return { ok: true };
    },
    UI_INSTALL_UPDATE() {
      chrome.runtime.reload();
      return { ok: true };
    },
    POPUP_EXECUTE_TOOL: async (msg) => ({
      ok: true,
      result: await toolExecutor.executeTool(msg.sessionId || 'popup-demo', msg.tool, msg.arguments || {}),
    }),
    async UI_SAVE_BRIDGE(msg) {
      await bridge.setUrl(msg.bridgeUrl);
      return { ok: true as const };
    },
  } satisfies Handlers;
}

/** Only the extension's own pages may send these. */
const isPrivileged = (type: string) =>
  (type.startsWith('UI_') && type !== 'UI_DOWNLOAD_TRACE_FROM_PILL') ||
  type.startsWith('POPUP_') ||
  type === 'DEVTOOLS_SELECTION_UPDATED';

/** Not by `sender.tab`: the settings are open in a tab too. A content script has the address of the page it runs in. */
const isOwnPage = (sender: Sender) =>
  sender.id === chrome.runtime.id && Boolean(sender.url?.startsWith(chrome.runtime.getURL('')));

export function routeMessages(api: UiApi) {
  return (msg: unknown, sender: Sender, sendResponse: (reply: unknown) => void): boolean => {
    const type = (msg as { type?: unknown } | null)?.type;
    if (typeof type !== 'string' || !Object.hasOwn(api, type)) return false;
    if (isPrivileged(type) && !isOwnPage(sender)) {
      sendResponse({ ok: false, error: 'Unauthorized message sender' });
      return false;
    }
    const handler = api[type as keyof UiApi] as (msg: unknown, sender: Sender) => unknown;
    Promise.resolve()
      .then(() => handler(msg, sender))
      .then(sendResponse, (err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  };
}
