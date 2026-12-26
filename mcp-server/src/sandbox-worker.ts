// Isolated QuickJS (WASM) execution worker for run_script.
// Runs in a dedicated worker_threads Worker with a capped WebAssembly.Memory so guest JS can never
// block the hub event loop, leak linear memory across runs, or exceed the configured memory ceiling.
import { performance } from 'node:perf_hooks';
import { parentPort, workerData } from 'node:worker_threads';
import type { QuickJSContext, QuickJSDeferredPromise, QuickJSHandle, QuickJSWASMModule } from 'quickjs-emscripten-core';

interface WorkerConfig {
  code: string;
  toolNames: string[];
  jsTimeoutMs: number;
  memoryLimitBytes: number;
  maxStackBytes: number;
  maxResultBytes: number;
  maxLogLines: number;
  maxLogBytes: number;
  maxSleepMs: number;
  maxTotalSleepMs: number;
  maxSleepCalls: number;
  controlBuf: SharedArrayBuffer;
}

type ParentMsg = { type: 'call_result'; id: number; payloadJson: string; resultSeq?: number };

const CTRL_RUNNING = 0;
const CTRL_CANCELLED = 1;
const CTRL_TIMEOUT = 2;
const CTRL_HARD_STOP = 3;

const WASM_PAGE_BYTES = 65_536;
const WASM_MIN_INITIAL_PAGES = 256; // 16 MiB required by quickjs-wasmfile-release-sync

const port = (() => {
  if (!parentPort) throw new Error('sandbox-worker must be launched as a worker_threads Worker');
  return parentPort;
})();

const cfg = workerData as WorkerConfig;
const control = new Int32Array(cfg.controlBuf);

/** Truncate a string so its UTF-8 encoding fits within maxBytes without splitting a code point. */
function truncateUtf8(str: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;
  let end = maxBytes;
  // Walk back past UTF-8 continuation bytes (10xxxxxx) and the incomplete lead byte.
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
}

async function loadQuickJsCapped(memoryLimitBytes: number): Promise<QuickJSWASMModule> {
  const maxPages = Math.max(WASM_MIN_INITIAL_PAGES, Math.ceil(memoryLimitBytes / WASM_PAGE_BYTES));
  const Wasm = (globalThis as unknown as { WebAssembly: { Memory: new (desc: { initial: number; maximum: number }) => unknown } }).WebAssembly;
  const wasmMemory = new Wasm.Memory({ initial: WASM_MIN_INITIAL_PAGES, maximum: maxPages });
  const [core, variantMod] = await Promise.all([
    import('quickjs-emscripten-core'),
    import('@jitl/quickjs-wasmfile-release-sync'),
  ]);
  const baseVariant = variantMod.default;
  const cappedVariant = {
    ...baseVariant,
    importModuleLoader: async () => {
      const mod = await baseVariant.importModuleLoader();
      const loader = (mod as { default?: (opts?: Record<string, unknown>) => Promise<unknown> }).default ?? (mod as unknown as (opts?: Record<string, unknown>) => Promise<unknown>);
      return () => loader({ wasmMemory, printErr: () => {} });
    },
  };
  return core.newQuickJSWASMModuleFromVariant(cappedVariant as typeof baseVariant);
}

