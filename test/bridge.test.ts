// The bridge of the extension and the real hub, each test with its own hub, port, home folder and browser storage.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import { type Health, HubBridge } from '../extension-src/background/bridge.ts';
import type { RunningCall } from '../extension-src/background/running-call.ts';
import { setupPrompt } from '../extension-src/shared/setup-card.ts';
import type {} from '../extension-src/shared/ui-parts.ts';
import {
  auth, browser, call, freePort, hub, type Json, offerCode, open, port, restartHub, shorten, sleep, soon, stateFile, until, useHub, WebSocket, WebSocketServer,
} from '../mcp-server/test/hub-helpers.ts';
import { HANDSHAKE_TIMEOUT_MS, MAX_MESSAGE_BYTES, PAIRING_CODE_TTL_MS, RECONNECT_GRACE_MS, RESULT_TTL_MS } from '../protocol/messages.ts';
import { sockets } from './browser-socket.ts';
import { installFakeChrome } from './fake-chrome.ts';

useHub();

type Work = (tool: string, args: Json, call: RunningCall) => unknown;
let chromeState: ReturnType<typeof installFakeChrome>;
let bridges: HubBridge[] = [];
beforeEach(() => {
  chromeState = installFakeChrome();
  sockets.length = 0;
});
afterEach(() => {
  // It would go on looking for its hub and keep the test process alive.
  for (const bridge of bridges) stop(bridge);
  bridges = [];
});

/** The service worker has ended: nothing of the bridge runs any more, and its connection is gone. */
function stop(bridge: HubBridge) {
  Object.assign(bridge, { connect: () => new Promise(() => {}) });
  bridge.ensureConnected();
  sockets.at(-1)?.terminate();
}

async function start(work: Work = () => ({ from: 'extension' }), at = `ws://127.0.0.1:${port}/extension`) {
  chromeState.areas.local.nsmBridgeUrl ??= at;
  const seen: Health[] = [];
  const left: string[] = [];
  const bridge = new HubBridge({
    execute: async (_sessionId, tool, args, options) => work(tool, args, options.call),
    onAgentLeft: async (sessionId) => void left.push(sessionId),
    onHealth: (health) => void seen.push(health),
  });
  bridges.push(bridge);
  await bridge.start();
  return Object.assign(bridge, { seen, left });
}
const reaches = (bridge: HubBridge, health: Health, ms?: number) =>
  until(`${health}, now: ${JSON.stringify(bridge.view())}`, () => bridge.health === health, ms);

/** Does what the person and the agent do: the code goes from the card to `setup --pair`. */
async function pairWith(bridge: HubBridge) {
  await until('a code', () => bridge.view().pairing);
  const { answer } = await offerCode(bridge.view().pairing!.code);
  bridge.ensureConnected();
  const answered = await soon(answer, 8000);
  assert.equal(answered.paired, true, JSON.stringify(answered));
  await reaches(bridge, 'connected');
}
async function paired(work?: Work) {
  const bridge = await start(work);
  await pairWith(bridge);
  return bridge;
}
const browsers = async () => ((await (await fetch(`http://127.0.0.1:${port}/api/status`, { headers: auth() })).json()) as { browsers: Json[] }).browsers;
/** The tools are not the point here, so `connect` is what a test turns off. */
const unreachable = (bridge: HubBridge) =>
  mock.method(bridge as unknown as { connect(): Promise<void> }, 'connect', () => Promise.reject(new Error('no hub')));
/** What the extension sends from now on. */
function sending() {
  const frames: Json[] = [];
  const real = WebSocket.prototype.send;
  const spy = mock.method(WebSocket.prototype, 'send', function (this: WebSocket, ...args: Parameters<typeof real>) {
    if (sockets.includes(this)) frames.push(JSON.parse(String(args[0])) as Json);
    return real.apply(this, args);
  } as typeof real);
  return { frames, stop: () => spy.mock.restore() };
}

