// Not Simple MCP v2.2 — Download Tracker, Span Waterfall Tracer (JSONL) & Human Workflow Recorder / Scheduler

import { NsmError } from '../../protocol/errors.ts';
import type { ToolArgs } from '../../protocol/tools/index.ts';
import '../shared/i18n.ts';
import { refOfSelector, startWorkflowRecorder, stopWorkflowRecorder } from '../page/workflow-recorder.ts';
import type { Lifecycle, WorkflowStep } from '../shared/messages.ts';
import { isSecretFieldName, isSecretLabel, REDACTED } from '../shared/sensitive.ts';
import { redactSecrets } from './cdp/secrets.ts';
import type { TraceSpan } from './dispatch.ts';
import { runInPage, tabWithoutSecret } from './in-page.ts';
import { KeyedLock } from './keyed-lock.ts';
import { hostOf } from './security/address.ts';
import type { TabGroupManager } from './tab-group-manager.ts';
import { RunningCall, stoppedByUser } from './running-call.ts';
import { localStore, once, sessionStore } from './storage.ts';
import { tellPage } from './to-page.ts';
import { ensureAccessibilityScript } from './tools/page-scripts.ts';

const TRACKED_DOWNLOAD_WINDOW_MS = 2 * 60 * 1000;
const MAX_TRACE_SPANS = 2000;
const WORKFLOW_ALARM_PREFIX = 'nsm-wf-sched:';
const TIME_OF_DAY_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
/** Recordings the person starts from the panel or the page menu. */
const PERSON = 'ui-workflow';

// ==================== 1. AUTOMATIC DOWNLOAD TRACKER ====================

interface TrackedDownload {
  id: number;
  tabId: number | null;
  filename: string;
  fullPath: string;
  ext: string;
  mime: string;
  url: string;
  finalUrl: string;
  referrer: string;
  state: string;
  bytesReceived: number;
  totalBytes: number;
  startedAt: number;
  updatedAt: number;
}

export class DownloadTracker {
  private readonly items = new Map<string, TrackedDownload>();
  private readonly recentActiveTabs = new Map<number, number>();

  registerListeners() {
    chrome.downloads.onCreated?.addListener((dl) => {
      const tabId = this.inferTabId();
      const rawName = dl.filename ? String(dl.filename).split(/[\\/]/).pop() || '' : '';
      const urlPath = (() => {
        try {
          return new URL(dl.finalUrl || dl.url || '').pathname.split('/').pop() || '';
        } catch {
          return '';
        }
      })();
      const displayName = rawName || urlPath || `download_${dl.id}`;
      const extMatch = displayName.match(/\.([a-z0-9]{1,10})$/i);
      this.items.set(String(dl.id), {
        id: dl.id,
        tabId,
        filename: displayName,
        fullPath: dl.filename || '',
        ext: extMatch ? extMatch[1].toLowerCase() : '',
        mime: dl.mime || '',
        url: dl.url || dl.finalUrl || '',
        finalUrl: dl.finalUrl || '',
        referrer: dl.referrer || '',
        state: dl.state || 'in_progress',
        bytesReceived: dl.bytesReceived || 0,
        totalBytes: dl.totalBytes || 0,
        startedAt: Date.now(),
        updatedAt: Date.now(),
      });
      this.prune();
    });

    chrome.downloads.onChanged?.addListener((delta) => {
      const rec = this.items.get(String(delta.id));
      if (!rec) return;
      if (delta.filename?.current) {
        rec.fullPath = delta.filename.current;
        rec.filename = String(delta.filename.current).split(/[\\/]/).pop() || rec.filename;
        const extMatch = rec.filename.match(/\.([a-z0-9]{1,10})$/i);
        if (extMatch) rec.ext = extMatch[1].toLowerCase();
      }
      if (delta.state?.current) rec.state = delta.state.current;
      if (delta.mime?.current) rec.mime = delta.mime.current;
      if (delta.totalBytes?.current !== undefined) rec.totalBytes = delta.totalBytes.current;
      rec.updatedAt = Date.now();
    });
  }

  noteTabAction(tabId: number) {
    if (typeof tabId === 'number') {
      this.recentActiveTabs.set(tabId, Date.now());
    }
  }

  /** Chrome does not say which tab started a download: take the tab an agent acted in last. */
  private inferTabId() {
    let bestTabId: number | null = null;
    let bestTs = 0;
    const now = Date.now();
    for (const [tid, ts] of this.recentActiveTabs.entries()) {
      if (now - ts < 15000 && ts > bestTs) {
        bestTs = ts;
        bestTabId = tid;
      }
    }
    return bestTabId;
  }

  prune() {
    const cutoff = Date.now() - TRACKED_DOWNLOAD_WINDOW_MS;
    for (const [k, v] of this.items.entries()) {
      if (v.updatedAt < cutoff) this.items.delete(k);
    }
  }

