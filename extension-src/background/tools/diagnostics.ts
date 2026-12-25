import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { tellPage } from '../to-page.ts';
import type { ToolContext } from './context.ts';
import { ensureVisualIndicator } from './page-scripts.ts';
import type { ReadTools } from './read.ts';

export class DiagnosticsTools {
  constructor(
    private readonly ctx: ToolContext,
    private readonly read: ReadTools
  ) {}

  async handleSetLogpoints(tabId: number, args: ToolArgs<'set_logpoints'>) {
    const action = args.action || 'add';
    if (action === 'add') {
      const added = await this.ctx.cdp.addLogpoint(tabId, args);
      return { status: 'logpoint_added', tabId, logpoint: added };
    }
    if (action === 'list') {
      return { tabId, logpoints: this.ctx.cdp.listLogpoints(tabId) };
    }
    if (action === 'remove') {
      if (!args.logpointId) throw new Error('logpointId is required for set_logpoints.remove');
      return this.ctx.cdp.removeLogpoint(tabId, args.logpointId);
    }
    if (action === 'clear') {
      return this.ctx.cdp.clearLogpoints(tabId);
    }
    throw new Error(`Unknown set_logpoints action: ${action}`);
  }

  handleWipeLogs(sessionId: string, tabId: number, args: ToolArgs<'wipe_logs'>) {
    const cdpCleared = this.ctx.cdp.wipeLogs(tabId, {
      clearConsole: args.clearConsole !== false,
      clearNetwork: args.clearNetwork !== false,
      clearDialogs: args.clearDialogs !== false,
      preserveLog: args.preserveLog,
    });
    const traceCleared = args.clearTraces ? this.ctx.traces.clear(sessionId).cleared : 0;
    if (args.clearSnapshotCache) {
      this.read.forgetSnapshot(tabId);
    }
    return {
      status: 'wiped',
      ...cdpCleared,
      traceSpansCleared: traceCleared,
    };
  }

  /** wipe_logs without a tab. */
  wipeSessionTraces(sessionId: string, args: ToolArgs<'wipe_logs'>) {
    if (!args.clearTraces) {
      throw new NsmError('INVALID_ARGS', 'wipe_logs needs tabId, or clearTraces: true to clear the trace of the session. Nothing was cleared.');
    }
    const { cleared } = this.ctx.traces.clear(sessionId);
    return { status: 'wiped', scope: 'session', traceSpansCleared: cleared };
  }

  async handleSessionTrace(sessionId: string, args: ToolArgs<'session_trace'>) {
    const action = args.action || 'export_jsonl';
    if (args.allSessions || (args.targetSessionId && args.targetSessionId !== sessionId)) {
      throw new NsmError('INVALID_ARGS', 'InvalidArgsError: session_trace: only the calls of your own session are available. The user can export all of them in the side panel.');
    }

    if (action === 'toggle_pill') {
      this.ctx.traces.showTracePill = Boolean(args.enabled);
      if (typeof args.tabId === 'number' && typeof chrome !== 'undefined') {
        await ensureVisualIndicator(args.tabId);
        const shownOnPage = await tellPage(args.tabId, {
          type: 'UPDATE_TRACE_PILL',
          visible: this.ctx.traces.showTracePill,
          spanCount: this.ctx.traces.getSpans({ sessionId }).length,
        });
        if (!shownOnPage) return { showTracePill: this.ctx.traces.showTracePill, shownOnPage };
      }
      return { showTracePill: this.ctx.traces.showTracePill };
    }

    if (action === 'clear') {
      return this.ctx.traces.clear(sessionId);
    }

    if (action === 'list_spans') {
      const spans = this.ctx.traces.getSpans({ sessionId, limit: args.limit || 100 });
      return { count: spans.length, spans };
    }

    return this.ctx.traces.exportJsonl({ sessionId, limit: args.limit || 1000 });
  }
}
