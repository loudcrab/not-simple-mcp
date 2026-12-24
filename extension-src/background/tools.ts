import type { DevToolsSelection, SoundKind } from '../shared/messages.ts';
import {
  handleA11ySeoAudit,
  handleInspectElement,
  handlePageAnnotate,
  handlePerformanceAudit,
  handleStorageManager,
} from './audits-and-inspect.ts';
import type { CDPDebuggerManager } from './cdp-manager.ts';
import { ToolDispatcher, type ToolHandlers } from './dispatch.ts';
import { guardForms, setDialogCheck, withoutSecret } from './in-page.ts';
import { assertNoSecret, loadPageMarks } from './page-marks.ts';
import { extractPageStructured } from './research-engine.ts';
import type { SecurityManager } from './security-manager.ts';
import type { TabGroupManager } from './tab-group-manager.ts';
import type { TabUiOverlayManager } from './tab-ui-manager.ts';
import { BatchTools } from './tools/batch.ts';
import { CaptureTools } from './tools/capture.ts';
import { ImageCache, type ToolContext } from './tools/context.ts';
import { DiagnosticsTools } from './tools/diagnostics.ts';
import { GifRecorder } from './tools/gif.ts';
import { InputTools } from './tools/input.ts';
import { NavigationTools } from './tools/navigation.ts';
import { NetworkTools } from './tools/network.ts';
import { ensureAccessibilityScript, waitForTabLoad } from './tools/page-scripts.ts';
import { PickerTools } from './tools/picker.ts';
import { ProtectedInput } from './tools/protected-input.ts';
import { ReadTools } from './tools/read.ts';
import { ResearchTools } from './tools/research.ts';
import { ScriptTools } from './tools/script.ts';
import { Stickers } from './tools/stickers.ts';
import { TabTools } from './tools/tabs.ts';
import { UserscriptTools } from './tools/userscripts.ts';
import { WorkflowTools } from './tools/workflows.ts';
import { UserscriptManager } from './userscript-manager.ts';
import { DownloadTracker, SessionTraceManager, WorkflowManager } from './workflow-manager.ts';

export { computeSnapshotDiff } from './tools/read.ts';
export { sanitizeJsValue } from './tools/script.ts';

interface ExecutorDeps {
  tabGroupManager: TabGroupManager;
  cdpManager: CDPDebuggerManager;
  permissionManager: SecurityManager;
  tabUiManager?: TabUiOverlayManager;
  downloadTracker?: DownloadTracker;
  traceManager?: SessionTraceManager;
  workflowManager?: WorkflowManager;
  userscriptManager?: UserscriptManager;
  playOffscreenSound?: (kind: SoundKind) => unknown;
  ensureOffscreenDocument?: () => Promise<unknown>;
}

/** Puts the tool groups together and runs every call through the dispatcher. */
export class BrowserToolExecutor {
  private readonly ctx: ToolContext;
  private readonly dispatcher: ToolDispatcher;
  private readonly devToolsSelections = new Map<number, DevToolsSelection>();
  private readonly navigation: NavigationTools;
  private readonly read = new ReadTools();
  private readonly input: InputTools;
  private readonly script: ScriptTools;
  private readonly capture: CaptureTools;
  private readonly network: NetworkTools;
  private readonly research: ResearchTools;
  readonly workflows: WorkflowTools;
  private readonly batch: BatchTools;
  readonly diagnostics: DiagnosticsTools;
  readonly userscripts: UserscriptTools;
  readonly tabs: TabTools;
  readonly picker: PickerTools;
  readonly stickers: Stickers;
  readonly protectedInput: ProtectedInput;

