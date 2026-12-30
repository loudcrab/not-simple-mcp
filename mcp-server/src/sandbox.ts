// Main-thread coordinator for sandboxed run_script execution.
// Launches an isolated worker_threads Worker running QuickJS WASM (with capped WebAssembly.Memory)
// so guest scripts never block the hub event loop, never leak WASM memory across runs, and are
// hard-terminated on active-JS timeout, non-browser wall timeout, user denial, or cancellation.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { isSecretMember, isSecretName, REDACTED } from '../../protocol/sensitive.ts';
import { isToolName, TOOLS } from '../../protocol/tools/index.ts';
import { isObject, resultError, type Args } from './files.ts';

export type ScriptCallTool = (
  sessionId: string,
  tool: string,
  args: Args,
  options: { signal: AbortSignal }
) => Promise<unknown>;

export interface ScriptLimits {
  /** Active JS execution time budget (ms). Waiting for browser tools / human approvals does not count. */
  jsTimeoutMs: number;
  /** Upper bound for caller-supplied timeoutMs. */
  maxJsTimeoutMs: number;
  /** QuickJS WASM linear memory & runtime heap cap in bytes (min 16 MiB WASM linear ceiling). */
  memoryLimitBytes: number;
  /** QuickJS C/JS call stack cap in bytes. */
  maxStackBytes: number;
  /** Maximum UTF-8 size of script source. */
  maxCodeBytes: number;
  /** Default max nsm.<tool>() calls per script. */
  maxCalls: number;
  /** Upper bound for caller-supplied maxCalls. */
  maxCallsHardCap: number;
  /** Maximum concurrent in-flight tool calls. */
  maxConcurrentCalls: number;
  /** Maximum UTF-8 bytes of serialized JSON return value. */
  maxResultBytes: number;
  /** Console log line cap. */
  maxLogLines: number;
  /** Console log total UTF-8 byte cap. */
  maxLogBytes: number;
  /** Max ms per sleep() call. */
  maxSleepMs: number;
  /** Max cumulative ms across all sleep() calls (also bounds non-tool wall time). */
  maxTotalSleepMs: number;
  /** Max number of sleep() calls in one script. */
  maxSleepCalls: number;
  /** Max concurrent active (non-waiting) run_script executions across the hub. */
  maxConcurrentScripts: number;
  /** Max concurrent run_script executions per session (active + waiting), so one agent cannot monopolize hub slots. */
  maxConcurrentScriptsPerSession: number;
  /** Hard ceiling on total live script workers across the hub (active + waiting on browser/human). */
  maxTotalWorkers: number;
}

export const DEFAULT_SCRIPT_LIMITS: ScriptLimits = {
  jsTimeoutMs: 10_000,
  maxJsTimeoutMs: 30_000,
  memoryLimitBytes: 32 * 1024 * 1024,
  maxStackBytes: 256 * 1024,
  maxCodeBytes: 64 * 1024,
  maxCalls: 40,
  maxCallsHardCap: 100,
  maxConcurrentCalls: 6,
  maxResultBytes: 128 * 1024,
  maxLogLines: 50,
  maxLogBytes: 8 * 1024,
  maxSleepMs: 10_000,
  maxTotalSleepMs: 30_000,
  maxSleepCalls: 200,
  maxConcurrentScripts: 6,
  maxConcurrentScriptsPerSession: 2,
  maxTotalWorkers: 12,
};

export interface ScriptStepLog {
  step: number;
  tool: string;
  args: string;
  status: 'ok' | 'error' | 'cancelled';
  durationMs: number;
  error?: string;
  errorName?: string;
}

export interface FailedStep {
  step: number;
  tool: string;
  args: string;
  error: string;
  errorName: string;
}

export interface InFlightStep {
  step: number;
  tool: string;
  args: string;
  note: string;
}

export interface ScriptSuccess {
  ok: true;
  result: unknown;
  calls: number;
  jsMs: number;
  wallMs: number;
  logs?: string[];
}

export interface LastResponseSummary {
  step: number;
  tool: string;
  shape: string;
  preview: string;
}

export interface ScriptFailure {
  ok: false;
  error: string;
  errorName: string;
  failedStep?: FailedStep;
  completedSteps: ScriptStepLog[];
  inFlightSteps?: InFlightStep[];
  lastResponse?: LastResponseSummary;
  calls: number;
  jsMs: number;
  wallMs: number;
  logs?: string[];
}

