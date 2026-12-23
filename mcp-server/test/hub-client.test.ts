// What a command does when another program has the port of the hub, for the whole time or from some moment on.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { describe, test } from 'node:test';
import { api, browserStatus, withHub } from '../src/hub-client.ts';
import { NotSimpleMcpCoordinator } from '../src/hub.ts';
import { hub, open, pair, port, shorten, sleep, soon, until, useHub } from './hub-helpers.ts';

useHub();

/** Another program takes the port. `seen` is all it gets to know: the header with the key and the bodies. */
async function another(answer: http.RequestListener) {
  await hub.close();
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.headers.authorization) seen.push(`${req.url} ${req.headers.authorization}`);
    req.on('data', (part) => seen.push(String(part)));
    answer(req, res);
  });
  server.on('upgrade', (req, socket) => (seen.push(`${req.url} ${req.headers.authorization}`), socket.destroy()));
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const close = () => (server.closeAllConnections(), new Promise((resolve) => server.close(resolve)));
  open.push({ close });
  return { seen, close };
}
const failure = (work: Promise<unknown>) => soon(work.then(() => 'it worked', (err: Error) => err.message), 9000);

describe('another program on the port', () => {
  const says = (text: string, status = 200): http.RequestListener => (_req, res) => void res.writeHead(status).end(text);
  const answers: [string, http.RequestListener, RegExp][] = [
    ...['null', '[]', '1', '"x"', '{}', '{"proof":null}', '<html>', ''].map((text): [string, http.RequestListener, RegExp] => [`the answer ${text || 'without a word'}`, says(text), /is held by a program that is not/]),
    // Its words go to an agent, so nothing of it is repeated but a version and a process number.
    ...[{ hubPid: '1 or more words' }, { hubPid: 1.5 }, { hubPid: -1 }, { version: '2.4.0 or more words' }, { version: { toString: 1 } }, { version: ['2.4.0'] }].map((change): [string, http.RequestListener, RegExp] => [
      `the answer of an older hub with ${JSON.stringify(change)}`, says(JSON.stringify({ name: 'not-simple-mcp', version: '2.4.0', hubPid: 42, ...change })), /^Port \d+ is held by a program that is not the Not Simple MCP hub of this user\. Close it or set NSM_PORT\.$/,
    ]),
    ['an answer without a body', says('', 204), /is held by a program that is not/],
    ['an error', says('{"pairedBrowsers":[]}', 500), /is held by a program that is not/],
    ['a hang-up', (req) => req.socket.destroy(), /is held by a program that is not/],
    ['a hang-up in the middle', (_req, res) => (res.writeHead(200, { 'Content-Length': 100 }).write('{'), setTimeout(() => res.destroy(), 20)), /is held by a program that is not/],
    ['silence', () => {}, /takes connections and does not answer/],
    ['half an answer', (_req, res) => void res.writeHead(200).write('{'), /takes connections and does not answer/],
  ];
  test('a command and an agent say so and show it nothing, whatever it answers', async () => {
    process.env.NSM_PORT = String(port);
    const limit = shorten('setTimeout', 3000, 200);
    try {
      for (const [what, answer, message] of answers) {
        const { seen, close } = await another(answer);
        for (const work of [() => withHub(browserStatus), () => api('/api/pair', { code: 'a'.repeat(32) })]) assert.match(await failure(work()), message, what);
        const agent = new NotSimpleMcpCoordinator(port);
        await agent.start();
        assert.match((agent as unknown as { lastError: Error }).lastError.message, message, what);
        await agent.close();
        assert.deepEqual(seen, [], what);
        await close();
      }
    } finally {
      limit.mock.restore();
    }
  });

  test('that lets nobody share it: Windows gives another error then, and the agent waits for the port all the same', async (t) => {
    const { close } = await another(says('null'));
    const refused = Object.assign(new Error('listen EACCES: permission denied'), { code: 'EACCES' });
    const listen = t.mock.method(net.Server.prototype, 'listen', function (this: net.Server) {
      queueMicrotask(() => this.emit('error', refused));
      return this;
    } as never);
    const agent = new NotSimpleMcpCoordinator(port);
    open.push(agent);
    await agent.start();
    assert.match(await failure(agent.callExtensionTool('s', 'tabs_context_mcp')), /is held by a program that is not/);
    await close();
    // A port that Windows keeps for itself has no program to name.
    await assert.rejects(new NotSimpleMcpCoordinator(port).start(), refused);
    listen.mock.restore();
    await until('the agent has the port', () => agent.isPrimaryHub);
  });

  test('that takes it while a command waits for the browser gets nothing', async () => {
    process.env.NSM_PORT = String(port);
    await pair().then((ext) => ext.close());
    await until('the browser is gone', () => hub.fullStatus().browsers.length === 0);
    const waiting = failure(browserStatus());
    await sleep(300);
    const { seen } = await another(says(JSON.stringify({ pairedBrowsers: [{}], extensionConnected: true })));
    assert.match(await waiting, /is held by a program that is not/);
    assert.deepEqual(seen, []);
  });
});

test('a command is told when the hub ends and nobody takes its place', async () => {
  process.env.NSM_PORT = String(port);
  await hub.close();
  assert.match(await failure(api('/api/status')), /No hub answers on port/);
});
