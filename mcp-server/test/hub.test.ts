import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, test } from 'node:test';
import { WebSocket } from 'ws';
import { NotSimpleMcpCoordinator } from '../src/hub.ts';
import { newPairingCode } from '../../protocol/handshake.ts';
import {
  FakeExtension, auth, browser, call, freePort, giveCode, home, hub, open, pair, port, post, restartHub, sleep, soon, startHub, stateFile, until, useHub,
  type Json,
} from './hub-helpers.ts';

useHub();

describe('access', () => {
  test('tool calls over HTTP need the key, and nothing hands out a key', async () => {
    await browser();
    const plain = { 'Content-Type': 'application/json' };
    const refused = await post('/api/tool', { tool: 'tabs_context_mcp' }, plain);
    assert.equal(refused.status, 401);
    assert.match(((await refused.json()) as Json).error as string, /restarted/);
    assert.equal((await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, plain)).status, 401);
    assert.equal((await post('/api/pair', { code: newPairingCode() }, plain)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/pair-info`)).status, 404);
    assert.equal((await post('/api/tool', { tool: 'tabs_context_mcp' })).status, 200);
  });

  test('only the two known WebSocket paths are served', async () => {
    for (const at of ['/x', '/', '/extensionx', '/mcp-clientx', '/extension/x']) {
      await assert.rejects(FakeExtension.connect(port, { url: at }), /Unexpected server response: 40/, at);
    }
  });

  test('a second hub process without the key is told what to do', async () => {
    await browser();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/mcp-client`);
    open.push(ws);
    await new Promise((resolve) => ws.once('open', resolve));
    const answer = new Promise<Json>((resolve) => ws.once('message', (raw) => resolve(JSON.parse(String(raw)) as Json)));
    ws.send(JSON.stringify({ type: 'FORWARD_TOOL_CALL', requestId: 'r', sessionId: 's', tool: 'tabs_context_mcp', arguments: {} }));
    const { success, error } = await soon(answer);
    assert.equal(success, false);
    assert.match(String(error), /restarted/);
  });

  test('a hub without the key gets no calls, and the message names the fix', async () => {
    const other = await freePort();
    const seen: unknown[] = [];
    const old = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.end(JSON.stringify({ ok: true, name: 'not-simple-mcp', version: '2.4.0', hubPid: 42 }));
    });
    await new Promise<void>((resolve) => old.listen(other, '127.0.0.1', resolve));
    open.push(old);
    const second = new NotSimpleMcpCoordinator(other);
    open.push(second);
    await second.start();
    await assert.rejects(soon(second.callExtensionTool('s', 'tabs_context_mcp') as Promise<unknown>, 8000), /2\.4\.0 \(process 42\).*Restart the agents/);
    assert.deepEqual(seen.filter(Boolean), []);
  });

  test('the status names no sessions and shows browsers only with the key', async () => {
    await browser({ label: 'Work' });
    const second = new NotSimpleMcpCoordinator(port);
    second.setClientIdentity('secret_session');
    open.push(second);
    await second.start();
    const read = async (headers = {}) => (await fetch(`http://127.0.0.1:${port}/api/status`, { headers })).text();
    const open_ = await read();
    assert.ok(!open_.includes('Work') && !open_.includes('secret_session'), open_);
    const full = await read(auth());
    assert.ok(full.includes('Work') && !full.includes('secret_session'), full);
  });

  test('the key file belongs to the current user only', () => {
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(stateFile('hub-key')).mode & 0o077, 0);
      return;
    }
    for (const name of ['.', 'hub-key', 'bridge-token']) {
      const acl = spawnSync('icacls', [stateFile(name)], { encoding: 'utf8' }).stdout;
      assert.equal(acl.match(/:\(/g)?.length, 1, acl);
    }
  });

  test('the session comes from the connection, not from the arguments', async () => {
    const ext = await browser();
    await call('tabs_context_mcp', { sessionId: 'victim' }, 'me');
    const sent = await ext.next('TOOL_CALL');
    assert.equal(sent.sessionId, 'me');
    assert.ok(!JSON.stringify(sent.arguments).includes('victim'));
    const init = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize' });
    const sid = init.headers.get('mcp-session-id') ?? '';
    await post('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'tabs_context_mcp', arguments: { sessionId: 'victim' } } }, { ...auth(), 'Mcp-Session-Id': sid });
    assert.equal(ext.seen.filter((m) => m.type === 'TOOL_CALL').at(-1)?.sessionId, sid);
    const made = await post('/mcp', { jsonrpc: '2.0', id: 3, method: 'ping' }, { ...auth(), 'Mcp-Session-Id': 'victim' });
    assert.equal(made.status, 404);
  });
});

