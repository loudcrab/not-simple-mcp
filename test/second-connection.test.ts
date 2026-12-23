// A command and a browser connect twice before they speak, see HelloChallenge in messages.ts. Here the hub changes, or ends, between any two steps.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, test } from 'node:test';
import { HubBridge } from '../extension-src/background/bridge.ts';
import { ask, openHub } from '../mcp-server/src/primary-link.ts';
import { api } from '../mcp-server/src/hub-client.ts';
import { NotSimpleMcpCoordinator } from '../mcp-server/src/hub.ts';
import { hub, type Json, offerCode, open, port, restartHub, soon, startHub, startNativeHost, until, useHub } from '../mcp-server/test/hub-helpers.ts';
import { sockets } from './browser-socket.ts';
import { installFakeChrome } from './fake-chrome.ts';

useHub();
const bridges: HubBridge[] = [];
afterEach(() => {
  for (const bridge of bridges.splice(0)) {
    Object.assign(bridge, { connect: () => new Promise(() => {}) });
    bridge.ensureConnected();
  }
  for (const ws of sockets.splice(0)) ws.terminate();
});

/** A program that listens on the port while no hub does, and later joins the connections it holds to the hub that has come. */
function programBetween() {
  const held: net.Socket[] = [];
  const ports = new Set<number>();
  let toHub = '';
  let server: net.Server;
  const me = {
    held, ports,
    get toHub() { return toHub; },
    take: () => new Promise<void>((resolve, reject) => {
      server = net.createServer({ pauseOnConnect: true }, (socket) => void held.push(socket.on('error', () => {})));
      server.once('error', reject).listen(port, '127.0.0.1', () => resolve());
    }),
    letGo: () => void server.close(),
    /** `change` may wait: the client gets nothing before it has ended. */
    async passOn(socket: net.Socket, change: (data: Buffer) => Buffer | Promise<Buffer> = (data) => data) {
      const hubSide = net.connect(port, '127.0.0.1').on('error', () => {});
      await new Promise((resolve) => hubSide.once('connect', resolve));
      ports.add(hubSide.localPort as number);
      let turn = Promise.resolve();
      hubSide.on('data', (data) => (turn = turn.then(async () => void socket.write(await change(data)))));
      socket.on('data', (data) => (toHub += String(data)));
      socket.on('close', () => hubSide.destroy());
      socket.pipe(hubSide);
    },
  };
  open.push({ close: () => (held.forEach((socket) => socket.destroy()), server?.close()) });
  return me;
}

