// The first calls of a hub that has just started wait for its browser. Each of them runs once, ends in time, and does not start when nobody wants it any more.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { beforeEach, describe, test } from 'node:test';
import { NotSimpleMcpCoordinator } from '../src/hub.ts';
import { auth, browser, call, hub, type Json, open, pair, port, post, restartHub, sleep, soon, stateFile, useHub } from './hub-helpers.ts';

useHub();
const calls = (ext: { seen: Json[] }) => ext.seen.filter((m) => m.type === 'TOOL_CALL');
/** The error of a call, and how long it took. */
const failure = async (work: Promise<unknown>) => {
  const began = performance.now();
  const message = await work.then((result) => `it worked: ${JSON.stringify(result)}`, (err: Error) => err.message);
  return { message, ms: performance.now() - began };
};

describe('a call that waits for the browser', () => {
  let key = '';
  /** A paired browser that has not come back yet, and a hub that has just started. */
  beforeEach(async () => {
    key = (await pair({ id: 'brw_a' })).key;
    await restartHub();
  });
  const comes = () => browser({ id: 'brw_a', secret: key });

  test('and is cancelled ends at once and does not start when the browser comes', async () => {
    const stop = new AbortController();
    const work = failure(hub.callExtensionTool('s', 'read_page', { tabId: 1 }, { signal: stop.signal }));
    await sleep(200);
    stop.abort();
    assert.match((await soon(work)).message, /was cancelled/);
    const ext = await comes();
    await sleep(200);
    assert.equal(calls(ext).length, 0);
  });

  test('and whose HTTP client has gone does not start', async () => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/tool', method: 'POST', headers: auth() }).on('error', () => {});
    req.end(JSON.stringify({ tool: 'read_page', arguments: { tabId: 1 } }));
    await sleep(300);
    req.destroy();
    const ext = await comes();
    await sleep(400);
    assert.equal(calls(ext).length, 0);
  });

  test('and is cancelled in an HTTP session of MCP does not start', async () => {
    const mcp = async (body: object, session?: string) => post('/mcp', { jsonrpc: '2.0', ...body }, { ...auth(), ...(session ? { 'Mcp-Session-Id': session } : {}) });
    // fetch still has a connection to the hub before the restart.
    await mcp({ method: 'x' }).catch(() => {});
    const session = (await mcp({ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).headers.get('mcp-session-id') as string;
    const work = mcp({ id: 1, method: 'tools/call', params: { name: 'read_page', arguments: { tabId: 1 } } }, session);
    await sleep(200);
    await mcp({ method: 'notifications/cancelled', params: { requestId: 1 } }, session);
    const ext = await comes();
    await soon(work);
    assert.equal(calls(ext).length, 0);
  });

  test('of a second process that has left does not start', async () => {
    const agent = new NotSimpleMcpCoordinator(port);
    agent.setClientIdentity('s2', 'two');
    open.push(agent);
    await agent.start();
    const work = agent.callExtensionTool('s2', 'read_page', { tabId: 1 }).catch(() => {});
    await sleep(200);
    await agent.close();
    const ext = await comes();
    await soon(work);
    await sleep(300);
    assert.equal(calls(ext).length, 0);
  });

  test('ends within its own time limit', async () => {
    const { message, ms } = await failure(hub.callExtensionTool('s', 'read_page', { tabId: 1 }, { timeoutMs: 1000 }));
    assert.match(message, /No browser is connected/);
    assert.ok(ms > 900 && ms < 5000, `${ms} ms`);
  });

  test('and asks for the list of browsers ends within its own time limit, and when it is cancelled', async () => {
    const list = (options: { timeoutMs?: number; signal?: AbortSignal }) => failure(hub.callExtensionTool('s', 'browser_targets', { action: 'list' }, options));
    const { ms } = await list({ timeoutMs: 500 });
    assert.ok(ms > 400 && ms < 1500, `${ms} ms`);
    const stop = new AbortController();
    const work = list({ signal: stop.signal });
    await sleep(200);
    stop.abort();
    assert.match((await soon(work)).message, /was cancelled/);
  });

  test('ends when its hub closes', async () => {
    const work = failure(hub.callExtensionTool('s', 'read_page', { tabId: 1 }));
    await sleep(200);
    await hub.close();
    assert.match((await soon(work)).message, /shutting down/);
  });

  test('also waits when the list of paired browsers cannot be read now', async () => {
    fs.renameSync(stateFile('pairings.json'), stateFile('kept'));
    fs.mkdirSync(stateFile('pairings.json'));
    const work = call('read_page', { tabId: 1 });
    await sleep(2500);
    fs.rmdirSync(stateFile('pairings.json'));
    fs.renameSync(stateFile('kept'), stateFile('pairings.json'));
    await comes();
    assert.equal((await soon(work)).from, 'brw_a');
  });

  test('starts once for each of several calls, and each answer goes to its own', async () => {
    const work = [1, 2, 3, 4].map((tabId) => call('read_page', { tabId }, `s${tabId}`));
    await sleep(300);
    const ext = await browser({ id: 'brw_a', secret: key, answer: (msg) => ({ tab: (msg.arguments as Json).tabId }) });
    assert.deepEqual((await soon(Promise.all(work))).map((r) => r.tab), [1, 2, 3, 4]);
    assert.equal(calls(ext).length, 4);
  });

  test('the browser comes, breaks off and comes again in the wait: the call runs once', async () => {
    const work = call('read_page', { tabId: 1 });
    const first = await browser({ id: 'brw_a', secret: key, answer: () => undefined });
    await sleep(150);
    first.close();
    const [sent] = calls(first);
    const second = await browser({ id: 'brw_a', secret: key, calls: sent ? [String(sent.requestId)] : [], answer: () => ({ again: true }) });
    if (sent) second.send({ type: 'TOOL_RESULT', requestId: sent.requestId, success: true, result: { held: true } });
    assert.equal((await soon(work)).held, true);
    assert.equal(calls(second).length, 0);
  });
});

describe('a call that names its browser, while another one is connected', () => {
  let key = '';
  let other: Awaited<ReturnType<typeof browser>>;
  beforeEach(async () => {
    key = (await pair({ id: 'brw_a', label: 'Work' })).key;
    const second = (await pair({ id: 'brw_b', label: 'Work laptop' })).key;
    await restartHub();
    other = await browser({ id: 'brw_b', label: 'Work laptop', secret: second });
  });
  const comes = (label = 'Work') => browser({ id: 'brw_a', label, secret: key });

  test('waits for that browser when it is paired and has not come yet, by its id or its name', async () => {
    const work = ['brw_a', 'Work', 'work'].map((browserId, i) => call('read_page', { tabId: 1, browserId }, `s${i}`));
    const select = call('browser_targets', { action: 'select', label: 'Work' }, 's3');
    await sleep(300);
    const ext = await comes();
    assert.deepEqual((await soon(Promise.all(work))).map((r) => r.from), ['brw_a', 'brw_a', 'brw_a']);
    assert.equal((await soon(select)).browserId, 'brw_a');
    assert.deepEqual([calls(ext).length, calls(other).length], [3, 0]);
  });

  test('also waits when the browser got another name after it was paired', async () => {
    const work = call('read_page', { tabId: 1, browserId: 'Home' });
    await sleep(300);
    await comes('Home');
    assert.equal((await soon(work)).from, 'brw_a');
  });

  test('does not wait for a browser that is there, or when all of them are', async () => {
    const { ms } = await failure(call('read_page', { tabId: 1, browserId: 'laptop' }));
    assert.ok(ms < 1000, `${ms} ms`);
    await comes();
    const wrong = await failure(call('read_page', { tabId: 1, browserId: 'nobody' }));
    assert.match(wrong.message, /No connected browser matches 'nobody'/);
    assert.ok(wrong.ms < 1000, `${wrong.ms} ms`);
  });

  test('ends in its time and never goes to the other browser', async () => {
    const { message, ms } = await failure(hub.callExtensionTool('s', 'read_page', { tabId: 1, browserId: 'Work' }, { timeoutMs: 1000 }));
    assert.match(message, /No connected browser matches 'Work'\. Connected: brw_b \(Work laptop\)/);
    assert.ok(ms > 900 && ms < 3000, `${ms} ms`);
    assert.equal(calls(other).length, 0);
  });

  test('ends when it is cancelled, and does not start when the browser comes', async () => {
    const stop = new AbortController();
    const work = failure(hub.callExtensionTool('s', 'read_page', { tabId: 1, browserId: 'brw_a' }, { signal: stop.signal }));
    await sleep(200);
    stop.abort();
    assert.match((await soon(work)).message, /was cancelled/);
    const ext = await comes();
    await sleep(200);
    assert.equal(calls(ext).length, 0);
  });
});

test('an extension of 2.4 is waited for as long as one can still connect, and no longer', async () => {
  const work = call('tabs_context_mcp');
  await sleep(2500);
  await browser({ id: 'brw_old' });
  assert.equal((await soon(work)).from, 'brw_old');
  await restartHub(() => fs.rmSync(stateFile('bridge-token')));
  const { message, ms } = await failure(call('tabs_context_mcp'));
  assert.match(message, /No browser is connected/);
  assert.ok(ms < 4000, `${ms} ms`);
});