  getRecentForTab(
    tabId: number,
    sinceTs = 0,
    allow?: (dl: { url: string; finalUrl: string; referrer: string }) => boolean
  ) {
    this.prune();
    const minTs = sinceTs > 0 ? sinceTs - 500 : Date.now() - TRACKED_DOWNLOAD_WINDOW_MS;
    const out: object[] = [];
    for (const v of this.items.values()) {
      if (v.tabId === tabId && v.updatedAt >= minTs && (!allow || allow(v))) {
        out.push({
          id: v.id,
          filename: v.filename,
          fullPath: v.fullPath || undefined,
          ext: v.ext || undefined,
          mime: v.mime || undefined,
          state: v.state,
          bytesReceived: v.bytesReceived,
          totalBytes: v.totalBytes > 0 ? v.totalBytes : undefined,
        });
      }
    }
    return out.slice(-5);
  }
}

// ==================== 2. JSONL WATERFALL TRACE MANAGER ====================

export class SessionTraceManager {
  spans: ReturnType<SessionTraceManager['toEntry']>[] = [];
  private spanCounter = 0;
  showTracePill = false;

  private toEntry(span: TraceSpan) {
    return {
      spanId: `sp_${++this.spanCounter}_${Date.now().toString(36)}`,
      traceId: `tr_${span.sessionId || 'default'}`,
      sessionId: span.sessionId || 'default',
      agentName: span.agentName || span.sessionId || 'Agent',
      tool: span.tool || '',
      action: span.action || undefined,
      tabId: span.tabId ?? null,
      url: redactSecrets(span.url || ''),
      startTs: span.startTs,
      endTs: span.endTs,
      durationMs: Math.max(0, (span.endTs || Date.now()) - (span.startTs || Date.now())),
      status: span.status || 'ok',
      error: span.error || undefined,
    };
  }

  recordSpan(span: TraceSpan) {
    const entry = this.toEntry(span);
    this.spans.push(entry);
    if (this.spans.length > MAX_TRACE_SPANS) {
      this.spans.splice(0, this.spans.length - MAX_TRACE_SPANS);
    }
    if (this.showTracePill && typeof entry.tabId === 'number' && typeof chrome !== 'undefined') {
      tellPage(entry.tabId, {
        type: 'UPDATE_TRACE_PILL',
        visible: true,
        spanCount: this.getSpans({ sessionId: entry.sessionId }).length,
        lastTool: entry.tool,
        lastDurationMs: entry.durationMs,
      });
    }
    return entry;
  }

  getSpans({ sessionId, limit = 500 }: { sessionId?: string; limit?: number } = {}) {
    let list = this.spans;
    if (sessionId) list = list.filter((s) => s.sessionId === sessionId);
    return list.slice(-Math.min(MAX_TRACE_SPANS, Math.max(1, Number(limit || 500))));
  }

  exportJsonl({ sessionId, limit = 1000 }: { sessionId?: string; limit?: number } = {}) {
    const list = this.getSpans({ sessionId, limit });
    const jsonl = list.map((s) => JSON.stringify(s)).join('\n');
    const totalDurationMs = list.reduce((acc, s) => acc + (s.durationMs || 0), 0);
    const errorCount = list.filter((s) => s.status !== 'ok').length;
    return {
      spanCount: list.length,
      errorCount,
      totalToolTimeMs: totalDurationMs,
      jsonl,
      spans: list.slice(-50),
    };
  }

  clear(sessionId?: string) {
    if (!sessionId) {
      const removed = this.spans.length;
      this.spans = [];
      return { cleared: removed };
    }
    const before = this.spans.length;
    this.spans = this.spans.filter((s) => s.sessionId !== sessionId);
    return { cleared: before - this.spans.length };
  }
}

// ==================== 3. HUMAN WORKFLOW RECORDER & ALARM SCHEDULER ====================

export interface Workflow {
  id: string;
  name: string;
  startUrl?: string;
  createdAt?: number;
  updatedAt?: number;
  stepCount?: number;
  steps: WorkflowStep[];
  /** Recorded since the recorder itself leaves secrets out. */
  withoutSecrets?: boolean;
}

export interface Schedule {
  id: string;
  alarmName: string;
  workflowId: string;
  workflowName: string;
  intervalMinutes: number;
  dailyAt?: string;
  startUrl?: string;
  lifecycle: Lifecycle;
  createdAt: number;
  lastRunAt: number | null;
  lastStatus: string | null;
  /** Turned off by the person: it stays in the list and starts nothing. */
  paused?: boolean;
}

export interface Recording {
  id: string;
  sessionId: string;
  name: string;
  tabId: number;
  startUrl: string;
  paused: boolean;
  startedAt: number;
  steps: WorkflowStep[];
  /** Pages that did not let the recorder in, and why. */
  notRecorded?: string[];
}

/** What a replay needs from the tools. */
interface StepRunner {
  executeTool(sessionId: string, name: string, args: Record<string, unknown>, options?: { call?: RunningCall; skipLock?: boolean }): Promise<unknown>;
  waitForTabLoad?(tabId: number, timeoutMs: number): Promise<unknown>;
}

type RecorderArgs = Partial<ToolArgs<'workflow_recorder'>>;

