import { CDPDebuggerManager } from '../extension-src/background/cdp-manager.ts';
import { BrowserToolExecutor } from '../extension-src/background/tools.ts';
import type { SecurityManager } from '../extension-src/background/security-manager.ts';
import type { TabGroupManager } from '../extension-src/background/tab-group-manager.ts';
import type { ToolArgs, ToolName } from '../protocol/tools/index.ts';
import { chromeWith, type Layout, openPage } from './page.ts';
import { installCanvas, Screen, type ScreenOptions } from './screen.ts';

type Params = Record<string, unknown>;

export interface BrowserOptions {
  url?: string;
  layout?: Layout;
  screen?: ScreenOptions;
  tab?: Partial<chrome.tabs.Tab>;
  /** Methods of the SecurityManager that should not allow everything. */
  permissions?: Partial<SecurityManager>;
  /** Answers a CDP command instead of the default; undefined keeps the default, a throw makes it fail. */
  reply?: (method: string, params: Params) => unknown;
}

/**
 * The extension with one open tab. Only `chrome` is fake: a call passes validation, the dispatcher, the tool, the page
 * functions and the CDP modules, and what reaches chrome.debugger is recorded. Whose tab it is and what is allowed belongs
 * to other tests: here every call is allowed.
 */
export function openBrowser(html: string, { url, layout, screen: options, tab, reply, permissions }: BrowserOptions = {}) {
  installCanvas();
  const page = openPage(html, url, layout);
  const screen = new Screen(options);
  Object.defineProperties(page.window, {
    devicePixelRatio: { get: () => screen.devicePixelRatio },
    innerWidth: { get: () => screen.inner[0] },
    innerHeight: { get: () => screen.inner[1] },
    visualViewport: { get: () => screen.visualViewport },
  });
  if (layout) {
    page.window.scrollTo(...(options?.scroll ?? [0, 0]));
    screen.scrolled = () => [page.window.scrollX, page.window.scrollY];
  }
  const sent: { method: string; params: Params }[] = [];
  const listeners: ((source: { tabId: number }, method: string, params: Params) => void)[] = [];
  const emit = (method: string, params: Params = {}) => listeners.forEach((listen) => listen({ tabId: 1 }, method, params));

  const answer = (method: string, params: Params): unknown => {
    if (method === 'Page.getLayoutMetrics') return screen.layoutMetrics();
    if (method === 'Page.captureScreenshot') return { data: Buffer.from(screen.capture(params)).toString('base64') };
    if (method === 'Emulation.setDeviceMetricsOverride') screen.override(params as Parameters<Screen['override']>[0]);
    return {};
  };

  const event = { addListener() {}, removeListener() {} };
  const fake = chromeWith(page, { width: screen.view.width, height: screen.view.height, ...tab });
  Object.assign(fake.tabs, {
    getZoom: async () => screen.zoom,
    // What Chrome answers when nobody clicked on the pages in between.
    goBack: async () => { throw new Error('Cannot find a next page in history.'); },
    goForward: async () => { throw new Error('Cannot find a next page in history.'); },
    captureVisibleTab: async () => `data:image/png;base64,${Buffer.from(screen.captureWindow()).toString('base64')}`,
    onRemoved: event,
  });
  Object.assign(fake, {
    debugger: {
      attach: async () => {},
      detach: async () => {},
      sendCommand: async (_target: unknown, method: string, params: Params = {}) => {
        sent.push({ method, params });
        return (await reply?.(method, params)) ?? answer(method, params);
      },
      onEvent: { addListener: (listen: (typeof listeners)[number]) => listeners.push(listen) },
      onDetach: event,
    },
  });

  const executor = new BrowserToolExecutor({
    cdpManager: new CDPDebuggerManager(),
    tabGroupManager: {
      sessions: new Map(),
      assertTabConfinement: async () => ({ tab: await fake.tabs.get(), session: { sessionId: 's' } }),
      markRunning: async () => {},
      scheduleIdle: () => {},
      injectMinimizedClickGuardIfNeeded: async () => {},
      whileWaiting: (_session: string, _tab: number, answer: Promise<unknown>) => answer,
    } as unknown as TabGroupManager,
    permissionManager: {
      loadSettings: async () => {},
      checkToolPermission: async () => ({ allowed: true }),
      checkSiteInTab: async () => ({ ok: true }),
      settleSite: () => {},
      closedFor: () => null,
      extractDomain: () => 'a.example',
      blockedBy: () => null,
      assertNotBlocked: () => {},
      isUrlBlocked: () => false,
      closedInTab: () => null,
      recordAudit: () => {},
      ...permissions,
    } as unknown as SecurityManager,
  });

  const mouse = (type: string) => sent.filter((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === type).map((c) => c.params);
  return {
    page,
    document: page.document,
    screen,
    chrome: fake,
    sent,
    emit,
    executor,
    /** Calls a tool the way the hub does. */
    call: async <N extends ToolName>(name: N, args: Omit<ToolArgs<N>, 'tabId'>) =>
      (await executor.executeTool('s', name, { tabId: 1, ...args })) as any,
    mouse,
    clicks: () => mouse('mousePressed').map(({ x, y }) => [Number(x), Number(y)]),
    keys: () => sent.filter((c) => c.method === 'Input.dispatchKeyEvent' && /down$/i.test(String(c.params.type))).map((c) => c.params),
    commands: (method: string) => sent.filter((c) => c.method === method).map((c) => c.params),
  };
}
