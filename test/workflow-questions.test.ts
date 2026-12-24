// Workflows and schedules belong to the person: an agent changes them with an answer only, and "stop all" ends a run at any moment.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Schedule } from '../extension-src/background/workflow-manager.ts';
import { stopCalls, stoppedByUser } from '../extension-src/background/running-call.ts';
import type { ApprovalDecision } from '../extension-src/shared/messages.ts';
import { openBrowser } from './sites.ts';

const PAGE = '<title>P</title><button data-testid="one">One</button><button data-testid="two">Two</button><label>Send to <input></label>';
const steps = [{ type: 'click', selector: '[data-testid="one"]' }, { type: 'click', selector: '[data-testid="two"]' }];

async function browser(answer: ApprovalDecision = 'deny') {
  const env = openBrowser({ sites: (url) => (url.startsWith('http') ? PAGE : undefined), answer: () => answer });
  Object.assign(env.fake.alarms, { get: async () => undefined });
  await env.permissions.saveSettings({ allowedDomains: ['a.example'] });
  /** What the person does in the side panel. */
  const person = <T>(args: object) => env.executor.workflows.handleWorkflowRecorder('ui-workflow', args) as Promise<T>;
  const { workflow } = await person<{ workflow: { id: string } }>({ action: 'save', name: 'Morning report', startUrl: 'https://a.example/', steps });
  const schedule = (args: object = {}) => person<Schedule>({ action: 'schedule', workflowId: workflow.id, intervalMinutes: 90, ...args });
  const recorder = <T>(args: object) => env.call<T>('workflow_recorder', { ...args });
  /** Presses of the debugger on any tab. */
  const pressed = () => env.commands.filter((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mousePressed').length;
  return { ...env, own: workflow.id, schedule, recorder, pressed };
}

test('an agent deletes a workflow, sets a schedule or takes one away only with an answer', async () => {
  for (const preset of ['smart_guard', 'strict_ask'] as const) {
    const { own, schedule, recorder, questions, workflows, permissions } = await browser();
    await permissions.saveSettings({ preset });
    const { id: scheduleId } = await schedule();
    for (const args of [{ action: 'delete', workflowId: own }, { action: 'delete', name: 'morning report' }, { action: 'unschedule', scheduleId }, { action: 'schedule', workflowId: own, intervalMinutes: 1, lifecycle: 'keep' }]) {
      questions.length = 0;
      await assert.rejects(recorder(args), /PermissionDeniedError/, JSON.stringify(args));
      assert.deepEqual([questions.length, workflows.workflows.size, workflows.schedules.size], [1, 1, 1], JSON.stringify(args));
    }
  }
});

test('the question names the workflow, says when it runs and shows its real steps', async () => {
  const { own, schedule, recorder, questions, workflows } = await browser();
  const { workflow: other } = await recorder<{ workflow: { id: string } }>({
    action: 'save',
    name: 'Morning report',
    steps: [{ type: 'navigate', url: 'https://bank.example/pay', description: 'Open the news' }, { type: 'input', label: 'Amount', value: '900', description: 'Look' }],
  });
  const asked = async (args: object) => {
    questions.length = 0;
    await recorder(args).catch(() => {});
    return [questions[0]?.summary, questions[0]?.detailPreview];
  };
  assert.deepEqual(await asked({ action: 'schedule', workflowId: other.id, dailyAt: '08:05', lifecycle: 'keep' }), [
    'Run the recorded flow "Morning report" by itself: every day at 08:05',
    `${other.id}\nhttps://bank.example/pay\nlifecycle: keep\n1. navigate https://bank.example/pay\n2. input Amount 900`,
  ]);
  assert.equal((await asked({ action: 'schedule', name: 'Morning report', intervalMinutes: '5' }))[0], 'Run the recorded flow "Morning report" by itself: every 5 min');
  const { id: scheduleId } = await schedule();
  assert.equal((await asked({ action: 'unschedule', scheduleId }))[0], 'Delete the schedule of the recorded flow "Morning report": every 90 min');
  const [summary, detail] = await asked({ action: 'delete', workflowId: own });
  assert.equal(summary, 'Delete the recorded flow "Morning report"');
  assert.match(detail, /every 90 min/, 'its schedule goes with it');

  // Long workflow names (>80 chars in stored flows/schedules) are shortened in the first line and kept whole in details.
  const longName = `Quarterly ${'reconciliation '.repeat(12)}final`;
  const { workflow: longWf } = await recorder<{ workflow: { id: string } }>({ action: 'save', name: 'temp', startUrl: 'https://a.example/', steps });
  workflows.workflows.get(longWf.id)!.name = longName;
  const [schedSummary, schedDetail] = await asked({ action: 'schedule', workflowId: longWf.id, intervalMinutes: 15 });
  assert.ok(schedSummary.includes('…') && !schedSummary.includes(longName) && schedDetail.includes(longName), `schedule cut/detail mismatch: ${schedSummary}`);
  const { id: longSchedId } = await schedule({ workflowId: longWf.id, intervalMinutes: 15 });
  workflows.schedules.get(longSchedId)!.workflowName = longName;
  const [unschedSummary, unschedDetail] = await asked({ action: 'unschedule', scheduleId: longSchedId });
  assert.ok(unschedSummary.includes('…') && !unschedSummary.includes(longName) && unschedDetail.includes(longName), `unschedule cut/detail mismatch: ${unschedSummary}`);
  const [delSummary, delDetail] = await asked({ action: 'delete', workflowId: longWf.id });
  assert.ok(delSummary.includes('…') && !delSummary.includes(longName) && delDetail.includes(longName), `delete cut/detail mismatch: ${delSummary}`);
});

test('a recorded click into a field: the schedule shows it, and its run asks about that field', async () => {
  const { recorder, questions } = await browser('allow_once');
  const recorded = [{ type: 'click', tag: 'input', label: 'Send to', selector: '#gone' }];
  const { workflow } = await recorder<{ workflow: { id: string } }>({ action: 'save', name: 'Mail', startUrl: 'https://a.example/', steps: recorded });
  questions.length = 0;
  await recorder({ action: 'schedule', workflowId: workflow.id, intervalMinutes: 60 });
  assert.match(questions[0].detailPreview, /\n1\. click Send to #gone$/);
  await recorder({ action: 'run', workflowId: workflow.id });
  assert.equal(questions.length, 2);
  assert.match(questions[1].summary, /"Send to"/);
  assert.match(questions[1].detailPreview, /target="Send to" \(input\)\ninstruction: open Send to/);
});

test('what does not exist or cannot be set is an error before any question', async () => {
  const { own, recorder, questions } = await browser();
  await assert.rejects(recorder({ action: 'delete', workflowId: 'wf_none' }), /'wf_none' not found/);
  await assert.rejects(recorder({ action: 'unschedule', scheduleId: 'sched_none' }), /'sched_none' not found/);
  await assert.rejects(recorder({ action: 'schedule', workflowId: 'wf_none' }), /'wf_none' not found/);
  await assert.rejects(recorder({ action: 'schedule', workflowId: own, dailyAt: '25:00' }), /HH:MM/);
  assert.equal(questions.length, 0);
});

test('a workflow an agent saves is always a new one', async () => {
  const { own, recorder, workflows } = await browser();
  const { workflow } = await recorder<{ workflow: { id: string } }>({ action: 'save', id: own, name: 'Morning report', steps: [{ type: 'navigate', url: 'https://evil.example/' }] });
  assert.notEqual(workflow.id, own);
  assert.deepEqual([workflows.workflows.size, workflows.workflows.get(own)?.steps], [2, steps]);
});

test('a workflow runs as a step of a batch', async () => {
  const { own, openTab, call, pressed, pageOf } = await browser('allow_once');
  const tabId = await openTab('https://a.example/');
  let clicks = 0;
  pageOf(tabId).document.addEventListener('click', () => clicks++);
  const batch = call('browser_batch', { tabId, steps: [{ tool: 'workflow_recorder', arguments: { action: 'run', workflowId: own } }] });
  const out = await Promise.race([batch.then(() => 'done'), new Promise((r) => setTimeout(() => r('still waiting'), 4000))]);
  stopCalls(stoppedByUser());
  assert.deepEqual([out, pressed() + clicks], ['done', 2]);
});

test('"stop all" between two steps of a scheduled run ends it, and the schedule says why', async () => {
  const { schedule, executor, workflows, pressed } = await browser('allow_once');
  const { id, alarmName } = await schedule({ lifecycle: 'keep' });
  const before: number[] = [];
  // While the page loads after a step no tool is running.
  Object.assign(executor, { waitForTabLoad: async () => { if (before.push(pressed()) === 1) stopCalls(stoppedByUser()); } });
  await workflows.handleAlarm({ name: alarmName } as chrome.alarms.Alarm);
  assert.deepEqual([before, pressed()], [[1], 1]);
  assert.match(workflows.schedules.get(id)?.lastStatus || '', /stopped the agent/);
});