export type ScriptOutcome = ScriptSuccess | ScriptFailure;

export interface RunScriptOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxCalls?: number;
  limits?: Partial<ScriptLimits>;
}

const CTRL_RUNNING = 0;
const CTRL_CANCELLED = 1;
const CTRL_TIMEOUT = 2;
const CTRL_HARD_STOP = 3;

const WORKER_STARTUP_TIMEOUT_MS = 15_000;
const IMAGE_BASE64_OMIT_THRESHOLD = 32_768;
const TOOL_NAMES = Object.keys(TOOLS);
const HERE_DIR = path.dirname(fileURLToPath(import.meta.url));

function resolveWorkerPath(): string {
  const sibling = path.join(HERE_DIR, 'sandbox-worker.js');
  if (fs.existsSync(sibling)) return sibling;
  const built = path.resolve(HERE_DIR, '../dist/sandbox-worker.js');
  if (fs.existsSync(built)) return built;
  throw new Error(`Missing built sandbox worker at ${built}. Run "npm run build" first.`);
}

interface ScriptSlot {
  setWaiting(waiting: boolean): void;
  release(): void;
}

/**
 * Enforces hub-wide active script concurrency, per-session fairness, and a hard worker cap.
 * Scripts waiting on browser/human prompts yield their active hub slot (so other agents are not
 * blocked) while keeping their per-session slot and staying bounded by maxTotalWorkers.
 */
class ScriptConcurrencyLimiter {
  private activeCount = 0;
  private totalCount = 0;
  private readonly bySession = new Map<string, number>();

  tryAcquire(
    sessionId: string,
    caps: { maxActive: number; maxPerSession: number; maxTotal: number }
  ): { ok: true; slot: ScriptSlot } | { ok: false; error: string } {
    const sessCount = this.bySession.get(sessionId) ?? 0;
    if (sessCount >= caps.maxPerSession) {
      return {
        ok: false,
        error: `LimitError: Session already has ${sessCount} concurrent script(s) running (limit ${caps.maxPerSession} per session). Wait for an active script to finish before starting another.`,
      };
    }
    if (this.activeCount >= caps.maxActive) {
      return {
        ok: false,
        error: `LimitError: Hub is at capacity with ${this.activeCount} active scripts running (limit ${caps.maxActive} across all sessions). Retry shortly.`,
      };
    }
    if (this.totalCount >= caps.maxTotal) {
      return {
        ok: false,
        error: `LimitError: Hub reached its maximum of ${caps.maxTotal} concurrent script workers (including scripts waiting on browser/human prompts). Retry shortly.`,
      };
    }

    this.activeCount++;
    this.totalCount++;
    this.bySession.set(sessionId, sessCount + 1);
    let waiting = false;
    let released = false;

    const slot: ScriptSlot = {
      setWaiting: (nextWaiting: boolean) => {
        if (released || waiting === nextWaiting) return;
        waiting = nextWaiting;
        if (waiting) this.activeCount = Math.max(0, this.activeCount - 1);
        else this.activeCount++;
      },
      release: () => {
        if (released) return;
        released = true;
        if (!waiting) this.activeCount = Math.max(0, this.activeCount - 1);
        this.totalCount = Math.max(0, this.totalCount - 1);
        const cur = (this.bySession.get(sessionId) ?? 1) - 1;
        if (cur <= 0) this.bySession.delete(sessionId);
        else this.bySession.set(sessionId, cur);
      },
    };
    return { ok: true, slot };
  }
}

const defaultScriptLimiter = new ScriptConcurrencyLimiter();

