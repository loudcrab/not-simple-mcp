// Composition root: builds the managers and registers every chrome listener.
import { TabGroupManager } from './tab-group-manager.ts';
import { HubBridge } from './bridge.ts';
import { CDPDebuggerManager } from './cdp-manager.ts';
import { closeTab } from './close-tab.ts';
import { SecurityManager } from './security-manager.ts';
import { TabUiOverlayManager } from './tab-ui-manager.ts';
import { DownloadTracker, SessionTraceManager, WorkflowManager } from './workflow-manager.ts';
import { UserscriptManager } from './userscript-manager.ts';
import { BrowserToolExecutor } from './tools.ts';
import { createUiApi, routeMessages } from './ui-api.ts';
import { ensureOffscreenDocument } from './offscreen.ts';
import { clearNotification, notifySchedules, parseAgentNotification, showAgentState, showSession, showTab } from './notifications.ts';
import { ApprovalWindow } from './own-windows.ts';
import { loadPageMarks, registerPageMarkListeners } from './page-marks.ts';
import { stopCalls, stoppedByUser } from './running-call.ts';
import { loadSoundSettings, playSound } from './sound.ts';
import { sessionStore } from './storage.ts';

const i18n = globalThis.NsmI18n;
const { t } = i18n;
const WS_WATCHDOG_ALARM = 'nsm-ws-watchdog';

const cdpManager = new CDPDebuggerManager();

const tabGroupManager = new TabGroupManager({
  onTabsQuiet: (tabIds, options) => {
    cdpManager.detachMany(tabIds, options).catch(() => {});
  },
  onIdleLimit: (idleMs, busyTabs) => {
    cdpManager.detachUnused(idleMs, busyTabs).catch(() => {});
  },
  closeTab: (tabId) => closeTab(cdpManager, tabId),
  onAgentState: (state, session, tabId) => {
    if (state === 'finished') playSound('complete').catch(() => {});
    showAgentState(state, session, tabId).catch(() => {});
  },
});

const securityManager = new SecurityManager({
  tabGroupManager,
  playOffscreenSound: playSound,
});
const approvalWindow = new ApprovalWindow(securityManager.approvals);
securityManager.approvals.addSurface(approvalWindow);

const tabUiManager = new TabUiOverlayManager({
  tabGroupManager,
  cdpManager,
  playOffscreenSound: playSound,
});

const downloadTracker = new DownloadTracker();
const traceManager = new SessionTraceManager();

const workflowManager = new WorkflowManager({
  tabGroupManager,
  getToolExecutor: () => toolExecutor,
});

const userscriptManager = new UserscriptManager({
  securityManager,
});

const toolExecutor: BrowserToolExecutor = new BrowserToolExecutor({
  tabGroupManager,
  cdpManager,
  permissionManager: securityManager,
  tabUiManager,
  downloadTracker,
  traceManager,
  workflowManager,
  userscriptManager,
  playOffscreenSound: playSound,
  ensureOffscreenDocument,
});

async function emergencyStopAll() {
  stopCalls(stoppedByUser());
  const failures: string[] = [];
  const paused = await workflowManager.pauseAllSchedules().catch((err: Error) => {
    failures.push(t('schedules_not_paused', { reason: err.message }));
    return 0;
  });
  // An alarm may have started a run before its schedule was paused.
  stopCalls(stoppedByUser());

  securityManager.cancelAllPending();
  await securityManager.endGrants().catch((err: Error) => failures.push(t('permissions_not_ended', { reason: err.message })));
  await tabUiManager.cancelAll('emergency_stop');
  await cdpManager.detachAll();
  // The key may be what has woken the service worker.
  await tabGroupManager.init().catch(console.error);
  for (const session of Array.from(tabGroupManager.sessions.values())) {
    await tabGroupManager.markCompletedNow(session.sessionId, { collapseIfInactive: false }).catch(() => {});
  }
  playSound('error').catch(() => {});
  return {
    stopped: true as const,
    ts: Date.now(),
    note: paused ? t('schedules_paused', { n: paused, tab: t('opt_nav_workflows') }) : '',
    error: failures.join(' '),
  };
}

/** The key and the menu have no page that could say what became of the schedules. */
async function stopAndNotify() {
  const { note, error } = await emergencyStopAll();
  if (note || error) notifySchedules(error || note);
}

