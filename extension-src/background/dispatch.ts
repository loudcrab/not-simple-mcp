import { type ErrorCode, NsmError } from '../../protocol/errors.ts';
import { TOOLS, isToolName, type ToolArgs, type ToolName, type ToolsInScope } from '../../protocol/tools/index.ts';
import { converted, findArgProblems } from '../../protocol/validate.ts';
import type { HeldState } from './cdp/held-state.ts';
import { KeyedLock } from './keyed-lock.ts';
import { QUICK_CHECK_MS, recentlyUnresponsive, withoutResponsiveSecrets, withoutSecret } from './in-page.ts';
import { addressForLog, heldDocument, loadPageMarks, tabsWithSecret } from './page-marks.ts';
import { dialogError, holdTab, type PageDialog, RunningCall } from './running-call.ts';
import { fullAddress, hostOf, isHistoryStep, navigationTarget, siteOf } from './security/address.ts';
import { withoutBadgeCount } from './security/risky-words.ts';
import { tabsOfBatch } from './tools/batch.ts';
import type { Aim } from './tools/input.ts';
import type { Userscript } from './userscript-manager.ts';

interface Refusal {
  code: ErrorCode;
  error: string;
}

export type PermissionResult =
  | { allowed: true; tier?: string; decision?: string }
  | ({ allowed: false; tier?: string } & Refusal);

export type TransitionResult = { ok: true; fromDomain?: string; toDomain?: string } | ({ ok: false } & Refusal);

export function assertAllowed(perm: PermissionResult): asserts perm is Extract<PermissionResult, { allowed: true }> {
  if (!perm.allowed) throw new NsmError(perm.code, perm.error);
}

export interface AuditEntry {
  sessionId: string;
  agentName?: string;
  tabId?: number | null;
  tool: string;
  domain?: string;
  riskTier: string;
  decision: string;
  status: string;
  durationMs?: number;
  summary: string;
}

export interface TraceSpan {
  sessionId: string;
  agentName?: string;
  tool: string;
  action?: string;
  tabId?: number;
  url?: string;
  startTs: number;
  endTs: number;
  status: string;
  error?: string;
}

export interface SessionInfo {
  sessionId: string;
  agentName?: string;
  baseTitle?: string;
  accentColor?: string;
  heldState?: Record<number, string[]>;
}

/** What the history says about a call besides its end. Whoever learns it writes it here. */
export interface CallNote {
  tool: ToolName;
  agentName?: string;
  tabId?: number;
  url?: string;
  /** What is pressed, opened or searched for. */
  about?: string;
  riskTier?: string;
  decision?: string;
  /** The answer to the question has its own line already. */
  refused?: boolean;
}

export interface SessionCall {
  sessionId: string;
  call: RunningCall;
  note: CallNote;
  startTs: number;
  /** The call already holds the locks of its tabs. */
  skipLock?: boolean;
}

export interface TabCall extends SessionCall {
  tabId: number;
  /** The elements the permission check has seen. */
  aim: Aim;
  tab: chrome.tabs.Tab;
  session: SessionInfo;
}

type SessionToolName = ToolsInScope<'session'>;
type TabToolName = ToolsInScope<'tab'>;

export type SessionHandlers = {
  [N in SessionToolName]: (args: ToolArgs<N>, call: SessionCall) => unknown;
};
export type TabHandlers = {
  [N in TabToolName]: (args: ToolArgs<N>, call: TabCall) => unknown;
};
/** Two tab tools have a part without a tab, and a userscript runs in one, see `needsNoTab`. */
export type ToolHandlers = {
  session: SessionHandlers & {
    wipe_logs: (args: ToolArgs<'wipe_logs'>, call: SessionCall) => unknown;
    pick_from_page: (args: ToolArgs<'pick_from_page'>, call: SessionCall) => unknown;
  };
  tab: TabHandlers & {
    userscript_manager: (args: ToolArgs<'userscript_manager'>, call: TabCall) => unknown;
  };
};

type RawArgs = Record<string, unknown>;
type SessionHandler = (args: RawArgs, call: SessionCall) => unknown;
type TabHandler = (args: RawArgs, call: TabCall) => unknown;

