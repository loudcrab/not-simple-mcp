import assert from 'node:assert/strict';
import test from 'node:test';
import { WorkflowManager } from '../extension-src/background/workflow-manager.ts';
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

test('a recorded click on a field does not press the button of the same name in a replay', async () => {
  const { call, openTab, pageOf, pressed, save } = browser();
  const tabId = await openTab(SITE);
  pageOf(tabId).document.body.innerHTML = '<input aria-label="Search"><button type="button">Search</button>';
  for (const [tag, status, count, verb] of [['input', 'error', 0, 'open'], ['textarea', 'error', 0, 'open'], ['button', 'ok', 1, 'click']]) {
    const workflowId = await save([{ type: 'click', tag, label: 'Search' }]);
    const out = await call<Run>('workflow_recorder', { action: 'run', workflowId, tabId });
    assert.deepEqual([out.status, pressed()], [status, count], String(tag));
    const { steps } = await call<{ steps: { arguments: object }[] }>('workflow_recorder', { action: 'to_batch', workflowId });
    assert.deepEqual(steps[0].arguments, { instruction: `${verb} Search` });
  }
});

test('the value typed before Enter is recorded before Enter, and once', () => {
  const page = openPage(PAGE, SITE);
  const steps: { type: string; value?: string; key?: string }[] = [];
  page.chrome.runtime.sendMessage = async (message) => void steps.push((message as { step: (typeof steps)[number] }).step);
  // Events made by a test are never trusted, so the recorder runs without that one check.
  const source = String(startWorkflowRecorder);
  assert.equal(source.split('!e.isTrusted').length, 5);
  page.run(source.replaceAll('!e.isTrusted', 'false') as never, 'Recording', '');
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

const CITY = 'input[name="city"]';
const inField = ({ pageOf }: ReturnType<typeof browser>, tabId: number) => (pageOf(tabId).document.querySelector(CITY) as HTMLInputElement).value;

test('a replay without a value for a {{variable}} starts nothing and says what to pass', async () => {
  const env = browser();
  const { call, openTab, save, tabs, commands } = env;
  const tabId = await openTab(SITE);
  const workflowId = await save([{ type: 'key', key: 'Escape' }, { type: 'input', selector: CITY, value: '{{city}}, {{land}}' }]);
  commands.length = 0;
  for (const variables of [undefined, { city: 'Riga' }, { city: 'Riga', land: null }]) {
    await assert.rejects(call('workflow_recorder', { action: 'run', workflowId, tabId, variables }), (err: Error) => /land/.test(err.message) && /variables/.test(err.message) && /\{"(city|land)": "\{\{\1\}\}"\}/.test(err.message));
  }
  assert.deepEqual([commands.length, inField(env, tabId), tabs.size], [0, '', 1]);
  // A text that really has {{city}} in it.
  const { status } = await call<Run>('workflow_recorder', { action: 'run', workflowId, tabId, variables: { city: '{{city}}', land: 'LV' } });
  assert.deepEqual([status, inField(env, tabId)], ['ok', '{{city}}, LV']);
});

test('a {{variable}} in the address a replay opens is filled in', async () => {
  const { call, save, tabs } = browser();
  const run = async (args: object) => {
    const { tabId, results } = await call<Run & { tabId: number; results: { url?: string }[] }>('workflow_recorder', { action: 'run', ...args });
    return [tabs.get(tabId)?.url, results[0]?.url];
  };
  const workflowId = await save([{ type: 'navigate', url: `${SITE}{{id}}` }]);
  assert.deepEqual(await run({ workflowId, variables: { id: 42 } }), [`${SITE}42`, `${SITE}42`]);
  assert.deepEqual(await run({ workflowId, startUrl: `${SITE}other/{{n}}`, variables: { n: 7 } }), [`${SITE}other/7`, `${SITE}other/7`]);
  const open = tabs.size;
  await assert.rejects(call('workflow_recorder', { action: 'run', workflowId }), /id/);
  assert.equal(tabs.size, open);
});

test('a workflow that needs a value is not scheduled, because a schedule has none to give', async () => {
  const { call, save, workflows } = browser();
  const workflowId = await save([{ type: 'navigate', url: `${SITE}{{id}}` }, { type: 'key', key: 'Enter' }]);
  await assert.rejects(call('workflow_recorder', { action: 'schedule', workflowId }), /id/);
  assert.equal(workflows.schedules.size, 0);
  await call('workflow_recorder', { action: 'schedule', workflowId, startUrl: SITE });
  assert.equal(workflows.schedules.size, 1);
});

test('a batch and an exported test say which values are still to be put in', async () => {
  const { call, save } = browser();
  const note = async (action: string, workflowId: string) => (await call<{ note?: string }>('workflow_recorder', { action, workflowId })).note;
  const withVariable = await save([{ type: 'input', selector: CITY, value: '{{city}}' }]);
  const without = await save([{ type: 'input', selector: CITY, value: 'Riga' }]);
  for (const action of ['to_batch', 'export_playwright']) {
    assert.match((await note(action, withVariable)) ?? '', /\{\{city\}\}/);
    assert.equal(await note(action, without), undefined);
  }
});

test('a recording that the page cannot take part in is an error and leaves nothing behind', async () => {
  const { call, openTab, fake, workflows, areas } = browser();
  const tabId = await openTab(SITE);
  const { executeScript } = fake.scripting;
  fake.scripting.executeScript = async () => { throw new Error('Cannot access contents of the page.'); };
  await assert.rejects(call('workflow_recorder', { action: 'start', tabId }), /Cannot access contents/);
  fake.scripting.executeScript = executeScript;
  assert.equal(workflows.activeRecordings.size, 0);
  assert.deepEqual(areas.session.nsmRecordings, []);
  await call('workflow_recorder', { action: 'start', tabId });
  assert.equal(workflows.activeRecordings.size, 1);
});

test('an agent neither replaces nor stops a recording that somebody else has started on its tab', async () => {
  const { call, openTab, workflows, pageOf } = browser();
  const tabId = await openTab(SITE);
  await workflows.startRecording(tabId, { name: 'of the person' });
  await workflows.recordIncomingStep(tabId, { type: 'click', selector: '#a', label: 'One' } as never);
  await assert.rejects(call('workflow_recorder', { action: 'start', tabId }), (err: Error) => /already/.test(err.message) && !err.message.includes('of the person'));
  for (const args of [{ action: 'stop', save: false }, { action: 'stop' }, { action: 'pause' }, { action: 'resume' }]) {
    await assert.rejects(call('workflow_recorder', { ...args, tabId }), /somebody else/i, JSON.stringify(args));
  }
  assert.ok(pageOf(tabId).document.getElementById('nsm-recording'));
  const { workflow } = await workflows.stopRecording(tabId);
  assert.deepEqual([workflow.name, workflow.steps.map((s) => s.type)], ['of the person', ['navigate', 'click']]);
});

test('a second start keeps the steps of the first, and after a stop a new one begins', async () => {
  const { call, openTab, workflows } = browser();
  const tabId = await openTab(SITE);
  await call('workflow_recorder', { action: 'start', tabId, name: 'one' });
  await workflows.recordIncomingStep(tabId, { type: 'click', selector: '#a', label: 'One' } as never);
  await assert.rejects(call('workflow_recorder', { action: 'start', tabId, name: 'two' }), /already.*stop/i);
  const { workflow } = await call<{ workflow: { name: string; steps: object[] } }>('workflow_recorder', { action: 'stop', tabId });
  assert.deepEqual([workflow.name, workflow.steps.length], ['one', 2]);
  await call('workflow_recorder', { action: 'start', tabId, name: 'two' });
  assert.equal(workflows.activeRecordings.get(tabId)?.name, 'two');
});

test('a workflow needs steps or an address to open', async () => {
  const { call, workflows } = browser();
  for (const steps of [undefined, []]) await assert.rejects(call('workflow_recorder', { action: 'save', name: 'Empty', steps }), /steps.*startUrl/);
  assert.equal(workflows.workflows.size, 0);
  await call('workflow_recorder', { action: 'save', name: 'Open', startUrl: SITE });
  const { status } = await call<Run>('workflow_recorder', { action: 'run', name: 'Open' });
  assert.equal(status, 'ok');
});

test('a secret is left out of every recording, and an older one that has the word [REDACTED] in its place types nothing', async () => {
  const env = browser();
  const { call, openTab, workflows, areas, pageOf } = env;
  areas.local.nsmWorkflows = [{ id: 'old', name: 'Old', steps: [{ type: 'input', selector: CITY, label: 'city', value: '[REDACTED]' }, { type: 'input', selector: CITY, value: 'Riga' }, { type: 'input', selector: CITY, label: 'city', value: '[REDACTED]' }] }];
  const tabId = await openTab(SITE);
  const listeners = new Map<string, (event: object) => void>();
  const { document, chrome } = pageOf(tabId);
  document.addEventListener = (type: string, listener: never) => void listeners.set(type, listener);
  chrome.runtime.sendMessage = async (m) => void (await workflows.recordIncomingStep(tabId, (m as { step: never }).step));
  // The option of earlier versions changes nothing.
  await call('workflow_recorder', { action: 'start', tabId, name: 'w', skipSensitiveInputs: false });
  const field = document.querySelector(CITY) as HTMLInputElement;
  Object.assign(field, { type: 'password', value: 'made-up-phrase' });
  listeners.get('change')?.({ isTrusted: true, target: field });
  const { workflow } = await call<{ workflow: { id: string; steps: { leftOut?: boolean; value?: string }[] } }>('workflow_recorder', { action: 'stop', tabId });
  assert.deepEqual([workflow.steps.at(-1)?.leftOut, workflow.steps.at(-1)?.value], [true, undefined]);
  for (const [workflowId, statuses, kept] of [[workflow.id, ['ok', 'skipped'], 'made-up-phrase'], ['old', ['skipped', 'ok', 'skipped'], 'Riga']] as const) {
    const out = await call<Run & { note?: string }>('workflow_recorder', { action: 'run', workflowId, tabId });
    assert.deepEqual([out.results.map((r) => r.status), inField(env, tabId)], [statuses, kept]);
    assert.match(out.note ?? '', /secret/);
    for (const action of ['to_batch', 'export_playwright', 'get']) assert.doesNotMatch(JSON.stringify(await call('workflow_recorder', { action, workflowId })), /REDACTED|made-up/, action);
  }
});

test('a recording of an earlier version is loaded without the names that are values, and a workflow of an agent stays as it is', async () => {
  const env = browser();
  const { call, areas, save, workflows } = env;
  const recorded = { url: SITE, ts: 1, coordinate: [5, 5], label: 'made-up-1' };
  const typed = { ...recorded, type: 'input', value: '[REDACTED]', description: 'Fill "made-up-1" with "[REDACTED]"' };
  const clicked = { ...recorded, type: 'click', tag: 'input', description: 'Click "made-up-1"' };
  const steps = [
    { type: 'navigate', url: SITE, ts: 1 },
    { ...clicked, selector: '#password' },
    { ...typed, selector: '#password' },
    // Known as a secret only by the other step.
    { ...clicked, selector: '#field_7' },
    { ...typed, selector: '#field_7' },
    { ...typed, selector: '#pin > div > input:nth-of-type(2)', value: 'made-up-1' },
    { ...recorded, type: 'click', tag: 'button', selector: '#reset-password', label: 'Reset password' },
    { ...recorded, type: 'input', selector: '#remember-password', label: 'on', value: true },
    { ...recorded, type: 'input', selector: '#city', label: 'City', value: 'Riga' },
    // Put in by an agent in place of what was left out.
    { ...recorded, type: 'input', selector: '#token', label: 'Token', value: '{{token}}' },
    // The name of a cookie, and in a form that of a meeting.
    { ...recorded, type: 'input', selector: '#session', label: 'Session', value: 'Morning' },
    // Only the label says it.
    { ...recorded, type: 'input', selector: '#field_8', label: 'Код из СМС', value: 'made-up-1' },
    { ...recorded, type: 'input', selector: '#field_9', label: 'Card number', value: 'made-up-1' },
  ];
  areas.local.nsmWorkflows = [{ id: 'old', name: 'Old', startUrl: SITE, steps }];
  const tabId = await env.openTab(SITE);
  for (const args of [{ action: 'get' }, { action: 'to_batch' }, { action: 'export_playwright' }, { action: 'run', tabId, variables: { token: 'x' } }]) {
    const shown = JSON.stringify(await call('workflow_recorder', { ...args, workflowId: 'old' }));
    assert.doesNotMatch(shown, /made-up/, args.action);
  }
  const kept = workflows.workflows.get('old')?.steps ?? [];
  assert.deepEqual(kept.map((s) => [s.leftOut, s.label]).slice(1), [
    [undefined, undefined], [true, undefined], [undefined, undefined], [true, undefined], [true, undefined],
    [undefined, 'Reset password'], [undefined, 'on'], [undefined, 'City'], [undefined, undefined], [undefined, 'Session'],
    [true, undefined], [true, undefined],
  ]);
  assert.deepEqual([kept[7].value, kept[9].value, kept[10].value], [true, '{{token}}', 'Morning']);

  // The service worker starts again.
  const own = [{ type: 'input', selector: '#password', label: 'Password', value: 'of-the-agent' }, { type: 'input', selector: '#password', label: 'Password', leftOut: true, ts: 1 }];
  const id = await save(own);
  const again = new WorkflowManager();
  await again.init();
  assert.deepEqual(again.workflows.get(id)?.steps, own);
});

test('a recording that could not go on after a change of the page says where, when it is stopped', async () => {
  const { call, openTab, fake, tabs, workflows } = browser();
  const tabId = await openTab(SITE);
  const { executeScript } = fake.scripting;
  const goTo = async (url: string, { isClosed = false, leavesAtOnce = false } = {}) => {
    Object.assign(tabs.get(tabId) as object, { url });
    if (isClosed) fake.scripting.executeScript = async () => { throw new Error('Cannot access contents of the page.'); };
    const done = workflows.onTabNavigated(tabId, url);
    if (leavesAtOnce) Object.assign(tabs.get(tabId) as object, { url: SITE });
    await done;
    fake.scripting.executeScript = executeScript;
  };
  const record = async (...pages: Parameters<typeof goTo>[]) => {
    await call('workflow_recorder', { action: 'start', tabId });
    for (const page of pages) await goTo(...page);
    return call<{ note?: string; workflow: { steps: { url: string }[] } }>('workflow_recorder', { action: 'stop', tabId });
  };
  const closed = 'https://closed.example/';
  const { note, workflow } = await record([closed, { isClosed: true }], [`${SITE}next`]);
  assert.match(note ?? '', /https:\/\/closed\.example\/.*Cannot access contents/);
  assert.doesNotMatch(note ?? '', /next/);
  assert.deepEqual(workflow.steps.map((s) => s.url).slice(1), [closed, `${SITE}next`]);
  assert.equal((await record([`${SITE}next`])).note, undefined);
  assert.equal((await record([closed, { isClosed: true, leavesAtOnce: true }])).note, undefined, 'a page on the way to another one');
});

test('a recording goes on after a pause also on a page that was opened meanwhile', async () => {
  const { call, openTab, fake, workflows, pageOf } = browser();
  const tabId = await openTab(SITE);
  const listeners: ((event: object) => void)[] = [];
  const goTo = async (url: string) => {
    await fake.tabs.update(tabId, { url });
    const { document, chrome } = pageOf(tabId);
    listeners.length = 0;
    document.addEventListener = (type: string, listener: never) => void (type === 'click' && listeners.push(listener));
    chrome.runtime.sendMessage = async (m) => void (await workflows.recordIncomingStep(tabId, (m as { step: never }).step));
    await workflows.onTabNavigated(tabId, url);
  };
  const press = () => listeners.forEach((click) => click({ isTrusted: true, target: pageOf(tabId).document.querySelector('[data-testid="save"]') }));
  const resume = () => call<{ status: string; stepCount: number; note?: string }>('workflow_recorder', { action: 'resume', tabId });
  const record = async (...pages: string[]) => {
    await goTo(SITE);
    await call('workflow_recorder', { action: 'start', tabId });
    await call('workflow_recorder', { action: 'pause', tabId });
    for (const url of pages) await goTo(url);
    press();
    const resumed = await resume();
    await resume();
    press();
    const { workflow } = await call<{ workflow: { steps: { type: string; url: string }[] } }>('workflow_recorder', { action: 'stop', tabId });
    return { resumed, steps: workflow.steps.map((s) => `${s.type} ${s.url}`) };
  };
  const next = `${SITE}next`;
  assert.deepEqual(await record(next), { resumed: { status: 'recording', tabId, stepCount: 2 }, steps: [`navigate ${SITE}`, `navigate ${next}`, `click ${next}`] });
  assert.deepEqual((await record(next, SITE)).steps, [`navigate ${SITE}`, `click ${SITE}`], 'back on the first page');
  assert.deepEqual((await record()).steps, [`navigate ${SITE}`, `click ${SITE}`], 'the same page');

  await call('workflow_recorder', { action: 'start', tabId });
  await call('workflow_recorder', { action: 'pause', tabId });
  await goTo(next);
  fake.scripting.executeScript = async () => { throw new Error('Cannot access contents of the page.'); };
  const { status, note } = await resume();
  assert.equal(status, 'recording');
  assert.match(note ?? '', /https:\/\/a\.example\/next.*Cannot access contents/);
});
