// Not Simple MCP v2.3 — MV3 Service Worker Entry Point
import { TabGroupManager } from './tab-group-manager.js';
import { CDPDebuggerManager } from './cdp-manager.js';
import { SecurityManager } from './security-manager.js';
import { TabUiOverlayManager } from './tab-ui-manager.js';
import { DownloadTracker, SessionTraceManager, WorkflowManager } from './workflow-manager.js';
import { UserscriptManager } from './userscript-manager.js';
import { BrowserToolExecutor } from './tools.js';
import { WebSocketBridge } from './ws-bridge.js';

const WS_WATCHDOG_ALARM = 'nsm-ws-watchdog';
let offscreenCreating = null;

export const DEFAULT_SOUND_SETTINGS = {
  enabled: true,
  volume: 0.65, // 0..1
  tone: 'chime', // 'chime' | 'bell' | 'pulse' | 'ping' | 'arcade'
  onActionRequired: true,
  onComplete: true,
  onError: true,
};

let soundSettings = { ...DEFAULT_SOUND_SETTINGS };
let soundSettingsLoaded = false;

async function loadSoundSettings() {
  if (soundSettingsLoaded) return soundSettings;
  soundSettingsLoaded = true;
  try {
    const res = await chrome.storage?.local?.get('nsmSoundSettings');
    if (res?.nsmSoundSettings && typeof res.nsmSoundSettings === 'object') {
      soundSettings = { ...DEFAULT_SOUND_SETTINGS, ...res.nsmSoundSettings };
    }
  } catch {}
  return soundSettings;
}

async function saveSoundSettings(partial = {}) {
  await loadSoundSettings();
  soundSettings = {
    ...soundSettings,
    ...partial,
    volume:
      partial.volume !== undefined
        ? Math.max(0, Math.min(1, Number(partial.volume)))
        : soundSettings.volume,
  };
  await chrome.storage?.local?.set({ nsmSoundSettings: soundSettings }).catch(() => {});
  return soundSettings;
}

async function ensureOffscreenDocument() {
  if (chrome.offscreen) {
    const existingContexts = await chrome.runtime
      .getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })
      .catch(() => []);
    if (existingContexts && existingContexts.length > 0) return;

    if (offscreenCreating) {
      await offscreenCreating;
      return;
    }

    offscreenCreating = chrome.offscreen
      .createDocument({
        url: 'offscreen.html',
        reasons: ['AUDIO_PLAYBACK', 'BLOBS', 'WORKERS'],
        justification:
          'Play Web Audio notification chimes, run GIF WebWorker canvas encoding, and encode WebM MediaRecorder screencasts',
      })
      .catch((e) => {
        console.debug('[Offscreen] createDocument info:', e);
      })
      .finally(() => {
        offscreenCreating = null;
      });

    await offscreenCreating;
  }
}

async function playOffscreenSound(kind = 'complete', overrideOpts = null) {
  await loadSoundSettings();
  const isForce = Boolean(overrideOpts?.force);
  if (!isForce && !soundSettings.enabled) return;

  const normKind =
    kind === 'permission' || kind === 'action_required'
      ? 'action_required'
      : kind === 'error'
        ? 'error'
        : 'complete';

  if (!isForce) {
    if (normKind === 'action_required' && !soundSettings.onActionRequired) return;
    if (normKind === 'complete' && !soundSettings.onComplete) return;
    if (normKind === 'error' && !soundSettings.onError) return;
  }

  await ensureOffscreenDocument();
  chrome.runtime
    .sendMessage({
      type: 'PLAY_NOTIFICATION_SOUND',
      kind: normKind,
      tone: overrideOpts?.tone || soundSettings.tone || 'chime',
      volume: overrideOpts?.volume ?? soundSettings.volume ?? 0.65,
    })
    .catch(() => {});
}

const cdpManager = new CDPDebuggerManager();

const tabGroupManager = new TabGroupManager({
  onSessionCompleted: (sessionId, tabIds) => {
    cdpManager.detachMany(tabIds).catch(() => {});
    playOffscreenSound('complete').catch(() => {});
  },
});

const securityManager = new SecurityManager({
  tabGroupManager,
  playOffscreenSound,
});