function isSecretSelectorOrLabel(key: string, text: string): boolean {
  if (isSecretName(text)) return true;
  if (/^selector$/i.test(key)) {
    for (const token of text.split(/[.#[\]=:"'(),\s>+~]+/)) {
      if (token && isSecretName(token)) return true;
    }
  }
  return false;
}

/**
 * Single recursive secret redactor for Code Mode summaries (completedSteps, failedStep, lastResponse).
 * Reuses protocol/sensitive.ts rules and adds Code Mode-only protections without altering normal-mode
 * extension redaction: selector/query/label siblings, [secretKey, value] tuples, and unconditional
 * value redaction for storage_manager set_cookie / set_storage (including inside browser_batch).
 */
export function redactForSummary<T>(value: T, _tool?: string): T {
  const seen = new Set<object>();
  const walk = (node: unknown): unknown => {
    if (!node || typeof node !== 'object') return node;
    if (seen.has(node)) return '[Circular]';
    seen.add(node);
    try {
      if (Array.isArray(node)) {
        if (
          node.length === 2 &&
          typeof node[0] === 'string' &&
          isSecretName(node[0]) &&
          node[1] != null &&
          typeof node[1] !== 'boolean'
        ) {
          return [node[0], REDACTED];
        }
        return node.map(walk);
      }
      const rec = node as Record<string, unknown>;
      const entries = Object.entries(rec);
      const isStorageWrite = rec.action === 'set_cookie' || rec.action === 'set_storage';
      const hasSecretSiblingLabel = entries.some(
        ([k, v]) => /^(?:selector|query|label)$/i.test(k) && typeof v === 'string' && isSecretSelectorOrLabel(k, v)
      );
      return Object.fromEntries(
        entries.map(([name, val]) => {
          if (val !== undefined && /^value$/i.test(name) && (isStorageWrite || (val !== null && typeof val !== 'boolean' && hasSecretSiblingLabel))) {
            return [name, REDACTED];
          }
          if (isSecretMember(name, val, entries)) return [name, REDACTED];
          return [name, walk(val)];
        })
      );
    } finally {
      seen.delete(node);
    }
  };
  return walk(value) as T;
}

function describeShape(value: unknown, depth = 0): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return value.length > 40 ? `string(${value.length})` : 'string';
  if (typeof value !== 'object') return typeof value;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return depth >= 2 ? `array(${value.length})` : `[${describeShape(value[0], depth + 1)}](${value.length})`;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([k]) => k !== 'untrustedPageContent');
  if (depth >= 2) return `{${entries.slice(0, 6).map(([k]) => k).join(',')}${entries.length > 6 ? ',...' : ''}}`;
  const parts = entries.slice(0, 12).map(([k, v]) => `${k}:${describeShape(v, depth + 1)}`);
  if (entries.length > 12) parts.push(`+${entries.length - 12} more`);
  return `{${parts.join(', ')}}`;
}

function clipStrings(value: unknown, maxStr: number, depth = 0): unknown {
  if (depth > 5) return value;
  if (typeof value === 'string') return value.length > maxStr ? `${value.slice(0, maxStr)}...` : value;
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const items = value.slice(0, 3).map((item) => clipStrings(item, maxStr, depth + 1));
    if (value.length > 3) items.push(`...(${value.length} items)`);
    return items;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === 'untrustedPageContent') continue;
    out[k] = clipStrings(v, maxStr, depth + 1);
  }
  return out;
}

function summarizeResponsePreview(tool: string, value: unknown): string {
  const safe = clipStrings(redactForSummary(value, tool), 120);
  const raw = JSON.stringify(safe ?? null);
  return raw.length > 320 ? `${raw.slice(0, 320)}...` : raw;
}

function summarizeArgs(tool: string, args: Args): string {
  const safe = clipStrings(redactForSummary(args, tool), 80);
  const raw = JSON.stringify(safe ?? {});
  return raw.length > 220 ? `${raw.slice(0, 220)}...` : raw;
}

/** Avoid blowing up the WASM heap when a script calls a screenshot tool without savePath. */
function stripLargeImages(value: unknown, depth = 0): unknown {
  if (depth > 6 || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => stripLargeImages(item, depth + 1));
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const isLargeImage =
    typeof record.base64 === 'string' &&
    record.base64.length > IMAGE_BASE64_OMIT_THRESHOLD &&
    typeof record.mimeType === 'string' &&
    record.mimeType.startsWith('image/');
  for (const [k, v] of Object.entries(record)) {
    if (isLargeImage && k === 'base64') continue;
    out[k] = stripLargeImages(v, depth + 1);
  }
  if (isLargeImage) {
    out.base64Omitted = true;
    out.base64Note = 'Large image bytes omitted inside run_script. Use the screenshot tool directly to inspect images, or pass savePath.';
  }
  return out;
}