/** What a step lacks to do anything in a replay. */
function stepProblem(s: WorkflowStep): string | null {
  switch (s?.type) {
    case 'navigate':
      return s.url ? null : 'navigate needs url';
    case 'key':
      return s.key ? null : 'key needs key';
    case 'input':
      return s.selector || s.label ? null : 'input needs selector or label';
    case 'click':
      return s.selector || s.label || Array.isArray(s.coordinate) ? null : 'click needs selector, label or coordinate';
    default:
      return 'a step is { type: "navigate" | "click" | "input" | "key", url?, selector?, label?, coordinate?, value?, key? }';
  }
}

const isFieldTag = (s: WorkflowStep) => ['input', 'textarea'].includes(s.tag || '');

/** "click" would mean the button that has the name of the field. */
const clickBy = (s: WorkflowStep) => `${isFieldTag(s) ? 'open' : 'click'} ${s.label}`;

function describeStep(s: WorkflowStep): string {
  const target = s.label || s.selector;
  if (s.type === 'click') return `Click "${target}"`;
  if (s.type === 'input') return `Fill "${target}" ${s.leftOut ? 'yourself: the value is a secret and was left out' : `with "${String(s.value).slice(0, 30)}"`}`;
  return s.type === 'key' ? `Press ${s.key}` : `Navigate to ${s.url}`;
}

/**
 * Earlier versions recorded this word in place of a secret, which a replay typed, and called a field without a label by its
 * value. Only a recorded step has a time: what an agent has saved is its own, and so is a {{variable}} it has put in.
 */
function withoutSecrets(steps: WorkflowStep[]): WorkflowStep[] {
  const redacted = new Set(steps.filter((s) => s?.value === REDACTED).map((s) => s.selector));
  return steps.map((s) => {
    const isField = s?.type === 'input' || (s?.type === 'click' && isFieldTag(s));
    const isNamed = Boolean(s?.ts) && (isSecretFieldName(String(s.selector || '').replace(/:nth-of-type\(\d+\)/g, '')) || isSecretLabel(String(s.label || '')));
    if (!isField || s.leftOut || typeof s.value === 'boolean' || !(isNamed || redacted.has(s.selector))) return s;
    const isValue = s.value === REDACTED || (isNamed && s.type === 'input' && !/^\{\{\w+\}\}$/.test(String(s.value)));
    const step = { ...s, label: undefined, ...(isValue ? { value: undefined, leftOut: true } : {}) };
    return { ...step, description: describeStep(step) };
  });
}

/** An address with a value the person typed is recorded without it, so a replay cannot open it. */
const addressStep = (verb: string, address: string, url: string): WorkflowStep => ({ type: 'navigate', url, ts: Date.now(), description: `${verb} ${url}`, ...(url === address ? {} : { leftOut: true }) });

/** What a recording does not have. */
const notRecordedNote = ({ notRecorded }: Recording): { note?: string } =>
  notRecorded ? { note: `Not in this workflow, because the page did not let the recorder in or is closed to the agent: what is done on ${notRecorded.join(', ')}` } : {};

/** What a replay cannot do, because the recording has left a secret out. */
export function leftOutNote({ steps }: Workflow): { note?: string } {
  const fields = steps.flatMap((s, i) => (s.leftOut ? [`step ${i + 1} (${s.label || s.selector || s.url})`] : []));
  if (!fields.length) return {};
  return { note: `Not in this workflow, because the value is a secret: ${fields.join(', ')}. Fill it with protected_input, or ask the person to do it.` };
}

/** The page that a run opens by itself. */
function firstPageOf(wf: Workflow, startUrl = ''): string {
  const opens = startUrl || wf.startUrl || '';
  if (opens.includes(REDACTED)) throw new NsmError('INVALID_ARGS', 'The address of the first page had a value that the person typed, so the workflow does not have it. Pass startUrl.');
  return opens;
}

const VARIABLE_RE = /\{\{(\w+)\}\}/g;

/** The names of the {{variables}} a run needs. When it opens a page itself, `opens` takes the place of the first navigate step. */
function variablesOf({ steps }: Workflow, opens = ''): string[] {
  const rest = opens && steps[0]?.type === 'navigate' ? steps.slice(1) : steps;
  const texts = [opens, ...rest.map((s) => (s.type === 'navigate' ? s.url : s.type === 'input' ? s.value : ''))];
  return [...new Set(texts.flatMap((text) => [...String(text ?? '').matchAll(VARIABLE_RE)].map(([, name]) => name)))];
}

/** What has to be put into the steps before somebody else runs them. */
export function variablesNote(wf: Workflow): string | undefined {
  const names = variablesOf(wf);
  return names.length ? `Put the real values in place of ${names.map((name) => `{{${name}}}`).join(', ')} first.` : undefined;
}