const tabUiManager = new TabUiOverlayManager({
  tabGroupManager,
  cdpManager,
  playOffscreenSound,
});

const downloadTracker = new DownloadTracker();
const traceManager = new SessionTraceManager();
let toolExecutor = null;

const workflowManager = new WorkflowManager({
  tabGroupManager,
  getToolExecutor: () => toolExecutor,
});

const userscriptManager = new UserscriptManager({
  securityManager,
});

let wsBridge = null;

toolExecutor = new BrowserToolExecutor({
  tabGroupManager,
  cdpManager,
  permissionManager: securityManager,
  tabUiManager,
  downloadTracker,
  traceManager,
  workflowManager,
  userscriptManager,
  playOffscreenSound,
  ensureOffscreenDocument,
  requestLlmFind: (payload) => (wsBridge ? wsBridge.requestLlmFind(payload) : Promise.resolve([])),
});

async function emergencyStopAll() {
  securityManager.cancelAllPending('emergency_stop');
  await tabUiManager.cancelAll('emergency_stop');
  await cdpManager.detachAll();
  for (const session of Array.from(tabGroupManager.sessions.values())) {
    await tabGroupManager.markCompletedNow(session.sessionId, { collapseIfInactive: false }).catch(() => {});
  }
  playOffscreenSound('error').catch(() => {});
  return { stopped: true, ts: Date.now() };
}

wsBridge = new WebSocketBridge({
  toolExecutor,
  tabGroupManager,
  securityManager,
  onEmergencyStop: emergencyStopAll,
  onStatusChange: (connected) => {
    chrome.action.setBadgeText({ text: connected ? 'ON' : '' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: connected ? '#3B82F6' : '#71717A' }).catch(() => {});
  },
});

function registerContextMenus() {
  if (!chrome.contextMenus?.create) return;
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    const items = [
      { id: 'nsm-pick-element', title: '🎯 Pick Element for Not Simple MCP', contexts: ['page', 'selection'] },
      { id: 'nsm-pick-region', title: '✂️ Capture Area Screenshot for Agent', contexts: ['page'] },
      { id: 'nsm-start-stickers', title: '📌 Pin Visual Feedback Stickers', contexts: ['page'] },
      { id: 'nsm-share-tab', title: '🔗 Share This Tab with Active Session', contexts: ['page', 'action'] },
      { id: 'nsm-record-workflow', title: '⏺ Start / Stop Workflow Recording', contexts: ['page', 'action'] },
      { id: 'nsm-emergency-stop', title: '🛑 Emergency Stop All Agents', contexts: ['page', 'action'] },
    ];
    for (const item of items) {
      chrome.contextMenus.create(item, () => {
        void chrome.runtime.lastError;
      });
    }
  });
}

chrome.contextMenus?.onClicked?.addListener(async (info, tab) => {
  try {
    if (info.menuItemId === 'nsm-emergency-stop') {
      await emergencyStopAll();
      return;
    }
    if (!tab?.id) return;
    if (info.menuItemId === 'nsm-pick-element') {
      await toolExecutor.handlePickFromPage('user-ctx', { mode: 'element', tabId: undefined });
      return;
    }
    if (info.menuItemId === 'nsm-pick-region') {
      await toolExecutor.handlePickFromPage('user-ctx', { mode: 'region', tabId: undefined });
      return;
    }
    if (info.menuItemId === 'nsm-start-stickers') {
      const ctrl = toolExecutor.buildStickerController(null);
      await ctrl.handleAction(tab.id, { action: 'start_stickers', waitForDone: false });
      return;
    }
    if (info.menuItemId === 'nsm-share-tab') {
      const firstSession = Array.from(tabGroupManager.sessions.keys())[0] || 'nsm-default';
      await tabGroupManager.grantSharedTab(firstSession, tab.id);
      playOffscreenSound('complete').catch(() => {});
      return;
    }
    if (info.menuItemId === 'nsm-record-workflow') {
      const activeRec = workflowManager.activeRecordings.get(tab.id);
      if (activeRec) {
        await workflowManager.stopRecording(tab.id, { save: true });
        playOffscreenSound('complete').catch(() => {});
      } else {
        await workflowManager.startRecording(tab.id, { name: tab.title || 'Recorded Flow' });
      }
    }
  } catch (e) {
    console.warn('[ContextMenu action]', e);
  }
});

