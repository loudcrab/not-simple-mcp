import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { describe, test } from 'node:test';
import { WebSocket } from 'ws';
import { NotSimpleMcpCoordinator } from '../src/hub.ts';
import { newPairingCode } from '../../protocol/handshake.ts';
import {
  FakeExtension, auth, browser, call, freePort, home, hub, open, pair, port, post, restartHub, shorten, sleep, soon, stateFile, until, useHub, type Json,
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

  test('an upgrade to an address that is none gets 400, and the hub goes on', async () => {
    const answers = ['//', '///', '//:', '//?v=2', 'http://[', 'ws://%', '/\\'].map(async (address) => {
      const socket = net.connect(port, '127.0.0.1');
      open.push({ close: () => socket.destroy() });
      const answer = new Promise((resolve, reject) => socket.once('data', (data) => resolve(String(data).split('\r\n')[0])).once('error', reject));
      socket.write(`GET ${address} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
      return [address, await soon(answer)];
    });
    for (const [address, answer] of await Promise.all(answers)) assert.equal(answer, 'HTTP/1.1 400 Bad Request', String(address));
    await browser();
    assert.equal((await call('tabs_context_mcp')).from, 'brw_a');
  });

  test('an error of the server that listens is written down, and the hub goes on', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    (hub as unknown as { httpServer: http.Server }).httpServer.emit('error', new Error('accept EMFILE'));
    assert.deepEqual(log.mock.calls.map((c) => c.arguments), [['[Not Simple MCP Hub] accept EMFILE']]);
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
    await assert.rejects(soon(second.callExtensionTool('s', 'tabs_context_mcp') as Promise<unknown>, 8000), /2\.4\.0 \(process 42\).*Close the agents/);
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

describe('an HTTP session', () => {
  test('has the MCP version the client asks for when the hub knows it, otherwise the newest of the hub', async () => {
    const answered = async (protocolVersion?: unknown) => {
      const answer = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion } });
      return ((await answer.json()) as { result: Json }).result.protocolVersion;
    };
    for (const known of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']) assert.equal(await answered(known), known);
    for (const unknown of ['2099-01-01', 'banana', {}, undefined]) assert.equal(await answered(unknown), '2025-11-25', String(unknown));
    const asks = (version: string) => post('/mcp', { jsonrpc: '2.0', id: 2, method: 'ping' }, { ...auth(), 'MCP-Protocol-Version': version });
    assert.deepEqual([(await asks('2025-06-18')).status, (await asks('2099-01-01')).status], [200, 400]);
  });
  test('that was ended is not brought back by its open event stream', async () => {
    const short = shorten('setInterval', 20_000, 50);
    try {
      const init = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize' });
      const headers = { ...auth(), 'Mcp-Session-Id': init.headers.get('mcp-session-id') ?? '' };
      const events = await fetch(`http://127.0.0.1:${port}/mcp`, { headers: { ...headers, Accept: 'text/event-stream' } });
      await sleep(200);
      assert.equal((await post('/mcp', { jsonrpc: '2.0', id: 2, method: 'ping' }, headers)).status, 200);
      await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'DELETE', headers });
      await sleep(200);
      assert.equal((await post('/mcp', { jsonrpc: '2.0', id: 3, method: 'ping' }, headers)).status, 404);
      assert.match(await soon(events.text()), /ready[^]*keepalive/);
    } finally {
      short.mock.restore();
    }
  });
});

describe('the first call after the start of the hub', () => {
  const late = async (act: () => Promise<Json>) => {
    const { key } = await pair({ id: 'brw_a' });
    await restartHub();
    const answer = act();
    await sleep(2500);
    await browser({ id: 'brw_a', secret: key });
    return soon(answer);
  };

  test('waits for a paired browser, which looks for the hub every five seconds', async () => {
    assert.equal((await late(() => call('tabs_context_mcp'))).from, 'brw_a');
  });

  test('also when it asks which browsers there are', async () => {
    assert.equal((await late(() => call('browser_targets', { action: 'list' }))).connectedCount, 1);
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
  test('gets no files from disk before the pairing, and everything else works', async () => {
    fs.writeFileSync(stateFile('../a.txt'), 'hello');
    const ext = await browser({ id: 'brw_old' });
    const upload = { paths: [stateFile('../a.txt')] };
    const steps = [{ tool: 'navigate', arguments: { url: 'http://a' } }, { name: 'file_upload', args: upload }];
    for (const refused of [call('file_upload', { tabId: 1, ...upload }), call('browser_batch', { tabId: 1, steps })]) {
      await assert.rejects(soon(refused), { name: 'FileAccessError', message: /without pairing.*setup --pair/ });
    }
    assert.ok(!ext.seen.some((m) => m.type === 'TOOL_CALL'));
    assert.equal((await call('browser_batch', { tabId: 1, steps: steps.slice(0, 1) })).from, 'brw_old');
  });

  test('is turned away where no old hub has been, and the agent learns the way out', async () => {
    await restartHub(() => fs.rmSync(path.join(home, '.not-simple-mcp'), { recursive: true }));
    await assert.rejects(soon(call('tabs_context_mcp')), /No browser is connected/);
    await assert.rejects(browser({ id: 'brw_old' }), /401/);
    await assert.rejects(soon(call('tabs_context_mcp')), { name: 'NotConnectedError', message: /version 2\.4 or older.*Update the extension.*setup --pair/ });
    const status = (await (await fetch(`http://127.0.0.1:${port}/api/status`, { headers: auth() })).json()) as Json;
    assert.deepEqual([status.oldExtensionsAllowed, status.oldExtensionRefused], [false, true]);
    await pair();
    assert.equal((await call('tabs_context_mcp')).from, 'brw_a');
  });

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