/** When the alarm of a schedule rings next: a run that is overdue starts in a minute. */
function alarmTimes(sc: Schedule): chrome.alarms.AlarmCreateInfo {
  if (!sc.dailyAt || !TIME_OF_DAY_RE.test(sc.dailyAt)) {
    const due = (sc.lastRunAt || sc.createdAt) + sc.intervalMinutes * 60_000;
    return { when: Math.max(due, Date.now() + 60_000), periodInMinutes: sc.intervalMinutes };
  }
  const [hours, minutes] = sc.dailyAt.split(':').map(Number);
  const next = new Date();
  next.setHours(hours, minutes, 0, 0);
  if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
  return { when: next.getTime(), periodInMinutes: 24 * 60 };
}

export class WorkflowManager {
  private readonly tabGroupManager: TabGroupManager | null;
  private readonly getToolExecutor: () => StepRunner | null;
  readonly activeRecordings = new Map<number, Recording>();
  workflows = new Map<string, Workflow>();
  schedules = new Map<string, Schedule>();

  constructor({
    tabGroupManager,
    getToolExecutor,
  }: { tabGroupManager?: TabGroupManager; getToolExecutor?: () => StepRunner | null } = {}) {
    this.tabGroupManager = tabGroupManager || null;
    this.getToolExecutor = getToolExecutor || (() => null);
  }

  readonly init = once(async () => {
    const { nsmRecordings = [] } = await sessionStore.get('nsmRecordings');
    const data = await localStore.get('nsmWorkflows', 'nsmWorkflowSchedules');
    for (const rec of nsmRecordings) this.activeRecordings.set(rec.tabId, rec);
    if (Array.isArray(data.nsmWorkflows)) {
      for (const wf of data.nsmWorkflows) {
        if (wf && wf.id) this.workflows.set(wf.id, { ...wf, steps: wf.withoutSecrets ? wf.steps : withoutSecrets(wf.steps || []) });
      }
    }
    if (Array.isArray(data.nsmWorkflowSchedules)) {
      for (const sc of data.nsmWorkflowSchedules) {
        if (sc && sc.id) this.schedules.set(sc.id, sc);
      }
    }
    try {
      // Chrome may drop alarms when it restarts.
      for (const sc of this.schedules.values()) {
        if (!sc.paused && !(await chrome.alarms.get(sc.alarmName))) await chrome.alarms.create(sc.alarmName, alarmTimes(sc));
      }
    } catch (err) {
      console.error(err);
    }
  });

  private readonly inOrder = new KeyedLock<string>();

  /**
   * Without room on the disk there is no change either: what the agent sees is what a restart will find. One after another,
   * so a change that fails takes back itself and no other.
   */
  private change(act: () => void) {
    return this.inOrder.run('', async () => {
      const { workflows, schedules } = this;
      this.workflows = new Map(workflows);
      this.schedules = new Map(schedules);
      act();
      await localStore
        .set({ nsmWorkflows: [...this.workflows.values()], nsmWorkflowSchedules: [...this.schedules.values()] })
        .catch((err) => {
          Object.assign(this, { workflows, schedules });
          throw err;
        });
    });
  }

  /** What goes on now, and the schedule that has started it. */
  private readonly runs = new Map<RunningCall, string>();

  private endRuns(scheduleId: string) {
    for (const [call, id] of this.runs) if (id === scheduleId) call.stop(stoppedByUser());
  }

  private async keepRecordings() {
    await sessionStore.set({ nsmRecordings: [...this.activeRecordings.values()] }).catch(console.error);
  }

