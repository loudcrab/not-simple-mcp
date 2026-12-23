// Goes into test/. "Stop all" and a run the person started in the side panel; pausing or deleting while a scheduled run is going on.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Schedule } from '../extension-src/background/workflow-manager.ts';
import { settle, startWorker } from './worker.ts';

const { ask, fire, fake, tabs } = await startWorker();
await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' });
const recorder = async (payload: object) => (await ask({ type: 'UI_WORKFLOW_ACTION', payload })).result as Record<string, never>;
const { sendCommand } = fake.debugger;
const [FIRST, NEXT] = ['https://a.example/', 'https://b.example/'];
/** Enter sends a form, and the next page loads. */
const steps = [{ type: 'navigate', url: FIRST }, { type: 'key', key: 'Enter' }, { type: 'navigate', url: NEXT }];
let pressed = false;
let openedNext = false;

beforeEach(() => {
  pressed = openedNext = false;
  fake.debugger.sendCommand = (async (target: { tabId: number }, method: string, params: { url?: string; type?: string }) => {
    if (method === 'Page.navigate' && params.url === NEXT) openedNext = true;
    if (method === 'Input.dispatchKeyEvent' && !pressed) {
      pressed = true;
      tabs.get(target.tabId)!.status = 'loading';
    }
    return sendCommand(target);
  }) as never;
});
/** The step is done, and the flow waits for the page: no tool runs now. */
const betweenSteps = async () => {
  for (let i = 0; i < 300 && !pressed; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(pressed);
  await new Promise((r) => setTimeout(r, 1200));
};
const loaded = () => tabs.forEach((tab) => (tab.status = 'complete'));
const save = async (name: string) => ((await recorder({ action: 'save', name, steps })).workflow as { id: string }).id;

const own = async (name: string, meanwhile: () => unknown) => {
  const run = recorder({ action: 'run', workflowId: await save(name) });
  await betweenSteps();
  await meanwhile();
  loaded();
  await run;
};
const scheduled = async (name: string, meanwhile: (sc: Schedule) => unknown) => {
  const sc = (await recorder({ action: 'schedule', workflowId: await save(name), intervalMinutes: 30 })) as unknown as Schedule;
  const run = fire('alarms.onAlarm', { name: sc.alarmName });
  await settle();
  await betweenSteps();
  await meanwhile(sc);
  loaded();
  await run;
  for (let i = 0; i < 100 && !openedNext; i++) await new Promise((r) => setTimeout(r, 10));
};

test('control: nobody stops, and the next page is opened', async () => {
  await own('mine', () => {});
  assert.equal(openedNext, true);
});
test('control: nobody stops the schedule, and the next page is opened', async () => {
  await scheduled('by itself', () => {});
  assert.equal(openedNext, true);
});
test('"Stop all" ends a scheduled run between two steps', async () => {
  await scheduled('by itself', () => ask({ type: 'UI_EMERGENCY_STOP' }));
  assert.equal(openedNext, false);
});
test('"Stop all" ends the flow a person has started in the side panel, also between two steps', async () => {
  await own('mine', () => ask({ type: 'UI_EMERGENCY_STOP' }));
  assert.equal(openedNext, false);
});
for (const [what, act] of Object.entries({
  'turned off': (sc: Schedule) => ask({ type: 'UI_PAUSE_SCHEDULE', scheduleId: sc.id, paused: true }),
  deleted: (sc: Schedule) => recorder({ action: 'unschedule', scheduleId: sc.id }),
  'deleted with its flow': (sc: Schedule) => recorder({ action: 'delete', workflowId: sc.workflowId }),
})) {
  test(`a schedule that is ${what} during its run opens no further page`, async () => {
    await scheduled(what, act);
    assert.equal(openedNext, false);
  });
}
