// Sandboxed JavaScript execution in QuickJS (WASM) for run_script.
import type { QuickJSContext, QuickJSDeferredPromise, QuickJSHandle, QuickJSWASMModule } from 'quickjs-emscripten-core';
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
  /** QuickJS WASM runtime heap cap in bytes. */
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
  /** Max cumulative ms across all sleep() calls in one script. */
  maxTotalSleepMs: number;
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

let cachedModule: Promise<QuickJSWASMModule> | null = null;

async function loadQuickJs(): Promise<QuickJSWASMModule> {
  if (!cachedModule) {
    cachedModule = Promise.all([
      import('quickjs-emscripten-core'),
      import('@jitl/quickjs-wasmfile-release-sync'),
    ]).then(([core, variant]) => core.newQuickJSWASMModuleFromVariant(variant.default));
  }
  return cachedModule;
}

const SENSITIVE_KEY = /pass|secret|token|cookie|auth|key|pin|cvv/i;
const IMAGE_BASE64_OMIT_THRESHOLD = 32_768;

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

function summarizeResponsePreview(value: unknown): string {
  if (!value || typeof value !== 'object') return JSON.stringify(value ?? null).slice(0, 260);
  if (Array.isArray(value)) return JSON.stringify(value.slice(0, 3)).slice(0, 260);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === 'untrustedPageContent') continue;
    if (SENSITIVE_KEY.test(k)) out[k] = '[REDACTED]';
    else if (typeof v === 'string' && v.length > 120) out[k] = `${v.slice(0, 120)}...`;
    else if (Array.isArray(v) && v.length > 3) out[k] = [...v.slice(0, 2), `...(${v.length} items)`];
    else out[k] = v;
  }
  const raw = JSON.stringify(out);
  return raw.length > 320 ? `${raw.slice(0, 320)}...` : raw;
}

function summarizeArgs(args: Args): string {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (SENSITIVE_KEY.test(k)) {
      safe[k] = '[REDACTED]';
    } else if (typeof v === 'string' && v.length > 80) {
      safe[k] = `${v.slice(0, 80)}...(${v.length} chars)`;
    } else {
      safe[k] = v;
    }
  }
  const raw = JSON.stringify(safe);
  return raw.length > 220 ? `${raw.slice(0, 220)}...` : raw;
}

/** Avoid blowing up the 32 MB WASM heap when a script calls a screenshot tool without savePath. */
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

/** Errors that must stop the whole script immediately and cannot be swallowed by try/catch. */
function isHardStopError(errorName: string, message: string): boolean {
  if (errorName === 'CancelledError' || errorName === 'PermissionDeniedError') return true;
  return /\b(?:CancelledError|PermissionDeniedError)\b|\(emergency_stop\)|The user stopped the agent/i.test(message);
}

const TOOL_NAMES = Object.keys(TOOLS);

