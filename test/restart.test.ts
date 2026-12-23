// The person works without an agent, and Chrome ends the service worker after 30 quiet seconds.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settle, startWorker } from './worker.ts';

const { fake, attached, ask, answer, call, fire, restart, tabs, toPages } = await startWorker();
const own = await fake.tabs.create({ url: 'https://board.example/' });
const menu = async (menuItemId: string) => {
  void fire('contextMenus.onClicked', { menuItemId }, tabs.get(own.id as number));
  await settle();
};
const fromPage = (message: { type: string; [field: string]: unknown }, tabId = own.id) => ask(message, { url: 'https://board.example/', tab: { id: tabId } });
const recorded = (type: string, step: object) => fromPage({ type: 'WORKFLOW_RECORDER_STEP', step: { type, ts: 1, ...step } });

test('a recording goes on, step by step, and is saved whole', async () => {
  await menu('nsm-record-workflow');
  assert.equal((await recorded('click', { selector: '#add', label: 'Add' })).ok, true);
  await restart();
  assert.equal((await recorded('input', { selector: '#city', label: 'City', value: 'Oslo' })).ok, true);
  await restart();
  await fire('tabs.onUpdated', own.id, { status: 'complete' }, { url: 'https://board.example/done' });
  await settle();
  await restart();
  const { activeRecordings } = await ask({ type: 'UI_GET_STATE' });
  assert.deepEqual((activeRecordings as { tabId: number; stepCount: number }[]).map((r) => [r.tabId, r.stepCount]), [[own.id, 4]]);

  await menu('nsm-record-workflow');
  await restart();
  const state = await ask({ type: 'UI_GET_STATE' });
  assert.deepEqual(state.activeRecordings, []);
  const [{ id }] = state.workflows as { id: string }[];
  const { workflow } = await call('s', 'workflow_recorder', { action: 'get', workflowId: id });
  assert.deepEqual((workflow as { steps: { type: string }[] }).steps.map((s) => s.type), ['navigate', 'click', 'input', 'navigate']);
});

test('the panel learns how many secrets a recording has left out', async () => {
  await menu('nsm-record-workflow');
  await recorded('input', { selector: '#pw', label: 'Password', leftOut: true });
  await menu('nsm-record-workflow');
  const { workflows } = await ask({ type: 'UI_GET_STATE' });
  assert.deepEqual((workflows as { stepCount: number; leftOut: number }[]).map((w) => [w.stepCount, w.leftOut]).at(-1), [2, 1]);
});

test('a debugger that was attached before the restart leaves the tab, one of somebody else does not matter', async () => {
  const [mine, foreign, idle] = await Promise.all([1, 2, 3].map(() => fake.tabs.create({ url: 'https://board.example/' })));
  await fake.debugger.attach({ tabId: mine.id as number });
  await fake.debugger.attach({ tabId: foreign.id as number });
  const { detach } = fake.debugger;
  const asked: number[] = [];
  fake.debugger.detach = async (target) => {
    asked.push(target.tabId);
    if (target.tabId === foreign.id) throw new Error('Debugger is not attached to the tab');
    await detach(target);
  };
  // The last thing a start does.
  let hasStarted = false;
  fake.alarms.create = async () => void (hasStarted = true);
  await restart();
  await settle();
  fake.debugger.detach = detach;
  assert.deepEqual(asked.sort(), [mine.id, foreign.id]);
  assert.ok(!attached.has(mine.id as number));
  assert.ok(!asked.includes(idle.id as number));
  assert.ok(hasStarted);
  attached.delete(foreign.id as number);
});

test('a pause of a recording stays a pause', async () => {
  await menu('nsm-record-workflow');
  await ask({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'pause', tabId: own.id } });
  await restart();
  assert.equal((await recorded('click', { selector: '#add' })).ok, false);
  await ask({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'stop', tabId: own.id, save: false } });
});

test('what the person has picked and noted for the agent is still there', async () => {
  await menu('nsm-pick-element');
  const { message } = toPages.filter((m) => m.message.type === 'NSM_START_PICKER').at(-1)!;
  await ask({ type: 'NSM_PICKER_RESULT', requestId: message.requestId, status: 'picked', element: { selector: '#price', region: null } });
  await settle();
  const opening = call('s', 'tabs_create_mcp', { url: 'https://shop.example/' });
  await answer('allow_session');
  const tabId = (await opening).createdTabId as number;
  await fromPage({ type: 'NSM_STICKER_ADDED', sticker: { id: 'a', index: 1, note: 'Wrong price', status: 'open' } }, tabId);
  await restart();
  await fromPage({ type: 'NSM_STICKER_ADDED', sticker: { id: 'b', index: 2, note: 'And this one', status: 'open' } }, tabId);

  const { lastPick } = await call('s', 'pick_from_page', { mode: 'get_last' });
  assert.equal((lastPick as { element: { selector: string } }).element.selector, '#price');
  const notes = async () => ((await call('s', 'page_annotate', { action: 'list_stickers', tabId })).stickers as { note: string; status: string }[]).map((s) => `${s.note}: ${s.status}`);
  assert.deepEqual(await notes(), ['Wrong price: open', 'And this one: open']);
  await call('s', 'page_annotate', { action: 'resolve_sticker', stickerId: 'a', tabId });
  await restart();
  assert.deepEqual(await notes(), ['Wrong price: resolved', 'And this one: open']);
  await call('s', 'page_annotate', { action: 'clear_stickers', tabId });
  await restart();
  assert.deepEqual(await notes(), []);
});

test('a tab that is shared first thing after a restart goes to the agent that is there', async () => {
  await restart();
  await menu('nsm-share-tab');
  const { sessions } = await ask({ type: 'UI_GET_STATE' });
  assert.deepEqual((sessions as { sessionId: string; tabs: { id: number }[] }[]).map((s) => [s.sessionId, s.tabs.some((tab) => tab.id === own.id)]), [['s', true]]);
});

test('a page that cannot show the notes is an error, not an empty list', async () => {
  const opening = call('s', 'tabs_create_mcp', { url: 'https://shop.example/' });
  const tabId = (await opening).createdTabId as number;
  const { sendMessage } = fake.tabs;
  fake.tabs.sendMessage = async (id, message) => {
    if (message.type === 'NSM_START_STICKER_MODE') throw new Error('Receiving end does not exist');
    return sendMessage(id, message);
  };
  await assert.rejects(call('s', 'page_annotate', { action: 'start_stickers', tabId }), /Cannot inject visual sticker overlay/);
  fake.tabs.sendMessage = sendMessage;
});

test('both ways to stop end the session also when they are what wakes the service worker', async () => {
  const statusOf = async (session: string) => ((await ask({ type: 'UI_GET_STATE' })).sessions as { sessionId: string; status: string }[]).find((s) => s.sessionId === session)?.status;
  for (const [session, stop] of [
    ['by-key', () => fire('commands.onCommand', 'emergency-stop-all')],
    ['on-page', (tabId: number) => ask({ type: 'STOP_AGENT_FROM_PAGE' }, { tab: tabs.get(tabId) })],
  ] as const) {
    const opening = call(session, 'tabs_create_mcp', { url: `https://${session}.example/` });
    await answer('allow_session');
    const tabId = (await opening).createdTabId as number;
    await settle();
    Object.assign(tabs.get(tabId) as object, { url: `https://${session}.example/` });
    await restart();
    void stop(tabId);
    await settle();
    assert.equal(await statusOf(session), 'completed', session);
  }
});
