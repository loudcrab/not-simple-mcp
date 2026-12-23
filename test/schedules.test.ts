// A schedule can be paused, and "Stop all" pauses every one of them.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Schedule } from '../extension-src/background/workflow-manager.ts';
import { settle, startWorker } from './worker.ts';

const { ask, call, fire, fake, alarms, areas, tabs, notifications, restart } = await startWorker();
// Questions belong to other tests.
await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' });

const stored = () => (areas.local.nsmWorkflowSchedules ?? []) as Schedule[];
const listed = async () => (await ask({ type: 'UI_GET_STATE' })).schedules as Schedule[];
const pause = (scheduleId: string, paused: boolean) => ask({ type: 'UI_PAUSE_SCHEDULE', scheduleId, paused });
const rings = (sc: Schedule) => fire('alarms.onAlarm', { name: sc.alarmName }).then(() => settle());
const SITE = 'https://a.example/';
/** The run has ended, or it has opened the page of its first step. */
async function ranOrOpened(id: string) {
  const hasRun = async () => (await listed()).find((sc) => sc.id === id)?.lastRunAt;
  for (let i = 0; i < 250 && !opened.includes(SITE) && !(await hasRun()); i++) await new Promise((r) => setTimeout(r, 20));
}
/** The end of a run is written down. */
async function ended(id: string) {
  for (let i = 0; i < 250 && !stored().find((sc) => sc.id === id)?.lastRunAt; i++) await new Promise((r) => setTimeout(r, 20));
}
const { set } = fake.storage.local;
const fullStorage = () => void (fake.storage.local.set = () => Promise.reject(new Error('Resource::kQuotaBytes quota exceeded')));
const { create: createTab, update: updateTab } = fake.tabs;
/** Addresses the extension has opened, in a new tab or in one it had. */
let opened: (string | undefined)[] = [];

async function schedule(name: string, args: object = { intervalMinutes: 30 }) {
  const { workflow } = await call('me', 'workflow_recorder', { action: 'save', name, steps: [{ type: 'navigate', url: SITE }] });
  return (await call('me', 'workflow_recorder', { action: 'schedule', workflowId: (workflow as { id: string }).id, ...args })) as unknown as Schedule;
}

beforeEach(async () => {
  fake.storage.local.set = set;
  fake.tabs.create = async (props) => (opened.push(props.url), createTab(props));
  fake.tabs.update = async (id, props) => (opened.push(props.url), updateTab(id, props));
  for (const { id } of await listed()) await call('me', 'workflow_recorder', { action: 'unschedule', scheduleId: id });
  notifications.clear();
  opened = [];
});

test('a paused schedule stays in the list and starts nothing, also after a restart, until it is turned on again', async () => {
  const sc = await schedule('hourly');
  assert.equal((await pause(sc.id, true)).ok, true);
  assert.deepEqual([(await listed())[0].paused, stored()[0].paused, alarms.has(sc.alarmName)], [true, true, false]);
  // Chrome had already put this alarm on its way.
  await rings(sc);
  assert.deepEqual([opened, (await listed())[0].lastRunAt], [[], null]);

  await restart();
  await settle();
  assert.deepEqual([(await listed())[0].paused, alarms.has(sc.alarmName)], [true, false]);

  assert.equal((await pause(sc.id, false)).ok, true);
  assert.deepEqual([(await listed())[0].paused, stored()[0].paused], [false, false]);
  assert.equal(alarms.get(sc.alarmName)?.periodInMinutes, 30);
  await rings(sc);
  await ended(sc.id);
  assert.ok(opened.includes(SITE));
  assert.equal((await listed())[0].lastStatus, 'ok');
});

test('a schedule that does not exist cannot be paused', async () => {
  assert.match(String((await pause('sched_gone', true)).error), /sched_gone.*not found/);
});

test('a pause that was not saved is an error, and the schedule goes on', async () => {
  const sc = await schedule('hourly');
  fullStorage();
  assert.match(String((await pause(sc.id, true)).error), /quota exceeded/);
  assert.deepEqual([(await listed())[0].paused ?? false, alarms.has(sc.alarmName)], [false, true]);
});

const waysToStop: Record<string, () => Promise<unknown>> = {
  'the button': () => ask({ type: 'UI_EMERGENCY_STOP' }),
  'the key': () => fire('commands.onCommand', 'emergency-stop-all', undefined),
  'the menu of the page': () => fire('contextMenus.onClicked', { menuItemId: 'nsm-emergency-stop' }, undefined),
};
/** What the person is told: the button has a page for it, the other ways only a notification. */
const said = (reply: unknown) => {
  const { note, error } = (Array.isArray(reply) ? {} : reply) as { note?: string; error?: string };
  return [note, error, ...[...notifications.values()].map((n) => n.message)].filter(Boolean);
};

