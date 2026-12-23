// Composition root: builds the managers and registers every chrome listener.
import { TabGroupManager } from './tab-group-manager.ts';
import { CDPDebuggerManager } from './cdp-manager.ts';
import { closeTab } from './close-tab.ts';
import { SecurityManager } from './security-manager.ts';
import { TabUiOverlayManager } from './tab-ui-manager.ts';
import { DownloadTracker, SessionTraceManager, WorkflowManager } from './workflow-manager.ts';
import { UserscriptManager } from './userscript-manager.ts';
import { BrowserToolExecutor } from './tools.ts';
import { createUiApi, routeMessages } from './ui-api.ts';
import { ensureOffscreenDocument } from './offscreen.ts';
import { clearNotification, parseAgentNotification, showAgentState, showTab } from './notifications.ts';
import { stopCalls, stoppedByUser } from './running-call.ts';
import { loadSoundSettings, playSound } from './sound.ts';
import { HubBridge } from './bridge.ts';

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
  securityManager.cancelAllPending();
  await securityManager.endGrants();
  await tabUiManager.cancelAll('emergency_stop');
  await cdpManager.detachAll();
  for (const session of Array.from(tabGroupManager.sessions.values())) {
    await tabGroupManager.markCompletedNow(session.sessionId, { collapseIfInactive: false }).catch(() => {});
  }
  playSound('error').catch(() => {});
  return { stopped: true as const, ts: Date.now() };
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
      { id: 'nsm-pick-element', title: 'Pick an element for the agent', contexts: ['page', 'selection'] },
      { id: 'nsm-pick-region', title: 'Capture an area for the agent', contexts: ['page'] },
      { id: 'nsm-start-stickers', title: 'Pin feedback notes', contexts: ['page'] },
      { id: 'nsm-share-tab', title: 'Share this tab with the agent', contexts: ['page', 'action'] },
      { id: 'nsm-record-workflow', title: 'Start or stop recording', contexts: ['page', 'action'] },
      { id: 'nsm-emergency-stop', title: 'Stop all agents', contexts: ['page', 'action'] },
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
      const firstSession = tabGroupManager.latestSessionId() || 'nsm-default';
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

async function bootstrap() {
  await cdpManager.detachLeftovers();
  await globalThis.NsmI18n.init();
  await loadSoundSettings();
  await securityManager.loadSettings();
  await tabGroupManager.init();
  await workflowManager.init();
  await userscriptManager.init();
  registerContextMenus();
  await bridge.start();
  await chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false }).catch(() => {});
  await chrome.alarms.create(WS_WATCHDOG_ALARM, { periodInMinutes: 1 }).catch(() => {});
}

/** Up to 2.4 a GIF whose page was closed too early stayed in the storage for good. */
async function dropOldGifs() {
  const keys = Object.keys(await chrome.storage.local.get(null));
  await chrome.storage.local.remove(keys.filter((key) => key.startsWith('nsmGif_')));
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  bootstrap().catch(console.error);
  dropOldGifs().catch(console.error);
  if (reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') }).catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  bootstrap().catch(console.error);
});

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
  clearNotification(notifId);
});

chrome.notifications?.onClicked?.addListener(async (notifId) => {
  clearNotification(notifId);
  const agent = parseAgentNotification(notifId);
  const approval = securityManager.listPendingApprovals().find((a) => a.requestId === notifId);
  const tabId = agent?.tabId ?? approval?.tabId;
  if (tabId && (await showTab(tabId))) return;
  const sessionId = agent?.sessionId ?? approval?.sessionId;
  if (!sessionId) return;
  await tabGroupManager.init();
  const session = tabGroupManager.sessions.get(sessionId);
  if (!session) return;
  if (session.lastTabId && (await showTab(session.lastTabId))) return;
  const [tab] = await tabGroupManager.getSessionTabsWithShared(session);
  if (tab?.id) await showTab(tab.id);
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
      emergencyStopAll,
    })
  )
);