describe('pairing', () => {
  test('a code pairs once, the key connects from then on, also after a restart of the hub', async () => {
    const first = await pair({ id: 'brw_a', label: 'Work' });
    assert.equal((await call('tabs_context_mcp')).from, 'brw_a');
    const { key } = first;
    await restartHub();
    await browser({ id: 'brw_a', secret: key });
    assert.equal((await call('tabs_context_mcp')).from, 'brw_a');
    const saved = JSON.parse(fs.readFileSync(stateFile('pairings.json'), 'utf8')) as { browsers: Record<string, Json> };
    assert.equal(saved.browsers.brw_a.extensionId, 'abcdefghijklmnopabcdefghijklmnop');
  });

  test('an unknown browser, a wrong key and a used code are refused', async () => {
    const code = newPairingCode();
    await assert.rejects(browser({ secret: code, mode: 'pairing' }), /rejected: unpaired/);
    const asked = post('/api/pair', { code });
    await sleep(50);
    await browser({ secret: code, mode: 'pairing' });
    await asked;
    await assert.rejects(browser({ id: 'brw_b', secret: code, mode: 'pairing' }), /rejected: code-used/);
    await assert.rejects(browser({ id: 'brw_b', secret: 'f'.repeat(64) }), /rejected: unpaired/);
    await assert.rejects(browser({ id: 'brw_a', secret: 'f'.repeat(64) }), /did not prove/);
  });

  test('a connection that skips the proof is refused and gets no calls', async () => {
    const { key } = await pair({ id: 'brw_a' });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/extension?v=2`, { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' });
    open.push(ws);
    await new Promise((resolve) => ws.once('open', resolve));
    const got: Json[] = [];
    ws.on('message', (raw) => got.push(JSON.parse(String(raw)) as Json));
    ws.send(JSON.stringify({ type: 'HELLO', protocolVersion: 2, extensionVersion: '3', browserId: 'brw_a', browserLabel: 'x', userAgent: '', nonce: 'a'.repeat(64), mode: 'paired' }));
    await until('challenge', () => got.length === 1);
    ws.send(JSON.stringify({ type: 'HELLO_PROOF', proof: 'b'.repeat(64), calls: [] }));
    await until('refusal', () => got.length === 2);
    assert.equal(got[1].reason, 'unauthorized');
    assert.ok(!JSON.stringify(got).includes(key));
    assert.equal((await call('tabs_context_mcp')).from, 'brw_a');
  });

  test('an extension of another protocol learns that versions differ', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/extension?v=9`);
    open.push(ws);
    await new Promise((resolve) => ws.once('open', resolve));
    const answer = new Promise<Json>((resolve) => ws.once('message', (raw) => resolve(JSON.parse(String(raw)) as Json)));
    ws.send(JSON.stringify({ type: 'HELLO', protocolVersion: 9, extensionVersion: '9', browserId: 'b', browserLabel: 'b', userAgent: '', nonce: 'a'.repeat(64), mode: 'paired' }));
    assert.equal((await soon(answer)).reason, 'version-mismatch');
  });
});