  constructor(deps: ExecutorDeps) {
    const { tabGroupManager, cdpManager, permissionManager } = deps;
    const ensureOffscreen = deps.ensureOffscreenDocument || (async () => {});
    cdpManager.closedSite = (tab) => permissionManager.closedInTab(tab);
    cdpManager.closedUrl = (tabId, url) => permissionManager.closedInTabUrl?.(tabId, url) ?? null;
    cdpManager.resolveUrl = (tabId, url) => permissionManager.resolveTabUrl?.(tabId, url) ?? url;
    cdpManager.canReadLog = (sessionId, tabId, url, hostPageUrl, targetUrls) =>
      permissionManager.canReadLog?.(sessionId, tabId, url, hostPageUrl, targetUrls) ?? true;
    cdpManager.asksBeforeRisk = () => permissionManager.asksBeforeRisk();
    cdpManager.waitUntilReady?.(() => Promise.all([tabGroupManager.init?.(), permissionManager.loadSettings?.(), loadPageMarks()]));
    tabGroupManager?.onTabOwnerChanged?.((tabIds) => {
      for (const id of tabIds) cdpManager.clearDialogPolicy?.(id);
    });
    setDialogCheck((tabId) => Boolean(cdpManager.getOpenDialog(tabId)));
    const ctx: ToolContext = {
      tabGroups: tabGroupManager,
      cdp: cdpManager,
      permissions: permissionManager,
      tabUi: deps.tabUiManager || null,
      downloads: deps.downloadTracker || new DownloadTracker(),
      traces: deps.traceManager || new SessionTraceManager(),
      workflows: deps.workflowManager || new WorkflowManager({ tabGroupManager, getToolExecutor: () => this }),
      userscripts: deps.userscriptManager || new UserscriptManager({ securityManager: permissionManager }),
      playSound: deps.playOffscreenSound || (() => {}),
      ensureOffscreen,
      images: new ImageCache(),
      gif: new GifRecorder(cdpManager, ensureOffscreen, tabGroupManager),
      execute: (sessionId, tool, args, options) => this.executeTool(sessionId, tool, args, options),
    };
    this.ctx = ctx;
    this.tabs = new TabTools(ctx);
    this.navigation = new NavigationTools(ctx);
    this.input = new InputTools(ctx, this.read);
    this.script = new ScriptTools(ctx);
    this.capture = new CaptureTools(ctx);
    this.network = new NetworkTools(ctx);
    this.diagnostics = new DiagnosticsTools(ctx, this.read);
    this.research = new ResearchTools(ctx);
    this.workflows = new WorkflowTools(ctx);
    this.userscripts = new UserscriptTools(ctx);
    this.batch = new BatchTools(ctx);
    this.picker = new PickerTools(ctx);
    this.stickers = new Stickers(ctx);
    this.protectedInput = new ProtectedInput(ctx);

    this.dispatcher = new ToolDispatcher({
      tabGroupManager,
      permissions: permissionManager,
      traceManager: ctx.traces,
      downloadTracker: ctx.downloads,
      aim: (name, tabId, args) => (name === 'userscript_manager' ? this.userscripts.aim(args) : this.input.aim(name, tabId, args)),
      openDialog: (tabId) => cdpManager.getOpenDialog(tabId),
      dialogUrl: (tabId) => cdpManager.getDialogUrl(tabId),
      cancelDialog: (tabId) => cdpManager.respondToDialog(tabId, { accept: false }),
      attachDebugger: (tabId) => cdpManager.ensureAttached(tabId),
      guardForms,
      held: () => cdpManager.held,
      handlers: this.buildHandlers(),
    });
  }

  /** Checked at once: it is still an answer when its page is gone. */
  async setDevToolsSelection(tabId: number, selection: DevToolsSelection) {
    if (typeof tabId === 'number' && selection) {
      this.devToolsSelections.set(tabId, await withoutSecret(tabId, selection));
    }
  }

  /** The form guard has kept the page from opening an address: without this the click looks as if it had worked. */
  noteStoppedAddress(tabId: number, destination: string) {
    this.dispatcher.notify(
      tabId,
      `The page was about to open ${destination} with a password or a code from one of its fields in the address, and was stopped: nothing was sent. If the user wants this, they have to do it themselves.`
    );
  }

  takeGif(gifId: string) {
    return this.ctx.gif.take(gifId);
  }

  forgetGif(tabId: number) {
    this.ctx.gif.forget(tabId);
  }

  cleanupTab(tabId: number) {
    this.dispatcher.forgetTab(tabId);
    this.read.forgetSnapshot(tabId);
    this.devToolsSelections.delete(tabId);
    this.stickers.forget(tabId).catch(console.error);
    this.ctx.gif.forget(tabId);
  }

  executeTool(
    sessionId = 'default',
    toolName: string,
    args: Record<string, unknown> = {},
    options: Parameters<ToolDispatcher['execute']>[3] = {}
  ) {
    return this.dispatcher.execute(sessionId, toolName, args, options);
  }

  readonly waitForTabLoad = waitForTabLoad;

  handleJavaScriptTool(...call: Parameters<ScriptTools['handleJavaScriptTool']>) {
    return this.script.handleJavaScriptTool(...call);
  }

  handleBrowserBatch(...call: Parameters<BatchTools['handleBrowserBatch']>) {
    return this.batch.handleBrowserBatch(...call);
  }