/** Bootstrap runs inside QuickJS before user code and hides raw host bridge symbols. */
function buildBootstrap(memoryLimitBytes: number): string {
  const maxBinaryBytes = Math.max(256 * 1024, Math.floor(memoryLimitBytes / 2));
  return `
(() => {
  const _call = globalThis.__nsmCall;
  const _sleep = globalThis.__nsmSleep;
  const _log = globalThis.__nsmLog;
  const _stringify = JSON.stringify;
  const _parse = JSON.parse;
  delete globalThis.__nsmCall;
  delete globalThis.__nsmSleep;
  delete globalThis.__nsmLog;

  // QuickJS malloc_limit tracks JS objects/strings, while ArrayBuffer backing allocations can bypass it.
  // Enforce a hard byte budget on ArrayBuffer and TypedArrays before allocation.
  const MAX_BIN = ${maxBinaryBytes};
  let binUsed = 0;
  const chargeBin = (bytes) => {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return;
    if (n > MAX_BIN || binUsed + n > MAX_BIN) {
      const err = new RangeError('out of memory: binary allocation exceeds sandbox memory limit');
      err.name = 'MemoryLimitError';
      throw err;
    }
    binUsed += n;
  };
  const OrigAB = globalThis.ArrayBuffer;
  if (typeof OrigAB === 'function') {
    const GuardedAB = new Proxy(OrigAB, {
      construct(target, args, newTarget) {
        chargeBin(args[0] ?? 0);
        return Reflect.construct(target, args, newTarget);
      },
    });
    Object.defineProperty(globalThis, 'ArrayBuffer', { value: GuardedAB, writable: false, configurable: false });
  }
  const typedNames = [
    'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
    'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
  ];
  for (let i = 0; i < typedNames.length; i++) {
    const name = typedNames[i];
    const Orig = globalThis[name];
    if (typeof Orig !== 'function') continue;
    const bpe = Orig.BYTES_PER_ELEMENT || 1;
    const Guarded = new Proxy(Orig, {
      construct(target, args, newTarget) {
        const first = args[0];
        if (typeof first === 'number') chargeBin(first * bpe);
        else if (first && typeof first === 'object' && !(first instanceof OrigAB) && typeof first.length === 'number') {
          chargeBin(first.length * bpe);
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    Object.defineProperty(globalThis, name, { value: Guarded, writable: false, configurable: false });
  }
  if ('SharedArrayBuffer' in globalThis) {
    try { delete globalThis.SharedArrayBuffer; } catch {}
  }

  const toolNames = ${JSON.stringify(TOOL_NAMES)};
  const api = Object.create(null);
  for (let i = 0; i < toolNames.length; i++) {
    const name = toolNames[i];
    api[name] = async function(args) {
      if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
        const err = new TypeError('nsm.' + name + ' expects a plain object of arguments');
        err.name = 'InvalidArgsError';
        throw err;
      }
      const raw = await _call(name, _stringify(args === undefined ? {} : args));
      const parsed = _parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.__nsmErr === true) {
        const err = new Error(parsed.message || 'Tool call failed');
        err.name = parsed.name || 'ToolError';
        err.tool = parsed.tool;
        err.step = parsed.step;
        throw err;
      }
      return parsed.value;
    };
  }
  Object.freeze(api);

  const fmt = (args) => {
    const parts = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (typeof a === 'string') parts.push(a);
      else {
        try { parts.push(_stringify(a)); } catch { parts.push(String(a)); }
      }
    }
    return parts.join(' ');
  };

  const con = Object.freeze({
    log: (...a) => _log('log', fmt(a)),
    info: (...a) => _log('info', fmt(a)),
    warn: (...a) => _log('warn', fmt(a)),
    error: (...a) => _log('error', fmt(a)),
  });

  const sleepFn = (ms) => _sleep(Number(ms));

  Object.defineProperty(globalThis, 'nsm', { value: api, writable: false, enumerable: true, configurable: false });
  Object.defineProperty(globalThis, 'sleep', { value: sleepFn, writable: false, enumerable: true, configurable: false });
  Object.defineProperty(globalThis, 'console', { value: con, writable: false, enumerable: true, configurable: false });

  Object.defineProperty(globalThis, '__nsmRun', {
    value: (fn) => {
      delete globalThis.__nsmRun;
      return (async () => {
        const out = await fn();
        if (out === undefined) return 'null';
        const serialized = _stringify(out);
        return serialized === undefined ? 'null' : serialized;
      })();
    },
    writable: false,
    enumerable: false,
    configurable: true,
  });
})();
`;
}

function clampPositiveInt(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(max, Math.floor(value));
}

