import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { NsmError } from '../../../protocol/errors.ts';
import type { CdpSession } from './session.ts';

interface Logpoint {
  id: string;
  breakpointId: string;
  urlPattern: string;
  lineNumber: number;
  columnNumber: number;
  expression: string;
  resolvedLocations: unknown[];
}

/** Breakpoints that log instead of pausing. */
export class Logpoints {
  private readonly session: CdpSession;
  private readonly logpoints = new Map<number, Map<string, Logpoint>>();
  private logpointCounter = 0;

  constructor(session: CdpSession) {
    this.session = session;
    session.onTabClosed((tabId) => this.logpoints.delete(tabId));
  }

  async addLogpoint(
    tabId: number,
    {
      urlPattern,
      lineNumber,
      columnNumber = 0,
      expression,
      condition: userCondition,
    }: Partial<ToolArgs<'set_logpoints'>> = {}
  ) {
    if (!urlPattern) throw new Error('urlPattern (e.g. "FilterStore.ts" or "app.js") is required');
    if (typeof lineNumber !== 'number' || lineNumber < 1) {
      throw new Error('lineNumber (1-based line number) is required');
    }
    const cleanExpr = String(expression || '').trim();
    if (!cleanExpr) throw new Error('expression (e.g. "{ query, items: items.length }") is required');
    const cleanCond = String(userCondition || '').trim();

    await this.session.ensureAttached(tabId);
    await this.session.sendCommand(tabId, 'Debugger.enable', {});

    const escapedPat = String(urlPattern)
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    const urlRegex = `.*${escapedPat}.*`;
    const zeroBasedLine = Math.max(0, Math.floor(lineNumber) - 1);
    const label = `[NSM Logpoint ${urlPattern}:${lineNumber}]`;
    const logCall = `(console.log(${JSON.stringify(label)}, (${cleanExpr})), false)`;
    const condition = cleanCond ? `(Boolean(${cleanCond}) && ${logCall})` : logCall;

    // Chrome takes any text as a condition and stays silent when it cannot run it.
    const compiled = await this.session.sendCommand<{ exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
      tabId,
      'Runtime.compileScript',
      { expression: condition, sourceURL: '', persistScript: false }
    );
    const problem = compiled?.exceptionDetails?.exception?.description || compiled?.exceptionDetails?.text;
    // Private fields are allowed at a breakpoint, but not in a separate script.
    if (problem && !/private field/i.test(problem)) {
      throw new NsmError('INVALID_ARGS', `The logpoint ${cleanCond ? 'condition or expression' : 'expression'} cannot run: ${problem}`);
    }

    const bp = await this.session.sendCommand<{ breakpointId: string; locations?: unknown[] }>(tabId, 'Debugger.setBreakpointByUrl', {
      lineNumber: zeroBasedLine,
      columnNumber: Math.max(0, Number(columnNumber || 0)),
      urlRegex,
      condition,
    });

    if (!bp.locations?.length) {
      await this.session.sendCommand(tabId, 'Debugger.removeBreakpoint', { breakpointId: bp.breakpointId }).catch(() => {});
      throw new Error(
        `No loaded script of the tab matches "${urlPattern}" with code at line ${lineNumber}. Check the name and the line, or first open what loads the script; a logpoint stays after a reload.`
      );
    }

    const id = `lp_${++this.logpointCounter}`;
    let tabMap = this.logpoints.get(tabId);
    if (!tabMap) {
      tabMap = new Map();
      this.logpoints.set(tabId, tabMap);
    }
    const entry: Logpoint = {
      id,
      breakpointId: bp.breakpointId,
      urlPattern,
      lineNumber,
      columnNumber: Number(columnNumber || 0),
      expression: cleanExpr,
      resolvedLocations: bp.locations,
    };
    tabMap.set(id, entry);
    return entry;
  }

  listLogpoints(tabId: number) {
    const tabMap = this.logpoints.get(tabId);
    return tabMap ? Array.from(tabMap.values()) : [];
  }

  async removeLogpoint(tabId: number, logpointId: string) {
    const tabMap = this.logpoints.get(tabId);
    if (!tabMap) return { removed: 0 };
    const entry = tabMap.get(logpointId);
    if (!entry) throw new Error(`Logpoint '${logpointId}' not found on tab ${tabId}`);
    tabMap.delete(logpointId);
    await this.session.sendCommand(tabId, 'Debugger.removeBreakpoint', {
      breakpointId: entry.breakpointId,
    }).catch(() => {});
    return { removed: logpointId, remaining: tabMap.size };
  }

  async clearLogpoints(tabId: number) {
    const tabMap = this.logpoints.get(tabId);
    if (!tabMap || tabMap.size === 0) return { cleared: 0 };
    const count = tabMap.size;
    for (const entry of tabMap.values()) {
      await this.session.sendCommand(tabId, 'Debugger.removeBreakpoint', {
        breakpointId: entry.breakpointId,
      }).catch(() => {});
    }
    this.logpoints.delete(tabId);
    return { cleared: count };
  }
}
