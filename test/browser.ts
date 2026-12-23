import { CDPDebuggerManager } from '../extension-src/background/cdp-manager.ts';
import { SecurityManager } from '../extension-src/background/security-manager.ts';
import { TabGroupManager } from '../extension-src/background/tab-group-manager.ts';
import { TabUiOverlayManager } from '../extension-src/background/tab-ui-manager.ts';
import { BrowserToolExecutor } from '../extension-src/background/tools.ts';
import { UserscriptManager } from '../extension-src/background/userscript-manager.ts';
import { WorkflowManager } from '../extension-src/background/workflow-manager.ts';
import { installFakeChrome } from './fake-chrome.ts';
import { openPage, type Page } from './page.ts';

/** `url` is where the address leads after a redirect. */
export interface Site {
  html: string;
  url?: string;
  status?: number;
}

interface Command {
  tabId: number;
  method: string;
  params: Record<string, unknown>;
}

interface Question {
  toolName: string;
  summary: string;
  detailPreview: string;
}

interface Options {
  /** What an address shows; an address without a page stays blank. */
  sites?: (url: string) => Site | string | undefined;
  /** Answers a debugger command, or throws to make it fail. */
  debug?: (method: string, params: Record<string, unknown>, tabId: number) => unknown;
  /** What the person answers to a permission question. */
  answer?: (question: Question) => string;
}

// The managers plan work for seconds later; a test is over before that and must not wait for it.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: unknown[]) => {
  const timer = realSetTimeout(fn, ms, ...args);
  if (ms && ms >= 5000) (timer as unknown as { unref(): void }).unref();
  return timer;
}) as typeof setTimeout;

/** The whole extension over a fake Chrome: tabs load pages, injected functions run in them, calls go through the dispatcher. */
export function openBrowser({ sites = () => undefined, debug = () => ({}), answer = () => 'allow_once' }: Options = {}) {
  const env = installFakeChrome();
  const pages = new Map<number, Page>();
  const commands: Command[] = [];
  const messages: { tabId: number; message: Record<string, unknown> }[] = [];
  const questions: Question[] = [];
  const listeners: ((source: { tabId: number }, method: string, params: object) => void)[] = [];
  const asked = new Set<string>();

  function load(tabId: number, url: string) {
    const found = sites(url);
    if (found === undefined) return;
    const site = typeof found === 'string' ? { html: found } : found;
    const page = openPage(site.html, site.url ?? url);
    Object.assign(page.window.performance, {
      getEntriesByType: (type: string) => (type === 'navigation' ? [{ responseStatus: site.status ?? 200 }] : []),
    });
    pages.set(tabId, page);
    Object.assign(env.tabs.get(tabId) as object, { url: site.url ?? url, title: page.document.title, status: 'complete' });
  }

  const { create, update, remove } = env.fake.tabs;
  Object.assign(env.fake.tabs, {
    create: async (props: { url?: string }) => {
      const tab = await create(props);
      if (props.url) load(tab.id as number, props.url);
      return { ...env.tabs.get(tab.id as number) };
    },
    update: async (id: number, props: { url?: string }) => {
      const tab = await update(id, props);
      if (props.url) load(id, props.url);
      return { ...tab, ...env.tabs.get(id) };
    },
    remove: async (ids: number | number[]) => {
      await remove(ids);
      for (const id of [ids].flat()) pages.delete(id);
    },
    sendMessage: async (tabId: number, message: Record<string, unknown>) => void messages.push({ tabId, message }),
    onRemoved: { addListener() {} },
  });
  Object.assign(env.fake.scripting, {
    executeScript: async ({ target, func, args = [] }: { target: { tabId: number }; func?: (...a: unknown[]) => unknown; args?: unknown[] }) => {
      const page = pages.get(target.tabId);
      if (!page) throw new Error('Cannot access contents of the page.');
      if (!func) return [{}];
      try {
        return [{ result: structuredClone(await page.run(func, ...args)) }];
      } catch {
        // Chrome reports a throwing script as an empty result.
        return [{ result: null }];
      }
    },
  });
  Object.assign(env.fake.runtime, {
    sendMessage: async (message: { type: string; approvals?: (Question & { requestId: string })[] }) => {
      for (const { requestId, ...question } of message.approvals ?? []) {
        if (asked.has(requestId)) continue;
        asked.add(requestId);
        questions.push(question);
        queueMicrotask(() => permissions.handlePromptResponse(requestId, answer(question)));
      }
    },
  });
  Object.assign(env.fake, {
    debugger: {
      attach: async () => {},
      detach: async () => {},
      onDetach: { addListener() {} },
      onEvent: { addListener: (listener: (typeof listeners)[number]) => void listeners.push(listener) },
      sendCommand: async ({ tabId }: { tabId: number }, method: string, params: Record<string, unknown> = {}) => {
        commands.push({ tabId, method, params });
        return debug(method, params, tabId);
      },
    },
  });

  const tabGroups = new TabGroupManager();
  const permissions = new SecurityManager({ tabGroupManager: tabGroups });
  const cdp = new CDPDebuggerManager();
  const tabUi = new TabUiOverlayManager({ tabGroupManager: tabGroups, cdpManager: cdp });
  const workflows: WorkflowManager = new WorkflowManager({ tabGroupManager: tabGroups, getToolExecutor: () => executor });
  const userscripts = new UserscriptManager({ securityManager: permissions });
  const executor: BrowserToolExecutor = new BrowserToolExecutor({
    tabGroupManager: tabGroups,
    cdpManager: cdp,
    permissionManager: permissions,
    tabUiManager: tabUi,
    workflowManager: workflows,
    userscriptManager: userscripts,
  });

  const call = <T = Record<string, unknown>>(tool: string, args: Record<string, unknown> = {}, sessionId = 's') =>
    executor.executeTool(sessionId, tool, args) as Promise<T>;

  return {
    ...env,
    tabGroups,
    permissions,
    cdp,
    tabUi,
    workflows,
    userscripts,
    executor,
    commands,
    messages,
    questions,
    call,
    pageOf: (tabId: number) => pages.get(tabId) as Page,
    /** An event of the debugger, as Chrome sends it. */
    emit: (tabId: number, method: string, params: object) => listeners.forEach((l) => l({ tabId }, method, params)),
    /** A tab of the session, opened the way an agent opens it. */
    openTab: async (url: string, sessionId = 's') => {
      await tabGroups.createTabInSession(sessionId, { url });
      return [...env.tabs.values()].findLast((t) => t.url === url || pages.get(t.id as number)?.window.location.href === url)?.id as number;
    },
  };
}