const bridge = new HubBridge({
  execute: (sessionId, tool, args, options) => toolExecutor.executeTool(sessionId, tool, args, options),
  onAgentLeft: (sessionId) => tabGroupManager.handleSessionDisconnected(sessionId),
  onHealth: (health) => {
    const text = health === 'connected' ? 'ON' : health === 'no-hub' || health === 'connecting' ? '' : '!';
    chrome.action.setBadgeText({ text }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: text === 'ON' ? '#3B82F6' : '#FFAD1F' }).catch(() => {});
  },
});

function registerContextMenus() {
  if (!chrome.contextMenus?.create) return;
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    const items: chrome.contextMenus.CreateProperties[] = [
      { id: 'nsm-pick-element', title: t('menu_pick_element'), contexts: ['page', 'selection'] },
      { id: 'nsm-pick-region', title: t('menu_pick_region'), contexts: ['page'] },
      { id: 'nsm-start-stickers', title: t('menu_stickers'), contexts: ['page'] },
      { id: 'nsm-share-tab', title: t('menu_share_tab'), contexts: ['page', 'action'] },
      { id: 'nsm-record-workflow', title: t('menu_record'), contexts: ['page', 'action'] },
      { id: 'nsm-emergency-stop', title: t('emergency_stop_title'), contexts: ['page', 'action'] },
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
      await stopAndNotify();
      return;
    }
    if (!tab?.id) return;
    if (info.menuItemId === 'nsm-pick-element') {
      await toolExecutor.picker.pick(tab.id, { mode: 'element' });
      return;
    }
    if (info.menuItemId === 'nsm-pick-region') {
      await toolExecutor.picker.pick(tab.id, { mode: 'region' });
      return;
    }
    if (info.menuItemId === 'nsm-start-stickers') {
      await toolExecutor.stickers.start(tab.id);
      return;
    }
    if (info.menuItemId === 'nsm-share-tab') {
      const firstSession = (await tabGroupManager.latestSessionId()) || 'nsm-default';
      await tabGroupManager.grantSharedTab(firstSession, tab.id);
      playSound('complete').catch(() => {});
      return;
    }
    if (info.menuItemId === 'nsm-record-workflow') {
      await workflowManager.init();
      const activeRec = workflowManager.activeRecordings.get(tab.id);
      if (activeRec) {
        await workflowManager.stopRecording(tab.id, { save: true });
        playSound('complete').catch(() => {});
      } else {
        await workflowManager.startRecording(tab.id, { name: tab.title || 'Recorded Flow' });
      }
    }
  } catch (e) {
    console.warn('[ContextMenu action]', e);
  }
});

// Chrome only wakes the worker for listeners registered before the first await.
tabGroupManager.registerListeners();
userscriptManager.registerListeners();
downloadTracker.registerListeners();
approvalWindow.registerListeners();
registerPageMarkListeners();
toolExecutor.protectedInput.registerListeners();

chrome.storage.onChanged.addListener(async (_changes, area) => {
  if (area !== 'managed') return;
  await securityManager.loadManagedRules();

  if (!securityManager.getSettings().enableInteractiveTabUi) await tabUiManager.cancelAll('disabled_by_user');
  await userscriptManager.syncRegisteredUserScripts();
});

async function bootstrap() {
  await cdpManager.detachLeftovers();
  await i18n.init(registerContextMenus);
  const loads = [loadSoundSettings, loadPageMarks, () => securityManager.loadSettings(), tabGroupManager.init, workflowManager.init, userscriptManager.init];
  // What Chrome cannot read now is read again by the first call that needs it. It holds up neither the others nor the connection.
  for (const load of loads) await load().catch(console.error);
  await bridge.start();
  await chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false }).catch(() => {});
  await chrome.alarms.create(WS_WATCHDOG_ALARM, { periodInMinutes: 1 }).catch(() => {});
}

/** Up to 2.4 a GIF whose page was closed too early stayed in the storage for good. */
async function dropOldGifs() {
  const keys = Object.keys(await chrome.storage.local.get(null));
  await chrome.storage.local.remove(keys.filter((key) => key.startsWith('nsmGif_')));
}