  async startRecording(tabId: number, { name = '', sessionId = PERSON } = {}) {
    await this.init();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error(`Tab ${tabId} not found`);
    if (!tab.url || /^(?:chrome|chrome-extension|edge|about):/i.test(tab.url)) {
      throw new Error(`Cannot record workflow on protected page: ${tab.url || 'about:blank'}`);
    }
    const running = this.activeRecordings.get(tabId);
    if (running) {
      throw new Error(`Tab ${tabId} is already being recorded ${running.sessionId === sessionId ? `("${running.name}"): stop that recording first` : 'by somebody else: that recording goes on'}`);
    }

    const id = `wf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const { title, url } = await tabWithoutSecret(tabId, { title: tab.title || '', url: tab.url });
    const wfName = String(name || title || 'Recorded Workflow').trim().slice(0, 80);
    const rec: Recording = {
      id,
      sessionId,
      name: wfName,
      tabId,
      startUrl: url,
      paused: false,
      startedAt: Date.now(),
      steps: [addressStep('Open', tab.url, url)],
    };
    this.activeRecordings.set(tabId, rec);
    await this.keepRecordings();
    try {
      await this.injectRecorderListeners(tabId);
    } catch (err) {
      this.activeRecordings.delete(tabId);
      await this.keepRecordings();
      throw err;
    }
    return { status: 'recording', workflowId: id, name: wfName, tabId, startUrl: url };
  }

  private async injectRecorderListeners(tabId: number) {
    if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) return;
    const { t } = globalThis.NsmI18n;
    await ensureAccessibilityScript(tabId);
    await runInPage(tabId, startWorkflowRecorder, t('recording_badge'), t('recording_left_out'));
  }

  /** `closed`: why the agent that gets the workflow may not see this page. */
  async recordIncomingStep(tabId: number, step: WorkflowStep, closed: string | null = null): Promise<boolean> {
    await this.init();
    const rec = this.activeRecordings.get(tabId);
    if (closed && rec) {
      rec.notRecorded = [...new Set([...(rec.notRecorded ?? []), closed])];
      await this.keepRecordings();
    }
    if (closed) return false;
    const added = this.addStep(tabId, step);
    if (added) await this.keepRecordings();
    return added;
  }

  private addStep(tabId: number, step: WorkflowStep): boolean {
    const rec = this.activeRecordings.get(tabId);
    if (!rec || rec.paused || !step) return false;
    const prev = rec.steps[rec.steps.length - 1];
    // Several inputs into one field are one step, with what is in it at the end.
    if (prev?.type === 'input' && step.type === 'input' && prev.selector && prev.selector === step.selector) rec.steps.pop();
    rec.steps.push({ ...step, description: describeStep(step) });
    return true;
  }

  async onTabNavigated(tabId: number, url: string) {
    await this.init();
    const rec = this.activeRecordings.get(tabId);
    if (!rec || rec.paused || !url) return;
    const { url: shown } = await tabWithoutSecret(tabId, { title: '', url });
    const injected = this.injectRecorderListeners(tabId).catch(async (err: Error) => {
      // A page on the way to another one is no loss.
      if ((await chrome.tabs.get(tabId).catch(() => null))?.url !== url) return;
      rec.notRecorded = [...new Set([...(rec.notRecorded ?? []), `${shown || hostOf(url)} (${err.message})`])];
      await this.keepRecordings();
    });
    const last = rec.steps[rec.steps.length - 1];
    if (shown && last?.url !== shown) {
      rec.steps.push(addressStep('Navigate to', url, shown));
      await this.keepRecordings();
    }
    await injected;
  }

  async pauseRecording(tabId: number, paused = true) {
    await this.init();
    const rec = this.activeRecordings.get(tabId);
    if (!rec) throw new Error(`No active workflow recording on tab ${tabId}`);
    rec.paused = Boolean(paused);
    await this.keepRecordings();
    // During the pause the tab may have gone to a page without the recorder.
    if (!rec.paused) await this.onTabNavigated(tabId, (await chrome.tabs.get(tabId)).url || '');
    return { status: rec.paused ? 'paused' : 'recording', tabId, stepCount: rec.steps.length, ...notRecordedNote(rec) };
  }

  async stopRecording(tabId: number, { save = true, name }: { save?: boolean; name?: string } = {}) {
    await this.init();
    const rec = this.activeRecordings.get(tabId);
    if (!rec) throw new Error(`No active workflow recording on tab ${tabId}`);
    await runInPage(tabId, stopWorkflowRecorder).catch(() => {});

    const wf = {
      id: rec.id,
      name: String(name || rec.name).trim().slice(0, 80),
      startUrl: rec.startUrl,
      createdAt: rec.startedAt,
      updatedAt: Date.now(),
      stepCount: rec.steps.length,
      steps: rec.steps,
      withoutSecrets: true,
    };

    // Not saved: the recording stays, for another stop when there is room.
    if (save !== false) await this.change(() => this.workflows.set(wf.id, wf));
    this.activeRecordings.delete(tabId);
    await this.keepRecordings();
    return { status: 'stopped', saved: save !== false, ...notRecordedNote(rec), workflow: wf };
  }

  getActiveRecordings() {
    return Array.from(this.activeRecordings.values()).map((r) => ({
      workflowId: r.id,
      sessionId: r.sessionId,
      name: r.name,
      tabId: r.tabId,
      paused: r.paused,
      stepCount: r.steps.length,
      startedAt: r.startedAt,
    }));
  }

  findWorkflow(idOrName: string | undefined): Workflow | null {
    if (!idOrName) return null;
    const byId = this.workflows.get(idOrName);
    if (byId) return byId;
    const low = String(idOrName).toLowerCase().trim();
    for (const wf of this.workflows.values()) {
      if (String(wf.name || '').toLowerCase() === low || wf.id.toLowerCase() === low) return wf;
    }
    return null;
  }

  async saveCustomWorkflow(payload: RecorderArgs = {}) {
    await this.init();
    const id = `wf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const steps = Array.isArray(payload.steps) ? (payload.steps as unknown as WorkflowStep[]) : [];
    steps.forEach((s, i) => {
      const problem = stepProblem(s);
      if (problem) throw new NsmError('INVALID_ARGS', `Step ${i + 1} would do nothing: ${problem}`);
    });
    if (!steps.length && !payload.startUrl) throw new NsmError('INVALID_ARGS', 'save needs steps, or a startUrl to open: this workflow would do nothing');
    const wf = {
      id,
      name: String(payload.name || id).trim().slice(0, 80),
      startUrl: payload.startUrl || steps.find((s) => s.url)?.url || '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      stepCount: steps.length,
      steps,
    };
    await this.change(() => this.workflows.set(id, wf));
    return wf;
  }

