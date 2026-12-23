import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { beforeAgentCode, noteAgentCode } from '../page-marks.ts';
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

    await beforeAgentCode(tabId);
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

    const bp = await this.session.sendCommand<{ breakpointId: string; locations?: unknown[] }>(tabId, 'Debugger.setBreakpointByUrl', {
      lineNumber: zeroBasedLine,
      columnNumber: Math.max(0, Number(columnNumber || 0)),
      urlRegex,
      condition,
    });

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
      resolvedLocations: bp.locations || [],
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
    await noteAgentCode(tabId);
    await this.session.sendCommand(tabId, 'Debugger.removeBreakpoint', {
      breakpointId: entry.breakpointId,
    }).catch(() => {});
    return { removed: logpointId, remaining: tabMap.size };
  }

  async clearLogpoints(tabId: number) {
    const tabMap = this.logpoints.get(tabId);
    if (!tabMap || tabMap.size === 0) return { cleared: 0 };
    const count = tabMap.size;
    await noteAgentCode(tabId);
    for (const entry of tabMap.values()) {
      await this.session.sendCommand(tabId, 'Debugger.removeBreakpoint', {
        breakpointId: entry.breakpointId,
      }).catch(() => {});
    }
    this.logpoints.delete(tabId);
    return { cleared: count };
  }
}