/** The language of the browser, or the nearest one there is: Portuguese of Brazil for that of Portugal. */
function browserLanguage() {
  const own = chrome.i18n.getUILanguage();
  const base = (lang: string) => lang.split('-')[0];
  const known = Object.keys(i18n.LANGUAGES);
  return known.find((lang) => lang === own) ?? known.find((lang) => base(lang) === base(own)) ?? 'en';
}

chrome.runtime.onInstalled.addListener(({ reason, previousVersion = '' }) => {
  bootstrap()
    .then(async () => {
      if (reason === 'install') await i18n.setLang(browserLanguage());
      // A new version may have new texts in the chosen language.
      else {
        const { nsmUiLang, nsmUiPack } = await chrome.storage.local.get<{ nsmUiLang?: string; nsmUiPack?: object }>(['nsmUiLang', 'nsmUiPack']);
        if (nsmUiLang && nsmUiPack) await i18n.setLang(nsmUiLang);
      }
    })
    .catch(console.error);
  dropOldGifs().catch(console.error);
  // Before version 3 nothing had to be paired, and without pairing no agent works.
  const needsPairing = reason === 'update' && Number.parseInt(previousVersion) < 3;
  if (reason === 'install' || needsPairing) chrome.tabs.create({ url: chrome.runtime.getURL(`welcome.html${needsPairing ? '?updated' : ''}`) }).catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  bootstrap().catch(console.error);
});

// Chrome installs it by itself once nothing of the extension runs; until then only a click of the person does.
chrome.runtime.onUpdateAvailable.addListener(({ version }) => {
  sessionStore.set({ nsmUpdateVersion: version }).catch(console.error);
});

for (const changed of [chrome.permissions.onAdded, chrome.permissions.onRemoved]) {
  changed.addListener(({ permissions }) => {
    if (permissions?.includes('nativeMessaging')) bridge.start().then(() => bridge.reconnect(), console.error);
  });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === WS_WATCHDOG_ALARM) {
    bridge.ensureConnected();
    return;
  }
  workflowManager.handleAlarm(alarm).catch((err) => console.warn('[WorkflowAlarm]', err));
});

// Self-heal WS connection on user activity
chrome.tabs.onActivated.addListener(() => {
  bridge.ensureConnected();
});
chrome.windows.onFocusChanged.addListener((winId) => {
  if (winId !== chrome.windows.WINDOW_ID_NONE) bridge.ensureConnected();
});

// Rehydrate interactive in-tab overlays across navigations / login redirects & clean closed tabs
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete') {
    tabUiManager.rehydrateTab(tabId).catch(() => {});
    if (tab?.url) workflowManager.onTabNavigated(tabId, tab.url).catch(console.error);
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  tabUiManager.cleanupTab(tabId);
  toolExecutor.cleanupTab(tabId);
  if (chrome.declarativeNetRequest?.updateSessionRules) {
    const ruleId = 900000 + (tabId % 90000);
    chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
  }
});

chrome.commands?.onCommand?.addListener((command, tab) => {
  // Chrome opens the panel only while the key press counts: nothing may be awaited before this call.
  if (command === 'open-side-panel' && tab) chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);
  if (command === 'emergency-stop-all') {
    return stopAndNotify().catch(console.error);
  }
});

// Handle quick Allow/Deny directly from OS notifications
chrome.notifications?.onButtonClicked?.addListener((notifId, buttonIndex) => {
  const decision = buttonIndex === 0 ? 'allow_once' : 'deny';
  securityManager.handlePromptResponse(notifId, decision);
  clearNotification(notifId);
});

chrome.notifications?.onClicked?.addListener(async (notifId) => {
  clearNotification(notifId);
  const agent = parseAgentNotification(notifId);
  const approval = securityManager.listPendingApprovals().find((a) => a.requestId === notifId);
  const tabId = agent?.tabId ?? approval?.tabId;
  if (tabId && (await showTab(tabId))) return;
  const sessionId = agent?.sessionId ?? approval?.sessionId;
  if (sessionId) await showSession(tabGroupManager, sessionId);
});

bootstrap().catch(console.error);

chrome.runtime.onMessage.addListener(
  routeMessages(
    createUiApi({
      tabGroupManager,
      cdpManager,
      securityManager,
      tabUiManager,
      traceManager,
      workflowManager,
      userscriptManager,
      toolExecutor,
      bridge,
      approvalWindow,
      emergencyStopAll,
    })
  )
);
