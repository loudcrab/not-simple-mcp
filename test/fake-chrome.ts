type Tab = chrome.tabs.Tab;

/** Tabs, groups, windows and storage kept in memory; enough for the managers to run in a test. */
export function installFakeChrome() {
  const tabs = new Map<number, Tab>();
  const groups = new Map<number, { id: number; windowId: number; title?: string }>();
  const areas = { local: {} as Record<string, unknown>, session: {} as Record<string, unknown>, managed: {} as Record<string, unknown> };
  let nextId = 100;
  const event = () => ({ addListener() {}, removeListener() {} });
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
  const addTab = (props: Partial<Tab> = {}) => {
    const tab = { id: nextId++, windowId: 1, groupId: -1, status: 'complete', url: 'about:blank', active: false, ...props } as Tab;
    tabs.set(tab.id as number, tab);
    return tab;
  };
  const fake = {
    tabs: {
      get: async (id: number) => ({ ...mustGet(id) }),
      query: async (q: Partial<Tab>) =>
        [...tabs.values()].filter((t) => Object.entries(q).every(([k, v]) => t[k as keyof Tab] === v)),
      create: async (props: Partial<Tab>) => ({ ...addTab(props) }),
      update: async (id: number, props: Partial<Tab>) => ({ ...Object.assign(mustGet(id), props) }),
      remove: async (ids: number | number[]) => [ids].flat().forEach((id) => tabs.delete(id)),
      ungroup: async (id: number) => void Object.assign(mustGet(id), { groupId: -1 }),
      move: async (id: number) => mustGet(id),
      group: async ({ tabIds, groupId }: { tabIds: number[]; groupId?: number }) => {
        const id = groupId ?? nextId++;
        groups.set(id, { id, windowId: 1 });
        for (const tabId of tabIds) mustGet(tabId).groupId = id;
        return id;
      },
      sendMessage: async () => {},
      onCreated: event(),
    },
    tabGroups: {
      get: async (id: number) => groups.get(id),
      query: async () => [],
      update: async (id: number, props: object) => Object.assign(groups.get(id) ?? {}, props),
      onRemoved: event(),
    },
    windows: { get: async (id: number) => ({ id, focused: true, state: 'normal' }), getLastFocused: async () => ({ id: 1 }) },
    storage: { local: area('local'), session: area('session'), managed: area('managed'), onChanged: event() },
    alarms: { create: async () => {}, clear: async () => true, onAlarm: event() },
    scripting: { executeScript: async () => [] },
    runtime: { sendMessage: async () => {}, getURL: (path: string) => `chrome-extension://self/${path}`, id: 'self' },
  };
  Object.assign(globalThis, { chrome: fake });
  return { fake, tabs, areas, addTab };
}
