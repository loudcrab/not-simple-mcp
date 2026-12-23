type Tab = chrome.tabs.Tab;
type Listener = (...args: never[]) => unknown;

/** Tabs, groups, windows, notifications and storage kept in memory; enough for the managers, or for the whole service worker. */
export function installFakeChrome() {
  const tabs = new Map<number, Tab>();
  const groups = new Map<number, { id: number; windowId: number; title?: string }>();
  const areas = { local: {} as Record<string, unknown>, session: {} as Record<string, unknown>, managed: {} as Record<string, unknown> };
  const listeners = new Map<string, Listener[]>();
  const notifications = new Map<string, chrome.notifications.NotificationCreateOptions>();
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
  const windowOf = (id: number) => ({ id, focused: id === focusedWindow, state: 'normal' });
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
      getLastFocused: async () => windowOf(1),
      create: async ({ url }: { url?: string }) => {
        const windowId = nextId++;
        return { ...windowOf(windowId), tabs: [{ ...addTab({ windowId, url, active: true }) }] };
      },
      remove: async () => {},
      update: async (id: number, props: { focused?: boolean }) => {
        if (props.focused) focusedWindow = id;
        return windowOf(id);
      },
      onFocusChanged: event('windows.onFocusChanged'),
      onRemoved: event('windows.onRemoved'),
    },
    storage: { local: area('local'), session: area('session'), managed: area('managed'), onChanged: event('storage.onChanged') },
    alarms: { create: async () => {}, clear: async () => true, onAlarm: event('alarms.onAlarm') },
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
    permissions: { contains: async () => false },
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
    webNavigation: { onCreatedNavigationTarget: event('webNavigation.onCreatedNavigationTarget') },
    runtime: {
      sendMessage: async (message: (typeof toExtension)[number]): Promise<unknown> => void toExtension.push(message),
      getURL: (path: string) => `chrome-extension://self/${path}`,
      getManifest: () => ({ version: '0.0.0' }),
      getPlatformInfo: async () => ({ os: 'win' }),
      id: 'self',
      onMessage: event('runtime.onMessage'),
      onInstalled: event('runtime.onInstalled'),
      onStartup: event('runtime.onStartup'),
    },
  };
  Object.assign(globalThis, { chrome: fake });
  return { fake, tabs, areas, attached, addTab, fire, listeners, notifications, toPages, toExtension, focus: (windowId: number) => void (focusedWindow = windowId) };
}