  buildHandlers(): ToolHandlers {
    return {
      session: {
        tabs_context_mcp: (args, call) => this.tabs.runTabsContext(args, call),
        tabs_create_mcp: (args, call) => this.tabs.runTabsCreate(args, call),
        tabs_manage_mcp: (args, call) => this.tabs.runTabsManage(args, call),
        web_search: (args, call) => this.research.runWebSearch(args, call),
        parallel_extract: (args, call) => this.research.runParallelExtract(args, call),
        semantic_tab_search: (args, call) => this.research.runSemanticTabSearch(args, call),
        chrome_context: (args, call) => this.research.runChromeContext(args, call),
        update_plan: (args, call) => this.tabs.runUpdatePlan(args, call),
        workflow_recorder: (args, call) => this.workflows.runWorkflowRecorder(args, call),
        userscript_manager: (args, call) => this.userscripts.runUserscriptManager(args, call),
        session_trace: (args, { sessionId }) => this.diagnostics.handleSessionTrace(sessionId, args),
        request_user_tab: (args, call) => this.tabs.handleRequestUserTab(args, call),
        pick_from_page: (_args, { sessionId }) => this.picker.lastPick(sessionId),
        wipe_logs: (args, { sessionId }) => this.diagnostics.wipeSessionTraces(sessionId, args),
      },
      tab: {
        navigate: (args, { tabId, session }) => this.navigation.handleNavigate(session, tabId, args),
        read_page: (args, { tabId }) => this.read.handleReadPage(tabId, args),
        find: (args, { tabId }) => this.read.handleFind(tabId, args),
        smart_act: (args, { tabId, session, aim }) => this.input.handleSmartAct(session, tabId, args, aim),
        form_input: (args, { tabId, session, aim }) => this.input.handleFormInput(session, tabId, args, aim),
        computer: (args, { tabId, session, aim }) => this.input.handleComputer(session, tabId, args, aim),
        javascript_tool: (args, { tabId }) => this.script.handleJavaScriptTool(tabId, args),
        get_page_text: (args, { tabId }) => this.read.handleGetPageText(tabId, args),
        extract_markdown: (args, { tabId }) => extractPageStructured(tabId, args),
        wait_for: (args, { tabId }) => this.navigation.handleWaitFor(tabId, args),
        read_console_messages: (args, { tabId, sessionId }) => this.network.handleReadConsole(tabId, args, sessionId),
        read_network_requests: (args, { tabId, sessionId }) => this.network.handleReadNetwork(tabId, args, sessionId),
        read_network_body: (args, { tabId, sessionId }) => this.network.readNetworkBody(tabId, args, sessionId),
        network_intercept: (args, { tabId }) => this.network.handleNetworkIntercept(tabId, args),
        emulate_environment: (args, { tabId }) => this.ctx.cdp.emulateEnvironment(tabId, args),
        resize_window: (args, { tab }) => this.tabs.handleResizeWindow(tab, args),
        capture_page: (args, { tabId, sessionId }) => this.capture.handleCapturePage(tabId, args, sessionId),
        handle_dialog: (args, { tabId }) => this.navigation.handleDialog(tabId, args),
        a11y_seo_audit: async (args, { tabId }) => {
          await ensureAccessibilityScript(tabId);
          return handleA11ySeoAudit(tabId, args);
        },
        performance_audit: async (args, { tabId }) => {
          await assertNoSecret(tabId);
          await ensureAccessibilityScript(tabId);
          return handlePerformanceAudit(this.ctx.cdp, tabId, args);
        },
        memory_diagnostics: async (args, { tabId }) => {
          await assertNoSecret(tabId);
          return this.ctx.cdp.getMemoryDiagnostics(tabId, args);
        },
        inspect_element: async (args, { tabId }) => {
          await ensureAccessibilityScript(tabId);
          return handleInspectElement(this.ctx.cdp, tabId, args, this.devToolsSelections.get(tabId) || null);
        },
        page_annotate: async (args, { tabId, session }) => {
          await ensureAccessibilityScript(tabId);
          return handlePageAnnotate(tabId, args, this.stickers.controller(session));
        },
        set_logpoints: (args, { tabId }) => this.diagnostics.handleSetLogpoints(tabId, args),
        wipe_logs: (args, { sessionId, tabId }) => this.diagnostics.handleWipeLogs(sessionId, tabId, args),
        configure_webauthn: (args, { tabId }) => this.ctx.cdp.configureWebAuthn(tabId, args),
        storage_manager: (args, { tabId, tab }) => handleStorageManager(tabId, tab.url || '', args),
        upload_image: (args, { tabId }) => this.input.handleUploadImage(tabId, args),
        file_upload: (args, { tabId, call }) => this.input.handleFileUpload(tabId, args, call),
        gif_creator: (args, { tabId, sessionId }) => this.ctx.gif.handle(tabId, args, sessionId),
        browser_batch: (args, { sessionId, tabId, call }) => this.batch.handleBrowserBatch(sessionId, tabId, args, call),
        protected_input: (args, call) => this.protectedInput.ask(args, call),
        tab_ui_overlay: async (args, { tabId, session }) => {
          if (!this.ctx.tabUi) throw new Error('TabUiOverlayManager is not initialized');
          return this.ctx.tabUi.execute(session, tabId, args);
        },
        pick_from_page: (args, { tabId, sessionId, call }) => this.picker.pick(tabId, args, sessionId, call),
        execute_page_tool: (args, { tabId }) => this.script.handleExecutePageTool(tabId, args),
        userscript_manager: (args, { tab, aim }) => this.userscripts.handleUserscriptManager(args, tab.url || null, aim.script),
      },
    };
  }
}
