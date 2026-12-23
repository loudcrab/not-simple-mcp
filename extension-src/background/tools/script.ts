import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { runPageTool } from '../../page/page-tools.ts';
import type { CdpParams } from '../cdp/session.ts';
import { runInPageWorld } from '../in-page.ts';
import { assertNoSecret, beforeAgentCode } from '../page-marks.ts';
import { LONG_TIMEOUT_MS, withTimeout } from '../running-call.ts';
import type { ToolContext } from './context.ts';

const SENSITIVE_KEY_RE =
  /^(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|authorization|cookie|set-cookie|session[_-]?id|jwt|bearer)$/i;
const JWT_VALUE_RE = /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/;

const DEFAULT_JS_LIMITS = { maxChars: 120000, maxItems: 1000 };

export function sanitizeJsValue(val: unknown, depth = 0, limits = DEFAULT_JS_LIMITS): unknown {
  if (depth > 6 || val === null || val === undefined) return val;
  const maxChars = limits?.maxChars || DEFAULT_JS_LIMITS.maxChars;
  const maxItems = limits?.maxItems || DEFAULT_JS_LIMITS.maxItems;
  if (typeof val === 'string') {
    if (JWT_VALUE_RE.test(val.trim())) return '[REDACTED_JWT]';
    if (val.length > maxChars) return val.slice(0, maxChars) + '... [truncated]';
    return val;
  }
  if (Array.isArray(val)) {
    return val.slice(0, maxItems).map((item) => sanitizeJsValue(item, depth + 1, limits));
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeJsValue(v, depth + 1, limits);
      }
    }
    return out;
  }
  return val;
}

interface Evaluation {
  exceptionDetails?: { text?: string; exception?: { description?: string; value?: unknown } };
  result?: { type?: string; subtype?: string; value?: unknown; description?: string; objectId?: string };
}
/** Objects that are an empty {} when copied by value: their description says more. */
const NOT_COPIED = new Set(['node', 'regexp', 'date', 'map', 'set', 'weakmap', 'weakset', 'iterator', 'generator', 'error', 'proxy', 'promise']);
/** What the page keeps alive for us, let go after every call. */
const objectGroup = 'nsm-javascript-tool';

export class ScriptTools {
  constructor(private readonly ctx: ToolContext) {}

  private async run(tabId: number, method: string, params: CdpParams) {
    try {
      return await this.ctx.cdp.sendCommand<Evaluation>(tabId, method, params, LONG_TIMEOUT_MS);
    } catch (err) {
      // A loop that never ends would keep the page, and every next call, stuck.
      if (err instanceof NsmError && (err.code === 'TIMEOUT' || err.code === 'CANCELLED')) {
        await withTimeout('Runtime.terminateExecution', 2000, this.ctx.cdp.sendRaw(tabId, 'Runtime.terminateExecution')).catch(() => {});
      }
      throw err;
    }
  }

  /** The value of a script the way an agent expects it: a promise is waited for, objects are copied. */
  private async evaluate(tabId: number, code: string, replMode: boolean): Promise<Evaluation> {
    let done = await this.run(tabId, 'Runtime.evaluate', { expression: code, replMode, awaitPromise: true, userGesture: true, objectGroup });
    // In REPL mode Chrome waits for the script only, not for a promise the script returned.
    if (!done?.exceptionDetails && done?.result?.subtype === 'promise') {
      done = await this.run(tabId, 'Runtime.awaitPromise', { promiseObjectId: done.result.objectId });
    }
    const { objectId, subtype = '', type } = done?.result ?? {};
    if (done?.exceptionDetails || !objectId || type !== 'object' || NOT_COPIED.has(subtype)) return done;
    return this.run(tabId, 'Runtime.callFunctionOn', { objectId, functionDeclaration: 'function () { return this; }', returnByValue: true });
  }

  async handleJavaScriptTool(tabId: number, args: Omit<ToolArgs<'javascript_tool'>, 'tabId'>) {
    const code = String(args.text || '').trim();
    if (!code) throw new Error('text (JavaScript code) is required');
    await beforeAgentCode(tabId);
    const maxChars = Math.min(500000, Math.max(1000, Number(args.maxChars || DEFAULT_JS_LIMITS.maxChars)));
    const maxItems = Math.min(10000, Math.max(10, Number(args.maxItems || DEFAULT_JS_LIMITS.maxItems)));
    const limits = { maxChars, maxItems };

    const isAsyncIife = /^\(?\s*async\b/.test(code);
    const errorOf = ({ exceptionDetails: thrown }: Evaluation) =>
      thrown && String(thrown.exception?.description || thrown.exception?.value || thrown.text || 'JavaScript evaluation error');

    let evalRes: Evaluation;
    try {
      evalRes = await this.evaluate(tabId, code, !isAsyncIife);
      if (errorOf(evalRes)?.includes('Illegal return statement')) {
        evalRes = await this.evaluate(tabId, `(async () => {\n${code}\n})()`, false);
      }
    } finally {
      void this.ctx.cdp.undo(tabId, 'Runtime.releaseObjectGroup', { objectGroup });
    }
    const error = errorOf(evalRes);
    if (error) throw new Error(error);

    const rawVal = evalRes?.result?.value !== undefined ? evalRes.result.value : evalRes?.result?.description;
    const response: {
      result: unknown;
      type: string;
      totalLength?: number;
      truncatedItems?: number;
      totalChars?: number;
      truncated?: boolean;
    } = {
      result: sanitizeJsValue(rawVal, 0, limits),
      type: evalRes?.result?.type || 'undefined',
    };
    if (Array.isArray(rawVal) && rawVal.length > maxItems) {
      response.totalLength = rawVal.length;
      response.truncatedItems = rawVal.length - maxItems;
    } else if (typeof rawVal === 'string' && rawVal.length > maxChars) {
      response.totalChars = rawVal.length;
      response.truncated = true;
    }
    return response;
  }

  async handleExecutePageTool(tabId: number, args: ToolArgs<'execute_page_tool'>) {
    const action = args.action || (args.toolName ? 'call' : 'list');
    await assertNoSecret(tabId);
    const raw = await runInPageWorld(tabId, runPageTool, action, args.toolName || '', args.arguments || {});
    if (!raw) throw new Error('Failed to inspect or invoke WebMCP page tools');
    if (raw.error !== undefined) throw new Error(raw.error);
    if ('toolName' in raw) {
      return {
        tabId,
        toolName: raw.toolName,
        result: sanitizeJsValue(raw.output),
      };
    }
    return { tabId, ...raw };
  }
}
