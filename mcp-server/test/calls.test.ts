import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, mock, test } from 'node:test';
import { NotSimpleMcpCoordinator } from '../src/hub.ts';
import { RECONNECT_GRACE_MS } from '../../protocol/messages.ts';
import {
  auth, browser, call, home, hub, open, pair, port, post, restartHub, shorten, sleep, soon, until, useHub, type Json,
} from './hub-helpers.ts';

useHub();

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

  test('a browser that does not come back ends the call after the grace, not before', async () => {
    const ext = await pair({ answer: () => undefined });
    const short = shorten('setTimeout', RECONNECT_GRACE_MS, 400);
    try {
      const result = call('tabs_context_mcp');
      let ended = false;
      const outcome = assert.rejects(soon(result).finally(() => (ended = true)), /may or may not have happened/);
      await ext.next('TOOL_CALL');
      ext.close();
      await sleep(200);
      assert.equal(ended, false);
      await outcome;
    } finally {
      short.mock.restore();
    }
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

  test('a batch step that answers { error } is a failed step', async () => {
    const step = (n: number, result: Json) => ({ step: n, tool: 'storage_manager', status: 'ok', result });
    await browser({ answer: () => ({ results: [step(1, { value: 'x' }), step(2, { error: 'Cookie not found' })] }) });
    const steps = [{ tool: 'storage_manager' }, { tool: 'storage_manager' }];
    const { results } = (await call('browser_batch', { tabId: 1, steps })) as { results: Json[] };
    assert.deepEqual(results.map((r) => [r.status, r.error]), [['ok', undefined], ['error', 'Cookie not found']]);
  });
});

describe('sizes and other hub processes', () => {
  test('an HTTP session ends after a day without use, and the browser hears of it', async () => {
    const short = shorten('setInterval', 60_000, 50);
    try {
      await restartHub();
      const ext = await browser();
      const open_ = async () => {
        const init = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize' });
        return { ...auth(), 'Mcp-Session-Id': init.headers.get('mcp-session-id') ?? '' };
      };
      const ping = (headers: Record<string, string>) => post('/mcp', { jsonrpc: '2.0', id: 2, method: 'ping' }, headers);
      const idle = await open_();
      const used = await open_();
      const now = Date.now;
      let passed = 23 * 3600_000;
      const clock = mock.method(Date, 'now', () => now() + passed);
      try {
        await sleep(120);
        assert.equal((await ping(used)).status, 200);
        assert.ok(!ext.seen.some((m) => m.type === 'SESSION_DISCONNECTED'));
        passed += 2 * 3600_000;
        await until('the browser hears', () => ext.seen.some((m) => m.type === 'SESSION_DISCONNECTED'));
        assert.equal((await ping(idle)).status, 404);
        assert.equal((await ping(used)).status, 200);
        assert.deepEqual(ext.seen.filter((m) => m.type === 'SESSION_DISCONNECTED').map((m) => m.sessionId), [idle['Mcp-Session-Id']]);
      } finally {
        clock.mock.restore();
      }
    } finally {
      short.mock.restore();
    }
  });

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
    assert.equal((await soon(next, 15_000)).connectedCount, 0);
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
    const ext = await pair({ answer: shot });
    const before = ext.seen.length;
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
    assert.equal(ext.seen.length, before);
  });

  test('the sign-in files of agents cannot be read', async () => {
    const ext = await pair();
    const before = ext.seen.length;
    const names = ['.codex/auth.json', '.gemini/oauth_creds.json', '.gemini/cli/mcp-oauth-tokens-v2.json', '.gemini/gemini-credentials.json'];
    for (const name of [...names, '.claude.json', '.codex/.sandbox-secrets/users.json', '.config/gh/hosts.yml', 'GitHub CLI/hosts.yml']) {
      fs.mkdirSync(path.dirname(target(name)), { recursive: true });
      fs.writeFileSync(target(name), 'secret');
      await assert.rejects(soon(call('file_upload', { tabId: 1, paths: [target(name)] })), /keys, credentials/, name);
    }
    assert.equal(ext.seen.length, before);
  });

  test('what an agent or an editor runs at its start cannot be written, its folders for work can', async () => {
    await pair({ answer: () => ({ textContent: '1' }) });
    const save = (name: string) => soon(call('userscript_manager', { action: 'export_userjs', scriptId: 's', savePath: target(name), overwrite: true }));
    const starts = ['.claude/settings.json', '.claude/hooks/a.js', '.cursor/mcp.json', '.gemini/config/mcp_config.json', '.codex/hooks.json', '.mcp.json'];
    const nested = ['project/.vscode/tasks.json', 'AppData/Roaming/Code/User/tasks.json', '.claude/worktrees/one/.claude/settings.json'];
    for (const name of [...starts, ...nested]) await assert.rejects(save(name), /runs at its start/, name);
    for (const name of ['.claude/worktrees/one/e2e/a.spec.ts', '.gemini/cli/scratch/a.js', '.claude/shots/a.png', 'code/user/a.ts']) {
      assert.equal(typeof (await save(name)).savedTo, 'string', name);
    }
  });

  test('a link does not lead around the rules', async () => {
    await pair({ answer: shot });
    fs.mkdirSync(target('.ssh'));
    fs.writeFileSync(target('.ssh/config.txt'), 'secret');
    fs.symlinkSync(target('.ssh'), target('photos'), 'junction');
    await assert.rejects(soon(call('file_upload', { tabId: 1, paths: [target('photos/config.txt')] })), /keys, credentials/);
    await assert.rejects(soon(call('computer', { tabId: 1, savePath: target('photos/a.png') })), /keys, credentials/);
    fs.symlinkSync(target('later'), target('next'), 'junction');
    await assert.rejects(soon(call('computer', { tabId: 1, savePath: target('next/a.png'), overwrite: true })), /is a link to something that does not exist/);
  });

  test('uploads have a size limit', async () => {
    await pair();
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
    const ext = await pair({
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
    // The extension names both paths in its question to the user, and asks for the file after it.
    assert.deepEqual(sent.steps[0].arguments, { paths: [target('a.txt')] });
    assert.equal(sent.steps[1].arguments.savePath, target('shot.png'));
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
