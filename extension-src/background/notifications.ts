// System notifications: an agent finished, waits for the person, or asks for permission.
import '../shared/i18n.ts';
import { loadSoundSettings } from './sound.ts';
import type { AgentSession } from './tab-group-manager.ts';

const { t } = globalThis.NsmI18n;
const AGENT_PREFIX = 'nsm-agent:';

export const showTab = async (tabId: number): Promise<boolean> => {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (!tab) return false;
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  return true;
};

async function isOnScreen(tabId: number) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const win = tab?.active ? await chrome.windows.get(tab.windowId).catch(() => null) : null;
  return Boolean(win?.focused);
}

async function show(id: string, options: Pick<chrome.notifications.NotificationCreateOptions, 'title' | 'message' | 'buttons'>) {
  if (typeof chrome === 'undefined' || !chrome.notifications?.create) return;
  if (!(await loadSoundSettings()).systemNotifications) return;
  chrome.notifications.create(id, { type: 'basic', iconUrl: 'icons/icon-128.png', priority: 2, ...options }, () => {
    void chrome.runtime?.lastError;
  });
}

export function clearNotification(id: string) {
  if (typeof chrome === 'undefined') return;
  chrome.notifications?.clear?.(id, () => {
    void chrome.runtime?.lastError;
  });
}

export function notifyPermission(requestId: string, agentName: string, summary: string) {
  return show(requestId, {
    title: agentName,
    message: summary,
    buttons: [{ title: t('allow_once') }, { title: t('deny_btn') }],
  });
}

/** The tab is part of the id, so a click still finds it after the service worker has restarted. */
export async function notifyAgent(
  state: 'finished' | 'waiting',
  { sessionId, agentName }: Pick<AgentSession, 'sessionId' | 'agentName'>,
  tabId: number
): Promise<string | null> {
  if (await isOnScreen(tabId)) return null;
  const id = `${AGENT_PREFIX}${tabId}:${sessionId}`;
  await show(id, { title: agentName, message: t(`notify_${state}`) });
  return id;
}

/** The tab a notification is about and, when it is gone, the session whose other tab will do. */
export function parseAgentNotification(id: string): { tabId: number; sessionId: string } | null {
  const [, tabId, sessionId] = /^nsm-agent:(\d+):(.*)$/s.exec(id) || [];
  return tabId ? { tabId: Number(tabId), sessionId } : null;
}