/** Errors that must stop the whole script immediately and cannot be swallowed by try/catch or browser_batch. */
function hardStopErrorName(errorName: string, message: string): 'PermissionDeniedError' | 'CancelledError' | null {
  if (errorName === 'PermissionDeniedError' || /\bPermissionDeniedError\b/.test(message)) return 'PermissionDeniedError';
  if (
    errorName === 'CancelledError' ||
    /\bCancelledError\b|\(emergency_stop\)|The user stopped the agent/i.test(message)
  ) {
    return 'CancelledError';
  }
  return null;
}

/**
 * Iteratively inspect a resolved tool result (including arbitrarily deep nested browser_batch results[])
 * for human denial or Emergency Stop without recursion or depth caps. Fails closed if a browser_batch
 * response is truncated before all executed steps can be inspected.
 */
function findHardStopInResult(tool: string, result: unknown): { errorName: 'PermissionDeniedError' | 'CancelledError'; message: string } | null {
  const stack: Array<{ tool: string; value: unknown }> = [{ tool, value: result }];
  const visited = new Set<object>();

  while (stack.length > 0) {
    const { tool: curTool, value } = stack.pop()!;
    if (!isObject(value)) continue;
    if (visited.has(value)) continue;
    visited.add(value);

    const err = resultError(value);
    if (err !== null) {
      const kind = hardStopErrorName('', err);
      if (kind) return { errorName: kind, message: err };
    }

    if (curTool === 'browser_batch') {
      if (value.truncated === true) {
        return {
          errorName: 'CancelledError',
          message: 'browser_batch response was truncated before all steps could be verified.',
        };
      }
      if (!Array.isArray(value.results)) {
        if (err === null) {
          return {
            errorName: 'CancelledError',
            message: 'browser_batch response omitted step results and could not be verified.',
          };
        }
        continue;
      }
      if (typeof value.executedSteps === 'number' && value.results.length < value.executedSteps) {
        return {
          errorName: 'CancelledError',
          message: 'browser_batch results were truncated before all executed steps could be verified.',
        };
      }
      for (let i = value.results.length - 1; i >= 0; i--) {
        const entry = value.results[i];
        if (!isObject(entry)) {
          return {
            errorName: 'CancelledError',
            message: 'browser_batch results contained a truncated or non-object step entry.',
          };
        }
        if (entry.status === 'error' && typeof entry.error === 'string') {
          const kind = hardStopErrorName('', entry.error);
          if (kind) return { errorName: kind, message: entry.error };
        }
        if (isObject(entry.result)) {
          stack.push({ tool: String(entry.tool ?? entry.name ?? ''), value: entry.result });
        }
      }
    }
  }
  return null;
}

function clampPositiveInt(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(max, Math.floor(value));
}

interface WorkerDonePayload {
  ok: boolean;
  resultJson?: string;
  errorName?: string;
  error?: string;
  failedStep?: number;
  failedTool?: string;
  rawMessage?: string;
  jsMs?: number;
  logs?: string[];
}

type WorkerMsg =
  | { type: 'ready' }
  | { type: 'sleeping'; active: boolean }
  | { type: 'idle'; waiting: boolean; resultSeq: number }
  | { type: 'call'; id: number; tool: string; argsJson: string }
  | { type: 'done'; outcome: WorkerDonePayload };