export interface PermissionContext {
  agentName?: string;
  targetLabel?: string;
  isSensitiveField?: boolean;
  pressed?: Aim['pressed'];
  fields?: Aim['fields'];
  unseenIn?: string;
  script?: Userscript;
  /** The person has just answered for this site, for this one call. */
  answeredSite?: string;
  /** A question to the user ends with the call that asked it. */
  call?: RunningCall;
  note?: CallNote;
}

export interface DispatcherDeps {
  tabGroupManager: {
    init?(): Promise<unknown>;
    assertTabConfinement(sessionId: string, tabId: number): Promise<{ tab: chrome.tabs.Tab; session: SessionInfo }>;
    ownTabId(sessionId: string): Promise<number>;
    onlyTabId(sessionId: string): Promise<number>;
    markRunning(sessionId: string): Promise<unknown>;
    scheduleIdle(sessionId: string): void;
  };
  permissions: {
    loadSettings(): Promise<void>;
    checkToolPermission(
      sessionId: string,
      tabId: number | null,
      toolName: string,
      target: string | null,
      args: RawArgs,
      context?: PermissionContext
    ): Promise<PermissionResult>;
    checkSiteInTab(sessionId: string, tabId: number, url: string, context?: { agentName?: string; call?: RunningCall; cameFrom?: string }): Promise<TransitionResult>;
    settleSite(sessionId: string, tabId: number, url: string, options?: { leaving?: boolean }): void;
    closedFor(toolName: string, url: string): string | null;
    closedInTab(tab: chrome.tabs.Tab): string | null;
    closedInTabUrl?(tabId: number, url: string, sessionId?: string): string | null;
    canSeeDownload?(sessionId: string, tabId: number, tabUrl: string, dl: { url: string; finalUrl?: string; referrer?: string }): boolean;
    extractDomain(url?: string): string;
    recordAudit(entry: AuditEntry): void;
  };
  traceManager: { recordSpan(span: TraceSpan): unknown };
  downloadTracker: {
    noteTabAction(tabId: number): void;
    getRecentForTab(tabId: number, sinceTs: number, allow?: (dl: { url: string; finalUrl: string; referrer: string }) => boolean): object[];
  };
  aim(name: string, tabId: number, args: RawArgs): Promise<Aim>;
  openDialog(tabId: number): PageDialog | null;
  dialogUrl?(tabId: number): string;
  cancelDialog(tabId: number): Promise<unknown>;
  attachDebugger(tabId: number): Promise<unknown>;
  guardForms(tabId: number): Promise<unknown>;
  held(): HeldState;
  handlers: ToolHandlers;
}

const MAY_START_DOWNLOAD = new Set<ToolName>([
  'navigate',
  'computer',
  'form_input',
  'smart_act',
  'javascript_tool',
  'userscript_manager',
  'browser_batch',
]);
/** Runs code of the page: it may open a dialog, which only the debugger sees, or lead to another site. */
const actsOnPage = (name: ToolName, args: RawArgs) =>
  TOOLS[name].risk === 'acts_on_page' || TOOLS[name].risk === 'runs_code' || runsUserscript(name, args);

/** Code of the agent in the page, as that of `javascript_tool` is. */
const runsUserscript = (name: string, args: RawArgs) =>
  name === 'userscript_manager' && args.action === 'run_now' && typeof args.tabId === 'number';

/** What the person was asked about, whichever way the page draws it. */
const askedAbout = ({ targetLabel, pressed, fields }: Aim) =>
  pressed || fields ? JSON.stringify([pressed?.map(({ name, at }) => [withoutBadgeCount(name), at]), fields]) : targetLabel;
const shownAs = ({ targetLabel, fields }: Aim) => targetLabel ?? fields?.map((field) => field?.name ?? '').join(', ') ?? '';

/** Works while the page is stuck behind a dialog. */
const WORKS_BEHIND_DIALOG = new Set<ToolName>(['handle_dialog', 'read_console_messages', 'read_network_requests']);

/** Leaves the page, or has a check of its own for every step. */
const ASKS_ELSEWHERE = new Set<ToolName>(['navigate', 'browser_batch']);

const isObject = (value: unknown): value is RawArgs => Boolean(value) && typeof value === 'object';
const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : String(err));

