import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { NsmError } from '../../../protocol/errors.ts';
import { beforeAgentCode, noteAgentCode } from '../page-marks.ts';
import { isOnSite, siteInTab } from './on-site.ts';
import type { CdpSession } from './session.ts';
import { syntaxError } from './syntax.ts';

interface Logpoint {
  id: string;
  breakpointId: string;
  /** It logs on the pages of this site only. */
  site: string;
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
    session.held.register('logpoints', this.logpoints);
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
    // Without it a `debugger;` of the page stops the page, and nothing here lets it go on. Logpoints still log.
    await this.session.sendCommand(tabId, 'Debugger.setSkipAllPauses', { skip: true });

    const escapedPat = String(urlPattern)
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    const urlRegex = `.*${escapedPat}.*`;
    const zeroBasedLine = Math.max(0, Math.floor(lineNumber) - 1);
    const label = `[NSM Logpoint ${urlPattern}:${lineNumber}]`;
    const logCall = `(console.log(${JSON.stringify(label)}, (${cleanExpr})), false)`;
    const site = await siteInTab(tabId);
    const condition = `(${isOnSite(site)} && ${cleanCond ? `Boolean(${cleanCond}) && ` : ''}${logCall})`;

    // Chrome takes any text as a condition and stays silent when it cannot run it. Each part has to be whole by itself.
    for (const code of [...[cleanExpr, cleanCond].filter(Boolean).map((part) => `[${part}]`), condition]) {
      const problem = await syntaxError(this.session, tabId, code);
      // Private fields are allowed at a breakpoint, but not in a separate script.
      if (problem && !/private field/i.test(problem)) {
        throw new NsmError('INVALID_ARGS', `The logpoint ${cleanCond ? 'condition or expression' : 'expression'} cannot run: ${problem}`);
      }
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
      site,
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
    if (tabMap.size === 0) this.logpoints.delete(tabId);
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