export async function runSandboxedScript(
  sessionId: string,
  code: string,
  callTool: ScriptCallTool,
  options: RunScriptOptions = {}
): Promise<ScriptOutcome> {
  const limits: ScriptLimits = { ...DEFAULT_SCRIPT_LIMITS, ...options.limits };
  const jsTimeoutMs = clampPositiveInt(options.timeoutMs, limits.jsTimeoutMs, limits.maxJsTimeoutMs);
  const maxCalls = clampPositiveInt(options.maxCalls, limits.maxCalls, limits.maxCallsHardCap);
  const wallStart = Date.now();

  if (typeof code !== 'string' || !code.trim()) {
    return {
      ok: false,
      error: 'InvalidArgsError: run_script requires a non-empty JavaScript string in "code".',
      errorName: 'InvalidArgsError',
      completedSteps: [],
      calls: 0,
      jsMs: 0,
      wallMs: 0,
    };
  }
  const codeBytes = Buffer.byteLength(code, 'utf8');
  if (codeBytes > limits.maxCodeBytes) {
    return {
      ok: false,
      error: `TooLargeError: script source is ${codeBytes} bytes, limit is ${limits.maxCodeBytes} bytes.`,
      errorName: 'TooLargeError',
      completedSteps: [],
      calls: 0,
      jsMs: 0,
      wallMs: 0,
    };
  }
  if (options.signal?.aborted) {
    return {
      ok: false,
      error: 'CancelledError: Script was cancelled before starting.',
      errorName: 'CancelledError',
      completedSteps: [],
      calls: 0,
      jsMs: 0,
      wallMs: 0,
    };
  }

  const maxActive = Math.max(1, Math.floor(limits.maxConcurrentScripts));
  const maxPerSession = Math.max(1, Math.floor(limits.maxConcurrentScriptsPerSession));
  const maxTotal = Math.max(maxActive, Math.floor(limits.maxTotalWorkers));
  const acquired = defaultScriptLimiter.tryAcquire(sessionId, { maxActive, maxPerSession, maxTotal });
  if (!acquired.ok) {
    return {
      ok: false,
      error: acquired.error,
      errorName: 'LimitError',
      completedSteps: [],
      calls: 0,
      jsMs: 0,
      wallMs: Date.now() - wallStart,
    };
  }
  const slot = acquired.slot;

  let workerPath: string;
  try {
    workerPath = resolveWorkerPath();
  } catch (err) {
    slot.release();
    throw err;
  }
  const controlBuf = new SharedArrayBuffer(4);
  const control = new Int32Array(controlBuf);
  const scriptController = new AbortController();

  const completedSteps: ScriptStepLog[] = [];
  const inFlight = new Map<number, { step: number; tool: string; args: string }>();
  let callCount = 0;
  let lastToolError: FailedStep | null = null;
  let lastResponse: LastResponseSummary | null = null;
  let settled = false;
  let workerReady = false;
  let workerSleeping = false;
  let workerIdleForTools = false;
  let resultSeq = 0;

  const syncSlot = () => {
    if (settled) return;
    slot.setWaiting(workerIdleForTools && inFlight.size > 0);
  };

  // Dual script timers on the main thread (neither counts browser/human approval waits while inFlight.size > 0):
  // 1) Active JS watchdog: counts time when worker is neither awaiting tools nor sleeping.
  // 2) Non-tool wall timer: counts ALL time when no browser tool call is in flight (catches sleep(0) / IPC loops).
  const activeJsBudgetMs = jsTimeoutMs + 250;
  let activeJsRemainingMs = activeJsBudgetMs;
  let activeJsStartedAt = 0;
  let activeJsTimer: ReturnType<typeof setTimeout> | null = null;

  const nonToolBudgetMs = jsTimeoutMs + limits.maxTotalSleepMs;
  let nonToolRemainingMs = nonToolBudgetMs;
  let nonToolStartedAt = 0;
  let nonToolTimer: ReturnType<typeof setTimeout> | null = null;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;

  const pauseActiveJsTimer = () => {
    if (activeJsTimer !== null) {
      clearTimeout(activeJsTimer);
      activeJsTimer = null;
      activeJsRemainingMs = Math.max(0, activeJsRemainingMs - (Date.now() - activeJsStartedAt));
    }
  };

  const pauseNonToolTimer = () => {
    if (nonToolTimer !== null) {
      clearTimeout(nonToolTimer);
      nonToolTimer = null;
      nonToolRemainingMs = Math.max(0, nonToolRemainingMs - (Date.now() - nonToolStartedAt));
    }
  };

  let worker: Worker;
  try {
    worker = new Worker(workerPath, {
      execArgv: [],
      workerData: {
        code,
        toolNames: TOOL_NAMES,
        jsTimeoutMs,
        memoryLimitBytes: limits.memoryLimitBytes,
        maxStackBytes: limits.maxStackBytes,
        maxResultBytes: limits.maxResultBytes,
        maxLogLines: limits.maxLogLines,
        maxLogBytes: limits.maxLogBytes,
        maxSleepMs: limits.maxSleepMs,
        maxTotalSleepMs: limits.maxTotalSleepMs,
        maxSleepCalls: limits.maxSleepCalls,
        controlBuf,
      },
    });
  } catch (err) {
    slot.release();
    return {
      ok: false,
      error: `SandboxError: Failed to start script worker: ${err instanceof Error ? err.message : String(err)}`,
      errorName: 'SandboxError',
      completedSteps: [],
      calls: 0,
      jsMs: 0,
      wallMs: Date.now() - wallStart,
    };
  }

  const buildFailure = (
    errorName: string,
    error: string,
    failedStep?: FailedStep,
    includeInFlight = false,
    jsMs = 0,
    logs?: string[]
  ): ScriptFailure => {
    const inFlightSteps: InFlightStep[] = includeInFlight
      ? [...inFlight.values()].map(({ step, tool, args }) => ({
          step,
          tool,
          args,
          note: 'Interrupted while in flight; check page state before repeating.',
        }))
      : [];
    return {
      ok: false,
      error,
      errorName,
      ...(failedStep ? { failedStep } : {}),
      completedSteps,
      ...(inFlightSteps.length > 0 ? { inFlightSteps } : {}),
      ...(lastResponse ? { lastResponse } : {}),
      calls: callCount,
      jsMs,
      wallMs: Date.now() - wallStart,
      ...(logs && logs.length > 0 ? { logs } : {}),
    };
  };

  return await new Promise<ScriptOutcome>((resolve) => {
    const finish = (outcome: ScriptOutcome, ctrlCode?: number) => {
      if (settled) return;
      settled = true;
      if (ctrlCode !== undefined) Atomics.store(control, 0, ctrlCode);
      if (startupTimer !== null) clearTimeout(startupTimer);
      pauseActiveJsTimer();
      pauseNonToolTimer();
      options.signal?.removeEventListener('abort', onOuterAbort);
      scriptController.abort(ctrlCode === CTRL_HARD_STOP ? 'hard-stop' : 'script-ended');
      // Always await worker.terminate() so zero worker threads leak after runSandboxedScript resolves.
      worker.terminate().then(
        () => {
          slot.release();
          resolve(outcome);
        },
        () => {
          slot.release();
          resolve(outcome);
        }
      );
    };

    const syncTimers = () => {
      if (settled || !workerReady) return;
      if (inFlight.size > 0) {
        pauseActiveJsTimer();
        pauseNonToolTimer();
        return;
      }
      if (workerSleeping) {
        pauseActiveJsTimer();
      } else if (activeJsTimer === null) {
        if (activeJsRemainingMs <= 0) {
          finish(
            buildFailure('TimeoutError', `TimeoutError: Script JS execution exceeded ${jsTimeoutMs}ms CPU limit.`, undefined, false, jsTimeoutMs),
            CTRL_TIMEOUT
          );
          return;
        }
        activeJsStartedAt = Date.now();
        activeJsTimer = setTimeout(() => {
          activeJsTimer = null;
          activeJsRemainingMs = 0;
          finish(
            buildFailure('TimeoutError', `TimeoutError: Script JS execution exceeded ${jsTimeoutMs}ms CPU limit.`, undefined, false, jsTimeoutMs),
            CTRL_TIMEOUT
          );
        }, activeJsRemainingMs);
      }
      if (nonToolTimer === null) {
        if (nonToolRemainingMs <= 0) {
          finish(
            buildFailure(
              'TimeoutError',
              `TimeoutError: Script exceeded ${nonToolBudgetMs}ms non-browser execution limit.`,
              undefined,
              false,
              jsTimeoutMs
            ),
            CTRL_TIMEOUT
          );
          return;
        }
        nonToolStartedAt = Date.now();
        nonToolTimer = setTimeout(() => {
          nonToolTimer = null;
          nonToolRemainingMs = 0;
          finish(
            buildFailure(
              'TimeoutError',
              `TimeoutError: Script exceeded ${nonToolBudgetMs}ms non-browser execution limit.`,
              undefined,
              false,
              jsTimeoutMs
            ),
            CTRL_TIMEOUT
          );
        }, nonToolRemainingMs);
      }
    };

    const onOuterAbort = () => {
      finish(
        buildFailure('CancelledError', 'CancelledError: Script execution was cancelled.', undefined, inFlight.size > 0),
        CTRL_CANCELLED
      );
    };
    options.signal?.addEventListener('abort', onOuterAbort, { once: true });

    startupTimer = setTimeout(() => {
      finish(
        buildFailure('TimeoutError', 'TimeoutError: Sandbox worker timed out during startup.', undefined, false),
        CTRL_TIMEOUT
      );
    }, WORKER_STARTUP_TIMEOUT_MS);

    const postResult = (id: number, payload: unknown) => {
      if (settled || Atomics.load(control, 0) !== CTRL_RUNNING) return;
      const seq = ++resultSeq;
      // Reclaim the active hub slot immediately before posting the tool result so the script
      // already holds its active slot before it wakes up and resumes JS execution.
      workerIdleForTools = false;
      syncSlot();
      let payloadJson: string;
      try {
        payloadJson = JSON.stringify(payload);
      } catch {
        payloadJson = JSON.stringify({ __nsmErr: true, name: 'Error', message: 'Failed to serialize tool response' });
      }
      try {
        worker.postMessage({ type: 'call_result', id, payloadJson, resultSeq: seq });
      } catch {
        // Worker already terminated.
      }
    };

    worker.on('message', (msg: WorkerMsg) => {
      if (settled) return;

      if (msg.type === 'ready') {
        if (startupTimer !== null) {
          clearTimeout(startupTimer);
          startupTimer = null;
        }
        workerReady = true;
        syncTimers();
        return;
      }

      if (msg.type === 'sleeping') {
        workerSleeping = msg.active;
        syncTimers();
        return;
      }

      if (msg.type === 'idle') {
        if (msg.waiting) {
          // Ignore stale idle notices sent before the latest call_result dispatched to the worker.
          if (msg.resultSeq === resultSeq && inFlight.size > 0) {
            workerIdleForTools = true;
            syncSlot();
          }
        } else {
          workerIdleForTools = false;
          syncSlot();
        }
        return;
      }

      if (msg.type === 'call') {
        const { id, tool, argsJson } = msg;
        if (Atomics.load(control, 0) !== CTRL_RUNNING) return;
        if (!isToolName(tool)) {
          postResult(id, { __nsmErr: true, name: 'UnknownToolError', message: `Unknown tool: ${tool}`, tool });
          return;
        }
        if (callCount >= maxCalls) {
          postResult(id, { __nsmErr: true, name: 'LimitError', message: `Script exceeded the maximum of ${maxCalls} tool calls`, tool });
          return;
        }
        if (inFlight.size >= limits.maxConcurrentCalls) {
          postResult(id, {
            __nsmErr: true,
            name: 'LimitError',
            message: `Script exceeded the maximum of ${limits.maxConcurrentCalls} concurrent tool calls`,
            tool,
          });
          return;
        }

        let parsedArgs: Args;
        try {
          const raw: unknown = JSON.parse(argsJson || '{}');
          if (!isObject(raw)) {
            postResult(id, { __nsmErr: true, name: 'InvalidArgsError', message: `nsm.${tool} arguments must be a JSON object`, tool });
            return;
          }
          const { sessionId: _claimed, ...clean } = raw;
          parsedArgs = clean;
        } catch (err) {
          postResult(id, {
            __nsmErr: true,
            name: 'InvalidArgsError',
            message: `Invalid JSON arguments for ${tool}: ${(err as Error).message}`,
            tool,
          });
          return;
        }

        const step = ++callCount;
        const argsSummary = summarizeArgs(tool, parsedArgs);
        const startedAt = Date.now();
        inFlight.set(step, { step, tool, args: argsSummary });
        syncTimers();

        callTool(sessionId, tool, parsedArgs, { signal: scriptController.signal }).then(
          (res) => {
            inFlight.delete(step);
            syncSlot();
            const durationMs = Date.now() - startedAt;
            if (settled) return;

            const nestedHardStop = findHardStopInResult(tool, res);
            if (nestedHardStop) {
              const info: FailedStep = {
                step,
                tool,
                args: argsSummary,
                error: nestedHardStop.message,
                errorName: nestedHardStop.errorName,
              };
              completedSteps.push({
                step,
                tool,
                args: argsSummary,
                status: nestedHardStop.errorName === 'CancelledError' ? 'cancelled' : 'error',
                durationMs,
                error: nestedHardStop.message,
                errorName: nestedHardStop.errorName,
              });
              finish(
                buildFailure(
                  nestedHardStop.errorName,
                  `Step ${step} (${tool}) stopped script: ${nestedHardStop.message}`,
                  info,
                  inFlight.size > 0
                ),
                CTRL_HARD_STOP
              );
              return;
            }

            const handlerErr = resultError(res);
            if (handlerErr !== null) {
              const errorName = 'ToolError';
              completedSteps.push({ step, tool, args: argsSummary, status: 'error', durationMs, error: handlerErr, errorName });
              lastToolError = { step, tool, args: argsSummary, error: handlerErr, errorName };
              postResult(id, { __nsmErr: true, name: errorName, message: handlerErr, tool, step });
              syncTimers();
              return;
            }

            completedSteps.push({ step, tool, args: argsSummary, status: 'ok', durationMs });
            const sanitized = stripLargeImages(res);
            lastResponse = {
              step,
              tool,
              shape: describeShape(sanitized),
              preview: summarizeResponsePreview(tool, sanitized),
            };
            postResult(id, { value: sanitized });
            syncTimers();
          },
          (err: unknown) => {
            inFlight.delete(step);
            syncSlot();
            const durationMs = Date.now() - startedAt;
            if (settled) return;

            const errorName = err instanceof Error && err.name ? err.name : 'Error';
            const message = err instanceof Error ? err.message : String(err);
            const hardStopKind = hardStopErrorName(errorName, message);
            const cancelled = hardStopKind === 'CancelledError' || scriptController.signal.aborted;
            completedSteps.push({
              step,
              tool,
              args: argsSummary,
              status: cancelled ? 'cancelled' : 'error',
              durationMs,
              error: message,
              errorName: hardStopKind ?? errorName,
            });
            const info: FailedStep = { step, tool, args: argsSummary, error: message, errorName: hardStopKind ?? errorName };
            lastToolError = info;

            if (hardStopKind) {
              finish(
                buildFailure(
                  hardStopKind,
                  `Step ${step} (${tool}) stopped script: ${message}`,
                  info,
                  inFlight.size > 0
                ),
                CTRL_HARD_STOP
              );
              return;
            }
            postResult(id, { __nsmErr: true, name: errorName, message, tool, step });
            syncTimers();
          }
        );
        return;
      }

      if (msg.type === 'done') {
        const w = msg.outcome;
        if (w.ok) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(w.resultJson ?? 'null');
          } catch {
            parsed = w.resultJson ?? null;
          }
          finish({
            ok: true,
            result: parsed,
            calls: callCount,
            jsMs: w.jsMs ?? 0,
            wallMs: Date.now() - wallStart,
            ...(w.logs && w.logs.length > 0 ? { logs: w.logs } : {}),
          });
          return;
        }

        const matchedStep =
          w.failedStep !== undefined
            ? completedSteps.find((s) => s.step === w.failedStep)
            : lastToolError && (lastToolError.error === w.rawMessage || lastToolError.error === w.error)
              ? lastToolError
              : undefined;
        const failedStep: FailedStep | undefined = matchedStep
          ? {
              step: matchedStep.step,
              tool: matchedStep.tool,
              args: matchedStep.args,
              error: matchedStep.error ?? w.rawMessage ?? w.error ?? 'Tool failed',
              errorName: matchedStep.errorName ?? w.errorName ?? 'Error',
            }
          : undefined;
        const summary = failedStep
          ? `Step ${failedStep.step} (${failedStep.tool}) failed: ${failedStep.error}`
          : (w.error ?? 'Script failed');
        finish(
          buildFailure(
            failedStep?.errorName ?? w.errorName ?? 'Error',
            summary,
            failedStep,
            inFlight.size > 0,
            w.jsMs ?? 0,
            w.logs
          )
        );
      }
    });

    worker.on('error', (err) => {
      if (settled) return;
      const message = err instanceof Error ? err.message : String(err);
      const isOom = /out of memory|memory/i.test(message);
      finish(
        buildFailure(
          isOom ? 'MemoryLimitError' : 'SandboxError',
          isOom ? `MemoryLimitError: ${message}` : `SandboxError: ${message}`,
          undefined,
          inFlight.size > 0
        )
      );
    });

    worker.on('exit', (exitCode) => {
      if (settled) return;
      finish(
        buildFailure(
          'SandboxError',
          `SandboxError: Script worker exited unexpectedly (code ${exitCode}).`,
          undefined,
          inFlight.size > 0
        )
      );
    });
  });
}
