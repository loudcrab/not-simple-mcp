// System notifications: an agent finished, waits for the person, or asks for permission.
import '../shared/i18n.ts';
import { KeyedLock } from './keyed-lock.ts';
import type { Approval } from './security/approvals.ts';
import { loadSoundSettings } from './sound.ts';
import type { AgentSession, TabGroupManager } from './tab-group-manager.ts';

const { t } = globalThis.NsmI18n;
const AGENT_PREFIX = 'nsm-agent:';
/** The system shows only a few lines. */
const MAX_MESSAGE = 300;

export type AgentState = 'finished' | 'waiting' | 'running';
export type AgentName = Pick<AgentSession, 'sessionId' | 'agentName'>;

export const showTab = async (tabId: number): Promise<boolean> => {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (!tab) return false;
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  return true;
};

/** The tab an agent used last, or another one of its tabs when that one is gone. */
export async function showSession(tabGroups: TabGroupManager, sessionId: string): Promise<boolean> {
  await tabGroups.init();
  const session = tabGroups.sessions.get(sessionId);
  if (!session) return false;
  if (session.lastTabId && (await showTab(session.lastTabId))) return true;
  const [tab] = await tabGroups.getSessionTabsWithShared(session);
  return Boolean(tab?.id && (await showTab(tab.id)));
}

async function isOnScreen(tabId: number) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const win = tab?.active ? await chrome.windows.get(tab.windowId).catch(() => null) : null;
  return Boolean(win?.focused);
}

function show(id: string, options: Pick<chrome.notifications.NotificationCreateOptions, 'title' | 'message' | 'buttons'>) {
  if (typeof chrome === 'undefined' || !chrome.notifications?.create) return;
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

/** Shown whatever the settings say: without an answer the agent stands still. */
export function notifyPermission({ requestId, agentName, summary, detailPreview }: Approval) {
  const text = [summary, detailPreview].filter(Boolean).join('\n');
  const more = text.length - MAX_MESSAGE;
  show(requestId, {
    title: t('notify_permission', { agent: agentName }),
    message: more > 0 ? `${text.slice(0, MAX_MESSAGE)}\n… ${t('ask_more', { n: more })}` : text,
    buttons: [{ title: t('allow_once') }, { title: t('deny_btn') }],
  });
}

/** What "Stop all" did to the schedules, for the ways to it that have no page to say it on. */
export const notifySchedules = (message: string) => show('nsm-schedules', { title: t('emergency_stop_btn'), message });

const inOrder = new KeyedLock<string>();
/** The question an agent waits with; it leaves the screen once the agent goes on. */
const waiting = new Map<string, string>();

/** One state after another, because an agent may go on before its question has reached the screen. */
export const showAgentState = (state: AgentState, { sessionId, agentName }: AgentName, tabId?: number): Promise<void> =>
  inOrder.run(sessionId, async () => {
    const question = waiting.get(sessionId);
    if (question) clearNotification(question);
    waiting.delete(sessionId);
    if (state === 'running' || tabId === undefined) return;
    if (!(await loadSoundSettings()).systemNotifications || (await isOnScreen(tabId))) return;
    // The tab is part of the id, so a click still finds it after the service worker has restarted.
    const id = `${AGENT_PREFIX}${tabId}:${sessionId}`;
    show(id, { title: agentName, message: t(`notify_${state}`) });
    if (state === 'waiting') waiting.set(sessionId, id);
  });

/** The tab a notification is about and, when it is gone, the session whose other tab will do. */
export function parseAgentNotification(id: string): { tabId: number; sessionId: string } | null {
  const [, tabId, sessionId] = /^nsm-agent:(\d+):(.*)$/s.exec(id) || [];
  return tabId ? { tabId: Number(tabId), sessionId } : null;
}