/** Bootstrap runs inside QuickJS before user code, binds nsm/sleep/console, and hides raw host symbols. */
function buildBootstrap(toolNames: string[]): string {
  return `
(() => {
  const _call = globalThis.__nsmCall;
  const _sleep = globalThis.__nsmSleep;
  const _log = globalThis.__nsmLog;
  const _stringify = JSON.stringify;
  const _parse = JSON.parse;
  const _getOwnPropDesc = Object.getOwnPropertyDescriptor;
  const _AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  delete globalThis.__nsmCall;
  delete globalThis.__nsmSleep;
  delete globalThis.__nsmLog;
  if ('SharedArrayBuffer' in globalThis) {
    try { delete globalThis.SharedArrayBuffer; } catch {}
  }

  const toolNames = ${JSON.stringify(toolNames)};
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

  // Safe getter-free error reader: inspects only own data properties so throwing objects with
  // hostile getters cannot run arbitrary code during error formatting.
  const readDataProp = (obj, key) => {
    try {
      const d = _getOwnPropDesc(obj, key);
      if (d && 'value' in d) return d.value;
    } catch {}
    return undefined;
  };
  const makeJson = (name, message, step, tool) => {
    // Use a null-prototype object so guest Object.prototype.toJSON cannot spoof or nullify serialization.
    const out = Object.create(null);
    out.name = name;
    out.message = message;
    if (step !== undefined) out.step = step;
    if (tool !== undefined) out.tool = tool;
    return _stringify(out);
  };
  const safeReadErr = (err) => {
    // QuickJS JS_ThrowOutOfMemory sets the exception value to null when malloc_limit prevents creating an InternalError.
    if (err === null) return makeJson('MemoryLimitError', 'out of memory');
    if (err === undefined) return makeJson('Error', 'undefined');
    if (typeof err !== 'object') return makeJson('Error', String(err));
    const rawName = readDataProp(err, 'name');
    const protoName = rawName === undefined ? readDataProp(Object.getPrototypeOf(err) || {}, 'name') : undefined;
    const rawMsg = readDataProp(err, 'message');
    const rawStep = readDataProp(err, 'step');
    const rawTool = readDataProp(err, 'tool');
    const name = typeof rawName === 'string' && rawName ? rawName : (typeof protoName === 'string' && protoName ? protoName : 'Error');
    const message = typeof rawMsg === 'string' && rawMsg ? rawMsg : (rawMsg !== undefined ? String(rawMsg) : 'Thrown object');
    return makeJson(
      name.slice(0, 120),
      message.slice(0, 1000),
      typeof rawStep === 'number' ? rawStep : undefined,
      typeof rawTool === 'string' ? rawTool : undefined
    );
  };

  const runCode = (codeStr) => {
    return (async () => {
      const fn = new _AsyncFunction(codeStr);
      if (typeof fn !== 'function') throw new SyntaxError('Invalid script body');
      const out = await fn();
      if (out === undefined) return 'null';
      const serialized = _stringify(out);
      return serialized === undefined ? 'null' : serialized;
    })();
  };

  return { runCode, safeReadErr };
})();
`;
}