describe('an extension of 2.4', () => {
  test('works until the first pairing and never after it', async () => {
    const old = await browser({ id: 'brw_old' });
    assert.equal((await call('tabs_context_mcp')).from, 'brw_old');
    const status = (await (await fetch(`http://127.0.0.1:${port}/api/status`, { headers: auth() })).json()) as { browsers: Json[] };
    assert.equal(status.browsers[0].paired, false);
    await pair({ id: 'brw_new' });
    await until('the old connection is closed', () => old.closed !== null);
    await assert.rejects(browser({ id: 'brw_old' }), /401/);
    await restartHub();
    await assert.rejects(browser({ id: 'brw_old' }), /401/);
  });

  test('stays shut out when the pairing state is lost or damaged', async () => {
    await pair();
    const damage: [string, () => void][] = [
      ['pairings damaged', () => fs.writeFileSync(stateFile('pairings.json'), '{')],
      ['pairings lost', () => fs.rmSync(stateFile('pairings.json'))],
      ['key damaged as well', () => fs.writeFileSync(stateFile('hub-key'), 'x')],
      ['everything lost', () => fs.rmSync(path.join(home, '.not-simple-mcp'), { recursive: true })],
    ];
    for (const [what, act] of damage) {
      await restartHub(act);
      await assert.rejects(browser({ id: 'brw_old' }), /401/, what);
    }
  });

  test('cannot replace a connected browser', async () => {
    await browser({ id: 'brw_a', answer: () => ({ from: 'first' }) });
    const second = await browser({ id: 'brw_a', answer: () => ({ from: 'second' }) });
    await until('the second is closed', () => second.closed !== null);
    assert.equal((await call('tabs_context_mcp')).from, 'first');
  });
});

describe('routing', () => {
  test('a browser that is not there is an error, not another browser', async () => {
    await browser({ id: 'brw_a', label: 'Work' });
    for (const query of ['brw_missing', 'Personal']) {
      await assert.rejects(soon(call('tabs_context_mcp', { browserId: query })), /Connected: brw_a \(Work\)/);
      await assert.rejects(soon(call('browser_targets', { action: 'select', browserId: query })), /Connected: brw_a \(Work\)/);
    }
  });

  test('a session stays with its browser when that one leaves', async () => {
    await browser({ id: 'brw_a' });
    const personal = await browser({ id: 'brw_b' });
    await call('browser_targets', { action: 'select', browserId: 'brw_b' });
    assert.equal((await call('tabs_context_mcp')).from, 'brw_b');
    assert.equal((await call('tabs_context_mcp', {}, 's2')).from, 'brw_a');
    personal.close();
    await sleep(80);
    await assert.rejects(soon(call('tabs_context_mcp')), /brw_b, is not connected/);
    assert.equal((await call('tabs_context_mcp', {}, 's2')).from, 'brw_a');
  });

  test('a part of a name has to fit one browser', async () => {
    await browser({ id: 'brw_a', label: 'Work Chrome' });
    await browser({ id: 'brw_b', label: 'Home Chrome' });
    await assert.rejects(soon(call('tabs_context_mcp', { browserId: 'chrome' })), /fits several/);
    assert.equal((await call('tabs_context_mcp', { browserId: 'home' })).from, 'brw_b');
  });

  test('only the browser that got the call can answer it', async () => {
    let requestId: unknown;
    const real = await browser({ id: 'brw_a', answer: (msg) => void (requestId = msg.requestId) });
    const other = await browser({ id: 'brw_b' });
    const result = call('tabs_context_mcp', { browserId: 'brw_a' });
    await until('the call arrives', () => requestId);
    other.send({ type: 'TOOL_RESULT', requestId, success: true, result: { from: 'other' } });
    await sleep(80);
    real.send({ type: 'TOOL_RESULT', requestId, success: true, result: { from: 'real' } });
    assert.equal((await soon(result)).from, 'real');
  });

  test('every browser learns that a session has ended', async () => {
    const both = [await browser({ id: 'brw_a' }), await browser({ id: 'brw_b' })];
    const second = new NotSimpleMcpCoordinator(port);
    second.setClientIdentity('s_second');
    await second.start();
    await sleep(50);
    await second.close();
    for (const ext of both) assert.equal((await ext.next('SESSION_DISCONNECTED')).sessionId, 's_second');
  });

  test('a browser that was away learns which sessions ended, except those that are back', async () => {
    const ext = await pair();
    ext.close();
    await until('the browser is gone', async () => ((await call('browser_targets')).connectedCount) === 0);
    for (const session of ['s_gone', 's_back']) {
      const second = new NotSimpleMcpCoordinator(port);
      second.setClientIdentity(session);
      await second.start();
      await sleep(50);
      await second.end(session);
    }
    await sleep(50);
    const resumed = call('tabs_context_mcp', {}, 's_back');
    const again = await browser({ secret: ext.key });
    await soon(resumed);
    assert.deepEqual(again.seen.filter((m) => m.type === 'SESSION_DISCONNECTED').map((m) => m.sessionId), ['s_gone']);
    again.close();
    await sleep(50);
    const third = await browser({ secret: ext.key });
    await sleep(50);
    assert.ok(!third.seen.some((m) => m.type === 'SESSION_DISCONNECTED'));
  });
});

