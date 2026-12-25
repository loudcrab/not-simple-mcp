// The storage of the extension is full: nothing says "saved", and nothing is left half done.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openBrowser } from './sites.ts';

const FULL = /Chrome did not save this: .*quota exceeded.*10 MB/;
const step = { type: 'navigate', url: 'https://a.example/' };

async function browser() {
  const env = openBrowser({ sites: () => '<title>Shop</title><button data-testid="save">Save</button>', answer: () => 'allow_session' });
  const tabId = await env.openTab('https://a.example/');
  const { set } = env.fake.storage.local;
  const alarms: string[] = [];
  Object.assign(env.fake.alarms, { create: async (name: string) => void alarms.push(name), clear: async (name: string) => void alarms.splice(alarms.indexOf(name), 1) });
  const workflow = <T = Record<string, unknown>>(args: Record<string, unknown>) => env.call<T>('workflow_recorder', args);
  return {
    ...env, tabId, alarms, workflow,
    script: <T = Record<string, unknown>>(args: Record<string, unknown>) => env.call<T>('userscript_manager', args),
    names: async () => (await workflow<{ workflows: { name: string }[] }>({ action: 'list' })).workflows.map((w) => w.name),
    full(is: boolean) {
      env.fake.storage.local.set = is ? () => Promise.reject(new Error('Resource::kQuotaBytes quota exceeded')) : set;
    },
  };
}

test('a workflow that was not saved, deleted or scheduled is an error and stays as it was', async () => {
  const { workflow, names, full, alarms, areas } = await browser();
  const { workflow: kept } = await workflow<{ workflow: { id: string } }>({ action: 'save', name: 'Kept', steps: [step] });
  const saved = structuredClone(areas.local);

  full(true);
  await assert.rejects(workflow({ action: 'save', name: 'Lost', steps: [step] }), FULL);
  await assert.rejects(workflow({ action: 'save', id: kept.id, name: 'Renamed', steps: [step] }), FULL);
  await assert.rejects(workflow({ action: 'schedule', workflowId: kept.id, intervalMinutes: 5 }), FULL);
  await assert.rejects(workflow({ action: 'delete', workflowId: kept.id }), FULL);
  assert.deepEqual([await names(), alarms, areas.local], [['Kept'], [], saved]);

  full(false);
  const { id: scheduleId } = await workflow<{ id: string }>({ action: 'schedule', workflowId: kept.id, intervalMinutes: 5 });
  assert.equal(alarms.length, 1);
  full(true);
  await assert.rejects(workflow({ action: 'unschedule', scheduleId }), FULL);
  assert.equal(alarms.length, 1);
  full(false);
  await workflow({ action: 'delete', workflowId: kept.id });
  assert.deepEqual([await names(), alarms, areas.local.nsmWorkflowSchedules], [[], [], []]);
});

test('a recording that found no room can be stopped again', async () => {
  const { workflow, names, full, tabId } = await browser();
  await workflow({ action: 'start', tabId, name: 'Order' });
  full(true);
  await assert.rejects(workflow({ action: 'stop', tabId }), FULL);
  assert.deepEqual(await names(), []);
  full(false);
  const { workflow: saved } = await workflow<{ workflow: { stepCount: number } }>({ action: 'stop', tabId });
  assert.equal(saved.stepCount, 1);
  assert.deepEqual(await names(), ['Order']);
});

test('a userscript that was not saved, switched or deleted stays as it was, also in Chrome', async () => {
  const { script, full, fake, areas } = await browser();
  const registered = new Map<string, unknown>();
  Object.assign(fake, {
    userScripts: {
      getScripts: async () => [...registered.values()],
      register: async (list: { id: string }[]) => list.forEach((s) => registered.set(s.id, s)),
      update: async (list: { id: string }[]) => list.forEach((s) => registered.set(s.id, s)),
      unregister: async ({ ids }: { ids: string[] }) => ids.forEach((id) => registered.delete(id)),
      configureWorld: async () => {},
    },
  });
  const list = async () => (await script<{ scripts: { name: string; enabled: boolean }[] }>({ action: 'list' })).scripts.map((s) => [s.name, s.enabled]);
  const make = (name: string) => script<{ script: { id: string } }>({ action: 'create', name, matches: ['https://a.example/*'], js: 'void 0' });

  const { id } = (await make('Kept')).script;
  const before = [await list(), [...registered.keys()], structuredClone(areas.local)];
  assert.equal(registered.size, 1);
  full(true);
  await assert.rejects(make('Lost'), FULL);
  await assert.rejects(script({ action: 'toggle', scriptId: id, enabled: false }), FULL);
  await assert.rejects(script({ action: 'delete', scriptId: id }), FULL);
  assert.deepEqual([await list(), [...registered.keys()], areas.local], before);
});

test('of two changes at once the one that found no room is taken back, and the other one stays', async () => {
  const { workflow, names, areas, fake } = await browser();
  const { workflow: kept } = await workflow<{ workflow: { id: string } }>({ action: 'save', name: 'Kept', steps: [step] });
  const { id } = await workflow<{ id: string }>({ action: 'schedule', workflowId: kept.id, intervalMinutes: 5 });
  const { set } = fake.storage.local;
  const big = 'x'.repeat(200_000);
  // No room for the big one, however often it is tried.
  fake.storage.local.set = async (items) => {
    await new Promise((r) => setTimeout(r, 5));
    if (JSON.stringify(items).includes(big)) throw new Error('Resource::kQuotaBytes quota exceeded');
    return set(items);
  };
  const [lost, small, paused] = await Promise.allSettled([
    workflow({ action: 'save', name: 'Big', steps: [{ type: 'input', selector: '#a', value: big }] }),
    workflow({ action: 'save', name: 'Small', steps: [step] }),
    workflow({ action: 'unschedule', scheduleId: id }),
  ]);
  assert.deepEqual([lost.status, small.status, paused.status], ['rejected', 'fulfilled', 'fulfilled']);
  assert.deepEqual(await names(), ['Kept', 'Small']);
  const stored = areas.local as { nsmWorkflows: { name: string }[]; nsmWorkflowSchedules: object[] };
  assert.deepEqual([stored.nsmWorkflows.map((wf) => wf.name), stored.nsmWorkflowSchedules], [['Kept', 'Small'], []]);
});

test('a change that was not saved takes back itself, and not what somebody else has saved meanwhile', async () => {
  const { workflow, names, areas, fake } = await browser();
  const { set } = fake.storage.local;
  const { promise: secondIsHere, resolve: secondCame } = Promise.withResolvers<void>();
  let writes = 0;
  fake.storage.local.set = async (items) => {
    if (writes++ > 0) return set(items);
    await Promise.race([secondIsHere, new Promise((r) => setTimeout(r, 200))]);
    throw new Error('IO error: LOCK');
  };
  const lost = workflow({ action: 'save', name: 'Lost', steps: [step] });
  const kept = workflow({ action: 'save', name: 'Kept', steps: [step] });
  void kept.then(() => secondCame());
  await assert.rejects(lost, /did not save this/);
  await kept;
  assert.deepEqual([await names(), (areas.local.nsmWorkflows as { name: string }[]).map((wf) => wf.name)], [['Kept'], ['Kept']]);
});