describe('the hub changes between the two connections, and another program has the port meanwhile', () => {
  /** The first proof comes from hub 1, the second connection goes through the program to hub 2. */
  async function changeHub(ask: () => unknown, has: string, second: (first: string) => (data: Buffer) => Buffer) {
    const between = programBetween();
    await hub.close();
    await between.take();
    ask();
    await until('the first connection', () => between.held.length === 1);
    between.letGo();
    const one = await startHub();
    const { listenId } = (one as unknown as { browsers: { listenId: string } }).browsers;
    let ended = false;
    await between.passOn(between.held[0], async (data) => {
      if (String(data).includes(has) && !ended) {
        ended = true;
        await one.close();
        await between.take();
      }
      return data;
    });
    await until('the second connection', () => between.held.length === 2);
    between.letGo();
    await startHub();
    await between.passOn(between.held[1], second(listenId));
    return between;
  }

  test('a command shows the key only on a connection of its own to the new hub', async () => {
    process.env.NSM_PORT = String(port);
    let command!: Promise<Response>;
    const between = await changeHub(() => (command = api('/api/tool', { tool: 'browser_targets', arguments: { label: 'private' } })), '"proof"', () => (data) => data);
    assert.equal((await soon(command, 15_000)).status, 200);
    assert.doesNotMatch(between.toHub, /authorization|private/i);
  });

  test('a command ends with an error when the second hub is given out as the first one', async () => {
    process.env.NSM_PORT = String(port);
    let command!: Promise<string>;
    const between = await changeHub(
      () => (command = api('/api/tool', { tool: 'browser_targets', arguments: { label: 'private' } }).then(() => 'it worked', (err: Error) => err.message)),
      '"proof"',
      (first) => (data) => Buffer.from(String(data).replace(/"listenId":"[0-9a-f]+"/, `"listenId":"${first}"`))
    );
    assert.match(await soon(command), /which does not know this hub's key/);
    assert.doesNotMatch(between.toHub, /authorization|private/i);
  });

  test('a browser takes calls only on a connection of its own to the new hub', async () => {
    const state = installFakeChrome();
    state.areas.local.nsmBridgeUrl = `ws://127.0.0.1:${port}/extension`;
    const bridge = new HubBridge({ execute: async () => 'done', onAgentLeft: async () => {}, onHealth: () => {} });
    bridges.push(bridge);
    await bridge.start();
    await until('a code', () => bridge.view().pairing);
    const { answer } = await offerCode(bridge.view().pairing!.code);
    bridge.ensureConnected();
    assert.equal((await soon(answer, 8000)).paired, true);
    await until('connected', () => bridge.health === 'connected');

    const between = await changeHub(() => bridge.ensureConnected(), 'HELLO_CHALLENGE', () => (data) => data);
    await until('connected again', () => (bridge.ensureConnected(), bridge.health === 'connected'), 8000);
    const now = open.filter((one) => one instanceof NotSimpleMcpCoordinator).at(-1) as unknown as { browsers: { peers: Map<string, { ws: { _socket: net.Socket } }> } };
    const [peer] = [...now.browsers.peers.values()];
    assert.equal(between.ports.has(peer.ws._socket.remotePort as number), false, 'the calls go through the program');
  });
});

describe('the connection that carries the key is the one that has proved it', () => {
  /** The socket of the last proof, and the one each upgrade came over. */
  function watch() {
    const { httpServer } = hub as unknown as { httpServer: http.Server };
    const seen: { proved?: net.Socket; upgrades: [string, boolean][] } = { upgrades: [] };
    httpServer.prependListener('request', (req) => void (req.headers['x-nsm-nonce'] && (seen.proved = req.socket)));
    httpServer.prependListener('upgrade', (req, socket) => void seen.upgrades.push([String(req.url), socket === seen.proved]));
    return seen;
  }

  test('of a second hub process', async () => {
    const seen = watch();
    const agent = new NotSimpleMcpCoordinator(port);
    open.push(agent);
    assert.equal((await agent.start()).mode, 'secondary-client');
    assert.deepEqual(seen.upgrades, [['/mcp-client', true]]);
  });

  test('of the native host', async () => {
    const seen = watch();
    startNativeHost(() => {});
    await until('the host is there', () => seen.upgrades.some(([url]) => url.startsWith('/extension')), 15_000);
    assert.deepEqual(seen.upgrades.map(([url, same]) => [url.split('?')[0], same]).sort(), [['/extension', true], ['/mcp-client', true]]);
  });
});

test('every time a hub takes the port it has another listenId, and the proof is bound to it', async () => {
  const idOf = async () => ((await (await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { 'x-nsm-nonce': 'n' } })).json()) as Json);
  const first = await idOf();
  await restartHub();
  const second = await idOf();
  assert.notEqual(first.listenId, second.listenId);
  assert.notEqual(first.proof, second.proof);
});

describe('a connection that ends at any moment is one error', () => {
  const end = (work: Promise<unknown>) => soon(work.then(() => 'it worked', (err: Error) => `error: ${err.message}`), 6000);
  test('right after the proof, before the request', async () => {
    process.env.NSM_PORT = String(port);
    const socket = (await openHub(port)) as net.Socket;
    void hub.close();
    assert.match(await end(ask(socket, port, '/api/status')), /^error/);
  });
  test('while the hub works on the request, and after the first line of its answer', async () => {
    process.env.NSM_PORT = String(port);
    const command = end(api('/api/pair', { code: 'a'.repeat(32) }));
    await until('it waits', () => (hub as unknown as { browsers: { codes: Map<string, unknown> } }).browsers.codes.size === 1);
    await hub.close();
    assert.match(await command, /^error/);
    const server = http.createServer((_req, res) => (res.writeHead(200, { 'Content-Length': 100 }).write('{'), setTimeout(() => res.destroy(), 30)));
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    open.push({ close: () => server.close() });
    assert.match(await end(ask(net.connect(port, '127.0.0.1'), port, '/x')), /^error/);
  });
  test('an agent whose call is under way hears of it once', async () => {
    const agent = new NotSimpleMcpCoordinator(port);
    open.push(agent);
    await agent.start();
    let ends = 0;
    const work = agent.callExtensionTool('s', 'read_page', { tabId: 1 }).finally(() => ends++);
    await until('it runs', () => hub.busy);
    await hub.close();
    assert.match(await end(work), /^error/);
    assert.equal(ends, 1);
  });
});
