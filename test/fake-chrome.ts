import './quick-digest.ts';

type Tab = chrome.tabs.Tab;
type Listener = (...args: never[]) => unknown;

/** Tabs, groups, windows, notifications and storage kept in memory; enough for the managers, or for the whole service worker. */
export function installFakeChrome() {
  const tabs = new Map<number, Tab>();
  const groups = new Map<number, { id: number; windowId: number; title?: string }>();
  const areas = { local: {} as Record<string, unknown>, session: {} as Record<string, unknown>, managed: {} as Record<string, unknown> };
  const listeners = new Map<string, Listener[]>();
  const notifications = new Map<string, chrome.notifications.NotificationCreateOptions>();
  const alarms = new Map<string, chrome.alarms.AlarmCreateInfo>();
  /** What was sent to the pages of tabs. */
  const toPages: { tabId: number; message: { type: string; requestId?: string; [field: string]: unknown } }[] = [];
  /** What was sent to the other parts of the extension: popup, side panel, offscreen page. */
  const toExtension: { type: string; [field: string]: unknown }[] = [];
  let focusedWindow = 1;
  let nextId = 100;
  const event = (name: string) => ({
    addListener: (fn: Listener) => void listeners.set(name, [...(listeners.get(name) || []), fn]),
    removeListener: (fn: Listener) => void listeners.set(name, (listeners.get(name) || []).filter((l) => l !== fn)),
  });
  /** Chrome tells every listener of `name`, as 'tabs.onRemoved'. */
  const fire = (name: string, ...args: unknown[]) =>
    Promise.all((listeners.get(name) || []).map((fn) => (fn as (...a: unknown[]) => unknown)(...args)));
  const mustGet = (id: number) => {
    const tab = tabs.get(id);
    if (!tab) throw new Error(`No tab with id: ${id}`);
    return tab;
  };
  const area = (name: keyof typeof areas) => ({
    get: async (keys?: string | string[] | null) => {
      const wanted = keys == null ? Object.keys(areas[name]) : [keys].flat();
      return Object.fromEntries(wanted.filter((k) => k in areas[name]).map((k) => [k, structuredClone(areas[name][k])]));
    },
    set: async (values: Record<string, unknown>) => void Object.assign(areas[name], structuredClone(values)),
    remove: async (keys: string | string[]) => [keys].flat().forEach((k) => delete areas[name][k]),
  });
  const regroup = async (tab: Tab, groupId: number) => {
    if (tab.groupId === groupId) return;
    tab.groupId = groupId;
    await fire('tabs.onUpdated', tab.id, { groupId }, { ...tab });
  };
  /** What Chrome says when the debugger is attached twice, or used without being attached. */
  const attached = new Set<number>();
  const mustBeAttached = (tabId: number) => {
    if (!attached.has(tabId)) throw new Error(`Debugger is not attached to the tab with id: ${tabId}.`);
  };
  const addTab = (props: Partial<Tab> = {}) => {
    const tab = { id: nextId++, windowId: 1, groupId: -1, status: 'complete', url: 'about:blank', active: false, ...props } as Tab;
    tabs.set(tab.id as number, tab);
    return tab;
  };
  const closedWindows = new Set<number>();
  const windowOf = (id: number) => {
    if (closedWindows.has(id)) throw new Error(`No window with id: ${id}.`);
    return { id, focused: id === focusedWindow, state: 'normal' };
  };
  const tabsOf = (id: number) => [...tabs.values()].filter((t) => t.windowId === id);
  /** Closed by the extension or by the person. */
  const closeWindow = async (id: number) => {
    windowOf(id);
    closedWindows.add(id);
    for (const tab of tabsOf(id)) tabs.delete(tab.id as number);
    if (focusedWindow === id) focusedWindow = 1;
    await fire('windows.onRemoved', id);
  };
  const documents = new Map<number, string>();
  const documentOf = (tabId: number) => documents.get(tabId) ?? `first-page-of-${tabId}`;
  /** Shows another page in the tab, or with `documentId` the same one again, as after going back. */
  const showPage = async (tabId: number, url: string, documentId = `page-${nextId++}`) => {
    mustGet(tabId).url = url;
    documents.set(tabId, documentId);
    await fire('webNavigation.onCommitted', { tabId, frameId: 0, documentId, url });
  };
  const fake = {
    tabs: {
      get: async (id: number) => ({ ...mustGet(id) }),
      getZoom: async () => 1,
      query: async ({ lastFocusedWindow, ...q }: Partial<Tab> & { lastFocusedWindow?: boolean }) =>
        [...tabs.values()].filter(
          (t) => (!lastFocusedWindow || t.windowId === focusedWindow) && Object.entries(q).every(([k, v]) => t[k as keyof Tab] === v)
        ),
      create: async (props: Partial<Tab>) => ({ ...addTab(props) }),
      update: async (id: number, props: Partial<Tab>) => ({ ...Object.assign(mustGet(id), props) }),
      remove: async (ids: number | number[]) => {
        for (const id of [ids].flat()) if (tabs.delete(id)) await fire('tabs.onRemoved', id, {});
      },
      ungroup: async (id: number) => regroup(mustGet(id), -1),
      move: async (id: number) => mustGet(id),
      group: async ({ tabIds, groupId }: { tabIds: number[]; groupId?: number }) => {
        const id = groupId ?? nextId++;
        groups.set(id, { id, windowId: 1 });
        for (const tabId of tabIds) await regroup(mustGet(tabId), id);
        return id;
      },
      sendMessage: async (tabId: number, message: (typeof toPages)[number]['message']): Promise<unknown> => void toPages.push({ tabId, message }),
      onCreated: event('tabs.onCreated'),
      onUpdated: event('tabs.onUpdated'),
      onRemoved: event('tabs.onRemoved'),
      onActivated: event('tabs.onActivated'),
    },
    tabGroups: {
      get: async (id: number) => groups.get(id),
      query: async () => [],
      update: async (id: number, props: object) => Object.assign(groups.get(id) ?? {}, props),
      onRemoved: event('tabGroups.onRemoved'),
    },
    windows: {
      WINDOW_ID_NONE: -1,
      get: async (id: number) => windowOf(id),
      getLastFocused: async ({ populate }: { populate?: boolean } = {}) => ({ ...windowOf(1), ...(populate ? { tabs: tabsOf(1) } : {}) }),
      create: async ({ url, focused }: { url?: string; type?: string; focused?: boolean }) => {
        const windowId = nextId++;
        addTab({ windowId, active: true, url: !url || URL.canParse(url) ? url : fake.runtime.getURL(url) });
        if (focused) focusedWindow = windowId;
        return { ...windowOf(windowId), tabs: tabsOf(windowId) };
      },
      remove: closeWindow,
      update: async (id: number, props: { focused?: boolean }) => {
        if (props.focused) focusedWindow = id;
        return windowOf(id);
      },
      onFocusChanged: event('windows.onFocusChanged'),
      onRemoved: event('windows.onRemoved'),
    },
    storage: { local: area('local'), session: area('session'), managed: area('managed'), onChanged: event('storage.onChanged') },
    alarms: {
      create: async (name: string, info: chrome.alarms.AlarmCreateInfo) => void alarms.set(name, info),
      get: async (name: string) => (alarms.has(name) ? { name, ...alarms.get(name) } : undefined),
      clear: async (name: string) => alarms.delete(name),
      onAlarm: event('alarms.onAlarm'),
    },
    scripting: { executeScript: async (): Promise<{ result?: unknown }[]> => [] },
    notifications: {
      create: (id: string, options: chrome.notifications.NotificationCreateOptions, done?: () => void) => {
        notifications.set(id, options);
        done?.();
      },
      clear: (id: string, done?: () => void) => {
        notifications.delete(id);
        done?.();
      },
      onClicked: event('notifications.onClicked'),
      onButtonClicked: event('notifications.onButtonClicked'),
    },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    permissions: { contains: async () => false, onAdded: event('permissions.onAdded'), onRemoved: event('permissions.onRemoved') },
    commands: { onCommand: event('commands.onCommand') },
    contextMenus: { create() {}, removeAll: (done: () => void) => done(), onClicked: event('contextMenus.onClicked') },
    debugger: {
      attach: async ({ tabId }: { tabId: number }): Promise<void> => {
        if (attached.has(tabId)) throw new Error(`Another debugger is already attached to the tab with id: ${tabId}.`);
        attached.add(tabId);
      },
      detach: async ({ tabId }: { tabId: number }) => {
        mustBeAttached(tabId);
        attached.delete(tabId);
      },
      getTargets: async () => [...tabs.keys()].map((tabId) => ({ tabId, attached: attached.has(tabId) })),
      sendCommand: async ({ tabId }: { tabId: number }): Promise<unknown> => {
        mustBeAttached(tabId);
        return {};
      },
      onEvent: event('debugger.onEvent'),
      onDetach: event('debugger.onDetach'),
    },
    downloads: { onCreated: event('downloads.onCreated'), onChanged: event('downloads.onChanged') },
    webNavigation: {
      getFrame: async ({ tabId }: { tabId: number }) => {
        const tab = tabs.get(tabId);
        return tab ? { documentId: documentOf(tabId), url: tab.url } : null;
      },
      onCreatedNavigationTarget: event('webNavigation.onCreatedNavigationTarget'),
      onCommitted: event('webNavigation.onCommitted'),
    },
    runtime: {
      sendMessage: async (message: (typeof toExtension)[number]): Promise<unknown> => void toExtension.push(message),
      getURL: (path: string) => `chrome-extension://self/${path}`,
      getManifest: () => ({ name: 'Not Simple MCP', version: '0.0.0' }),
      getPlatformInfo: async () => ({ os: 'win' }),
      id: 'self',
      onMessage: event('runtime.onMessage'),
      onInstalled: event('runtime.onInstalled'),
      onStartup: event('runtime.onStartup'),
      onUpdateAvailable: event('runtime.onUpdateAvailable'),
      reload: () => {},
    },
    i18n: { getUILanguage: () => 'en-US' },
  };
  Object.assign(globalThis, { chrome: fake });
  return { fake, tabs, areas, attached, addTab, fire, closeWindow, documentOf, showPage, listeners, notifications, alarms, toPages, toExtension, focus: (windowId: number) => void (focusedWindow = windowId) };
}