async function run(): Promise<void> {
  const mod = await loadQuickJsCapped(cfg.memoryLimitBytes);
  const rt = mod.newRuntime();
  rt.setMemoryLimit(cfg.memoryLimitBytes);
  rt.setMaxStackSize(cfg.maxStackBytes);
  const vm = rt.newContext();

  const pendingCalls = new Map<number, QuickJSDeferredPromise>();
  const activeTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const unsettledDeferreds = new Set<QuickJSDeferredPromise>();
  const trackDeferred = (d: QuickJSDeferredPromise) => {
    unsettledDeferreds.add(d);
    return d;
  };

  const logs: string[] = [];
  let logBytes = 0;
  let callSeq = 0;
  let timerSeq = 0;
  let sleepCalls = 0;
  let totalSleepMs = 0;
  let activeJsMs = 0;
  let sliceStart = 0;
  let inJs = false;
  let timedOut = false;

  const isStopped = () => Atomics.load(control, 0) !== CTRL_RUNNING;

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

  const runJsSlice = <T>(act: () => T): T => {
    sliceStart = performance.now();
    inJs = true;
    try {
      return act();
    } finally {
      inJs = false;
      activeJsMs += performance.now() - sliceStart;
    }
  };

  rt.setInterruptHandler(() => {
    if (isStopped()) return true;
    if (inJs && activeJsMs + (performance.now() - sliceStart) > cfg.jsTimeoutMs) {
      timedOut = true;
      return true;
    }
    return false;
  });

  let lastResultSeq = 0;
  const queuedResults: ParentMsg[] = [];
  port.on('message', (msg: ParentMsg) => {
    if (msg?.type === 'call_result') {
      if (typeof msg.resultSeq === 'number' && msg.resultSeq > lastResultSeq) {
        lastResultSeq = msg.resultSeq;
      }
      queuedResults.push(msg);
      wake();
    }
  });

  let finished = false;
  const finish = (outcome: Record<string, unknown>, disposeCleanly: boolean) => {
    if (finished) return;
    finished = true;
    for (const timer of activeTimers.values()) clearTimeout(timer);
    activeTimers.clear();
    pendingCalls.clear();
    port.postMessage({ type: 'done', outcome });
    if (disposeCleanly) {
      try {
        for (const deferred of unsettledDeferreds) deferred.dispose();
        unsettledDeferreds.clear();
        safeReadErrFn?.dispose();
        runCodeFn?.dispose();
        scriptPromise?.dispose();
        rt.removeInterruptHandler();
        vm.dispose();
        rt.dispose();
      } catch {
        // Ignore teardown errors; main thread terminates the worker right after receiving done.
      }
    }
    // Let the main thread receive the posted 'done' message and call worker.terminate() (avoiding a
    // race where process.exit arrives before message); fallback timer guarantees exit without rt.dispose().
    setTimeout(() => process.exit(0), 250).unref();
  };

  let runCodeFn: QuickJSHandle | null = null;
  let safeReadErrFn: QuickJSHandle | null = null;
  let scriptPromise: QuickJSHandle | null = null;

  const readErrorSafe = (errHandle: QuickJSHandle): { name: string; message: string; step?: number; tool?: string } => {
    if (!safeReadErrFn) return { name: 'Error', message: 'Script failed' };
    // Allow minimal 256 KiB headroom for formatting an OOM error, still bounded by wasmMemory.maximum and jsTimeoutMs.
    rt.setMemoryLimit(cfg.memoryLimitBytes + 256 * 1024);
    try {
      const res = runJsSlice(() => vm.callFunction(safeReadErrFn!, vm.undefined, errHandle));
      if (res.error) {
        res.error.dispose();
        if (timedOut) return { name: 'TimeoutError', message: `Script JS execution exceeded ${cfg.jsTimeoutMs}ms CPU limit.` };
        return { name: 'Error', message: 'Thrown error could not be inspected safely' };
      }
      try {
        const json = runJsSlice(() => (vm.typeof(res.value) === 'string' ? vm.getString(res.value) : ''));
        if (json) {
          const parsed = JSON.parse(json) as unknown;
          if (parsed && typeof parsed === 'object') {
            return parsed as { name: string; message: string; step?: number; tool?: string };
          }
        }
      } finally {
        res.value.dispose();
      }
    } catch {
      // Fall through to generic summary
    } finally {
      rt.setMemoryLimit(cfg.memoryLimitBytes);
    }
    return { name: 'Error', message: 'Script failed' };
  };

  const fail = (errorName: string, error: string, extra: Record<string, unknown> = {}, disposeCleanly = false) =>
    finish(
      {
        ok: false,
        errorName,
        error,
        jsMs: Math.round(activeJsMs),
        ...(logs.length > 0 ? { logs } : {}),
        ...extra,
      },
      disposeCleanly
    );

  // Bind host bridge functions before running bootstrap.
  const callFn = vm.newFunction('__nsmCall', (toolHandle, argsJsonHandle) => {
    const tool = vm.getString(toolHandle);
    const argsJson = vm.getString(argsJsonHandle);
    const deferred = trackDeferred(vm.newPromise());
    const id = ++callSeq;
    pendingCalls.set(id, deferred);
    port.postMessage({ type: 'call', id, tool, argsJson });
    return deferred.handle;
  });

  const sleepFn = vm.newFunction('__nsmSleep', (msHandle) => {
    const ms = vm.getNumber(msHandle);
    const deferred = trackDeferred(vm.newPromise());
    const rejectSleep = (name: string, msg: string) => {
      unsettledDeferreds.delete(deferred);
      const err = vm.newError({ name, message: msg });
      deferred.reject(err);
      err.dispose();
      return deferred.handle;
    };
    if (!Number.isFinite(ms) || ms < 0) return rejectSleep('InvalidArgsError', 'sleep(ms) expects a non-negative number');
    if (sleepCalls >= cfg.maxSleepCalls) {
      return rejectSleep('LimitError', `sleep() exceeded maximum of ${cfg.maxSleepCalls} calls`);
    }
    const chargedMs = Math.max(1, ms);
    if (ms > cfg.maxSleepMs || totalSleepMs + chargedMs > cfg.maxTotalSleepMs) {
      return rejectSleep(
        'LimitError',
        `sleep(${ms}) exceeds limit (max ${cfg.maxSleepMs}ms per call, ${cfg.maxTotalSleepMs}ms total)`
      );
    }
    sleepCalls++;
    totalSleepMs += chargedMs;
    const id = ++timerSeq;
    const started = performance.now();
    if (activeTimers.size === 0) port.postMessage({ type: 'sleeping', active: true });
    const timer = setTimeout(() => {
      activeTimers.delete(id);
      if (activeTimers.size === 0) port.postMessage({ type: 'sleeping', active: false });
      const actual = performance.now() - started;
      if (actual > chargedMs) totalSleepMs += actual - chargedMs;
      if (!isStopped() && unsettledDeferreds.delete(deferred)) {
        deferred.resolve(vm.undefined);
      }
      wake();
    }, ms);
    activeTimers.set(id, timer);
    return deferred.handle;
  });

  const logFn = vm.newFunction('__nsmLog', (levelHandle, textHandle) => {
    if (logs.length >= cfg.maxLogLines || logBytes >= cfg.maxLogBytes) return;
    const level = vm.getString(levelHandle);
    const text = vm.getString(textHandle);
    const line = level === 'log' ? text : `[${level}] ${text}`;
    const bytes = Buffer.byteLength(line, 'utf8');
    if (logBytes + bytes > cfg.maxLogBytes) {
      const room = cfg.maxLogBytes - logBytes;
      if (room >= 4) {
        const clipped = `${truncateUtf8(line, room - 3)}...`;
        logs.push(clipped);
        logBytes += Buffer.byteLength(clipped, 'utf8');
      } else {
        logBytes = cfg.maxLogBytes;
      }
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

  const boot = runJsSlice(() => vm.evalCode(buildBootstrap(cfg.toolNames), 'nsm-bootstrap.js'));
  if (boot.error) {
    boot.error.dispose();
    return fail('ScriptError', 'Sandbox bootstrap failed', {}, false);
  }
  runCodeFn = vm.getProp(boot.value, 'runCode');
  safeReadErrFn = vm.getProp(boot.value, 'safeReadErr');
  boot.value.dispose();

  // Notify main thread that QuickJS WASM is ready so script dual timers start right as user code starts.
  activeJsMs = 0;
  port.postMessage({ type: 'ready' });

  if (isStopped()) return fail('CancelledError', 'CancelledError: Script execution was cancelled.', {}, false);

  const codeHandle = vm.newString(cfg.code);
  const evalRes = runJsSlice(() => vm.callFunction(runCodeFn!, vm.undefined, codeHandle));
  codeHandle.dispose();
  if (evalRes.error) {
    const info = readErrorSafe(evalRes.error);
    evalRes.error.dispose();
    if (timedOut) return fail('TimeoutError', `TimeoutError: Script JS execution exceeded ${cfg.jsTimeoutMs}ms CPU limit.`);
    const isOom = /out of memory/i.test(info.message);
    if (isOom) {
      return fail(
        'MemoryLimitError',
        `MemoryLimitError: Script exceeded the ${Math.round(cfg.memoryLimitBytes / (1024 * 1024))} MB memory limit.`
      );
    }
    return fail(info.name, `${info.name}: ${info.message}`, {}, true);
  }
  scriptPromise = evalRes.value;

  const stopCode = () => Atomics.load(control, 0);
  const checkExternalStop = (): boolean => {
    const c = stopCode();
    if (c === CTRL_RUNNING) return false;
    if (c === CTRL_TIMEOUT) {
      fail('TimeoutError', `TimeoutError: Script execution exceeded time limit.`);
    } else {
      fail('CancelledError', 'CancelledError: Script execution was cancelled.');
    }
    return true;
  };

  for (;;) {
    // Always check stop/hardStop BEFORE delivering queued tool results or draining microtasks (S5).
    if (checkExternalStop()) return;

    while (queuedResults.length > 0) {
      if (checkExternalStop()) return;
      const msg = queuedResults.shift()!;
      const deferred = pendingCalls.get(msg.id);
      pendingCalls.delete(msg.id);
      if (!deferred || !unsettledDeferreds.delete(deferred)) continue;
      let strHandle: QuickJSHandle | null = null;
      try {
        strHandle = vm.newString(msg.payloadJson);
        deferred.resolve(strHandle);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/out of memory/i.test(message)) {
          return fail(
            'MemoryLimitError',
            `MemoryLimitError: Script exceeded the ${Math.round(cfg.memoryLimitBytes / (1024 * 1024))} MB memory limit.`
          );
        }
        return fail('Error', message);
      } finally {
        strHandle?.dispose();
      }
    }

    if (checkExternalStop()) return;

    const pendingRes = runJsSlice(() => rt.executePendingJobs(-1));
    if (pendingRes.error) {
      const info = readErrorSafe(pendingRes.error);
      pendingRes.error.dispose();
      if (checkExternalStop()) return;
      if (timedOut) {
        return fail('TimeoutError', `TimeoutError: Script JS execution exceeded ${cfg.jsTimeoutMs}ms CPU limit.`);
      }
      const isOom = /out of memory/i.test(info.message);
      return fail(
        isOom ? 'MemoryLimitError' : info.name,
        isOom
          ? `MemoryLimitError: Script exceeded the ${Math.round(cfg.memoryLimitBytes / (1024 * 1024))} MB memory limit.`
          : `${info.name}: ${info.message}`
      );
    }

    if (checkExternalStop()) return;
    if (timedOut) {
      return fail('TimeoutError', `TimeoutError: Script JS execution exceeded ${cfg.jsTimeoutMs}ms CPU limit.`);
    }

    const promiseState = vm.getPromiseState(scriptPromise);
    if (promiseState.type === 'fulfilled') {
      let jsonStr = 'null';
      try {
        jsonStr = runJsSlice(() => (vm.typeof(promiseState.value) === 'string' ? vm.getString(promiseState.value) : 'null'));
      } finally {
        if (promiseState.value !== scriptPromise) promiseState.value.dispose();
      }
      if (timedOut) {
        return fail('TimeoutError', `TimeoutError: Script JS execution exceeded ${cfg.jsTimeoutMs}ms CPU limit.`);
      }
      const resultBytes = Buffer.byteLength(jsonStr, 'utf8');
      if (resultBytes > cfg.maxResultBytes) {
        return fail(
          'TooLargeError',
          `TooLargeError: Script return value is ${resultBytes} bytes, limit is ${cfg.maxResultBytes} bytes. Filter or summarize the data inside the script before returning.`,
          {},
          true
        );
      }
      return finish(
        {
          ok: true,
          resultJson: jsonStr,
          jsMs: Math.round(activeJsMs),
          ...(logs.length > 0 ? { logs } : {}),
        },
        true
      );
    }

    if (promiseState.type === 'rejected') {
      const info = readErrorSafe(promiseState.error);
      if (promiseState.error !== scriptPromise) promiseState.error.dispose();
      if (checkExternalStop()) return;
      const isOom = /out of memory/i.test(info.message);
      const isInterrupted = /interrupted/i.test(info.message);
      if (timedOut || (isInterrupted && activeJsMs >= cfg.jsTimeoutMs)) {
        return fail('TimeoutError', `TimeoutError: Script JS execution exceeded ${cfg.jsTimeoutMs}ms CPU limit.`);
      }
      if (isOom) {
        return fail(
          'MemoryLimitError',
          `MemoryLimitError: Script exceeded the ${Math.round(cfg.memoryLimitBytes / (1024 * 1024))} MB memory limit.`
        );
      }
      return fail(
        info.name,
        `${info.name}: ${info.message}`,
        { failedStep: info.step, failedTool: info.tool, rawMessage: info.message },
        !isInterrupted
      );
    }

    if (pendingCalls.size === 0 && activeTimers.size === 0) {
      return fail(
        'ScriptError',
        'ScriptError: Script finished without settling its result promise (unresolved Promise with no pending tool calls or timers).',
        {},
        true
      );
    }

    if (queuedResults.length > 0) continue;

    // Only notify the main thread that this worker is idle when it truly blocks in waitForWake()
    // with pending browser/human tool calls (never during pure sleep() or CPU loops).
    const waitingForTools = pendingCalls.size > 0;
    if (waitingForTools) {
      port.postMessage({ type: 'idle', waiting: true, resultSeq: lastResultSeq });
    }
    await waitForWake();
    if (waitingForTools) {
      port.postMessage({ type: 'idle', waiting: false, resultSeq: lastResultSeq });
    }
  }
}

run().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error && err.name ? err.name : 'Error';
  const isOom = /out of memory|memory/i.test(message);
  try {
    port.postMessage({
      type: 'done',
      outcome: {
        ok: false,
        errorName: isOom ? 'MemoryLimitError' : name,
        error: isOom ? `MemoryLimitError: ${message}` : `${name}: ${message}`,
        jsMs: 0,
      },
    });
  } catch {}
  setTimeout(() => process.exit(0), 250).unref();
});
