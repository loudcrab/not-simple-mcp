import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { assertAllowed, type SessionCall } from '../dispatch.ts';
import { activeTab } from '../own-windows.ts';
import type { RunningCall } from '../running-call.ts';
import { leftOutNote, variablesNote } from '../workflow-manager.ts';
import type { ToolContext } from './context.ts';

export class WorkflowTools {
  constructor(private readonly ctx: ToolContext) {}

  async runWorkflowRecorder(args: ToolArgs<'workflow_recorder'>, { sessionId, call }: SessionCall) {
    const tabId = await this.ownTab(sessionId, args);
    const perm = await this.ctx.permissions.checkToolPermission(sessionId, tabId, 'workflow_recorder', null, args, { call });
    assertAllowed(perm);
    const out = await this.handleWorkflowRecorder(sessionId, { ...args, tabId }, call);
    if (!('activeRecordings' in out && out.activeRecordings)) return out;
    return { ...out, activeRecordings: out.activeRecordings.filter((r) => r.sessionId === sessionId) };
  }

  /** The tab an agent may record or replay in: one of its session. The person's own panel does not come through here. */
  private async ownTab(sessionId: string, args: ToolArgs<'workflow_recorder'>): Promise<number | undefined> {
    const tabId = args.tabId == null ? undefined : Number(args.tabId);
    const action = args.action || 'list';
    const controls = ['pause', 'resume', 'stop'].includes(action);
    const recordings = this.ctx.workflows.getActiveRecordings();
    if (controls) {
      const own = recordings.find((r) => r.sessionId === sessionId && (tabId === undefined || r.tabId === tabId));
      if (own) return own.tabId;
      if (tabId === undefined) throw new Error('No active workflow recording in this session');
    }
    if (action === 'start' && tabId === undefined) {
      throw new NsmError('INVALID_ARGS', 'tabId is required to start a recording: a tab of this session, see tabs_context_mcp');
    }
    if (tabId !== undefined && (controls || action === 'start' || action === 'run')) {
      await this.ctx.tabGroups.assertTabConfinement(sessionId, tabId);
    }
    if (controls && recordings.some((r) => r.tabId === tabId)) {
      throw new Error(`Somebody else has started the recording on tab ${tabId}: it goes on`);
    }
    return tabId;
  }

  async handleWorkflowRecorder(sessionId: string, args: ToolArgs<'workflow_recorder'>, call?: RunningCall) {
    await this.ctx.workflows.init();
    const action = args.action || 'list';

    if (action === 'list') {
      return {
        workflows: Array.from(this.ctx.workflows.workflows.values()).map((w) => ({
          id: w.id,
          name: w.name,
          startUrl: w.startUrl,
          stepCount: w.stepCount,
          updatedAt: w.updatedAt,
        })),
        activeRecordings: this.ctx.workflows.getActiveRecordings(),
        schedules: Array.from(this.ctx.workflows.schedules.values()),
      };
    }

    if (action === 'get') {
      const wf = this.ctx.workflows.findWorkflow(args.workflowId || args.name);
      if (!wf) throw new Error(`Workflow '${args.workflowId || args.name}' not found`);
      return { workflow: wf };
    }

    if (action === 'to_batch') {
      const wf = this.ctx.workflows.findWorkflow(args.workflowId || args.name);
      if (!wf) throw new Error(`Workflow '${args.workflowId || args.name}' not found`);
      const note = [leftOutNote(wf).note, variablesNote(wf)].filter(Boolean).join(' ');
      return { workflowId: wf.id, name: wf.name, steps: this.ctx.workflows.toBrowserBatchSteps(wf), ...(note ? { note } : {}) };
    }

    if (action === 'export_playwright') {
      const wf = this.ctx.workflows.findWorkflow(args.workflowId || args.name);
      if (!wf) throw new Error(`Workflow '${args.workflowId || args.name}' not found`);
      const specCode = this.ctx.workflows.toPlaywrightSpec(wf, {
        testName: args.testName || wf.name,
      });
      const note = variablesNote(wf);
      return {
        workflowId: wf.id,
        name: wf.name,
        framework: 'playwright',
        ...(note ? { note } : {}),
        textContent: specCode,
        specCode,
      };
    }

    if (action === 'save') {
      const wf = await this.ctx.workflows.saveCustomWorkflow(args);
      return { status: 'saved', workflow: wf };
    }

    if (action === 'delete') {
      return this.ctx.workflows.deleteWorkflow(args.workflowId || args.name);
    }

    if (action === 'start') {
      let targetTabId = typeof args.tabId === 'number' ? args.tabId : null;
      if (!targetTabId) {
        targetTabId = (await activeTab())?.id || null;
      }
      if (!targetTabId) throw new Error('tabId or active browser tab is required to start recording');
      return this.ctx.workflows.startRecording(targetTabId, {
        name: args.name,
        sessionId,
      });
    }

    if (action === 'pause' || action === 'resume') {
      let targetTabId = typeof args.tabId === 'number' ? args.tabId : null;
      if (!targetTabId) {
        targetTabId = this.ctx.workflows.getActiveRecordings()[0]?.tabId || null;
      }
      if (!targetTabId) throw new Error('No active workflow recording on tab null');
      return this.ctx.workflows.pauseRecording(targetTabId, action === 'pause');
    }

    if (action === 'stop') {
      let targetTabId = typeof args.tabId === 'number' ? args.tabId : null;
      if (!targetTabId) {
        targetTabId = this.ctx.workflows.getActiveRecordings()[0]?.tabId || null;
      }
      if (!targetTabId) throw new Error('No active workflow recording to stop');
      return this.ctx.workflows.stopRecording(targetTabId, {
        save: args.save !== false,
        name: args.name,
      });
    }

    if (action === 'run') {
      return this.ctx.workflows.runWorkflow(sessionId, args.workflowId || args.name, {
        tabId: args.tabId,
        startUrl: args.startUrl,
        variables: args.variables || {},
        call,
      });
    }

    if (action === 'schedule') {
      return this.ctx.workflows.scheduleWorkflow({
        workflowId: args.workflowId || args.name,
        intervalMinutes: args.intervalMinutes,
        dailyAt: args.dailyAt,
        startUrl: args.startUrl,
        lifecycle: args.lifecycle || 'ephemeral',
      });
    }

    if (action === 'unschedule') {
      return this.ctx.workflows.unscheduleWorkflow(args.scheduleId);
    }

    if (action === 'list_schedules') {
      return { schedules: Array.from(this.ctx.workflows.schedules.values()) };
    }

    throw new Error(`Unknown workflow_recorder action: ${action}`);
  }
}
