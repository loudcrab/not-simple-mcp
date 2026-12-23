// The whole way of a call: the real hub, the real service worker, and a person who answers its questions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mock, test } from 'node:test';
import { call, giveCode, home, hub, type Json, port, sleep, soon, until, useHub, WebSocket } from '../mcp-server/test/hub-helpers.ts';
import { BrowserSocket, sockets } from './browser-socket.ts';
import { startWorker } from './worker.ts';

useHub();

/** Not a subtest: that would get a hub of its own. */
const step = (name: string, work: () => Promise<void>) =>
  work().catch((err: Error) => {
    throw new Error(name, { cause: err });
  });

test('a call from the hub', async () => {
  const badge: string[] = [];
  const injected: { args?: unknown[] }[] = [];
  const worker = await startWorker(({ fake, areas }) => {
    Object.assign(globalThis, { WebSocket: BrowserSocket });
    areas.local.nsmBridgeUrl = `ws://127.0.0.1:${port}/extension`;
    fake.action.setBadgeText = (async ({ text }: { text: string }) => void badge.push(text)) as never;
    fake.scripting.executeScript = (async (injection: { args?: unknown[] }) => {
      injected.push(injection);
      return [{ result: { success: true } }];
    }) as never;
  });
  const { ask, questions, answer } = worker;
  const bridge = async () => (await ask({ type: 'UI_GET_STATE' })).bridge as { health: string; pairing: { code: string } | null };
  const sent: Json[] = [];
  const real = WebSocket.prototype.send;
  mock.method(WebSocket.prototype, 'send', function (this: WebSocket, ...args: Parameters<typeof real>) {
    if (sockets.includes(this)) sent.push(JSON.parse(String(args[0])) as Json);
    return real.apply(this, args);
  } as typeof real);
  const asked = () => until('a question', () => questions().length > 0);

  await step('the badge and the state tell the way from "not paired" to "connected"', async () => {
    await until('unpaired', async () => (await bridge()).health === 'unpaired');
    assert.equal(badge.at(-1), '!');
    const before = (await bridge()).pairing!.code;
    await ask({ type: 'UI_NEW_PAIRING_CODE' });
    const { code } = (await bridge()).pairing!;
    assert.notEqual(code, before);
    assert.equal((await soon(giveCode(code), 8000)).paired, true);
    await until('connected', async () => (await bridge()).health === 'connected');
    assert.equal(badge.at(-1), 'ON');
  });

  const opening = call('tabs_create_mcp', { url: 'https://shop.example/' });
  await answer('allow_session');
  const opened = await soon(opening);
  const tabId = opened.createdTabId as number;
  const file = path.join(home, 'report.txt');
  fs.writeFileSync(file, 'the contents');
  const files = () => injected.flatMap(({ args = [] }) => args.flat()).filter((a) => a && typeof a === 'object' && 'base64' in a) as { name: string; base64: string }[];
  const requests = () => sent.filter((m) => m.type === 'FILES_REQUEST');

  await step('a file is read only after the person has allowed it', async () => {
    const refused = call('file_upload', { tabId, paths: [file] });
    await asked();
    assert.ok(questions()[0].detailPreview?.includes('report.txt'), JSON.stringify(questions()[0]));
    await answer('deny');
    await assert.rejects(soon(refused), { name: 'PermissionDeniedError' });
    assert.deepEqual([requests(), files()], [[], []]);

    const allowed = call('file_upload', { tabId, paths: [file] });
    await asked();
    await sleep(50);
    assert.deepEqual(requests(), []);
    await answer('allow_once');
    assert.equal((await soon(allowed)).success, true);
    assert.deepEqual(files().map(({ name, base64 }) => [name, Buffer.from(base64, 'base64').toString()]), [['report.txt', 'the contents']]);
  });

  await step('also as a step of a batch, and a file that is gone by then is an error', async () => {
    injected.length = 0;
    const batch = call('browser_batch', { tabId, steps: [{ tool: 'file_upload', arguments: { paths: [file] } }] });
    await answer('allow_once');
    assert.equal(((await soon(batch, 6000)).results as Json[])[0].status, 'ok');
    assert.equal(files().length, 1);

    const late = call('file_upload', { tabId, paths: [file] });
    await asked();
    fs.rmSync(file);
    await answer('allow_once');
    await assert.rejects(soon(late), { name: 'FileAccessError', message: /not found/ });
  });

  await step('a question ends with its call, and a late Allow does nothing', async () => {
    fs.writeFileSync(file, 'the contents');
    injected.length = 0;
    const done = () => sent.filter((m) => m.type === 'TOOL_RESULT' && m.success).length;
    const before = [requests().length, done()];
    const timedOut = hub.callExtensionTool('s1', 'file_upload', { tabId, paths: [file] }, { timeoutMs: 400 });
    timedOut.catch(() => {});
    await asked();
    const [{ requestId }] = questions();
    await assert.rejects(soon(timedOut), { name: 'TimeoutError', message: "Tool 'file_upload' timed out after 400ms" });
    await until('the question is gone', () => questions().length === 0);
    await ask({ type: 'UI_RESOLVE_APPROVAL', requestId, decision: 'allow_once' });
    await sleep(50);
    assert.deepEqual([requests().length, done()], before);
    assert.deepEqual(files(), []);
  });

  await step('the settings page learns that an address is wrong, and the connection stays', async () => {
    const reply = await ask({ type: 'UI_SAVE_BRIDGE', bridgeUrl: 'ws://example.com' });
    assert.equal(reply.ok, false);
    assert.match(String(reply.error), /on this computer/);
    assert.equal((await bridge()).health, 'connected');
  });

  await step('the welcome page opens after an installation, not after an update', async () => {
    const pages = () => [...worker.tabs.values()].filter((tab) => tab.url?.endsWith('/welcome.html')).length;
    await worker.fire('runtime.onInstalled', { reason: 'update' });
    assert.equal(pages(), 0);
    await worker.fire('runtime.onInstalled', { reason: 'install' });
    await until('the page', () => pages() === 1);
  });

  await step('an agent that leaves takes its question with it', async () => {
    const left = call('file_upload', { tabId, paths: [file] });
    left.catch(() => {});
    await asked();
    await hub.end('s1');
    await until('the question is gone', () => questions().length === 0);
    await assert.rejects(soon(left));
    // That was the last process with a hub.
    await until('no hub', async () => (await bridge()).health === 'no-hub');
    assert.equal(badge.at(-1), '');
  });
});