describe('health', () => {
  test('no hub: the address nobody answers at, and a code for the first setup', async () => {
    await hub.close();
    const bridge = await start();
    await reaches(bridge, 'no-hub');
    const { detail, pairing, paired } = bridge.view();
    assert.match(detail, new RegExp(`127\\.0\\.0\\.1:${port}`));
    assert.match(pairing!.code, /^[0-9a-f]{32}$/);
    assert.equal(paired, false);
  });

  test('unpaired until the code reaches the hub, then connected for good', async () => {
    const bridge = await start();
    await reaches(bridge, 'unpaired');
    assert.deepEqual(chromeState.areas.session.nsmPairingCode, bridge.view().pairing);
    await pairWith(bridge);

    assert.equal((await soon(call('tabs_context_mcp'))).from, 'extension');
    assert.equal(bridge.view().pairing, null);
    assert.equal(chromeState.areas.session.nsmPairingCode, undefined);
    assert.match(String(chromeState.areas.local.nsmHubKey), /^[0-9a-f]{64}$/);
    assert.deepEqual(bridge.seen.at(-1), 'connected');
    const [{ browserId, label, paired }] = await browsers();
    assert.deepEqual([browserId, label, paired], [bridge.view().browserId, bridge.view().browserLabel, true]);

    // The worker ends and starts again: the key is enough, and no code is made.
    stop(bridge);
    const again = await start();
    await reaches(again, 'connected');
    assert.deepEqual(again.seen, ['connected']);
    assert.equal(again.view().browserId, browserId);
    assert.equal(again.view().pairing, null);
  });

  test('a code survives the end of the worker, but not its 15 minutes', async () => {
    const bridge = await start();
    await reaches(bridge, 'unpaired');
    const { pairing } = bridge.view();
    stop(bridge);
    assert.deepEqual((await start()).view().pairing, pairing);

    chromeState.areas.session.nsmPairingCode = { ...pairing, expiresAt: Date.now() - 1 };
    const later = await start();
    await reaches(later, 'unpaired');
    assert.notEqual(later.view().pairing!.code, pairing!.code);
    assert.ok(later.view().pairing!.expiresAt > Date.now() + PAIRING_CODE_TTL_MS - 5000);
  });

  test('a hub that has lost the pairing: the key stays, and a new code pairs again', async () => {
    const bridge = await paired();
    const key = chromeState.areas.local.nsmHubKey;
    const file = stateFile('pairings.json');
    const kept = fs.readFileSync(file);
    await restartHub(() => fs.rmSync(file));
    // Nobody helps here: it finds the new hub by itself.
    await reaches(bridge, 'unpaired');
    assert.equal(chromeState.areas.local.nsmHubKey, key);
    await until('a code', () => bridge.view().pairing);

    // The file comes back, for example from a backup: the old key is still good.
    await restartHub(() => fs.writeFileSync(file, kept));
    bridge.ensureConnected();
    await reaches(bridge, 'connected');
    assert.equal(chromeState.areas.local.nsmHubKey, key);

    await restartHub(() => fs.rmSync(file));
    await reaches(bridge, 'no-hub');
    bridge.ensureConnected();
    await reaches(bridge, 'unpaired');
    await pairWith(bridge);
    assert.notEqual(chromeState.areas.local.nsmHubKey, key);
  });

  test('a code that somebody else has used is replaced at once', async () => {
    // It must not try by itself before the other one has used the code.
    const pauses = shorten('setTimeout', 750, 60_000);
    const bridge = await start();
    try {
      await reaches(bridge, 'unpaired');
      const { code } = bridge.view().pairing!;
      const { answer } = await offerCode(code);
      await browser({ id: 'brw_thief', secret: code, mode: 'pairing' });
      assert.equal((await answer).paired, true);
      bridge.ensureConnected();
      await until('the reason', () => bridge.view().detail.includes('already used'));
      assert.equal(bridge.health, 'unpaired');
      assert.notEqual(bridge.view().pairing!.code, code);
    } finally {
      pauses.mock.restore();
    }
    await pairWith(bridge);
  });

  test('unauthorized: a hub that cannot prove the key gets no proof, and pairing again helps', async () => {
    chromeState.areas.local.nsmBrowserId = 'brw_mine';
    const bridge = await paired();
    stop(bridge);
    chromeState.areas.local.nsmHubKey = 'f'.repeat(64);
    const sent = sending();
    const other = await start();
    await reaches(other, 'unauthorized');
    assert.match(other.view().detail, /did not prove/);
    assert.deepEqual([...new Set(sent.frames.map((m) => m.type))], ['HELLO']);
    sent.stop();
    await pairWith(other);
  });

  test('a program on another port that passes the messages on to the hub is not taken for the hub', async () => {
    const bridge = await paired();
    stop(bridge);
    const relay = net.createServer((from) => {
      const to = net.connect(port, '127.0.0.1');
      from.on('error', () => to.destroy());
      to.on('error', () => from.destroy());
      from.once('data', (head) => {
        // The hub checks the Host header, so this program writes the right one.
        to.write(String(head).replace(/^Host: .*$/im, `Host: 127.0.0.1:${port}`));
        from.pipe(to).pipe(from);
      });
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    open.push({ close: () => relay.close() });
    chromeState.areas.local.nsmBridgeUrl = `ws://127.0.0.1:${(relay.address() as net.AddressInfo).port}/extension`;
    const misled = await start();
    await reaches(misled, 'unauthorized');
    assert.ok(!misled.seen.includes('connected'));
  });
});

describe('version-mismatch', () => {
  const fakeHub = async (onConnection: (ws: { send(data: string): void; close(code?: number): void; on(event: 'message', fn: (raw: unknown) => void): void }) => void) => {
    await hub.close();
    const server = new WebSocketServer({ port, host: '127.0.0.1' });
    server.on('connection', onConnection);
    await new Promise((resolve) => server.once('listening', resolve));
    open.push({ close: () => new Promise((resolve) => (server.clients.forEach((c: { terminate(): void }) => c.terminate()), server.close(resolve))) });
  };

  test('the hub says so', async () => {
    await fakeHub((ws) =>
      ws.on('message', () => ws.send(JSON.stringify({ type: 'HELLO_REJECTED', reason: 'version-mismatch', message: 'Update the extension.', protocolVersion: 3, hubVersion: '9.0.0' })))
    );
    const bridge = await start();
    await reaches(bridge, 'version-mismatch');
    assert.deepEqual([bridge.view().detail, bridge.view().hubVersion], ['The hub 9.0.0 speaks protocol 3, the extension 2. Update the older one.', '9.0.0']);
  });

  test('whoever answers on the port chooses the reason, and not one word of the prompt for the agent', async () => {
    let answer = {};
    await fakeHub((ws) => ws.on('message', () => ws.send(JSON.stringify({ type: 'HELLO_REJECTED', protocolVersion: 2, ...answer }))));
    const bridge = await start();
    const words = 'more words';
    for (const [reason, own] of Object.entries({
      unpaired: /does not know this browser/, 'code-used': /already used/, unauthorized: /key of this browser/, 'version-mismatch': /The hub speaks protocol 2/,
    })) {
      answer = { reason, message: words, hubVersion: `3.0.0 ${words}` };
      bridge.seen.length = 0;
      await until('two tries', () => (bridge.ensureConnected(), bridge.seen.length > 1));
      const prompt = setupPrompt({ version: '3.0.0', bridge: bridge.view() }, 'Windows');
      assert.match(prompt, own);
      assert.ok(!prompt.includes(words), prompt);
      assert.equal(bridge.view().hubVersion, '');
    }
  });

  test('it sends something else first, closes with 1002, or says nothing', async () => {
    const silence = shorten('setTimeout', HANDSHAKE_TIMEOUT_MS, 200);
    try {
      let meet = (ws: { send(data: string): void; close(code?: number): void }) => ws.send('{"type":"PING"}');
      await fakeHub((ws) => ws.on('message', () => meet(ws)));
      const bridge = await start();
      await reaches(bridge, 'version-mismatch');
      for (const next of [(ws: { close(code?: number): void }) => ws.close(1002), () => {}]) {
        meet = next;
        bridge.seen.length = 0;
        bridge.ensureConnected();
        await until('the next answer', () => bridge.seen.length > 0);
        assert.deepEqual([...new Set(bridge.seen)], ['version-mismatch']);
      }
    } finally {
      silence.mock.restore();
    }
  });

  test('another program, or an old hub that wants its token, answers on the port', async () => {
    await hub.close();
    const server = http.createServer((_req, res) => res.writeHead(401).end());
    server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'));
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    open.push({ close: () => (server.closeAllConnections(), server.close()) });
    const bridge = await start();
    await reaches(bridge, 'version-mismatch');
    assert.match(bridge.view().detail, /another program or a hub of an older version/i);
  });
});

describe('the address', () => {
  test('only a hub on this computer, and saving the same address keeps the connection', async () => {
    const bridge = await paired();
    const count = sockets.length;
    for (const wrong of ['', 'http://127.0.0.1:18991', 'ws://example.com/extension', 'ws://192.168.0.5:18991/extension', 'wss://127.0.0.1/']) {
      await assert.rejects(bridge.setUrl(wrong), /address of a hub on this computer/, wrong);
    }
    await bridge.setUrl(`ws://127.0.0.1:${port}/extension`);
    assert.deepEqual([bridge.health, sockets.length], ['connected', count]);

    // The same address in other words, and one with nobody there.
    for (const name of ['localhost', '[::1]']) await bridge.setUrl(`ws://${name}:${port}`);
    assert.deepEqual([bridge.health, sockets.length], ['connected', count]);
    const other = await freePort();
    await bridge.setUrl(`ws://localhost:${other}`);
    assert.equal(chromeState.areas.local.nsmBridgeUrl, `ws://127.0.0.1:${other}/extension`);
    await reaches(bridge, 'no-hub');
    await bridge.setUrl(`ws://127.0.0.1:${port}/extension`);
    await reaches(bridge, 'connected');
    assert.ok(sockets.length > count);
  });

  test('an address that Chrome did not save is an error, and the connection stays', async () => {
    const bridge = await paired();
    const full = mock.method(chromeState.fake.storage.local, 'set', async () => Promise.reject(new Error('QUOTA_BYTES')));
    try {
      await assert.rejects(bridge.setUrl('ws://127.0.0.1:1/extension'), /QUOTA_BYTES/);
    } finally {
      full.mock.restore();
    }
    assert.equal(bridge.health, 'connected');
    assert.equal(bridge.view().url, `ws://127.0.0.1:${port}/extension`);
  });
});

describe('calls', () => {
  /** A tool that waits until the test lets it go or the call is stopped. */
  function gate() {
    const { promise, resolve } = Promise.withResolvers<unknown>();
    const stopped: string[] = [];
    let running: RunningCall | undefined;
    const work: Work = async (_tool, _args, own) => {
      running = own;
      return own.race(promise).catch((err: Error) => {
        stopped.push(`${err.name}: ${err.message}`);
        throw err;
      });
    };
    return { work, finish: resolve, stopped, started: () => until('the call to start', () => running) };
  }

  test('a result that found no connection goes out after the next handshake, once', async () => {
    const { work, finish, started } = gate();
    const bridge = await paired(work);
    const asked = call('read_page', { tabId: 1 });
    await started();
    const pause = shorten('setTimeout', 750, 300);
    sockets.at(-1)!.terminate();
    await reaches(bridge, 'no-hub');
    finish({ page: 'text' });
    await sleep(50);
    pause.mock.restore();
    assert.equal((await soon(asked)).page, 'text');

    // Once the hub has said that it has it, the next connection brings nothing.
    const { calls } = bridge as unknown as { calls: { ids: string[] } };
    await until('RESULT_ACK', () => calls.ids.length === 0);
    sockets.at(-1)!.terminate();
    await reaches(bridge, 'no-hub');
    const sent = sending();
    bridge.ensureConnected();
    await reaches(bridge, 'connected');
    await sleep(50);
    sent.stop();
    // The first HELLO only asks who listens there, on a connection of its own.
    assert.deepEqual(sent.frames.map((m) => [m.type, m.calls]), [['HELLO', undefined], ['HELLO', undefined], ['HELLO_PROOF', []]]);
  });

  test('a call that the hub does not wait for any more is stopped after the reconnect', async () => {
    const { work, stopped, started } = gate();
    const bridge = await paired(work);
    const asked = call('read_page', { tabId: 1 });
    asked.catch(() => {});
    await started();
    // It ends without a word, as after a crash.
    sockets.at(-1)!.terminate();
    await restartHub();
    await reaches(bridge, 'connected');
    await until('the stop', () => stopped.length > 0);
    assert.match(stopped[0], /^CancelledError/);
  });

  test('when the hub does not come back, its calls stop as soon as it would have given up on them', async () => {
    const { work, stopped, started } = gate();
    const bridge = await paired(work);
    call('read_page', { tabId: 1 }).catch(() => {});
    await started();
    const grace = shorten('setTimeout', RECONNECT_GRACE_MS, 100);
    const away = unreachable(bridge);
    try {
      sockets.at(-1)!.terminate();
      await until('the stop', () => stopped.length > 0, 2000);
      assert.match(stopped[0], /ConnectionLostError/);
    } finally {
      grace.mock.restore();
      away.mock.restore();
    }
  });

  test('CANCEL_CALL and the deadline end a call', async () => {
    const { work, stopped, started } = gate();
    await paired(work);
    const controller = new AbortController();
    const asked = hub.callExtensionTool('s1', 'read_page', { tabId: 1 }, { signal: controller.signal });
    await started();
    controller.abort();
    await assert.rejects(soon(asked), /cancelled/);
    await until('the stop', () => stopped.length === 1);
    assert.match(stopped[0], /CancelledError: The agent took the call back/);

    await assert.rejects(soon(hub.callExtensionTool('s1', 'read_page', { tabId: 1 }, { timeoutMs: 200 })), { name: 'TimeoutError', message: "Tool 'read_page' timed out after 200ms" });
    await until('the second stop', () => stopped.length === 2);
    assert.match(stopped[1], /TimeoutError|CancelledError/);
  });

  test('a deadline has one answer, also when the extension is first and the tool goes on without an error', async () => {
    const stopped: string[] = [];
    const frames = sending();
    await paired(async (_tool, _args, own) => {
      await own.race(new Promise(() => {})).catch((err) => stopped.push(String(err)));
      return 'half of the work';
    });
    // The first timer of this length is the one of the hub.
    const real = globalThis.setTimeout as (act: () => void, ms?: number) => unknown;
    let hubTimer = true;
    const late = mock.method(globalThis, 'setTimeout', ((act: () => void, ms?: number) => {
      const slower = ms === 200 && hubTimer;
      if (slower) hubTimer = false;
      return real(act, slower ? 600 : ms);
    }) as never);
    try {
      const asked = hub.callExtensionTool('s1', 'read_page', { tabId: 1 }, { timeoutMs: 200 });
      await assert.rejects(soon(asked), { name: 'TimeoutError', message: "Tool 'read_page' timed out after 200ms" });
      assert.match(stopped[0], /ran out of time/);
      assert.deepEqual(frames.frames.filter((m) => m.type === 'TOOL_RESULT'), []);
    } finally {
      late.mock.restore();
      frames.stop();
    }
  });

  test('a call knows by when the hub wants its answer', async () => {
    await paired((_tool, _args, own) => ({ expiresAt: own.expiresAt }));
    const { expiresAt } = await soon(hub.callExtensionTool('s1', 'read_page', { tabId: 1 }, { timeoutMs: 40_000 }) as Promise<{ expiresAt: number }>);
    assert.ok(Math.abs(expiresAt - Date.now() - 40_000) < 3000, String(expiresAt - Date.now()));
  });

  test('an answer over the limit of a frame is an error, and the connection stays', async () => {
    const bridge = await paired((tool) => (tool === 'read_page' ? 'я'.repeat(MAX_MESSAGE_BYTES / 2) : 'small'));
    await assert.rejects(soon(call('read_page', { tabId: 1 }), 10_000), { name: 'TooLargeError' });
    assert.equal(await soon(call('tabs_context_mcp') as Promise<unknown>), 'small');
    assert.equal(bridge.health, 'connected');
  });

  test('errors keep their name, and an answer without a value is an answer', async () => {
    await paired((tool) => {
      if (tool === 'read_page') throw Object.assign(new Error('not yours'), { name: 'TabConfinementError' });
    });
    await assert.rejects(soon(call('read_page', { tabId: 1 })), { name: 'TabConfinementError', message: /not yours/ });
    assert.equal(await soon(call('tabs_context_mcp') as Promise<unknown>), undefined);
  });

  test('a result nobody takes is let go after ten minutes', async () => {
    const { work, finish, started } = gate();
    const bridge = await paired(work);
    call('read_page', { tabId: 1 }).catch(() => {});
    await started();
    const ttl = shorten('setTimeout', RESULT_TTL_MS, 100);
    const away = unreachable(bridge);
    sockets.at(-1)!.terminate();
    await reaches(bridge, 'no-hub');
    finish('late');
    const { calls } = bridge as unknown as { calls: { ids: string[] } };
    assert.equal(calls.ids.length, 1);
    await until('nothing is held', () => calls.ids.length === 0, 1000);
    ttl.mock.restore();
    away.mock.restore();
  });

  test('the hub renames the browser, and the name stays', async () => {
    const bridge = await paired();
    const answer = await soon(call('browser_targets', { action: 'rename', label: '  Work  ' }));
    assert.deepEqual([answer.status, answer.label], ['renamed', 'Work']);
    assert.equal(chromeState.areas.local.nsmBrowserLabel, 'Work');
    stop(bridge);
    await reaches(await start(), 'connected');
    assert.equal((await browsers())[0].label, 'Work');
  });

  test('an agent that has left is reported, also when the browser was away', async () => {
    const bridge = await paired();
    await soon(call('tabs_context_mcp', {}, 'agent-1'));
    await hub.end('agent-1');
    await until('the end of agent-1', () => bridge.left.includes('agent-1'));
  });
});

test('Chrome did not save the pairing: it works now and says so', async () => {
  const bridge = await start();
  await reaches(bridge, 'unpaired');
  const set = chromeState.fake.storage.local.set;
  chromeState.fake.storage.local.set = async (values) => ('nsmHubKey' in values ? Promise.reject(new Error('QUOTA_BYTES')) : set(values));
  await pairWith(bridge);
  assert.match(bridge.view().detail, /The pairing holds until the browser restarts\. Chrome did not save this: QUOTA_BYTES/);
  assert.equal((await soon(call('tabs_context_mcp'))).from, 'extension');
});
