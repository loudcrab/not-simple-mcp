import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { settle, startWorker } from './worker.ts';

const sent: { type: string; x: number; y: number; at: number }[] = [];
let failOn = '';
/** The page does not answer after this many events. */
let answers = Infinity;
let attached = 0;
const { ask, call, tabs, fire } = await startWorker(({ fake }) => {
  fake.debugger.attach = async () => void attached++;
  fake.debugger.sendCommand = (async (_target: object, method: string, params: (typeof sent)[number]) => {
    if (method !== 'Input.dispatchMouseEvent') return {};
    if (params.type === failOn) throw new Error('refused');
    sent.push({ ...params, at: Date.now() });
    if (sent.length === answers) await new Promise(() => {});
  }) as never;
});
const tabId = (await call('s', 'tabs_create_mcp')).createdTabId as number;
const types = () => sent.map((e) => e.type);
const computer = (args: object) => call('s', 'computer', { tabId, ...args });
const press = (args: object = {}) => computer({ action: 'long_press', coordinate: [5, 6], duration: 0.2, ...args });
const stopByUser = () => ask({ type: 'STOP_AGENT_FROM_PAGE' }, { tab: tabs.get(tabId) });

beforeEach(() => {
  sent.length = 0;
  failOn = '';
  answers = Infinity;
});

test('a long press holds the button for the given time', async () => {
  const out = await press();
  assert.deepEqual(types(), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  assert.ok(sent[2].at - sent[1].at >= 190, 'released too early');
  assert.equal(out.duration, 0.2);
});

test('a long press that could not be sent is an error, not an ordinary click', async () => {
  failOn = 'mousePressed';
  await assert.rejects(press(), /refused/);
});

test('a stop ends the press at once and lets go of the button', async () => {
  const started = Date.now();
  const stopped = assert.rejects(press({ duration: 10 }), /CancelledError/);
  await settle();
  assert.deepEqual(types(), ['mouseMoved', 'mousePressed']);
  await stopByUser();
  await stopped;
  assert.ok(Date.now() - started < 1000, 'the whole press was waited for');
  assert.deepEqual(types(), ['mouseMoved', 'mousePressed', 'mouseReleased']);
});

test('a stopped drag lets go where it began, not over the target', async () => {
  answers = 4;
  const stopped = assert.rejects(
    computer({ action: 'left_click_drag', start_coordinate: [1, 1], coordinate: [90, 90] }),
    /CancelledError/
  );
  await settle();
  assert.deepEqual(types(), ['mouseMoved', 'mousePressed', 'mouseMoved', 'mouseMoved']);
  await stopByUser();
  await stopped;
  assert.deepEqual(sent.map(({ type, x, y }) => [type, x, y]).at(-1), ['mouseReleased', 1, 1]);
  assert.equal(types().filter((type) => type === 'mouseReleased').length, 1);
});

test('when the person takes the debugger away it is not attached again to let go', async () => {
  const failed = assert.rejects(press({ duration: 10 }), /CancelledError/);
  await settle();
  const before = attached;
  await fire('debugger.onDetach', { tabId }, 'canceled_by_user');
  await stopByUser();
  await failed;
  await settle();
  assert.equal(attached, before);
});