for (const [way, stop] of Object.entries(waysToStop)) {
  test(`"Stop all" with ${way} pauses every schedule and says where to turn them on again`, async () => {
    const first = await schedule('hourly');
    const second = await schedule('daily', { dailyAt: '08:05' });
    const reply = await stop();
    assert.deepEqual([stored().map((sc) => sc.paused), alarms.has(first.alarmName), alarms.has(second.alarmName)], [[true, true], false, false]);
    const [message, ...more] = said(reply);
    assert.match(message as string, /2.*[Ss]ettings.*Recorded flows/s);
    assert.deepEqual(more, []);
    notifications.clear();
    assert.deepEqual(said(await stop()), [], 'nothing was on any more');
  });

  test(`"Stop all" with ${way} says so when the schedules stay on because nothing can be saved`, async () => {
    const sc = await schedule('hourly');
    const tabId = (await call('me', 'tabs_create_mcp')).createdTabId;
    fullStorage();
    const reply = await stop();
    const [message, ...more] = said(reply);
    assert.match(message as string, /schedules.*quota exceeded/is);
    assert.deepEqual(more, []);
    if (way === 'the button') assert.equal((reply as { ok: boolean }).ok, false);
    assert.deepEqual([(await listed())[0].paused ?? false, alarms.has(sc.alarmName)], [false, true]);
    const session = ((await ask({ type: 'UI_GET_STATE' })).sessions as { sessionId: string; status: string }[]).find((s) => s.sessionId === 'me');
    assert.equal(session?.status, 'completed', `the agents are stopped all the same: ${tabId}`);
  });
}

/** The disk takes its time until the returned function is called. */
function slowStorage() {
  let save = () => {};
  const free = new Promise<void>((resolve) => (save = resolve));
  fake.storage.local.set = async (values) => (await free, set(values));
  return save;
}

test('an alarm that rings while everything is being stopped starts nothing', async () => {
  const sc = await schedule('hourly');
  const save = slowStorage();
  const stopping = ask({ type: 'UI_EMERGENCY_STOP' });
  await settle();
  const ringing = rings(sc);
  await settle();
  save();
  await Promise.all([stopping, ringing]);
  assert.deepEqual(opened, []);
});

test('a schedule that is paused while its run makes the group opens no page', async () => {
  const sc = await schedule('hourly', { intervalMinutes: 30, lifecycle: 'ephemeral' });
  const { group } = fake.tabs;
  const save = slowStorage();
  let pausing: Promise<unknown> = Promise.resolve();
  // The pause is known, and the disk still writes it down.
  fake.tabs.group = async (options) => (pausing = pause(sc.id, true), await settle(), group(options));
  await rings(sc);
  await ranOrOpened(sc.id);
  save();
  await pausing;
  fake.tabs.group = group;
  await ended(sc.id);
  assert.ok(!opened.includes(SITE));
  assert.match(String((await listed())[0].lastStatus), /^error: .*stopped/i);
});

test('a run that had only begun when everything was stopped opens no page, and its schedule stays paused', async () => {
  const sc = await schedule('hourly');
  const { group } = fake.tabs;
  let goOn = () => {};
  const held = new Promise<void>((resolve) => (goOn = resolve));
  fake.tabs.group = async (options) => (await held, group(options));
  const ringing = rings(sc);
  await settle();
  const save = slowStorage();
  const stopping = ask({ type: 'UI_EMERGENCY_STOP' });
  await settle();
  goOn();
  await ranOrOpened(sc.id);
  save();
  await Promise.all([ringing, stopping]);
  fake.tabs.group = group;
  await settle();
  assert.ok(!opened.includes(SITE));
  assert.deepEqual([(await listed())[0].paused, stored()[0].paused], [true, true]);
});

test('the end of a run brings back neither a deleted schedule nor one that was turned off meanwhile', async () => {
  const gone = await schedule('gone');
  const off = await schedule('off');
  const before = new Set(tabs.keys());
  let goOn = () => {};
  const held = new Promise<void>((resolve) => (goOn = resolve));
  fake.tabs.update = async (id, props) => {
    if (props.url === SITE) await held;
    return updateTab(id, props);
  };
  const ringing = Promise.all([rings(gone), rings(off)]);
  await settle();
  await call('me', 'workflow_recorder', { action: 'unschedule', scheduleId: gone.id });
  await pause(off.id, true);
  goOn();
  await ringing;
  await ended(off.id);
  assert.deepEqual(stored().map((sc) => [sc.id, sc.paused, typeof sc.lastRunAt]), [[off.id, true, 'number']]);
  assert.deepEqual((await listed()).map((sc) => sc.id), [off.id]);
  assert.deepEqual([...tabs.keys()].filter((id) => !before.has(id)), [], 'its tabs are closed');
});
