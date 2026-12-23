import assert from 'node:assert/strict';
import test from 'node:test';
import { startWorkflowRecorder } from '../extension-src/page/workflow-recorder.ts';
import type { ApprovalDecision } from '../extension-src/shared/messages.ts';
import { openBrowser } from './sites.ts';
import { openPage } from './page.ts';

const SITE = 'https://a.example/';
const PAGE = `<title>Account</title>
  <form><input name="city" value=""><button data-testid="save" type="button">Save</button></form>
  <button data-testid="drop" type="button">Delete account</button>`;

interface Run {
  status: string;
  results: { type: string; status: string; error?: string }[];
}

function browser(answer?: (question: { summary: string }) => ApprovalDecision) {
  const env = openBrowser({ sites: (url) => (url === 'about:blank' ? undefined : PAGE), answer });
  /** The person's own tab, outside every group. */
  const ownerTab = async () => {
    const tab = await env.fake.tabs.create({ url: 'https://owner.example/' });
    Object.assign(env.tabs.get(tab.id as number) as object, { active: true });
    return tab.id as number;
  };
  const pressed = () => env.commands.filter((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mousePressed').length;
  const save = async (steps: object[]) =>
    (await env.call<{ workflow: { id: string } }>('workflow_recorder', { action: 'save', name: 'Flow', steps })).workflow.id;
  return { ...env, ownerTab, pressed, save };
}

test('an agent records in a tab of its session and nowhere else', async () => {
  const { call, openTab, ownerTab, workflows, pageOf } = browser();
  const own = await openTab(SITE);
  const foreign = await ownerTab();
  await assert.rejects(call('workflow_recorder', { action: 'start' }), /tabId/);
  await assert.rejects(call('workflow_recorder', { action: 'start', tabId: foreign }), /TabConfinementError/);
  assert.equal(workflows.activeRecordings.size, 0);
  await call('workflow_recorder', { action: 'start', tabId: own });
  assert.deepEqual([...workflows.activeRecordings.keys()], [own]);
  assert.match(pageOf(own).document.getElementById('nsm-recording')?.textContent || '', /Recording/);
  await call('workflow_recorder', { action: 'stop', tabId: own });
  assert.equal(pageOf(own).document.getElementById('nsm-recording'), null);
});

test('an agent cannot pause, stop or see the recording of someone else', async () => {
  const { call, openTab, workflows, ownerTab, executor } = browser();
  await openTab(SITE);
  await openTab('https://b.example/', 'other');
  const owner = await ownerTab();
  // The person starts it from the side panel, on the tab in front of them.
  await executor.workflows.handleWorkflowRecorder('ui-workflow', { action: 'start' });
  assert.deepEqual([...workflows.activeRecordings.keys()], [owner]);
  for (const action of ['pause', 'resume', 'stop']) {
    await assert.rejects(call('workflow_recorder', { action }, 'other'), /No active workflow recording/);
    await assert.rejects(call('workflow_recorder', { action, tabId: owner }, 'other'), /TabConfinementError/);
  }
  const { activeRecordings } = await call<{ activeRecordings: object[] }>('workflow_recorder', { action: 'list' });
  assert.deepEqual(activeRecordings, []);
  assert.equal(workflows.activeRecordings.get(owner)?.paused, false);
  const stopped = await executor.workflows.handleWorkflowRecorder('ui-workflow', { action: 'stop' });
  assert.equal((stopped as { status: string }).status, 'stopped');
});

test('a replay does not touch a tab the session does not own', async () => {
  const { call, openTab, ownerTab, save, commands } = browser();
  await openTab(SITE);
  const foreign = await ownerTab();
  const workflowId = await save([{ type: 'click', selector: '[data-testid="save"]' }]);
  await assert.rejects(call('workflow_recorder', { action: 'run', workflowId, tabId: foreign }), /TabConfinementError/);
  assert.deepEqual(commands.filter((c) => c.tabId === foreign), []);
});

test('a replay opens no address that is closed to agents', async () => {
  const { call, openTab, save, permissions, tabs } = browser();
  const tabId = await openTab(SITE);
  await permissions.saveSettings({ blockedDomains: ['closed.example'] });
  for (const url of ['https://closed.example/', 'chrome://settings/', 'file:///C:/secrets.txt']) {
    const workflowId = await save([{ type: 'navigate', url }, { type: 'click', selector: '[data-testid="save"]' }]);
    const before = [...tabs.values()].map((t) => t.url);
    const out = await call<Run>('workflow_recorder', { action: 'run', workflowId, tabId }).catch((err: Error) => ({ status: 'error', results: [{ type: 'navigate', status: 'error', error: err.message }] }));
    assert.equal(out.status, 'error', url);
    assert.deepEqual(out.results.map((r) => r.status), ['error']);
    assert.match(out.results[0].error ?? '', /SecurityBlocked/);
    assert.deepEqual([...tabs.values()].map((t) => t.url), before);
  }
});

test('a replayed click on a dangerous button asks, and a refusal stops the replay', async () => {
  const { call, openTab, save, questions, pressed } = browser((q) => (/Delete account/.test(q.summary) ? 'deny' : 'allow_once'));
  const tabId = await openTab(SITE);
  const workflowId = await save([
    { type: 'click', selector: '[data-testid="save"]', label: 'Save' },
    { type: 'click', selector: '[data-testid="drop"]', label: 'Close' },
    { type: 'click', selector: '[data-testid="save"]', label: 'Save' },
  ]);
  const out = await call<Run>('workflow_recorder', { action: 'run', workflowId, tabId });
  assert.ok(questions.some((q) => /Delete account/.test(q.summary)));
  assert.equal(pressed(), 1);
  assert.equal(out.status, 'error');
  assert.deepEqual(out.results.map((r) => r.status), ['ok', 'error']);
});

test('a step whose element is missing is an error', async () => {
  const { call, openTab, save } = browser();
  const tabId = await openTab(SITE);
  for (const step of [
    { type: 'click', selector: '#gone' },
    { type: 'input', selector: '#gone', value: 'x' },
  ]) {
    const out = await call<Run>('workflow_recorder', { action: 'run', workflowId: await save([step]), tabId });
    assert.equal(out.status, 'error');
    assert.match(out.results[0].error || '', /#gone/);
  }
  const done = await call<Run>('workflow_recorder', {
    action: 'run',
    workflowId: await save([{ type: 'input', selector: 'input[name="city"]', value: '{{city}}' }]),
    variables: { city: 'Riga' },
    tabId,
  });
  assert.equal(done.status, 'ok');
});

test('steps that would do nothing are refused when saved and fail when stored earlier', async () => {
  const { call, openTab, workflows } = browser();
  const tabId = await openTab(SITE);
  const batchStep = { tool: 'navigate', arguments: { url: SITE } };
  for (const step of [batchStep, { type: 'click' }, { type: 'input', value: 'x' }, { type: 'key' }, { type: 'navigate' }, { type: 'dance' }]) {
    await assert.rejects(call('workflow_recorder', { action: 'save', name: 'Bad', steps: [{ type: 'key', key: 'Enter' }, step] }), /step 2/i);
  }
  assert.equal(workflows.workflows.size, 0);
  workflows.workflows.set('old', { id: 'old', name: 'Old', steps: [batchStep as never] });
  const out = await call<Run>('workflow_recorder', { action: 'run', workflowId: 'old', tabId });
  assert.equal(out.status, 'error');
  await assert.rejects(call('workflow_recorder', { action: 'to_batch', workflowId: 'old' }), /step 1/i);
});

test('a batch made of a workflow fills by selector with form_input', async () => {
  const { call, save } = browser();
  const workflowId = await save([{ type: 'input', selector: '#city', value: 'Riga' }]);
  const { steps } = await call<{ steps: object[] }>('workflow_recorder', { action: 'to_batch', workflowId });
  assert.deepEqual(steps, [{ tool: 'form_input', arguments: { selector: '#city', value: 'Riga' } }]);
});

test('the value typed before Enter is recorded before Enter, and once', () => {
  const page = openPage(PAGE, SITE);
  const steps: { type: string; value?: string; key?: string }[] = [];
  Object.assign(page.window, { chrome: { runtime: { sendMessage: async (m: { step: (typeof steps)[number] }) => void steps.push(m.step) } } });
  // Events made by a test are never trusted, so the recorder runs without that one check.
  const source = String(startWorkflowRecorder);
  assert.equal(source.split('!e.isTrusted').length, 5);
  page.window.eval(`(${source.replaceAll('!e.isTrusted', 'false')})(true, 'Recording')`);
  const input = page.document.querySelector('input') as HTMLInputElement;
  const { Event, KeyboardEvent, MouseEvent } = page.window;
  const enter = () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

  input.value = 'Riga';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  enter();
  input.dispatchEvent(new Event('change', { bubbles: true }));
  // Enter in a form also "clicks" its button.
  page.document.querySelector('button')?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  enter();
  assert.deepEqual(steps.map((s) => [s.type, s.value ?? s.key]), [['input', 'Riga'], ['key', 'Enter'], ['key', 'Enter']]);
});

test('a time of day that does not exist is refused', async () => {
  const { call, save, workflows } = browser();
  const workflowId = await save([{ type: 'key', key: 'Enter' }]);
  for (const dailyAt of ['99:99', '24:00', '8:5', 'noon']) {
    await assert.rejects(call('workflow_recorder', { action: 'schedule', workflowId, dailyAt }), /HH:MM/);
  }
  assert.equal(workflows.schedules.size, 0);
  await call('workflow_recorder', { action: 'schedule', workflowId, dailyAt: '08:05' });
  assert.equal(workflows.schedules.size, 1);
});

test('a schedule whose alarm is gone gets it back at start, one that has it is left alone', async () => {
  const { fake, areas, workflows } = browser();
  const createdAt = Date.now() - 10 * 60_000;
  const base = { workflowId: 'w', workflowName: 'Flow', lifecycle: 'ephemeral', createdAt, lastRunAt: null, lastStatus: null };
  areas.local.nsmWorkflowSchedules = [
    { ...base, id: 'lost', alarmName: 'nsm-wf-sched:lost', intervalMinutes: 30 },
    { ...base, id: 'overdue', alarmName: 'nsm-wf-sched:overdue', intervalMinutes: 5 },
    { ...base, id: 'daily', alarmName: 'nsm-wf-sched:daily', intervalMinutes: 1440, dailyAt: '08:05' },
    { ...base, id: 'kept', alarmName: 'nsm-wf-sched:kept', intervalMinutes: 30 },
  ];
  const created: Record<string, { when: number; periodInMinutes: number }> = {};
  Object.assign(fake.alarms, {
    get: async (name: string) => (name === 'nsm-wf-sched:kept' ? { name } : undefined),
    create: async (name: string, info: (typeof created)[string]) => void (created[name] = info),
  });
  await workflows.init();
  assert.deepEqual(Object.keys(created), ['nsm-wf-sched:lost', 'nsm-wf-sched:overdue', 'nsm-wf-sched:daily']);
  assert.deepEqual(created['nsm-wf-sched:lost'], { when: createdAt + 30 * 60_000, periodInMinutes: 30 });
  const overdueIn = created['nsm-wf-sched:overdue'].when - Date.now();
  assert.ok(overdueIn > 50_000 && overdueIn <= 60_000, String(overdueIn));
  const next = new Date(created['nsm-wf-sched:daily'].when);
  assert.deepEqual([next.getHours(), next.getMinutes(), next.getTime() > Date.now()], [8, 5, true]);
});

test('a scheduled run that fails is written down as failed', async () => {
  const { call, save, workflows, tabs } = browser();
  const workflowId = await save([{ type: 'navigate', url: SITE }, { type: 'click', selector: '#gone' }]);
  const { id, alarmName } = await call<{ id: string; alarmName: string }>('workflow_recorder', { action: 'schedule', workflowId });
  await workflows.handleAlarm({ name: alarmName } as chrome.alarms.Alarm);
  assert.match(workflows.schedules.get(id)?.lastStatus || '', /^error: step 2/);
  assert.equal(tabs.size, 0);
});