async function bootstrap() {
  await loadSoundSettings();
  await securityManager.loadSettings();
  await tabGroupManager.init();
  downloadTracker.init();
  await workflowManager.init();
  await userscriptManager.init();
  registerContextMenus();
  await wsBridge.start();
  await chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false }).catch(() => {});
  await chrome.alarms.create(WS_WATCHDOG_ALARM, { periodInMinutes: 1 }).catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => {
  bootstrap().catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  bootstrap().catch(console.error);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === WS_WATCHDOG_ALARM) {
    wsBridge?.ensureConnected();
    return;
  }
  workflowManager.handleAlarm(alarm).catch((err) => console.warn('[WorkflowAlarm]', err));
});

// Self-heal WS connection on user activity
chrome.tabs.onActivated.addListener(() => {
  wsBridge?.ensureConnected();
});
chrome.windows.onFocusChanged.addListener((winId) => {
  if (winId !== chrome.windows.WINDOW_ID_NONE) wsBridge?.ensureConnected();
});

// Rehydrate interactive in-tab overlays across navigations / login redirects & clean closed tabs
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete') {
    tabUiManager.rehydrateTab(tabId).catch(() => {});
    if (tab?.url) workflowManager.onTabNavigated(tabId, tab.url);
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  tabUiManager.cleanupTab(tabId);
  toolExecutor?.cleanupTab(tabId);
  if (chrome.declarativeNetRequest?.updateSessionRules) {
    const ruleId = 900000 + (tabId % 90000);
    chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
  }
});

// Global Emergency Stop keyboard shortcut
chrome.commands?.onCommand?.addListener((command) => {
  if (command === 'emergency-stop-all') {
    emergencyStopAll().catch(console.error);
  }
});

// Handle quick Allow/Deny directly from OS notifications
chrome.notifications?.onButtonClicked?.addListener((notifId, buttonIndex) => {
  const decision = buttonIndex === 0 ? 'allow_once' : 'deny';
  securityManager.handlePromptResponse(notifId, decision);
  chrome.notifications.clear(notifId, () => {
    void chrome.runtime.lastError;
  });
});

chrome.notifications?.onClicked?.addListener((notifId) => {
  chrome.notifications.clear(notifId, () => {
    void chrome.runtime.lastError;
  });
});

bootstrap().catch(console.error);

async function buildUiState() {
  await loadSoundSettings();
  await securityManager.loadSettings();
  await tabGroupManager.loadLifecycleSettings();
  await workflowManager.init();
  await userscriptManager.init();
  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  const [sessions, usList, hasMgmtPerm] = await Promise.all([
    tabGroupManager.listAllSessions(),
    userscriptManager.list({ url: activeTab?.url || '' }),
    chrome.permissions?.contains
      ? chrome.permissions.contains({ permissions: ['management'] }).catch(() => false)
      : Promise.resolve(false),
  ]);
  return {
    name: 'Not Simple MCP',
    version: chrome.runtime.getManifest().version,
    extensionId: chrome.runtime.id,
    uiLang: securityManager.uiLang || 'en',
    bridgeConnected: Boolean(wsBridge?.connected),
    bridgeUrl: wsBridge?.bridgeUrl,
    browserId: wsBridge?.browserId || '',
    browserLabel: wsBridge?.browserLabel || '',
    hasToken: Boolean(wsBridge?.bridgeToken),
    securitySettings: securityManager.getSettings(),
    soundSettings,
    permissionMode: securityManager.getSettings().preset,
    lifecycleSettings: tabGroupManager.lifecycleSettings,
    pendingApprovals: securityManager.listPendingApprovals(),
    sessions,
    workflows: Array.from(workflowManager.workflows.values()).map((w) => ({
      id: w.id,
      name: w.name,
      stepCount: w.stepCount,
      startUrl: w.startUrl,
    })),
    activeRecordings: workflowManager.getActiveRecordings(),
    schedules: Array.from(workflowManager.schedules.values()),
    userscripts: usList.scripts,
    userScriptsApiAvailable: usList.userScriptsApiAvailable,
    managementPermissionGranted: Boolean(hasMgmtPerm),
    activeTabId: activeTab?.id || null,
    activeTabUrl: activeTab?.url || '',
    lastUserPick: toolExecutor?.lastUserPick || null,
    tracePillEnabled: Boolean(traceManager.showTracePill),
    traceSpanCount: traceManager.spans.length,
    auditLog: securityManager.getAuditLog({ limit: 80 }),
  };
}