describe('calls', () => {
  test('a lost connection of the old kind ends the call at once', async () => {
    const ext = await browser({ answer: () => undefined });
    const result = call('tabs_context_mcp');
    await ext.next('TOOL_CALL');
    ext.close();
    await assert.rejects(soon(result), /may or may not have happened/);
  });

  test('a result sent after a reconnect arrives and is acknowledged', async () => {
    const ext = await pair({ answer: () => undefined });
    const result = call('tabs_context_mcp');
    const { requestId } = await ext.next('TOOL_CALL');
    ext.close();
    await sleep(100);
    const again = await browser({ secret: ext.key, calls: [String(requestId)] });
    again.send({ type: 'TOOL_RESULT', requestId, success: true, result: { late: true } });
    assert.equal((await soon(result)).late, true);
    assert.equal((await again.next('RESULT_ACK')).requestId, requestId);
  });

  test('a call the restarted extension does not know ends on reconnect', async () => {
    const ext = await pair({ answer: () => undefined });
    const result = call('tabs_context_mcp');
    await ext.next('TOOL_CALL');
    ext.close();
    await sleep(50);
    const outcome = assert.rejects(soon(result), /may or may not have happened/);
    await browser({ secret: ext.key });
    await outcome;
  });

  test('an agent can cancel a call, and the extension hears of it', async () => {
    const ext = await pair({ answer: () => undefined });
    const init = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize' });
    const headers = { ...auth(), 'Mcp-Session-Id': init.headers.get('mcp-session-id') ?? '' };
    const result = post('/mcp', { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'tabs_context_mcp' } }, headers);
    const { requestId } = await ext.next('TOOL_CALL');
    await post('/mcp', { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } }, headers);
    const body = (await (await soon(result)).json()) as { result: { isError: boolean } };
    assert.equal(body.result.isError, true);
    const cancel = await ext.next('CANCEL_CALL');
    assert.deepEqual([cancel.requestId, cancel.reason], [requestId, 'client-cancelled']);
  });

  test('a timeout cancels the call, and the call carries its deadline', async () => {
    const ext = await pair({ answer: () => undefined });
    await assert.rejects(hub.callExtensionTool('s1', 'tabs_context_mcp', {}, { timeoutMs: 150 }), { name: 'TimeoutError' });
    const sent = await ext.next('TOOL_CALL');
    assert.ok(Math.abs(Number(sent.expiresAt) - Date.now()) < 5000);
    assert.equal((await ext.next('CANCEL_CALL')).reason, 'timeout');
  });

  test('the extension learns whether the call was taken back or the agent has left', async () => {
    const ext = await pair({ answer: () => undefined });
    const reasonOf = async (start: (session: string) => Promise<unknown>, end: (session: string) => unknown, session: string) => {
      const before = ext.seen.length;
      void start(session).catch(() => {});
      await until('the call', () => ext.seen.slice(before).some((m) => m.type === 'TOOL_CALL'));
      await end(session);
      await until('the cancel', () => ext.seen.slice(before).some((m) => m.type === 'CANCEL_CALL'));
      return ext.seen.slice(before).find((m) => m.type === 'CANCEL_CALL')?.reason;
    };
    const request = new AbortController();
    const byHttp = () => fetch(`http://127.0.0.1:${port}/api/tool`, { method: 'POST', headers: auth(), body: '{"tool":"tabs_context_mcp"}', signal: request.signal });
    assert.equal(await reasonOf(byHttp, () => request.abort(), 'http'), 'client-disconnected');

    const init = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize' });
    const headers = { ...auth(), 'Mcp-Session-Id': init.headers.get('mcp-session-id') ?? '' };
    const byMcp = () => post('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'tabs_context_mcp' } }, headers);
    assert.equal(await reasonOf(byMcp, () => fetch(`http://127.0.0.1:${port}/mcp`, { method: 'DELETE', headers }), 'mcp'), 'client-disconnected');

    const second = new NotSimpleMcpCoordinator(port);
    second.setClientIdentity('s_second');
    await second.start();
    assert.equal(await reasonOf((s) => second.callExtensionTool(s, 'tabs_context_mcp'), (s) => second.end(s), 's_second'), 'client-disconnected');

    const cancel = new AbortController();
    const own = () => hub.callExtensionTool('s1', 'tabs_context_mcp', {}, { signal: cancel.signal });
    assert.equal(await reasonOf(own, () => cancel.abort(), 's1'), 'client-cancelled');
  });

  test('calls the hub no longer waits for are cancelled right after HELLO_OK', async () => {
    const { key } = await pair();
    await restartHub();
    const again = await browser({ secret: key, calls: ['req_old_1', 'req_old_2'] });
    await until('both cancels', () => again.seen.filter((m) => m.type === 'CANCEL_CALL').length === 2);
    assert.deepEqual(again.seen.slice(1).map((m) => [m.type, m.requestId, m.reason]), [
      ['HELLO_OK', undefined, undefined], ['CANCEL_CALL', 'req_old_1', 'timeout'], ['CANCEL_CALL', 'req_old_2', 'timeout'],
    ]);
  });

  test('a rename survives a reconnect like any other call', async () => {
    const ext = await pair();
    const renamed = call('browser_targets', { action: 'rename', label: 'Work' });
    const { requestId } = await ext.next('RENAME_BROWSER');
    ext.close();
    await sleep(50);
    const again = await browser({ secret: ext.key, calls: [String(requestId)] });
    again.send({ type: 'TOOL_RESULT', requestId, success: true, result: { browserId: 'brw_a', label: 'Work' } });
    assert.equal((await soon(renamed)).label, 'Work');
    assert.equal((await again.next('RESULT_ACK')).requestId, requestId);
  });

  test('{ error } from a handler is an error for the agent', async () => {
    await browser({ answer: () => ({ error: 'Cookie not found', key: 'a' }) });
    const rpc = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'storage_manager', arguments: { tabId: 1 } } });
    assert.equal(((await rpc.json()) as { result: Json }).result.isError, true);
    const api = (await (await post('/api/tool', { tool: 'storage_manager', arguments: { tabId: 1 } })).json()) as Json;
    assert.deepEqual([api.ok, api.error], [false, 'Cookie not found']);
  });
});