function formatThrown(vm: QuickJSContext, errHandle: QuickJSHandle): { name: string; message: string; step?: number; tool?: string } {
  // Temporarily lift memory limit while inspecting a thrown error (e.g. after OOM).
  vm.runtime.setMemoryLimit(-1);
  const dumped: unknown = vm.dump(errHandle);
  if (dumped && typeof dumped === 'object') {
    const obj = dumped as Record<string, unknown>;
    return {
      name: typeof obj.name === 'string' && obj.name ? obj.name : 'Error',
      message: typeof obj.message === 'string' && obj.message ? obj.message : String(dumped),
      step: typeof obj.step === 'number' ? obj.step : undefined,
      tool: typeof obj.tool === 'string' ? obj.tool : undefined,
    };
  }
  return { name: 'Error', message: String(dumped) };
}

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

  const mod = await loadQuickJs();
  const rt = mod.newRuntime();
  rt.setMemoryLimit(limits.memoryLimitBytes);
  rt.setMaxStackSize(limits.maxStackBytes);
  const vm = rt.newContext();

  const scriptController = new AbortController();
  const completedSteps: ScriptStepLog[] = [];
  const inFlight = new Map<
    number,
    { step: number; tool: string; args: string; startedAt: number; deferred: QuickJSDeferredPromise }
  >();
  const activeTimers = new Map<
    number,
    { timer: ReturnType<typeof setTimeout>; deferred: QuickJSDeferredPromise }
  >();
  const unsettledDeferreds = new Set<QuickJSDeferredPromise>();
  const trackDeferred = (deferred: QuickJSDeferredPromise) => {
    unsettledDeferreds.add(deferred);
    return deferred;
  };
  const logs: string[] = [];
  let logBytes = 0;
  let callCount = 0;
  let timerSeq = 0;
  let totalSleepMs = 0;
  let activeJsMs = 0;
  let sliceStart = 0;
  let inJs = false;
  let timedOut = false;
  let disposed = false;
  const state: {
    hardStop: FailedStep | null;
    lastToolError: FailedStep | null;
    lastResponse: LastResponseSummary | null;
  } = {
    hardStop: null,
    lastToolError: null,
    lastResponse: null,
  };

  let wakeResolve: (() => void) | null = null;
  const wake = () => {
    const fn = wakeResolve;
    wakeResolve = null;
    fn?.();
  };
  const waitForWake = () =>
    new Promise<void>((resolve) => {
      wakeResolve = resolve;
    });

  const onOuterAbort = () => {
    scriptController.abort(options.signal?.reason ?? 'client-cancelled');
    wake();
  };
  options.signal?.addEventListener('abort', onOuterAbort, { once: true });

  rt.setInterruptHandler(() => {
    if (scriptController.signal.aborted || state.hardStop) return true;
    if (inJs && activeJsMs + (Date.now() - sliceStart) > jsTimeoutMs) {
      timedOut = true;
      return true;
    }
    return false;
  });

  const runJsSlice = <T>(act: () => T): T => {
    sliceStart = Date.now();
    inJs = true;
    try {
      return act();
    } finally {
      inJs = false;
      activeJsMs += Date.now() - sliceStart;
    }
  };

  const fail = (
    errorName: string,
    error: string,
    failedStep?: FailedStep,
    includeInFlight = false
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
      ...(state.lastResponse ? { lastResponse: state.lastResponse } : {}),
      calls: callCount,
      jsMs: activeJsMs,
      wallMs: Date.now() - wallStart,
      ...(logs.length > 0 ? { logs } : {}),
    };
  };

  const resolveDeferredJson = (deferred: QuickJSDeferredPromise, payload: unknown) => {
    if (disposed || !unsettledDeferreds.delete(deferred)) return;
    let json: string;
    try {
      json = JSON.stringify(payload);
    } catch {
      json = JSON.stringify({ __nsmErr: true, name: 'Error', message: 'Failed to serialize tool response' });
    }
    const handle = vm.newString(json);
    try {
      deferred.resolve(handle);
    } finally {
      handle.dispose();
    }
  };

  let scriptPromise: QuickJSHandle | null = null;
  try {
    const callFn = vm.newFunction('__nsmCall', (toolHandle, argsJsonHandle) => {
      const tool = vm.getString(toolHandle);
      const argsJson = vm.getString(argsJsonHandle);
      const deferred = trackDeferred(vm.newPromise());

      const rejectImmediate = (name: string, message: string, step?: number) => {
        resolveDeferredJson(deferred, { __nsmErr: true, name, message, tool, step });
        return deferred.handle;
      };

      if (scriptController.signal.aborted || state.hardStop) {
        return rejectImmediate('CancelledError', 'Script execution was cancelled');
      }
      if (!isToolName(tool)) {
        return rejectImmediate('UnknownToolError', `Unknown tool: ${tool}`);
      }
      if (callCount >= maxCalls) {
        return rejectImmediate(
          'LimitError',
          `Script exceeded the maximum of ${maxCalls} tool calls`
        );
      }
      if (inFlight.size >= limits.maxConcurrentCalls) {
        return rejectImmediate(
          'LimitError',
          `Script exceeded the maximum of ${limits.maxConcurrentCalls} concurrent tool calls`
        );
      }

      let parsedArgs: Args;
      try {
        const raw: unknown = JSON.parse(argsJson || '{}');
        if (!isObject(raw)) return rejectImmediate('InvalidArgsError', `nsm.${tool} arguments must be a JSON object`);
        const { sessionId: _claimed, ...clean } = raw;
        parsedArgs = clean;
      } catch (err) {
        return rejectImmediate('InvalidArgsError', `Invalid JSON arguments for ${tool}: ${(err as Error).message}`);
      }

      const step = ++callCount;
      const argsSummary = summarizeArgs(parsedArgs);
      const startedAt = Date.now();
      inFlight.set(step, { step, tool, args: argsSummary, startedAt, deferred });

      callTool(sessionId, tool, parsedArgs, { signal: scriptController.signal }).then(
        (res) => {
          inFlight.delete(step);
          const durationMs = Date.now() - startedAt;
          const handlerErr = resultError(res);
          if (handlerErr !== null) {
            const errorName = 'ToolError';
            completedSteps.push({ step, tool, args: argsSummary, status: 'error', durationMs, error: handlerErr, errorName });
            const info: FailedStep = { step, tool, args: argsSummary, error: handlerErr, errorName };
            state.lastToolError = info;
            resolveDeferredJson(deferred, { __nsmErr: true, name: errorName, message: handlerErr, tool, step });
            wake();
            return;
          }
          completedSteps.push({ step, tool, args: argsSummary, status: 'ok', durationMs });
          if (disposed || state.hardStop) {
            wake();
            return;
          }
          const sanitized = stripLargeImages(res);
          state.lastResponse = {
            step,
            tool,
            shape: describeShape(sanitized),
            preview: summarizeResponsePreview(sanitized),
          };
          resolveDeferredJson(deferred, { value: sanitized });
          wake();
        },
        (err: unknown) => {
          inFlight.delete(step);
          const durationMs = Date.now() - startedAt;
          const errorName = err instanceof Error && err.name ? err.name : 'Error';
          const message = err instanceof Error ? err.message : String(err);
          const cancelled = errorName === 'CancelledError' || scriptController.signal.aborted;
          completedSteps.push({
            step,
            tool,
            args: argsSummary,
            status: cancelled ? 'cancelled' : 'error',
            durationMs,
            error: message,
            errorName,
          });
          const info: FailedStep = { step, tool, args: argsSummary, error: message, errorName };
          state.lastToolError = info;
          if (isHardStopError(errorName, message)) {
            if (!state.hardStop) state.hardStop = info;
            scriptController.abort(errorName);
            wake();
            return;
          }
          resolveDeferredJson(deferred, { __nsmErr: true, name: errorName, message, tool, step });
          wake();
        }
      );

      return deferred.handle;
    });

    const sleepFn = vm.newFunction('__nsmSleep', (msHandle) => {
      const ms = vm.getNumber(msHandle);
      const deferred = trackDeferred(vm.newPromise());
      if (!Number.isFinite(ms) || ms < 0) {
        unsettledDeferreds.delete(deferred);
        const err = vm.newError('sleep(ms) expects a non-negative number');
        deferred.reject(err);
        err.dispose();
        return deferred.handle;
      }
      if (ms > limits.maxSleepMs || totalSleepMs + ms > limits.maxTotalSleepMs) {
        unsettledDeferreds.delete(deferred);
        const err = vm.newError(
          `sleep(${ms}) exceeds limit (max ${limits.maxSleepMs}ms per call, ${limits.maxTotalSleepMs}ms total)`
        );
        deferred.reject(err);
        err.dispose();
        return deferred.handle;
      }
      totalSleepMs += ms;
      const id = ++timerSeq;
      const timer = setTimeout(() => {
        activeTimers.delete(id);
        if (!disposed && unsettledDeferreds.delete(deferred)) deferred.resolve(vm.undefined);
        wake();
      }, ms);
      activeTimers.set(id, { timer, deferred });
      return deferred.handle;
    });

    const logFn = vm.newFunction('__nsmLog', (levelHandle, textHandle) => {
      if (logs.length >= limits.maxLogLines || logBytes >= limits.maxLogBytes) return;
      const level = vm.getString(levelHandle);
      const text = vm.getString(textHandle);
      const line = level === 'log' ? text : `[${level}] ${text}`;
      const bytes = Buffer.byteLength(line, 'utf8');
      if (logBytes + bytes > limits.maxLogBytes) {
        const room = Math.max(0, limits.maxLogBytes - logBytes);
        if (room > 16) logs.push(`${line.slice(0, room - 3)}...`);
        logBytes = limits.maxLogBytes;
        return;
      }
      logs.push(line);
      logBytes += bytes;
    });

    vm.setProp(vm.global, '__nsmCall', callFn);
    vm.setProp(vm.global, '__nsmSleep', sleepFn);
    vm.setProp(vm.global, '__nsmLog', logFn);
    callFn.dispose();
    sleepFn.dispose();
    logFn.dispose();

    const boot = runJsSlice(() => vm.evalCode(buildBootstrap(limits.memoryLimitBytes), 'nsm-bootstrap.js'));
    if (boot.error) {
      const info = formatThrown(vm, boot.error);
      boot.error.dispose();
      return fail(info.name, `Sandbox bootstrap failed: ${info.message}`);
    }
    boot.value.dispose();

    const wrapped = `__nsmRun(async () => {\n${code}\n})`;
    const evalRes = runJsSlice(() => vm.evalCode(wrapped, 'run_script.js'));
    if (evalRes.error) {
      const info = formatThrown(vm, evalRes.error);
      evalRes.error.dispose();
      if (timedOut) {
        return fail('TimeoutError', `Script JS execution exceeded ${jsTimeoutMs}ms CPU limit.`);
      }
      return fail(info.name, `${info.name}: ${info.message}`);
    }
    scriptPromise = evalRes.value;

    // Event-driven pump loop: drains QuickJS microtasks and awaits host tool promises without burning JS CPU budget.
    for (;;) {
      const pendingRes = runJsSlice(() => rt.executePendingJobs(-1));
      if (pendingRes.error) {
        const info = formatThrown(vm, pendingRes.error);
        pendingRes.error.dispose();
        if (state.hardStop) {
          return fail(
            state.hardStop.errorName,
            `Step ${state.hardStop.step} (${state.hardStop.tool}) stopped script: ${state.hardStop.error}`,
            state.hardStop,
            true
          );
        }
        if (options.signal?.aborted) {
          return fail('CancelledError', 'CancelledError: Script execution was cancelled.', undefined, true);
        }
        if (timedOut) {
          return fail('TimeoutError', `TimeoutError: Script JS execution exceeded ${jsTimeoutMs}ms CPU limit.`, undefined, true);
        }
        const isOom = /out of memory/i.test(info.message);
        return fail(
          isOom ? 'MemoryLimitError' : info.name,
          isOom
            ? `MemoryLimitError: Script exceeded the ${Math.round(limits.memoryLimitBytes / (1024 * 1024))} MB memory limit.`
            : `${info.name}: ${info.message}`,
          undefined,
          true
        );
      }

      if (state.hardStop) {
        return fail(
          state.hardStop.errorName,
          `Step ${state.hardStop.step} (${state.hardStop.tool}) stopped script: ${state.hardStop.error}`,
          state.hardStop,
          true
        );
      }
      if (options.signal?.aborted) {
        return fail('CancelledError', 'CancelledError: Script execution was cancelled.', undefined, true);
      }
      if (timedOut) {
        return fail('TimeoutError', `TimeoutError: Script JS execution exceeded ${jsTimeoutMs}ms CPU limit.`, undefined, true);
      }

      const promiseState = vm.getPromiseState(scriptPromise);
      if (promiseState.type === 'fulfilled') {
        let jsonStr: string;
        try {
          jsonStr = vm.getString(promiseState.value);
        } finally {
          promiseState.value.dispose();
        }
        const resultBytes = Buffer.byteLength(jsonStr, 'utf8');
        if (resultBytes > limits.maxResultBytes) {
          return fail(
            'TooLargeError',
            `TooLargeError: Script return value is ${resultBytes} bytes, limit is ${limits.maxResultBytes} bytes. Filter or summarize the data inside the script before returning.`
          );
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(jsonStr);
        } catch {
          parsed = jsonStr;
        }
        return {
          ok: true,
          result: parsed,
          calls: callCount,
          jsMs: activeJsMs,
          wallMs: Date.now() - wallStart,
          ...(logs.length > 0 ? { logs } : {}),
        };
      }

      if (promiseState.type === 'rejected') {
        const info = formatThrown(vm, promiseState.error);
        promiseState.error.dispose();
        const isOom = /out of memory/i.test(info.message);
        const isInterrupted = /interrupted/i.test(info.message);
        if (timedOut || (isInterrupted && activeJsMs >= jsTimeoutMs)) {
          return fail('TimeoutError', `TimeoutError: Script JS execution exceeded ${jsTimeoutMs}ms CPU limit.`, undefined, true);
        }
        if (isOom) {
          return fail(
            'MemoryLimitError',
            `MemoryLimitError: Script exceeded the ${Math.round(limits.memoryLimitBytes / (1024 * 1024))} MB memory limit.`,
            undefined,
            true
          );
        }
        const matchedStep =
          info.step !== undefined
            ? completedSteps.find((s) => s.step === info.step)
            : state.lastToolError && state.lastToolError.error === info.message
              ? state.lastToolError
              : undefined;
        const failedStep: FailedStep | undefined = matchedStep
          ? {
              step: matchedStep.step,
              tool: matchedStep.tool,
              args: matchedStep.args,
              error: matchedStep.error ?? info.message,
              errorName: matchedStep.errorName ?? info.name,
            }
          : undefined;
        const summary = failedStep
          ? `Step ${failedStep.step} (${failedStep.tool}) failed: ${failedStep.error}`
          : `${info.name}: ${info.message}`;
        return fail(failedStep?.errorName ?? info.name, summary, failedStep, inFlight.size > 0);
      }

      // Still pending: if nothing on the host can wake us, the script deadlocked on an unresolved Promise.
      if (inFlight.size === 0 && activeTimers.size === 0) {
        return fail(
          'ScriptError',
          'ScriptError: Script finished without settling its result promise (unresolved Promise with no pending tool calls or timers).'
        );
      }

      await waitForWake();
    }
  } finally {
    disposed = true;
    options.signal?.removeEventListener('abort', onOuterAbort);
    scriptController.abort('script-ended');
    for (const { timer } of activeTimers.values()) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    inFlight.clear();
    for (const deferred of unsettledDeferreds) {
      deferred.dispose();
    }
    unsettledDeferreds.clear();
    scriptPromise?.dispose();
    rt.setMemoryLimit(-1);
    rt.removeInterruptHandler();
    vm.dispose();
    rt.dispose();
  }
}