  async deleteWorkflow(idOrName: string | undefined) {
    await this.init();
    const wf = this.findWorkflow(idOrName);
    if (!wf) throw new Error(`Workflow '${idOrName}' not found`);
    for (const sc of [...this.schedules.values()]) if (sc.workflowId === wf.id) await this.unscheduleWorkflow(sc.id);
    await this.change(() => this.workflows.delete(wf.id));
    return { deleted: wf.id, name: wf.name };
  }

  toPlaywrightSpec(wf: Workflow, { testName = '' } = {}) {
    const buildLocatorCode = (s: WorkflowStep) => {
      const sel = String(s.selector || '');
      const [, attr, value] = sel.match(/^[\w-]*\[(data-testid|aria-label)="([^"\\]+)"\]$/i) || [];
      if (attr?.toLowerCase() === 'data-testid') return `page.getByTestId(${JSON.stringify(value)})`;
      if (attr) {
        const role = s.tag === 'a' ? 'link' : s.tag === 'input' ? 'textbox' : 'button';
        return `page.getByRole(${JSON.stringify(role)}, { name: ${JSON.stringify(value)} })`;
      }
      // Such an attribute among others says more than a label: the whole selector is needed.
      if (/\[(data-(testid|test-id|qa|cy)|aria-label)="/i.test(sel)) return `page.locator(${JSON.stringify(sel)})`;
      if (s.type === 'click' && s.label && ['button', 'a'].includes(s.tag || '')) {
        const role = s.tag === 'a' ? 'link' : 'button';
        return `page.getByRole(${JSON.stringify(role)}, { name: ${JSON.stringify(s.label)} })`;
      }
      if (s.type === 'input' && s.label && (!sel || !sel.startsWith('#'))) {
        return `page.getByLabel(${JSON.stringify(s.label)}).or(page.getByPlaceholder(${JSON.stringify(s.label)})).first()`;
      }
      if (sel) {
        return `page.locator(${JSON.stringify(sel)})`;
      }
      if (s.label) {
        return `page.getByText(${JSON.stringify(s.label)}).first()`;
      }
      return null;
    };

    const lines = [
      `import { test, expect } from '@playwright/test';`,
      '',
      `test(${JSON.stringify(String(testName || wf.name || 'Recorded flow'))}, async ({ page }) => {`,
    ];

    const steps = wf.steps || [];
    if (wf.startUrl && (!steps[0] || steps[0].type !== 'navigate')) {
      lines.push(`  await page.goto(${JSON.stringify(wf.startUrl)});`);
    }

    for (const s of steps) {
      if (s.leftOut) {
        lines.push(`  // ${String(s.description).replace(/\s+/g, ' ')}`);
      } else if (s.type === 'navigate' && s.url) {
        lines.push(`  await page.goto(${JSON.stringify(s.url)});`);
      } else if (s.type === 'click') {
        const loc = buildLocatorCode(s);
        if (loc) {
          lines.push(`  await ${loc}.click();`);
        } else if (Array.isArray(s.coordinate)) {
          lines.push(`  await page.mouse.click(${Number(s.coordinate[0])}, ${Number(s.coordinate[1])});`);
        }
      } else if (s.type === 'input') {
        const loc = buildLocatorCode(s);
        if (loc) {
          if (typeof s.value === 'boolean') {
            lines.push(`  await ${loc}.${s.value ? 'check' : 'uncheck'}();`);
          } else {
            lines.push(`  await ${loc}.fill(${JSON.stringify(String(s.value ?? ''))});`);
          }
        }
      } else if (s.type === 'key' && s.key) {
        lines.push(`  await page.keyboard.press(${JSON.stringify(s.key)});`);
      }
    }

    const lastNav = [...(wf.steps || [])].reverse().find((s) => s.url);
    if (lastNav?.url && !lastNav.url.includes(REDACTED)) {
      try {
        const parsed = new URL(lastNav.url);
        lines.push(`  await expect(page).toHaveURL(new RegExp(${JSON.stringify(parsed.pathname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))}));`);
      } catch {}
    }

    lines.push('});', '');
    return lines.join('\n');
  }

  toBrowserBatchSteps(wf: Workflow) {
    return (wf.steps || []).flatMap<{ tool: string; arguments: object }>((s, i) => {
      if (s.leftOut) return [];
      const problem = stepProblem(s);
      if (problem) throw new Error(`Step ${i + 1} of '${wf.name}' has no batch form: ${problem}`);
      if (s.type === 'navigate') {
        return { tool: 'navigate', arguments: { url: s.url } };
      }
      if (s.type === 'input') {
        if (s.label) {
          return { tool: 'smart_act', arguments: { instruction: `fill ${s.label}`, value: s.value } };
        }
        return { tool: 'form_input', arguments: { selector: s.selector, value: s.value } };
      }
      if (s.type === 'key') {
        return { tool: 'computer', arguments: { action: 'key', text: s.key } };
      }
      if (s.label) {
        return { tool: 'smart_act', arguments: { instruction: clickBy(s) } };
      }
      if (!s.coordinate) throw new Error(`Step ${i + 1} of '${wf.name}' has only a selector: a batch can click by label or coordinate`);
      return { tool: 'computer', arguments: { action: 'left_click', coordinate: s.coordinate, cssPerPixel: 1 } };
    });
  }

  async runWorkflow(
    sessionId: string,
    idOrName: string | undefined,
    {
      tabId = null,
      startUrl = '',
      variables = {},
      call,
      skipLock,
    }: { tabId?: number | null; startUrl?: string; variables?: Record<string, unknown>; call?: RunningCall; skipLock?: boolean } = {}
  ) {
    await this.init();
    const wf = this.findWorkflow(idOrName);
    if (!wf) throw new Error(`Workflow '${idOrName}' not found`);
    const executor = this.getToolExecutor();
    if (!executor) throw new Error('Tool executor unavailable');

    let targetTabId = typeof tabId === 'number' ? tabId : 0;
    const opens = targetTabId ? '' : firstPageOf(wf, startUrl);
    const missing = variablesOf(wf, opens).filter((name) => variables[name] == null);
    if (missing.length) {
      const [name] = missing;
      throw new NsmError('INVALID_ARGS', `Nothing was started, no value for: ${missing.join(', ')}. Pass it in variables. For a text that really has {{${name}}} in it pass {"${name}": "{{${name}}}"}.`);
    }
    const applyVars = (val: unknown) => (typeof val === 'string' ? val.replace(VARIABLE_RE, (_, name) => String(variables[name])) : val);

    if (!targetTabId) {
      const created = (await executor.executeTool(sessionId, 'tabs_create_mcp', {
        url: applyVars(opens) || 'about:blank',
        displayName: `Flow: ${wf.name.slice(0, 18)}`,
      }, { call })) as { createdTabId: number };
      targetTabId = created.createdTabId;
    }

    const run = (tool: string, args: Record<string, unknown>) =>
      executor.executeTool(sessionId, tool, { tabId: targetTabId, ...args }, { call, skipLock });
    // Every step is a call of a normal tool, so the rules of that tool apply to it.
    const runStep = async (s: WorkflowStep) => {
      const problem = stepProblem(s);
      if (problem) throw new Error(problem);
      if (s.type === 'navigate') return run('navigate', { url: applyVars(s.url) });
      if (s.type === 'key') return run('computer', { action: 'key', text: s.key });
      const ref = s.selector ? await this.findRef(targetTabId, s.selector) : null;
      if (s.type === 'input') {
        const value = applyVars(s.value);
        if (ref || !s.label) return run('form_input', { selector: s.selector, value });
        return run('smart_act', { instruction: `fill ${s.label}`, value });
      }
      if (ref) return run('computer', { action: 'left_click', ref });
      if (s.label) return run('smart_act', { instruction: clickBy(s) });
      if (s.selector) throw new Error(`No element matches ${s.selector}`);
      return run('computer', { action: 'left_click', coordinate: s.coordinate, cssPerPixel: 1 });
    };

    const stepResults: { step: number; type: string; description?: string; status: 'ok' | 'error' | 'skipped'; url?: string; error?: string }[] = [];
    for (let i = 0; i < wf.steps.length; i++) {
      call?.throwIfStopped();
      const s = wf.steps[i];
      if (i === 0 && s.type === 'navigate' && opens) {
        stepResults.push({ step: 1, type: 'navigate', status: 'ok', url: String(applyVars(opens)) });
        continue;
      }
      if (s.leftOut) {
        stepResults.push({ step: i + 1, type: s.type, description: s.description, status: 'skipped' });
        continue;
      }
      try {
        await runStep(s);
        await executor.waitForTabLoad?.(targetTabId, 4000);
        stepResults.push({ step: i + 1, type: s.type, description: s.description, status: 'ok' });
        if (call?.dialog) break;
      } catch (err) {
        call?.throwIfStopped();
        stepResults.push({
          step: i + 1,
          type: s.type,
          description: s.description,
          status: 'error',
          error: (err as Error)?.message || String(err),
        });
        break;
      }
    }

    return {
      workflowId: wf.id,
      name: wf.name,
      tabId: targetTabId,
      status: call?.dialog ? 'dialog_open' : stepResults.at(-1)?.status === 'error' ? 'error' : 'ok',
      ...(call?.dialog ? { dialog: call.dialog } : {}),
      ...leftOutNote(wf),
      executedSteps: stepResults.length,
      totalSteps: wf.steps.length,
      results: stepResults,
    };
  }

  private async findRef(tabId: number, selector: string) {
    await ensureAccessibilityScript(tabId);
    return runInPage(tabId, refOfSelector, selector).catch(() => null);
  }

  /** The schedule as it will be saved. */
  planSchedule({ workflowId, name, intervalMinutes = 60, dailyAt = '', startUrl = '', lifecycle = 'ephemeral' }: RecorderArgs): Schedule {
    const wf = this.findWorkflow(workflowId || name);
    if (!wf) throw new Error(`Workflow '${workflowId || name}' not found`);
    const time = dailyAt.trim();
    if (time && !TIME_OF_DAY_RE.test(time)) {
      throw new NsmError('INVALID_ARGS', `dailyAt '${dailyAt}' is not a time of day: use HH:MM from 00:00 to 23:59`);
    }
    const opens = firstPageOf(wf, startUrl);
    const missing = variablesOf(wf, opens);
    if (missing.length) {
      throw new NsmError('INVALID_ARGS', `Not scheduled: the workflow needs ${missing.join(', ')}, and a schedule has no variables to give. Save a workflow with the real values in its steps and schedule that.`);
    }

    const scheduleId = `sched_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    return {
      id: scheduleId,
      alarmName: `${WORKFLOW_ALARM_PREFIX}${scheduleId}`,
      workflowId: wf.id,
      workflowName: wf.name,
      intervalMinutes: time ? 24 * 60 : Math.max(1, Number(intervalMinutes || 60)),
      dailyAt: time || undefined,
      startUrl: opens,
      lifecycle,
      createdAt: Date.now(),
      lastRunAt: null,
      lastStatus: null,
    };
  }

  async scheduleWorkflow(args: RecorderArgs = {}) {
    await this.init();
    const sched = this.planSchedule(args);
    await this.change(() => this.schedules.set(sched.id, sched));

    if (typeof chrome !== 'undefined' && chrome.alarms?.create) {
      await chrome.alarms.create(sched.alarmName, alarmTimes(sched));
    }
    return sched;
  }

  async unscheduleWorkflow(scheduleId: string | undefined) {
    await this.init();
    const sc = this.schedules.get(scheduleId || '');
    if (!sc) throw new Error(`Schedule '${scheduleId}' not found`);
    await this.change(() => this.schedules.delete(sc.id));
    this.endRuns(sc.id);
    if (typeof chrome !== 'undefined' && chrome.alarms?.clear) {
      await chrome.alarms.clear(sc.alarmName);
    }
    return { unscheduled: scheduleId };
  }

  /** Several are saved at once, so without room on the disk every one of them stays as it was. */
  async setSchedulePaused(scheduleId: string | string[], paused: boolean) {
    await this.init();
    const ids = [scheduleId].flat();
    for (const id of ids) if (!this.schedules.has(id)) throw new Error(`Schedule '${id}' not found`);
    const changed: Schedule[] = [];
    await this.change(() => {
      // One may have been deleted while this change waited for its turn.
      for (const sc of ids.flatMap((id) => this.schedules.get(id) ?? [])) changed.push({ ...sc, paused });
      for (const sc of changed) this.schedules.set(sc.id, sc);
    });
    for (const sc of changed) {
      if (paused) {
        this.endRuns(sc.id);
        await chrome.alarms.clear(sc.alarmName);
      } else await chrome.alarms.create(sc.alarmName, alarmTimes(sc));
    }
  }

  /** Pauses every schedule that is on and says how many there were. */
  async pauseAllSchedules() {
    await this.init();
    const on = [...this.schedules.values()].filter((sc) => !sc.paused).map((sc) => sc.id);
    if (on.length) await this.setSchedulePaused(on, true);
    return on.length;
  }

  async handleAlarm(alarm: chrome.alarms.Alarm) {
    if (!alarm?.name?.startsWith(WORKFLOW_ALARM_PREFIX)) return false;
    await this.init();
    const scheduleId = alarm.name.slice(WORKFLOW_ALARM_PREFIX.length);
    const sc = this.schedules.get(scheduleId);
    if (!sc || sc.paused) return false;
    let lastStatus = 'ok';
    const sessionId = `sched_${scheduleId}_${Date.now().toString(36)}`;
    // One call for the whole run: a stop between two steps ends it too.
    const call = new RunningCall(sessionId);
    this.runs.set(call, scheduleId);
    try {
      const executor = this.getToolExecutor();
      if (executor && sc.lifecycle === 'ephemeral') {
        await executor.executeTool(sessionId, 'tabs_context_mcp', {
          displayName: `⏰ ${sc.workflowName.slice(0, 16)}`,
          lifecycle: 'ephemeral',
        }, { call });
      }
      // Everything may have been stopped while the group was made.
      const now = this.schedules.get(scheduleId);
      if (!now || now.paused) throw stoppedByUser();
      const { status, executedSteps, results, note } = await this.runWorkflow(sessionId, sc.workflowId, { startUrl: sc.startUrl, call });
      lastStatus = status === 'ok' ? ['ok', note].filter(Boolean).join('. ') : `error: step ${executedSteps}: ${results.at(-1)?.error || status}`;
    } catch (err) {
      lastStatus = `error: ${(err as Error)?.message || String(err)}`;
    } finally {
      call.finish();
      this.runs.delete(call);
      if (sc.lifecycle === 'ephemeral' && this.tabGroupManager) {
        await this.tabGroupManager.closeSessionGroup(sessionId).catch(() => {});
      }
    }
    await this.change(() => {
      // Paused or deleted during the run, it stays so.
      const now = this.schedules.get(scheduleId);
      if (now) this.schedules.set(scheduleId, { ...now, lastRunAt: Date.now(), lastStatus });
    });
    return true;
  }
}