describe('sizes and other hub processes', () => {
  test('a request that is too large gets 413', async () => {
    const big = JSON.stringify({ tool: 'x', arguments: { data: 'x'.repeat(60 * 1024 * 1024) } });
    for (const at of ['/api/tool', '/mcp']) assert.equal((await post(at, big)).status, 413, at);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/status`)).status, 200);
  });

  test('a message that is too large closes that connection and not the hub', async () => {
    const ext = await browser({ answer: () => 'x'.repeat(51 * 1024 * 1024) });
    await assert.rejects(soon(call('tabs_context_mcp'), 10_000), /broke during this call/);
    await until('closed', () => ext.closed !== null);
    await browser({ id: 'brw_b' });
    assert.equal((await call('tabs_context_mcp', {}, 's2')).from, 'brw_b');
  });

  test('when the primary ends, its forwarded calls fail at once and the next one works', async () => {
    const ext = await browser({ answer: () => undefined });
    const second = new NotSimpleMcpCoordinator(port);
    second.setClientIdentity('s_second');
    open.push(second);
    assert.equal((await second.start()).mode, 'secondary-client');
    const running = second.callExtensionTool('s_second', 'tabs_context_mcp');
    await ext.next('TOOL_CALL');
    const outcome = assert.rejects(soon(running), /may or may not have happened/);
    await hub.close();
    await outcome;
    const next = second.callExtensionTool('s_second', 'browser_targets', { action: 'list' }) as Promise<Json>;
    assert.equal((await soon(next)).connectedCount, 0);
    assert.equal(second.isPrimaryHub, true);
  });

  test('an error and an empty result come back through a second hub', async () => {
    await browser({ answer: ({ tool, requestId }, self) => {
      if (tool === 'find') throw new Error('Nothing found');
      self.send({ type: 'TOOL_RESULT', requestId, success: true });
    } });
    const second = new NotSimpleMcpCoordinator(port);
    open.push(second);
    await second.start();
    await assert.rejects(soon(second.callExtensionTool('s', 'find', { tabId: 1 })), { name: 'TestError', message: 'Nothing found' });
    assert.equal(await soon(second.callExtensionTool('s', 'resize_window', { tabId: 1 })), undefined);
  });

  test('a second hub keeps trying after an error that is not a busy port', async () => {
    const second = new NotSimpleMcpCoordinator(port);
    open.push(second);
    await second.start();
    const listen = http.Server.prototype.listen;
    let failures = 0;
    http.Server.prototype.listen = function (this: http.Server) {
      failures++;
      setImmediate(() => this.emit('error', Object.assign(new Error('no buffers'), { code: 'ENOBUFS' })));
      return this;
    } as typeof listen;
    try {
      await hub.close();
      await until('two failures', () => failures >= 2);
    } finally {
      http.Server.prototype.listen = listen;
    }
    await until('the second hub takes over', () => second.isPrimaryHub);
  });
});

describe('files', () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const shot = () => ({ mimeType: 'image/png', base64: png.toString('base64') });
  const target = (name: string) => path.join(home, name);

  test('savePath does not replace a file unless told to', async () => {
    const ext = await browser({ answer: shot });
    fs.writeFileSync(target('precious.png'), 'precious');
    await assert.rejects(soon(call('computer', { tabId: 1, action: 'screenshot', savePath: target('precious.png') })), /overwrite: true/);
    assert.equal(fs.readFileSync(target('precious.png'), 'utf8'), 'precious');
    assert.equal(ext.seen.length, 0);
    await call('computer', { tabId: 1, action: 'screenshot', savePath: target('precious.png'), overwrite: true });
    assert.deepEqual(fs.readFileSync(target('precious.png')), png);
  });

  test('keys, credentials and unexpected kinds of files are out of reach', async () => {
    const ext = await browser({ answer: shot });
    fs.mkdirSync(target('.ssh'));
    for (const name of ['.ssh/id_rsa', '.env', '.env.local', 'server.pem', '.npmrc', '.ssh/notes.txt']) {
      fs.writeFileSync(target(name), 'secret');
      await assert.rejects(soon(call('file_upload', { tabId: 1, paths: [target(name)] })), /keys, credentials/, name);
    }
    for (const name of ['.ssh/a.png', '.git/hooks/a.js']) {
      await assert.rejects(soon(call('computer', { tabId: 1, savePath: target(name) })), /keys, credentials/, name);
    }
    for (const name of ['run.bat', 'profile']) {
      await assert.rejects(soon(call('computer', { tabId: 1, savePath: target(name) })), /savePath must end in/, name);
    }
    assert.equal(ext.seen.length, 0);
  });

  test('a link does not lead around the rules', async () => {
    await browser({ answer: shot });
    fs.mkdirSync(target('.ssh'));
    fs.writeFileSync(target('.ssh/config.txt'), 'secret');
    fs.symlinkSync(target('.ssh'), target('photos'), 'junction');
    await assert.rejects(soon(call('file_upload', { tabId: 1, paths: [target('photos/config.txt')] })), /keys, credentials/);
    await assert.rejects(soon(call('computer', { tabId: 1, savePath: target('photos/a.png') })), /keys, credentials/);
  });

  test('uploads have a size limit', async () => {
    await browser();
    fs.writeFileSync(target('big.zip'), '');
    fs.truncateSync(target('big.zip'), 26 * 1024 * 1024);
    await assert.rejects(soon(call('file_upload', { tabId: 1, paths: [target('big.zip')] })), { name: 'TooLargeError' });
  });

  test('a paired extension gets file contents only when it asks, and only those of the call', async () => {
    fs.writeFileSync(target('a.txt'), 'hello');
    fs.writeFileSync(target('b.txt'), 'other');
    const ext = await pair({
      answer: async (msg, self) => {
        self.send({ type: 'FILES_REQUEST', requestId: msg.requestId, fileRequestId: 'f1', paths: [target('b.txt')] });
        await until('first answer', () => self.seen.some((m) => m.fileRequestId === 'f1'));
        self.send({ type: 'FILES_REQUEST', requestId: msg.requestId, fileRequestId: 'f2', paths: [target('a.txt')] });
        await until('second answer', () => self.seen.some((m) => m.fileRequestId === 'f2'));
        return { ok: true };
      },
    });
    await soon(call('browser_batch', { tabId: 1, steps: [{ tool: 'file_upload', arguments: { paths: [target('a.txt')] } }] }));
    assert.ok(!JSON.stringify(ext.seen.find((m) => m.type === 'TOOL_CALL')).includes(Buffer.from('hello').toString('base64')));
    const answers = ext.seen.filter((m) => m.type === 'FILES_RESPONSE') as { error?: string; files?: { name: string; base64: string }[] }[];
    assert.match(answers[0].error ?? '', /did not name/);
    assert.deepEqual(answers[1].files?.map((f) => [f.name, f.base64]), [['a.txt', Buffer.from('hello').toString('base64')]]);
  });

  test('files, savePath and images work inside a batch', async () => {
    fs.writeFileSync(target('a.txt'), 'hello');
    const ext = await browser({
      answer: () => ({
        results: [
          { step: 1, tool: 'file_upload', status: 'ok', result: { ok: true } },
          { step: 2, tool: 'computer', status: 'ok', result: shot() },
          { step: 3, tool: 'computer', status: 'ok', result: shot() },
        ],
      }),
    });
    const steps = [
      { tool: 'file_upload', arguments: { paths: [target('a.txt')] } },
      { name: 'computer', args: { action: 'screenshot', savePath: target('shot.png') } },
      { tool: 'computer', arguments: { action: 'screenshot' } },
    ];
    const rpc = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'browser_batch', arguments: { tabId: 1, steps } } });
    const { content } = ((await rpc.json()) as { result: { content: Json[] } }).result;
    const sent = (await ext.next('TOOL_CALL')).arguments as { steps: { arguments: Json }[] };
    assert.equal((sent.steps[0].arguments.files as Json[]).length, 1);
    assert.equal('savePath' in sent.steps[1].arguments, false);
    assert.deepEqual(fs.readFileSync(target('shot.png')), png);
    assert.deepEqual(content.map((c) => c.type), ['image', 'text']);
    assert.ok(!String(content[1].text).includes(shot().base64));
  });

  test('a relative path over HTTP is refused, over stdio it is the folder of the agent', async () => {
    const ext = await browser({ answer: shot });
    const refused = (await (await post('/api/tool', { tool: 'computer', arguments: { tabId: 1, savePath: 'shot.png' } })).json()) as Json;
    assert.match(String(refused.error), /absolute path/);
    assert.equal(ext.seen.length, 0);
    const name = `nsm-relative-${process.pid}.png`;
    try {
      assert.equal((await call('computer', { tabId: 1, savePath: name })).savedTo, fs.realpathSync.native(name));
    } finally {
      fs.rmSync(name, { force: true });
    }
  });

  test('a file that cannot be saved does not turn a finished action into a failure', async () => {
    await browser({ answer: () => { fs.writeFileSync(target('late.png'), 'x'); return shot(); } });
    const result = await call('computer', { tabId: 1, savePath: target('late.png') });
    assert.match(String(result.saveError), /Done, but not saved/);
    assert.equal(result.base64, shot().base64);
  });
});