/** Ends what a call in the queue waits for, so it cannot wait behind it. */
const skipsQueue = (name: string, args: RawArgs) =>
  name === 'handle_dialog' || (name === 'tab_ui_overlay' && (args.action === 'dismiss' || args.action === 'get_state'));

/** Besides the tools of the session: its traces, and what the person has picked. */
const needsNoTab = (name: ToolName, args: RawArgs) =>
  (TOOLS[name].scope === 'session' && !runsUserscript(name, args)) ||
  (name === 'wipe_logs' && args.tabId === undefined) ||
  (name === 'pick_from_page' && args.mode === 'get_last');

/** The two ways to ask the person for a tab. Every other call may only name a tab the session already has. */
const asksForTab = (name: string, args: RawArgs) =>
  name === 'request_user_tab' || (name === 'tabs_manage_mcp' && args.action === 'adopt_tab');

/** The permission check and the tool see the same, full address. */
function withFullAddress(name: ToolName, args: RawArgs): RawArgs {
  if (name === 'navigate') return { ...args, url: navigationTarget(args) };
  if (name === 'storage_manager' && args.url) return { ...args, url: fullAddress(String(args.url)) };
  return args;
}

const addressIn = async (tabId: number) => (typeof chrome === 'undefined' ? null : await chrome.tabs?.get?.(tabId).catch(() => null))?.url;

interface ExecuteOptions {
  skipLock?: boolean;
  /** Set when the call is already running: a batch step, a workflow step, a call from the hub. */
  call?: RunningCall;
}

const shownDialog = ({ type, message, defaultPrompt }: PageDialog) => ({
  type,
  message,
  ...(defaultPrompt ? { defaultPrompt } : {}),
  next: 'Answer it with handle_dialog, action "respond". Nothing else runs on this tab until then.',
});

/** validate → per-tab lock → confine to the session's tab → permission → handler → history and trace. */
export class ToolDispatcher {
  private readonly deps: DispatcherDeps;
  private readonly tabLock = new KeyedLock();
  /** What the agent has to know about a tab and no call has told yet. */
  private readonly notices = new Map<number, Set<string>>();

  constructor(deps: DispatcherDeps) {
    this.deps = deps;
  }

  /** The next result of a call on this tab says it. */
  notify(tabId: number, notice: string) {
    this.notices.set(tabId, (this.notices.get(tabId) ?? new Set()).add(notice));
  }

  forgetTab(tabId: number) {
    this.notices.delete(tabId);
  }

  async execute(
    sessionId: string,
    name: string,
    args: RawArgs,
    { skipLock = false, call }: ExecuteOptions = {}
  ): Promise<unknown> {
    if (call) return this.dispatch(call, name, args, skipLock);
    const own = new RunningCall(sessionId);
    try {
      return await this.dispatch(own, name, args, skipLock);
    } finally {
      own.finish();
    }
  }

  private async dispatch(call: RunningCall, name: string, rawArgs: RawArgs, skipLock: boolean): Promise<unknown> {
    const { sessionId } = call;
    call.throwIfStopped();
    const startTs = Date.now();
    if (!isToolName(name) || TOOLS[name].scope === 'hub') throw new NsmError('UNKNOWN_TOOL', `Unknown tool: ${name}`);

    const args: RawArgs = converted(TOOLS[name], rawArgs);
    const problems = findArgProblems(TOOLS[name], args);
    if (problems.length > 0) throw new NsmError('INVALID_ARGS', `InvalidArgsError: ${name}: ${problems.join('; ')}`);

    const info: SessionCall = { sessionId, startTs, call, skipLock, note: { tool: name, tabId: args.tabId as number | undefined } };
    try {
      // Without them nobody knows which sessions own which tabs, which sites are closed, or which page holds a secret.
      await Promise.all([this.deps.tabGroupManager.init?.(), this.deps.permissions.loadSettings(), loadPageMarks()]);
      const out = await this.route(name, args, info);
      this.record(info, args.action);
      return out;
    } catch (err) {
      if (!info.note.refused) this.record(info, args.action, messageOf(err));
      throw err;
    }
  }

