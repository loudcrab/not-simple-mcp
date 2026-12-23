import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { installCanvas, Screen } from './screen.ts';
import { settle, startWorker } from './worker.ts';

const SECRET = 'https://mail.example/inbox?of=person';
const screen = new Screen();
const PICTURE = Buffer.from(screen.capture({})).toString('base64');
installCanvas();
const commands: { tabId: number; method: string }[] = [];
let onCommand: (tabId: number, method: string) => unknown = () => ({});
const { ask, call, tabs, toPages, fire } = await startWorker(({ fake }) => {
  fake.debugger.sendCommand = (async ({ tabId }: { tabId: number }, method: string) => {
    commands.push({ tabId, method });
    if (method === 'Page.getLayoutMetrics') return screen.layoutMetrics();
    return method === 'Page.captureScreenshot' ? { data: PICTURE } : onCommand(tabId, method);
  }) as never;
});

interface BatchOut {
  results: Record<string, unknown>[];
  dialog?: { message: string };
  base64?: string;
  failureScreenshot?: object;
}
await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot' } });
const open = async (session: string, url: string) => {
  const id = (await call(session, 'tabs_create_mcp')).createdTabId as number;
  Object.assign(tabs.get(id) as object, { url });
  return id;
};
const batch = (tabId: number, steps: object[], args: object = {}) =>
  call('mine', 'browser_batch', { tabId, steps, ...args }) as unknown as Promise<BatchOut>;
const first = await open('mine', 'https://a.example/');
const second = await open('mine', 'https://b.example/');
const foreign = await open('other', SECRET);
const user = tabs.set(900, { ...tabs.get(foreign), id: 900, groupId: -1, url: SECRET } as chrome.tabs.Tab) && 900;
const shot = { tool: 'computer', arguments: { action: 'screenshot' } };

beforeEach(() => {
  commands.length = 0;
  toPages.length = 0;
  onCommand = () => ({});
});

test('a step on a tab of another agent or of the person tells nothing about that tab and does not touch it', async () => {
  for (const tabId of [foreign, user]) {
    const out = await batch(first, [{ ...shot, tabId }, { tool: 'read_console_messages' }], { stopOnError: false });
    assert.deepEqual(out.results.map((r) => r.status), ['error', 'ok']);
    assert.match(String(out.results[0].error), /TabConfinementError/);
    assert.doesNotMatch(JSON.stringify(out), /mail\.example/);
    assert.ok(!JSON.stringify(out).includes(PICTURE));
    assert.equal(out.failureScreenshot, undefined);
    assert.deepEqual(commands.filter((c) => c.tabId === tabId), []);
    assert.deepEqual(toPages.filter((m) => m.tabId === tabId), []);
  }
});

test('a tab that is taken away during its step tells nothing after that', async () => {
  const tab = tabs.get(second) as chrome.tabs.Tab;
  const { groupId, url } = tab;
  onCommand = (tabId, method) => {
    if (tabId !== second || method !== 'Input.insertText') return {};
    Object.assign(tab, { groupId: -1, url: SECRET });
    throw new Error('gone');
  };
  const out = await batch(first, [{ tool: 'computer', tabId: second, arguments: { action: 'type', text: 'x' } }]);
  Object.assign(tab, { groupId, url });
  assert.match(String(out.results[0].error), /gone/);
  assert.doesNotMatch(JSON.stringify(out), /mail\.example/);
  assert.ok(!JSON.stringify(out).includes(PICTURE));
});

test('present_result in a batch shows the person the tab of the batch', async () => {
  const { results } = await batch(second, [{ tool: 'tabs_manage_mcp', arguments: { action: 'present_result' } }]);
  assert.equal(results[0].status, 'ok');
  assert.deepEqual([tabs.get(first)?.active, tabs.get(second)?.active], [false, true]);
});

test('a failed step on another own tab shows that tab', async () => {
  onCommand = (_tabId, method) => {
    if (method === 'Input.insertText') throw new Error('refused');
    return {};
  };
  const out = await batch(first, [{ tool: 'computer', tabId: second, arguments: { action: 'type', text: 'x' } }]);
  assert.deepEqual([out.results[0].tabId, out.results[0].urlAtFailure], [second, 'https://b.example/']);
  assert.equal(out.base64, PICTURE);
  assert.deepEqual(commands.filter((c) => c.method === 'Page.captureScreenshot').map((c) => c.tabId), [second]);
});

test('the step counter is shown on every tab in use and removed from each', async () => {
  await batch(first, [{ tool: 'read_console_messages' }, { tool: 'read_console_messages', tabId: second }]);
  const steps = toPages.filter((m) => m.message.type === 'UPDATE_PHANTOM_CURSOR_STEP').map((m) => [m.tabId, m.message.step]);
  assert.deepEqual(steps, [[first, 1], [second, 2], [first, 0], [second, 0]]);
});

test('a stop ends the batch on whichever tab it is', async () => {
  const wait = { tool: 'computer', arguments: { action: 'wait', duration: 20 } };
  const stopped = assert.rejects(batch(first, [{ ...wait, tabId: second }, shot]), /CancelledError/);
  await settle();
  await ask({ type: 'STOP_AGENT_FROM_PAGE' }, { tab: tabs.get(first) });
  await stopped;
  assert.ok(!commands.some((c) => c.method === 'Page.captureScreenshot'), 'no step after the stop, and no picture of it');
  await batch(second, [{ tool: 'read_console_messages', tabId: first }]);
});

test('a dialog on one tab ends the batch and names the tab; the others stay usable', async () => {
  onCommand = async (tabId, method) => {
    if (tabId !== second || method !== 'Input.insertText') return {};
    void fire('debugger.onEvent', { tabId }, 'Page.javascriptDialogOpening', { type: 'alert', message: 'Sure?' });
    return new Promise(() => {});
  };
  const out = await batch(first, [{ tool: 'computer', tabId: second, arguments: { action: 'type', text: 'x' } }, shot]);
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].tabId, second);
  assert.equal(out.dialog?.message, 'Sure?');
  await batch(first, [{ tool: 'read_console_messages' }]);
  await assert.rejects(call('mine', 'computer', { tabId: second, action: 'screenshot' }), /DialogOpenError/);
  await call('mine', 'handle_dialog', { tabId: second, action: 'respond' });
});
