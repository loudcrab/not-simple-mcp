import type { ToolArgs } from '../../protocol/tools/index.ts';
import { getCssCascadeForElement } from './cdp/css-cascade.ts';
import { type Emulated, emulateEnvironment } from './cdp/emulation.ts';
import { PageLog } from './cdp/page-log.ts';
import { NetworkRoutes } from './cdp/network-routes.ts';
import { Dialogs } from './cdp/dialogs.ts';
import { Tracing } from './cdp/tracing.ts';
import { Heap } from './cdp/heap.ts';
import { Logpoints } from './cdp/logpoints.ts';
import { InitScripts } from './cdp/init-scripts.ts';
import { Screenshots } from './cdp/screenshots.ts';
import { Screencast } from './cdp/screencast.ts';
import { WebAuthn } from './cdp/webauthn.ts';
import { CdpSession } from './cdp/session.ts';
import { syntaxError } from './cdp/syntax.ts';
import { tellPage } from './to-page.ts';

export { parseV8HeapSnapshot } from './cdp/heap.ts';

/** Everything the tools do over the Chrome DevTools Protocol; each concern keeps its own state in cdp/. */
export class CDPDebuggerManager extends CdpSession {
  private readonly log = new PageLog(this);
  private readonly routes = new NetworkRoutes(this);
  private readonly dialogs = new Dialogs(this);
  private readonly tracing = new Tracing(this);
  private readonly heap = new Heap(this, this.tracing);
  private readonly logpoints = new Logpoints(this);
  private readonly initScripts = new InitScripts(this);
  private readonly screenshots = new Screenshots(this);
  private readonly screencast = new Screencast(this);
  private readonly webAuthn = new WebAuthn(this);
  private readonly emulated = new Map<number, Emulated>();

  constructor() {
    super();
    this.held.register('emulation', this.emulated);
  }

  readonly startRecording = this.log.startRecording.bind(this.log);
  readonly getConsoleMessages = this.log.getConsoleMessages.bind(this.log);
  readonly getNetworkRequests = this.log.getNetworkRequests.bind(this.log);
  readonly getNetworkResponseBody = this.log.getNetworkResponseBody.bind(this.log);
  readonly exportHar = this.log.exportHar.bind(this.log);
  readonly getInFlightCount = this.log.getInFlightCount.bind(this.log);

  readonly addNetworkRoute = this.routes.addNetworkRoute.bind(this.routes);
  readonly listNetworkRoutes = this.routes.listNetworkRoutes.bind(this.routes);
  readonly removeNetworkRoute = this.routes.removeNetworkRoute.bind(this.routes);
  readonly setExtraHttpHeaders = this.routes.setExtraHttpHeaders.bind(this.routes);
  readonly extraHttpHeaders = this.routes.extraHttpHeaders;

  readonly setDialogPolicy = this.dialogs.setDialogPolicy.bind(this.dialogs);
  readonly clearDialogPolicy = this.dialogs.clearPolicy.bind(this.dialogs);
  readonly respondToDialog = this.dialogs.respondToDialog.bind(this.dialogs);
  readonly getOpenDialog = this.dialogs.getOpenDialog.bind(this.dialogs);
  readonly getDialogUrl = this.dialogs.getDialogUrl.bind(this.dialogs);
  readonly getLastDialog = this.dialogs.getLastDialog.bind(this.dialogs);
  readonly beforeUnloadState = this.dialogs.beforeUnloadState;

  readonly startTrace = this.tracing.startTrace.bind(this.tracing);
  readonly stopTrace = this.tracing.stopTrace.bind(this.tracing);
  readonly getPerformanceMetrics = this.tracing.getPerformanceMetrics.bind(this.tracing);

  readonly getMemoryDiagnostics = this.heap.getMemoryDiagnostics.bind(this.heap);
  readonly countLiveInstances = this.heap.countLiveInstances.bind(this.heap);

  readonly addLogpoint = this.logpoints.addLogpoint.bind(this.logpoints);
  readonly listLogpoints = this.logpoints.listLogpoints.bind(this.logpoints);
  readonly removeLogpoint = this.logpoints.removeLogpoint.bind(this.logpoints);
  readonly clearLogpoints = this.logpoints.clearLogpoints.bind(this.logpoints);

  readonly addInitScript = this.initScripts.addInitScript.bind(this.initScripts);
  readonly tabsWithInitScripts = this.initScripts.tabsWithInitScripts.bind(this.initScripts);
  readonly clearInitScripts = this.initScripts.clearInitScripts.bind(this.initScripts);

  readonly captureScreenshot = this.screenshots.captureScreenshot.bind(this.screenshots);
  readonly captureElementScreenshot = this.screenshots.captureElementScreenshot.bind(this.screenshots);
  readonly printToPdf = this.screenshots.printToPdf.bind(this.screenshots);

  readonly startScreencast = this.screencast.startScreencast.bind(this.screencast);
  readonly stopScreencast = this.screencast.stopScreencast.bind(this.screencast);

  readonly configureWebAuthn = this.webAuthn.configureWebAuthn.bind(this.webAuthn);

  emulateEnvironment(tabId: number, args: Partial<ToolArgs<'emulate_environment'>>) {
    return emulateEnvironment(this, tabId, args, this.emulated);
  }

  syntaxError(tabId: number, code: string) {
    return syntaxError(this, tabId, code);
  }

  getCssCascadeForElement(tabId: number, mark: string) {
    return getCssCascadeForElement(this, tabId, mark);
  }

  async reloadTab(tabId: number, { ignoreCache = false } = {}) {
    await this.ensureAttached(tabId);
    await this.sendCommand(tabId, 'Page.reload', { ignoreCache: Boolean(ignoreCache) });
    return { reloaded: true, ignoreCache: Boolean(ignoreCache) };
  }

  wipeLogs(tabId: number, args: Partial<ToolArgs<'wipe_logs'>> = {}) {
    if (args.clearDialogs !== false) this.dialogs.forgetLast(tabId);
    return this.log.wipe(tabId, args);
  }

  /**
   * `ended`: nobody works in these tabs any more. In a pause the debugger stays where it holds something, and where a dialog is open:
   * after a new attach Chrome does not tell of that dialog, and only the person could answer it.
   */
  async detachMany(tabIds: number[], { ended }: { ended: boolean }) {
    for (const id of tabIds) {
      if (ended) this.screencast.forget(id);
      if (ended || (!this.held.on(id).length && !this.getOpenDialog(id))) await this.detach(id);
      await tellPage(id, { type: 'HIDE_AGENT_INDICATORS' });
    }
  }

  detachUnused(idleMs: number, busy: Set<number>) {
    return this.detachMany(this.unusedTabs(idleMs, busy), { ended: true });
  }

  detachAll() {
    return this.detachMany([...this.attachedTabs], { ended: true });
  }
}