// Unified Message Router for Content Scripts, Offscreen Document, Popup, Side Panel & Options Page
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  if (msg.type === 'KEEPALIVE_PING') {
    wsBridge?.ensureConnected();
    sendResponse({ alive: true, bridgeConnected: Boolean(wsBridge?.connected) });
    return false;
  }

  if (msg.type === 'OPEN_BG_TAB_FROM_GUARD') {
    (async () => {
      const srcTab = sender.tab;
      const targetUrl = String(msg.url || '');
      if (!srcTab || !srcTab.groupId || srcTab.groupId === -1 || !/^https?:/i.test(targetUrl)) {
        sendResponse({ ok: false });
        return;
      }
      await securityManager.loadSettings();
      if (
        securityManager.isBlockedScheme(targetUrl) ||
        securityManager.isDomainBlocked(securityManager.extractDomain(targetUrl))
      ) {
        sendResponse({ ok: false, error: 'Blocked destination URL' });
        return;
      }
      const newTab = await chrome.tabs.create({
        windowId: srcTab.windowId,
        url: targetUrl,
        active: false,
      });
      await tabGroupManager.markAgentOpenedTab(newTab.id);
      await chrome.tabs.group({ tabIds: [newTab.id], groupId: srcTab.groupId });
      sendResponse({ ok: true, tabId: newTab.id });
    })().catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'STOP_AGENT_FROM_PAGE') {
    (async () => {
      const srcTab = sender.tab;
      if (srcTab) {
        const session = tabGroupManager.findSessionByTab(srcTab);
        if (session) {
          await tabGroupManager.markCompletedNow(session.sessionId, { collapseIfInactive: false });
        } else if (srcTab.id) {
          await cdpManager.detach(srcTab.id);
        }
        await tabUiManager.dismiss(srcTab.id, 'all').catch(() => {});
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'PERMISSION_PROMPT_RESPONSE') {
    const ok = securityManager.handlePromptResponse(msg.requestId, msg.decision);
    sendResponse({ ok });
    return false;
  }

  // Enforce privileged Extension UI / Popup / SidePanel / Options / DevTools origin (!sender.tab)
  const isExtensionUi = (!chrome.runtime?.id || sender?.id === chrome.runtime.id) && !sender?.tab;
  const isPrivilegedUiMessage =
    (msg.type.startsWith('UI_') && msg.type !== 'UI_DOWNLOAD_TRACE_FROM_PILL') ||
    msg.type.startsWith('POPUP_') ||
    msg.type === 'DEVTOOLS_SELECTION_UPDATED';

  if (isPrivilegedUiMessage && !isExtensionUi) {
    sendResponse({ ok: false, error: 'Unauthorized message sender' });
    return false;
  }

  if (msg.type === 'UI_RESOLVE_APPROVAL') {
    const ok = securityManager.handlePromptResponse(msg.requestId, msg.decision);
    sendResponse({ ok });
    return false;
  }

  if (msg.type === 'TAB_ASK_RESPONSE') {
    const ok = toolExecutor.resolveTabAsk(msg.requestId, msg.decision);
    sendResponse({ ok });
    return false;
  }

  if (msg.type === 'NSM_PICKER_RESULT') {
    const ok = toolExecutor.resolvePickerResult(msg.requestId, msg);
    sendResponse({ ok });
    return false;
  }

  if (msg.type === 'DEVTOOLS_SELECTION_UPDATED') {
    toolExecutor.setDevToolsSelection(msg.tabId, msg.selection);
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'NSM_STICKER_ADDED') {
    const tabId = sender.tab?.id;
    toolExecutor
      .recordStickerFromPage(tabId, msg.sticker)
      .then((item) => sendResponse({ ok: Boolean(item), sticker: item }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'NSM_STICKER_SESSION_DONE') {
    const ok = toolExecutor.resolveStickerSession(msg.requestId, msg);
    sendResponse({ ok });
    return false;
  }

  if (msg.type === 'UI_START_STICKERS') {
    (async () => {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!activeTab?.id) throw new Error('No active tab');
      const ctrl = toolExecutor.buildStickerController(null);
      const res = await ctrl.handleAction(activeTab.id, { action: 'start_stickers', waitForDone: false });
      sendResponse({ ok: true, result: res });
    })().catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_USERSCRIPT_ACTION') {
    (async () => {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const payload = { ...(msg.payload || {}) };
      if (payload.action === 'run_now' && !payload.tabId && activeTab?.id) {
        payload.tabId = activeTab.id;
      }
      const res = await toolExecutor.handleUserscriptManager('ui-userscript', payload, activeTab?.url || '');
      sendResponse({ ok: true, result: res });
    })().catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'WORKFLOW_RECORDER_STEP') {
    const tabId = sender.tab?.id;
    const ok = tabId ? workflowManager.recordIncomingStep(tabId, msg.step) : false;
    sendResponse({ ok });
    return false;
  }

  if (msg.type === 'EXFILTRATION_BLOCKED_AUDIT') {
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
    playOffscreenSound('error').catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'UI_DOWNLOAD_TRACE_FROM_PILL' || msg.type === 'UI_EXPORT_TRACE') {
    const exported = traceManager.exportJsonl({ limit: 2000 });
    if ((msg.downloadDirect || msg.type === 'UI_DOWNLOAD_TRACE_FROM_PILL') && chrome.downloads?.download) {
      const dataUrl = 'data:application/jsonl;charset=utf-8,' + encodeURIComponent(exported.jsonl || '');
      chrome.downloads
        .download({
          url: dataUrl,
          filename: `nsm-trace-${Date.now()}.jsonl`,
          saveAs: false,
        })
        .catch(() => {});
    }
    sendResponse({ ok: true, ...exported });
    return false;
  }

  if (msg.type === 'UI_TOGGLE_TRACE_PILL') {
    (async () => {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const res = await toolExecutor.handleSessionTrace('ui', {
        action: 'toggle_pill',
        enabled: Boolean(msg.enabled),
        tabId: activeTab?.id,
      });
      sendResponse({ ok: true, ...res });
    })().catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_START_PICKER') {
    toolExecutor
      .handlePickFromPage('ui-picker', { mode: msg.mode || 'element' })
      .then((res) => sendResponse({ ok: true, result: res }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_SHARE_ACTIVE_TAB') {
    (async () => {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!activeTab?.id) throw new Error('No active tab');
      const targetSession = msg.sessionId || Array.from(tabGroupManager.sessions.keys())[0] || 'nsm-default';
      await tabGroupManager.grantSharedTab(targetSession, activeTab.id);
      sendResponse({ ok: true, tabId: activeTab.id, sessionId: targetSession });
    })().catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_WORKFLOW_ACTION') {
    toolExecutor
      .handleWorkflowRecorder('ui-workflow', msg.payload || {})
      .then((res) => sendResponse({ ok: true, result: res }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'TAB_UI_RESPONSE') {
    const ok = tabUiManager.handleTabResponse(msg.requestId, msg.payload || {});
    sendResponse({ ok });
    return false;
  }

  if (msg.type === 'TAB_UI_APPLY_MOCK_PRESET') {
    const tabId = msg.tabId || sender.tab?.id;
    tabUiManager
      .applyMockPreset(tabId, msg.presetId, Boolean(msg.autoReload))
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'TAB_UI_PROGRESS_ACTION') {
    const tabId = msg.tabId || sender.tab?.id;
    const res = tabUiManager.handleProgressAction(tabId, msg.action);
    sendResponse(res);
    return false;
  }

  if (msg.type === 'TAB_UI_DISMISS_FROM_PAGE') {
    const tabId = msg.tabId || sender.tab?.id;
    tabUiManager
      .dismiss(tabId, msg.target || 'all')
      .then((res) => sendResponse({ ok: true, res }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_SET_LANGUAGE') {
    securityManager
      .setUiLang(msg.lang)
      .then((uiLang) => sendResponse({ ok: true, uiLang }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_GET_STATE' || msg.type === 'POPUP_GET_STATE') {
    buildUiState()
      .then((state) => sendResponse(state))
      .catch((err) => sendResponse({ error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'UI_UPDATE_SECURITY') {
    (async () => {
      const saved = await securityManager.saveSettings(msg.settings || {});
      if (msg.settings && msg.settings.enableInteractiveTabUi === false) {
        await tabUiManager.cancelAll('disabled_by_user').catch(() => {});
      }
      await userscriptManager.syncRegisteredUserScripts().catch(() => {});
      sendResponse({ ok: true, securitySettings: saved });
    })().catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_UPDATE_SOUND') {
    saveSoundSettings(msg.settings || {})
      .then((saved) => sendResponse({ ok: true, soundSettings: saved }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_TEST_SOUND') {
    playOffscreenSound(msg.kind || 'action_required', {
      force: true,
      tone: msg.tone,
      volume: msg.volume,
    })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'POPUP_SET_PERMISSION_MODE') {
    (async () => {
      const saved = await securityManager.setPreset(msg.mode);
      await userscriptManager.syncRegisteredUserScripts().catch(() => {});
      sendResponse({ ok: true, mode: saved.preset });
    })().catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_UPDATE_LIFECYCLE') {
    tabGroupManager
      .saveLifecycleSettings(msg.settings || {})
      .then((saved) => sendResponse({ ok: true, lifecycleSettings: saved }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_TOGGLE_PIN_SESSION') {
    (async () => {
      const session = tabGroupManager.sessions.get(msg.sessionId);
      if (!session) return sendResponse({ ok: false, error: 'Session not found' });
      const nextLifecycle = session.lifecycle === 'keep' ? 'auto' : 'keep';
      await tabGroupManager.manageSessionGroup(msg.sessionId, {
        action: 'set_lifecycle',
        lifecycle: nextLifecycle,
      });
      sendResponse({ ok: true, lifecycle: nextLifecycle });
    })();
    return true;
  }

  if (msg.type === 'UI_FOCUS_SESSION') {
    tabGroupManager
      .manageSessionGroup(msg.sessionId, { action: 'present_result', focusWindow: true })
      .then((res) => sendResponse({ ok: true, res }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_CLOSE_SESSION_GROUP') {
    tabGroupManager
      .closeSessionGroup(msg.sessionId)
      .then((res) => sendResponse({ ok: true, res }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_CLEANUP_COMPLETED') {
    tabGroupManager
      .cleanupCompletedGroups()
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_EMERGENCY_STOP') {
    emergencyStopAll()
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_GET_AUDIT_LOG') {
    sendResponse({
      ok: true,
      auditLog: securityManager.getAuditLog({
        limit: msg.limit || 200,
        sessionId: msg.sessionId,
        riskTier: msg.riskTier,
      }),
    });
    return false;
  }

  if (msg.type === 'UI_CLEAR_AUDIT_LOG') {
    securityManager.clearAuditLog().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'UI_PAIR_BRIDGE') {
    wsBridge
      .pairWithLocalHub()
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (msg.type === 'UI_OPEN_SIDEPANEL') {
    (async () => {
      if (chrome.sidePanel?.open) {
        const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
        if (win?.id) await chrome.sidePanel.open({ windowId: win.id }).catch(() => {});
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'UI_OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'POPUP_EXECUTE_TOOL') {
    toolExecutor
      .executeTool(msg.sessionId || 'popup-demo', msg.tool, msg.arguments || {})
      .then((result) => sendResponse({ ok: true, result }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'POPUP_RECONNECT_BRIDGE' || msg.type === 'UI_SAVE_BRIDGE') {
    (async () => {
      if (wsBridge) {
        if (msg.bridgeUrl) {
          wsBridge.bridgeUrl = msg.bridgeUrl;
          await chrome.storage.local.set({ nsmBridgeUrl: msg.bridgeUrl }).catch(() => {});
        }
        if (typeof msg.bridgeToken === 'string') {
          wsBridge.bridgeToken = msg.bridgeToken;
          await chrome.storage.local.set({ nsmBridgeToken: msg.bridgeToken }).catch(() => {});
        }
        if (wsBridge.ws) {
          try {
            wsBridge.ws.close();
          } catch {}
        }
        wsBridge.connect();
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  return false;
});