  /** The one place that writes the history: a call that has begun leaves a line, however it ends. */
  private record({ sessionId, startTs, note }: SessionCall, action: unknown, error?: string) {
    const { permissions, traceManager } = this.deps;
    const { tool, agentName, tabId, url, about, riskTier = 'safe_read', decision = 'auto' } = note;
    const endTs = Date.now();
    const status = error === undefined ? 'ok' : 'error';
    const what = `${tool}${action ? `.${action}` : ''}${about ? ` ${about}` : ''}`;
    permissions.recordAudit({
      sessionId,
      agentName,
      tabId,
      tool,
      domain: permissions.extractDomain(url),
      riskTier,
      decision,
      status,
      durationMs: endTs - startTs,
      summary: error === undefined ? what : `${what}: ${error}`,
    });
    if (TOOLS[tool].scope !== 'tab') return;
    traceManager.recordSpan({
      sessionId,
      agentName,
      tool,
      action: action as string | undefined,
      tabId,
      url,
      startTs,
      endTs,
      status,
      ...(error === undefined ? {} : { error }),
    });
  }

  private async route(name: ToolName, args: RawArgs, info: SessionCall): Promise<unknown> {
    const { sessionId, call, skipLock } = info;
    const { session, tab } = this.deps.handlers;
    if (needsNoTab(name, args)) {
      const run = async () => {
        if (typeof args.tabId === 'number' && !asksForTab(name, args)) await this.deps.tabGroupManager.assertTabConfinement(sessionId, args.tabId);
        const out = await (session as unknown as Record<string, SessionHandler>)[name](args, info);
        return tabsWithSecret().length > 0 ? withoutResponsiveSecrets(out) : out;
      };
      // The one tool of the session that opens a page in the tab it is given.
      if (name !== 'web_search' || typeof args.tabId !== 'number' || skipLock) return run();
      return this.tabLock.run(args.tabId, run, (turn) => call.race(turn));
    }

    const { tabGroupManager } = this.deps;
    // `navigate` and `pick_from_page` may come without tabId, the others require it.
    const tabId = typeof args.tabId === 'number' ? args.tabId : await (name === 'navigate' ? tabGroupManager.ownTabId(sessionId) : tabGroupManager.onlyTabId(sessionId));
    info.note.tabId = tabId;
    const handler = (tab as unknown as Record<string, TabHandler>)[name];
    const run = () => {
      call.throwIfStopped();
      return this.runInTab(name, handler, args, { ...info, tabId });
    };
    if (skipsQueue(name, args)) return run();
    const hold = () => holdTab(tabId, call, run);
    if (skipLock) return hold();
    // In ascending order, so two batches over the same tabs cannot wait for each other.
    const tabIds = name === 'browser_batch' ? tabsOfBatch(args, tabId) : [tabId];
    return tabIds.reduceRight<() => Promise<unknown>>((next, id) => () => this.tabLock.run(id, next, (turn) => call.race(turn)), hold)();
  }

