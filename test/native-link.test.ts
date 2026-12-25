// The extension through the native host: the real host process and the real hub, started without Chrome's launcher.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { HubBridge } from '../extension-src/background/bridge.ts';
import { openNative } from '../extension-src/background/hub-link.ts';
import type { RunningCall } from '../extension-src/background/running-call.ts';
import { auth, freePort, giveCode, hub, type Json, port, post, shorten, sleep, startNativeHost, until, useHub } from '../mcp-server/test/hub-helpers.ts';
import { HANDSHAKE_TIMEOUT_MS } from '../protocol/messages.ts';
import type { NativeMessage } from '../protocol/native.ts';
import { sockets } from './browser-socket.ts';
import { installFakeChrome } from './fake-chrome.ts';

useHub();

/** What a program behind chrome.runtime.connectNative does. */
type Program = (say: (message: unknown) => void, exit: (error?: string) => void) => { hear(message: unknown): void; end(): void };
/** Each start of a host, with what the extension did to its port. */
let starts: { closed: boolean; exit(): void }[] = [];
let allowed = false;
let bridge: HubBridge;
let chromeState: ReturnType<typeof installFakeChrome>;

const hostOn = (hubAt?: number): Program => (say, exit) => {
  const { host, write } = startNativeHost((message: NativeMessage) => say(message), hubAt);
  host.on('close', () => exit('Native host has exited.'));
  return { hear: write, end: () => host.stdin.end() };
};
const realHost = hostOn();
const unregistered: Program = (_say, exit) => (setTimeout(exit, 0, 'Specified native messaging host not found.'), { hear() {}, end() {} });

/** The port as Chrome makes it: a closed one throws when it is written to, and does not tell the side that closed it. */
function connectNative(program: Program) {
  return (name: string) => {
    assert.equal(name, 'com.not_simple_mcp.hub');
    const heard: ((message: unknown) => void)[] = [];
    const gone: (() => void)[] = [];
    const exit = (error?: string) => {
      if (start.closed) return;
      start.closed = true;
      Object.assign(chrome.runtime, { lastError: error && { message: error } });
      for (const listen of gone) listen();
      Object.assign(chrome.runtime, { lastError: undefined });
    };
    const start = { closed: false, exit };
    starts.push(start);
    const behind = program((message) => void (start.closed || heard.forEach((listen) => listen(message))), exit);
    return {
      onMessage: { addListener: (listen: (message: unknown) => void) => heard.push(listen) },
      onDisconnect: { addListener: (listen: () => void) => gone.push(listen) },
      postMessage(message: unknown) {
        if (start.closed) throw new Error('Attempting to use a disconnected port object');
        behind.hear(message);
      },
      disconnect() {
        if (!start.closed) behind.end();
        start.closed = true;
      },
    };
  };
}

beforeEach(() => {
  starts = [];
  allowed = true;
  sockets.length = 0;
  chromeState = installFakeChrome();
  Object.assign(chrome.permissions, { contains: async ({ permissions }: { permissions: string[] }) => allowed && permissions[0] === 'nativeMessaging' });
});
afterEach(() => stop());

function stop() {
  Object.assign(bridge, { connect: () => new Promise(() => {}) });
  bridge.reconnect();
}
async function start(program: Program, work: (args: Json, call: RunningCall) => unknown = () => ({ from: 'extension' })) {
  Object.assign(chrome.runtime, { connectNative: connectNative(program) });
  chromeState.areas.local.nsmBridgeUrl = `ws://127.0.0.1:${port}/extension`;
  bridge = new HubBridge({ execute: async (_session, _tool, args, { call }) => work(args, call), onAgentLeft: async () => {}, onHealth: () => {} });
  await bridge.start();
}
const reaches = (health: string, ms = 10_000) => until(`${health}, now: ${JSON.stringify(bridge.view())}`, () => bridge.health === health, ms);
const tool = async (args: Json = {}) => (await (await post('/api/tool', { tool: 'javascript_tool', arguments: { tabId: 1, ...args } }, auth())).json()) as { result: Json };

/** The key is in the storage and the hub knows it, as after `setup --pair`. */
async function pairedBefore() {
  allowed = false;
  await start(unregistered);
  await until('a code', () => bridge.view().pairing);
  const answered = giveCode(bridge.view().pairing!.code);
  await sleep(50);
  bridge.ensureConnected();
  const said = await answered;
  assert.equal(said.paired, true, JSON.stringify(said));
  await reaches('connected');
  stop();
  sockets.length = 0;
  allowed = true;
}

