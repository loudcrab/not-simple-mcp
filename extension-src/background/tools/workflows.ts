import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { assertAllowed, type SessionCall } from '../dispatch.ts';
import type { RunningCall } from '../running-call.ts';
import type { ToolContext } from './context.ts';

export class WorkflowTools {
  constructor(private readonly ctx: ToolContext) {}

  async runWorkflowRecorder(args: ToolArgs<'workflow_recorder'>, { sessionId, call }: SessionCall) {
    const perm = await this.ctx.permissions.checkToolPermission(sessionId, args.tabId || null, 'workflow_recorder', null, args, { call });
    assertAllowed(perm);
    return this.handleWorkflowRecorder(sessionId, args, call);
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
      return { workflowId: wf.id, name: wf.name, steps: this.ctx.workflows.toBrowserBatchSteps(wf) };
    }

    if (action === 'export_playwright') {
      const wf = this.ctx.workflows.findWorkflow(args.workflowId || args.name);
      if (!wf) throw new Error(`Workflow '${args.workflowId || args.name}' not found`);
      const specCode = this.ctx.workflows.toPlaywrightSpec(wf, {
        testName: args.testName || wf.name,
        framework: args.framework || 'playwright',
      });
      return {
        workflowId: wf.id,
        name: wf.name,
        framework: args.framework || 'playwright',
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
        const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        targetTabId = active?.id || null;
      }
      if (!targetTabId) throw new Error('tabId or active browser tab is required to start recording');
      return this.ctx.workflows.startRecording(targetTabId, {
        name: args.name,
        skipSensitiveInputs: args.skipSensitiveInputs !== false,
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