  private async runInTab(
    name: ToolName,
    handler: TabHandler,
    rawArgs: RawArgs,
    info: SessionCall & { tabId: number }
  ): Promise<unknown> {
    const { sessionId, startTs, tabId, call, note } = info;
    const { tabGroupManager, permissions, downloadTracker } = this.deps;
    const held = this.deps.held();
    let { tab, session } = await tabGroupManager.assertTabConfinement(sessionId, tabId);
    const agentName = session.agentName || session.baseTitle;
    Object.assign(note, { agentName, url: addressForLog(tabId, tab.url) });
    const wanted = withFullAddress(name, rawArgs);
    const openDialog = this.deps.openDialog(tabId);
    // handle_dialog is closed on an unapproved or blocked site, so leaving it with navigate cancels its dialog.
    const leavingClosedDialog = Boolean(openDialog && name === 'navigate' && wanted.url !== 'reload' && permissions.closedInTab(tab));
    if (openDialog && !WORKS_BEHIND_DIALOG.has(name) && !leavingClosedDialog) {
      const openUrl = this.deps.dialogUrl ? this.deps.dialogUrl(tabId) : (openDialog.url ?? (tab.url || ''));
      const hideText = Boolean(!openUrl || permissions.closedInTabUrl?.(tabId, openUrl, sessionId));
      throw dialogError(openDialog, hideText);
    }

    const goesTo = name === 'navigate' && !isHistoryStep(String(wanted.url)) ? String(wanted.url) : undefined;
    const staysHere = !ASKS_ELSEWHERE.has(name) || wanted.url === 'reload';
    const led = staysHere && (await this.assertSite(call, tabId, tab.url || '', agentName));

    const target = goesTo ?? (tab.url || '');
    // A closed page that the permission check lets the tool stand on: the call is about another address.
    const isElsewhere = permissions.closedFor(name, target) !== null;
    const assertOpen = (url: string) => {
      const reason = isElsewhere ? null : permissions.closedFor(name, url);
      if (reason) throw new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: ${reason}`);
    };

    let aim = await this.deps.aim(name, tabId, wanted);
    const { args } = aim;
    Object.assign(note, { url: goesTo ?? note.url, about: aim.targetLabel && `"${aim.targetLabel.slice(0, 60)}"` });
    const perm = await permissions.checkToolPermission(
      sessionId,
      tabId,
      name,
      target,
      args,
      {
        agentName,
        call,
        note,
        targetLabel: aim.targetLabel,
        isSensitiveField: aim.isSensitiveField,
        pressed: aim.pressed,
        fields: aim.fields,
        unseenIn: aim.unseenIn,
        script: aim.script,
        answeredSite: led ? siteOf(tab.url) : undefined,
      }
    );
    assertAllowed(perm);
    if (goesTo) permissions.settleSite(sessionId, tabId, goesTo, { leaving: true });
    if (perm.decision && perm.decision !== 'auto') {
      // The person took their time: they may have taken the tab back, and the page may show something else by now.
      ({ tab, session } = await tabGroupManager.assertTabConfinement(sessionId, tabId));
      const asked = aim;
      aim = { ...(await this.deps.aim(name, tabId, wanted)), script: asked.script };
      if (!aim.error && askedAbout(aim) !== askedAbout(asked)) {
        throw new NsmError('PERMISSION_DENIED', `PermissionDeniedError: The user was asked about "${shownAs(asked)}", and the page shows "${shownAs(aim)}" there now. Nothing was done. Look at the page and repeat the call.`);
      }
    }
    call.throwIfStopped();
    const openNow = this.deps.openDialog(tabId);
    if (leavingClosedDialog && openNow) {
      const dUrl = this.deps.dialogUrl ? this.deps.dialogUrl(tabId) : openNow.url || '';
      const stillClosed = permissions.closedInTab(tab) || (dUrl ? permissions.closedInTabUrl?.(tabId, dUrl, sessionId) : null);
      if (!stillClosed) throw dialogError(openNow);
      await this.deps.cancelDialog(tabId).catch((err: unknown) => {
        if (!/no dialog/i.test(messageOf(err))) throw err;
      });
    }

    await tabGroupManager.markRunning(sessionId);
    downloadTracker.noteTabAction(tabId);
    held.recall(tabId, session.heldState?.[tabId]);
    const { onlyLooks, assertPage } = call;
    const acts = actsOnPage(name, args);
    call.onlyLooks = staysHere && !acts;
    call.assertPage = async () => {
      const url = goesTo ?? (await addressIn(tabId)) ?? target;
      assertOpen(url);
      const wasAsked = perm.decision !== undefined && perm.decision !== 'auto';
      if ((!acts && !wasAsked) || siteOf(url) === siteOf(target)) return;
      throw new NsmError('PERMISSION_DENIED', `PermissionDeniedError: The tab went from '${hostOf(target) || 'a blank page'}' to '${hostOf(url) || 'a blank page'}' during the call, and nothing was done there. Look at the page before you go on.`);
    };

    const heldBefore = heldDocument(tabId);
    try {
      // Refused where Chrome allows no debugger; the tool then says what it cannot do.
      if (acts && !aim.error) await call.race(Promise.allSettled([this.deps.attachDebugger(tabId), this.deps.guardForms(tabId)]));
      await call.assertPage();
      if (aim.error) throw aim.error;
      let out = await handler(aim.args, { ...info, tab, session, aim });
      if (MAY_START_DOWNLOAD.has(name) && isObject(out)) {
        const currentTabUrl = (await addressIn(tabId)) ?? target;
        const allow = permissions.canSeeDownload
          ? (dl: { url: string; finalUrl: string; referrer: string }) => permissions.canSeeDownload!(sessionId, tabId, currentTabUrl, dl)
          : undefined;
        const downloads = downloadTracker.getRecentForTab(tabId, startTs, allow);
        if (downloads.length > 0) out.downloads = downloads;
      }
      if (name !== 'browser_batch') {
        await this.checkDomainTransition(call, tabId, target, agentName, out);
        assertOpen((await addressIn(tabId)) ?? target);
      }
      if (call.dialog && isObject(out)) {
        const dTab = call.dialog.tabId ?? tabId;
        const dUrl = this.deps.dialogUrl ? this.deps.dialogUrl(dTab) : (call.dialog.url ?? target);
        if (dUrl && !permissions.closedInTabUrl?.(dTab, dUrl, sessionId)) out.dialog = shownDialog(call.dialog);
      }
      if (isObject(out)) {
        const lost = held.takeLost(tabId);
        const notices = [...(this.notices.get(tabId) ?? [])];
        this.notices.delete(tabId);
        if (lost.length) notices.push(`No longer set on this tab, because the debugger has left it since: ${lost.join(', ')}. Set again what you still need.`);
        if (notices.length) out.notice = notices.join(' ');
      }
      // Every answer from a tab that holds a typed value is checked once more before leaving the extension.
      if (!call.dialog && !this.deps.openDialog(tabId)) {
        const doc = heldDocument(tabId) ?? (!acts && name !== 'navigate' ? heldBefore : undefined);
        if (doc) out = await withoutSecret(tabId, out, doc);
      }
      return out;
    } catch (err) {
      if (!call.dialog) {
        if (heldDocument(tabId) && !this.deps.openDialog(tabId) && !recentlyUnresponsive(tabId)) {
          const msg = messageOf(err);
          const clean = await withoutSecret(tabId, msg, undefined, QUICK_CHECK_MS).catch(() => null);
          if (clean !== null && clean !== msg) {
            throw err instanceof NsmError ? new NsmError(err.code, clean) : new Error(clean);
          }
        }
        throw err;
      }
      const dTab = call.dialog.tabId ?? tabId;
      const dUrl = this.deps.dialogUrl ? this.deps.dialogUrl(dTab) : (call.dialog.url ?? target);
      if (!dUrl) throw dialogError(call.dialog, true);
      assertOpen(dUrl);
      if (permissions.closedInTabUrl?.(dTab, dUrl, sessionId)) {
        const led = await permissions.checkSiteInTab(sessionId, dTab, dUrl, { agentName, cameFrom: target });
        if (!led.ok) throw new NsmError(led.code, led.error);
      }
      note.about = [note.about, '(a dialog opened)'].filter(Boolean).join(' ');
      return { status: 'dialog_open', dialog: shownDialog(call.dialog) };
    } finally {
      Object.assign(call, { onlyLooks, assertPage });
      const kept = held.record(tabId);
      if (kept.length || session.heldState?.[tabId]) session.heldState = { ...session.heldState, [tabId]: kept };
      if (!info.skipLock) tabGroupManager.scheduleIdle(sessionId);
    }
  }

  /** True when the person was asked about the site and allowed it. */
  private async assertSite(call: RunningCall, tabId: number, url: string, agentName?: string, cameFrom?: string): Promise<boolean> {
    const led = await this.deps.permissions.checkSiteInTab(call.sessionId, tabId, url, { agentName, call, cameFrom });
    if (!led.ok) throw new NsmError(led.code, led.error);
    return Boolean(led.toDomain);
  }

  /** Where the page has gone meanwhile may be another site, and what was read may be from it. */
  private async checkDomainTransition(call: RunningCall, tabId: number, urlBefore: string, agentName: string | undefined, out: unknown): Promise<void> {
    const after = await addressIn(tabId);
    if (!after) return;
    await this.assertSite(call, tabId, after, agentName, urlBefore);
    if (hostOf(after) && siteOf(after) !== siteOf(urlBefore) && isObject(out)) out.domainTransition = { from: hostOf(urlBefore), to: hostOf(after) };
  }
}