test('a paired browser starts the hub itself, and tools work through the host in both directions', async () => {
  await pairedBefore();
  await hub.close();
  await start(realHost, ({ text }) => ({ back: text }));
  await reaches('connected');
  assert.deepEqual(bridge.view().nativeHost, { used: true, problem: '' });
  assert.deepEqual([sockets.length, starts.length], [0, 1]);
  // More than one message of Chrome may carry.
  const big = 'ж€'.repeat(800_000);
  assert.equal((await tool({ text: big })).result.back, big);

  // The person takes the permission back: the host ends, and with it the hub that it was.
  allowed = false;
  bridge.reconnect();
  await reaches('no-hub');
  assert.equal(starts[0].closed, true);
  assert.deepEqual(bridge.view().nativeHost, { used: false, problem: '' });
  assert.equal(starts.length, 1);
});

test('when the host ends, a call in work is answered over the next connection', async () => {
  await pairedBefore();
  const { promise: work, resolve: finish } = Promise.withResolvers<object>();
  await start(realHost, () => work);
  await reaches('connected');
  const answer = tool();
  await sleep(200);
  starts[0].exit();
  finish({ from: 'extension' });
  assert.deepEqual((await answer).result.from, 'extension');
  // Each lost connection is worth one more start of the host.
  assert.equal(starts.length, 2);
  assert.equal(bridge.view().nativeHost.used, true);
});

test('without the permission no host is started, and pairing takes the WebSocket also with it', async () => {
  await pairedBefore();
  assert.equal(starts.length, 0);
  delete chromeState.areas.local.nsmHubKey;
  await start(realHost);
  await reaches('unpaired');
  await until('a second try', () => sockets.length > 1);
  assert.equal(starts.length, 0);

  // A hub that has lost the pairing: the host is no way around it.
  stop();
  chromeState.areas.local.nsmHubKey = 'f'.repeat(64);
  // The pauses between these tries take three seconds of real time, and how often it tries is what matters here.
  const pauses = [0, 1, 2].map((failures) => shorten('setTimeout', 750 * 1.4 ** failures, 20));
  try {
    await start(realHost);
    await until('three tries', () => sockets.length > 6);
    assert.ok(starts.length <= 1, `${starts.length} starts`);
  } finally {
    for (const pause of pauses.reverse()) pause.mock.restore();
  }
});

test('a host that is not registered: the WebSocket works, the reason is shown, and Chrome is not asked again and again', async () => {
  await pairedBefore();
  await start(unregistered);
  await reaches('connected');
  assert.deepEqual(bridge.view().nativeHost, { used: false, problem: 'Specified native messaging host not found.' });
  // Each connection takes two, see messages.ts.
  assert.deepEqual([sockets.length, starts.length], [2, 1]);
  await hub.close();
  await until('some tries without a hub', () => sockets.length > 3);
  assert.equal(starts.length, 2);
});

test('a host of a hub on another port than the one in the settings is not used', async () => {
  await pairedBefore();
  const other = await freePort();
  await start(hostOn(other));
  await reaches('connected');
  assert.deepEqual((await tool()).result?.from, 'extension');
  assert.equal(starts[0].closed, true);
  const problem = `The native host uses port ${other}, and the settings say ${port}. Run setup --native-host again with NSM_PORT=${port}.`;
  assert.deepEqual(bridge.view().nativeHost, { used: false, problem });
});

for (const [what, program, reason] of [
  ['says nothing', () => ({ hear() {}, end() {} }), /does not answer/],
  ['speaks something else', (say) => (setTimeout(say, 0, { hello: 1 }), { hear() {}, end() {} }), /something else/],
] as [string, Program, RegExp][]) {
  test(`a host that ${what} is closed, and the WebSocket works`, async () => {
    await pairedBefore();
    const pauses = shorten('setTimeout', HANDSHAKE_TIMEOUT_MS, 100);
    try {
      await start(program);
      await reaches('connected');
    } finally {
      pauses.mock.restore();
    }
    assert.match(bridge.view().nativeHost.problem, reason);
    assert.deepEqual([starts.length, starts[0].closed], [1, true]);
  });
}

test('what the host sent before its end still arrives, and nothing is written to its closed port', async () => {
  const program: Program = (say, exit) => {
    setTimeout(() => {
      say({ type: 'NATIVE_OPEN', port: 5 });
      say({ type: 'NATIVE_CHUNK', data: 'the la', last: false });
      say({ type: 'NATIVE_CHUNK', data: 'st word', last: true });
      exit();
    });
    return { hear() {}, end() {} };
  };
  Object.assign(chrome.runtime, { connectNative: connectNative(program) });
  const pipe = await openNative(new AbortController().signal);
  assert.equal(pipe.port, 5);
  assert.equal(await pipe.next(), 'the last word');
  pipe.send('an answer that comes too late');
  assert.equal(await pipe.next(), null);
});

test('Chrome that gives the function only after a restart: the reason says so', async () => {
  await pairedBefore();
  await start(unregistered);
  Object.assign(chrome.runtime, { connectNative: undefined });
  bridge.reconnect();
  await reaches('connected');
  assert.match(bridge.view().nativeHost.problem, /Restart Chrome/);
});
