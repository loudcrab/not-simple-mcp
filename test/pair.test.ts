// The real hub and the real bridge against the contract in protocol/messages.ts: wrong codes, a program in between,
// lost state, connections that break at the worst moment, several browsers and agents.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, mock, test } from 'node:test';
import { type Health, HubBridge } from '../extension-src/background/bridge.ts';
import type { RunningCall } from '../extension-src/background/running-call.ts';
import { NotSimpleMcpCoordinator } from '../mcp-server/src/hub.ts';
import {
  auth, call, earlierProgram, home, hub, type Json, offerCode, open, port, restartHub, shorten, sleep, soon, startHub, stateFile, until, useHub, WebSocket, WebSocketServer,
} from '../mcp-server/test/hub-helpers.ts';
import { hubProof, newNonce, newPairingCode } from '../protocol/handshake.ts';
import { HANDSHAKE_TIMEOUT_MS, type Hello, MAX_MESSAGE_BYTES } from '../protocol/messages.ts';
import { sockets } from './browser-socket.ts';
import { installFakeChrome } from './fake-chrome.ts';

useHub();

type Work = (args: Json, call: RunningCall, sessionId: string) => unknown;
const started: Browser[] = [];
afterEach(() => {
  for (const one of started.splice(0)) one.stop();
  for (const ws of sockets.splice(0)) ws.terminate();
  mock.restoreAll();
});

/** A browser with its own storage. Its service worker can end and start again. */
class Browser {
  private readonly chrome = installFakeChrome();
  readonly local = this.chrome.areas.local;
  readonly seen: Health[] = [];
  /** Sessions whose agent has left. */
  readonly left: string[] = [];
  /** Tools that were really started. */
  readonly ran: string[] = [];
  bridge!: HubBridge;

  constructor(private readonly work: Work = () => 'done') {}

  async start(at = `ws://127.0.0.1:${port}/extension`) {
    Object.assign(globalThis, { chrome: this.chrome.fake });
    this.local.nsmBridgeUrl ??= at;
    this.bridge = new HubBridge({
      execute: async (sessionId, tool, args, options) => {
        this.ran.push(tool);
        return this.work(args, options.call, sessionId);
      },
      onAgentLeft: async (sessionId) => void this.left.push(sessionId),
      onHealth: (health) => void this.seen.push(health),
    });
    started.push(this);
    await this.bridge.start();
    return this;
  }
  /** The worker ends, or it would go on looking for its hub and keep the test process alive. */
  stop() {
    Object.assign(this.bridge, { connect: () => new Promise(() => {}) });
    this.bridge.ensureConnected();
    this.breakConnection();
  }
  /** Without a word, as when a computer sleeps. */
  breakConnection() {
    peer(this.id)?.ws.terminate();
  }

  get id() {
    return this.bridge.view().browserId;
  }
  get code() {
    return this.bridge.view().pairing?.code;
  }
  get key() {
    return this.local.nsmHubKey;
  }
  /** Calls it has not got rid of yet. */
  get held() {
    return (this.bridge as unknown as { calls: { ids: string[] } }).calls.ids;
  }

  reaches(health: Health, ms?: number) {
    return until(`${health}, now: ${JSON.stringify(this.bridge.view())}`, () => this.bridge.health === health, ms);
  }
  /** Two results, so that at least one whole try began after this call. */
  async triesAgain() {
    this.seen.length = 0;
    await until('two more tries', () => (this.bridge.ensureConnected(), this.seen.length > 1));
  }
  async pair() {
    await until('a code', () => this.code);
    const { answer } = await offerCode(this.code as string);
    this.bridge.ensureConnected();
    assert.equal((await soon(answer, 8000)).paired, true);
    await this.reaches('connected');
    return this;
  }
}
const unpaired = async (work?: Work, at?: string) => {
  const me = await new Browser(work).start(at);
  await me.reaches('unpaired');
  return me;
};
const paired = async (work?: Work) => (await unpaired(work)).pair();

const inside = () => hub as unknown as { browsers: { peers: Map<string, { ws: WebSocket }>; codes: Map<string, { expiresAt: number }> } };
const peer = (id: string) => inside().browsers?.peers.get(id);
const status = async () => (await (await fetch(`http://127.0.0.1:${port}/api/status`, { headers: auth() })).json()) as { browsers: Json[]; pairedBrowsers: Json[] };

/** The hub learns a code that no browser will use. `setup` waits for one until the hub ends. */
const offerInVain = async (code: string) => void (await offerCode(code)).answer.catch(() => {});

/** Every frame of both sides goes past `see`. One for which it returns false is lost. */
function onWire(see: (from: 'hub' | 'extension', message: Json, ws: WebSocket) => unknown) {
  const real = WebSocket.prototype.send;
  return mock.method(WebSocket.prototype, 'send', function (this: WebSocket, ...args: Parameters<typeof real>) {
    if (see(sockets.includes(this) ? 'extension' : 'hub', JSON.parse(String(args[0])) as Json, this) === false) return;
    return real.apply(this, args);
  } as typeof real).mock;
}

/** Another program on the port of the hub. */
async function stranger(onMessage: (message: Json, send: (message: object) => void) => unknown) {
  await hub.close();
  const got: Json[] = [];
  const server = new WebSocketServer({ port, host: '127.0.0.1' });
  server.on('connection', (ws: WebSocket) =>
    ws.on('message', (raw) => {
      const message = JSON.parse(String(raw)) as Json;
      got.push(message);
      void onMessage(message, (answer) => ws.send(JSON.stringify(answer)));
    })
  );
  await new Promise((resolve) => server.once('listening', resolve));
  open.push({ close: () => new Promise((resolve) => (server.clients.forEach((c: WebSocket) => c.terminate()), server.close(resolve))) });
  return { got };
}

/** A tool that waits until the test lets it go or the call is stopped. */
function gate() {
  const { promise, resolve } = Promise.withResolvers<unknown>();
  const stopped: string[] = [];
  let running = 0;
  const work: Work = (_args, own) => {
    running++;
    return own.race(promise).catch((err: Error) => {
      stopped.push(err.message);
      throw err;
    });
  };
  return { work, finish: resolve, stopped, starts: () => until('the call to start', () => running > 0) };
}

const agent = async (sessionId: string) => {
  const one = new NotSimpleMcpCoordinator(port);
  one.setClientIdentity(sessionId, sessionId);
  open.push(one);
  assert.equal((await one.start()).mode, 'secondary-client');
  return { one, call: (args: Json = {}, options = {}) => one.callExtensionTool(sessionId, 'read_page', { tabId: 1, ...args }, options) };
};

describe('pairing', () => {
  test('the first setup with the real program: setup pairs, doctor finds the browser, and an agent uses it', async () => {
    await hub.close();
    const me = await new Browser().start();
    await me.reaches('no-hub');
    /** An empty PATH hides the agents of this computer. */
    const run = (...args: string[]) => {
      const program = [`--import=${import.meta.resolve('tsx')}`, path.resolve(import.meta.dirname, '../mcp-server/src/index.ts'), ...args];
      const child = spawn(process.execPath, program, { env: { ...process.env, PATH: '', NSM_PORT: String(port) }, windowsHide: true });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      return { out: () => out, stdin: child.stdin, ended: new Promise((resolve) => child.on('close', resolve)) };
    };
    const code = me.code as string;
    const setup = run('setup', '--pair', code);
    await setup.ended;
    assert.match(setup.out(), /✔ Pairing: paired with Chrome/);
    assert.match(setup.out(), /Chrome Extension +: CONNECTED/);
    assert.match(String(me.key), /^[0-9a-f]{64}$/);

    // The hub of setup has ended with it, and the browser finds the one of the agent by itself.
    await me.reaches('no-hub');
    const agent = run();
    await me.reaches('connected', 9000);
    agent.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_page', arguments: { tabId: 1 } } })}\n`);
    await until('the page', () => /"id":1.*done/.test(agent.out()));
    assert.deepEqual(me.ran, ['read_page']);
    const [doctor, again] = [run('doctor'), run('setup', '--pair', code)];
    await Promise.all([doctor.ended, again.ended]);
    assert.match(doctor.out(), /Pairing +: OK \(Chrome[^]*Chrome Extension +: CONNECTED/);
    assert.match(again.out(), /✔ Pairing: unchanged, Chrome .* is paired/);
    agent.stdin.end();
    await agent.ended;
  });

  test('a wrong code pairs nobody, and the right one works after it', async () => {
    const me = await unpaired();
    const { code } = me;
    await offerInVain(newPairingCode());
    await me.triesAgain();
    assert.deepEqual([me.bridge.health, me.code, me.key], ['unpaired', code, undefined]);
    assert.deepEqual((await status()).pairedBrowsers, []);
    await me.pair();
    assert.equal(await soon(call('read_page', { tabId: 1 }) as Promise<unknown>), 'done');
  });

  test('a code that is over on the side of the hub pairs nobody, until it is given again', async () => {
    // It must not try by itself while the code is still good.
    const pauses = shorten('setTimeout', 750, 60_000);
    const me = await unpaired();
    pauses.mock.restore();
    await offerInVain(me.code as string);
    for (const known of inside().browsers.codes.values()) known.expiresAt = Date.now() - 1;
    await me.triesAgain();
    assert.deepEqual([me.bridge.health, me.key, (await status()).pairedBrowsers], ['unpaired', undefined, []]);
    await me.pair();
  });

  test('a program that passes a first pairing on gets no key and no proof, and the code is still good for the hub', async () => {
    const relay = net.createServer((from) => {
      const to = net.connect(port, '127.0.0.1');
      from.on('error', () => to.destroy());
      to.on('error', () => from.destroy());
      from.once('data', (head) => {
        to.write(String(head).replace(/^Host: .*$/im, `Host: 127.0.0.1:${port}`));
        from.pipe(to).pipe(from);
      });
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    open.push({ close: () => relay.close() });
    const me = await unpaired(undefined, `ws://127.0.0.1:${(relay.address() as net.AddressInfo).port}/extension`);
    const { code } = me;
    const sent: unknown[] = [];
    const wire = onWire((from, m) => void (from === 'extension' && sent.push(m.type)));
    const { answer } = await offerCode(code as string);
    me.bridge.ensureConnected();
    await me.reaches('unauthorized');
    assert.deepEqual([...new Set(sent)], ['HELLO']);
    assert.deepEqual([me.key, (await status()).pairedBrowsers], [undefined, []]);
    wire.restore();

    await me.bridge.setUrl(`ws://127.0.0.1:${port}/extension`);
    await me.reaches('connected');
    assert.equal((await soon(answer)).paired, true);
  });

  test('the connection breaks after the hub has saved the key: the code is used up, and a new one pairs', async () => {
    const me = await unpaired();
    const { code } = me;
    let lost = false;
    onWire((from, m, ws) => {
      if (from !== 'hub' || m.type !== 'HELLO_OK' || lost) return;
      lost = true;
      ws.terminate();
      return false;
    });
    const { answer } = await offerCode(code as string);
    me.bridge.ensureConnected();
    assert.equal((await soon(answer)).paired, true);
    await until('a new code', () => me.code && me.code !== code);
    await me.reaches('unpaired');
    assert.equal(me.key, undefined);
    await me.pair();
    assert.equal((await status()).pairedBrowsers.length, 1);
  });
});

describe('another program on the port', () => {
  test('what the hub has sent once is worth nothing when it is played again', async () => {
    const me = await unpaired();
    const recorded = new Map<unknown, Json>();
    const wire = onWire((from, m) => void (from === 'hub' && recorded.set(m.type, m)));
    await me.pair();
    await soon(call('read_page', { tabId: 1 }) as Promise<unknown>);
    wire.restore();
    me.ran.length = 0;
    const { got } = await stranger((_message, send) => ['HELLO_CHALLENGE', 'HELLO_OK', 'TOOL_CALL'].forEach((type) => send(recorded.get(type) as Json)));
    me.seen.length = 0;
    me.bridge.ensureConnected();
    await me.reaches('unauthorized');
    assert.ok(!me.seen.includes('connected'));
    assert.deepEqual([me.ran, [...new Set(got.map((m) => m.type))]], [[], ['HELLO']]);
  });

  for (const [what, host, letsGo] of [['and lets it go', '127.0.0.1', true], ['on all addresses and keeps it', '0.0.0.0', false]] as const) {
    const skip = !letsGo && process.platform !== 'win32' && 'only Windows lets the hub have the port then';
    test(`one that had the port before the hub, ${what}, does not get between them`, { skip }, async () => {
      const me = await paired(() => 'a page');
      await hub.close();
      const between = await earlierProgram(host);
      await until('the browser is there', () => (me.bridge.ensureConnected(), between.held.length > 0));
      if (letsGo) between.letGo();
      await startHub().then(() => between.passOn());
      await until('an answer of the hub', () => between.passed.toClients.includes('HELLO_CHALLENGE'));
      await me.reaches('connected');
      assert.equal(await soon((await agent('s')).call() as Promise<unknown>), 'a page');
      // What the hub sends is readable on the way. Nothing after the challenge has gone through the other program.
      assert.doesNotMatch(between.passed.toClients, /HELLO_OK|TOOL_CALL/);
    });
  }

  for (const name of ['localhost', '[::1]']) {
    test(`the address ${name} means 127.0.0.1, where the hub listens, and not the one who has the port on ::1`, async (t) => {
      const other = net.createServer((socket) => void socket.destroy());
      const there = await new Promise((resolve) => other.once('error', () => resolve(false)).listen(port, '::1', () => resolve(true)));
      if (!there) return t.skip('no IPv6 here');
      open.push({ close: () => other.close() });
      const asked = t.mock.fn();
      other.on('connection', asked);
      await (await unpaired(undefined, `ws://${name}:${port}/extension`)).pair();
      assert.equal(asked.mock.callCount(), 0);
    });
  }

  test('nothing is done before HELLO_OK, not even for a hub that has the key', async () => {
    const me = await paired();
    const key = me.key as string;
    const order = { type: 'TOOL_CALL', requestId: 'r', sessionId: 's', tool: 'read_page', arguments: {}, expiresAt: Date.now() + 60_000 };
    let early = 'HELLO';
    let hello: Hello;
    await stranger(async (message, send) => {
      if (message.type === early) [order, { type: 'SESSION_DISCONNECTED', sessionId: 's' }, { type: 'RENAME_BROWSER', requestId: 'n', label: 'Mine' }].forEach(send);
      if (message.type === 'HELLO') {
        hello = message as unknown as Hello;
        const challenge = { hubId: 'x', listenId: 'c'.repeat(64), nonce: newNonce() };
        send({ type: 'HELLO_CHALLENGE', protocolVersion: 2, hubVersion: '9', ...challenge, proof: await hubProof(key, { port, hello, challenge }) });
      } else send({ type: 'HELLO_OK' });
    });
    for (early of ['HELLO', 'HELLO_PROOF']) {
      await me.triesAgain();
      assert.equal(me.bridge.health, 'version-mismatch', early);
    }
    assert.deepEqual([me.ran, me.left, me.local.nsmBrowserLabel], [[], [], undefined]);
  });

  test('one that takes the connection and never says a word is no hub of this version', async () => {
    shorten('setTimeout', HANDSHAKE_TIMEOUT_MS, 200);
    await hub.close();
    const taken: net.Socket[] = [];
    const silent = net.createServer((socket) => void taken.push(socket.resume().on('error', () => {})));
    await new Promise<void>((resolve) => silent.listen(port, '127.0.0.1', resolve));
    const leave = () => (taken.forEach((socket) => socket.destroy()), silent.close());
    open.push({ close: leave });
    const me = await new Browser().start();
    await me.reaches('version-mismatch', 3000);
    assert.match(me.bridge.view().detail, /does not answer as a hub/);
    await until('the extension hangs up', () => taken[0].destroyed);
    await until('the next try', () => taken.length > 1);
    await until('it hangs up again', () => taken[1].destroyed);
    leave();
    await restartHub();
    await me.reaches('unpaired');
  });
});

describe('lost state', () => {
  test('of the hub for a moment only: the browser keeps its key, is offered no new pairing, and comes back by itself', async () => {
    const me = await paired();
    const { key } = me;
    const list = stateFile('pairings.json');
    await restartHub(() => {
      fs.renameSync(list, `${list}.kept`);
      fs.mkdirSync(list);
    });
    await me.triesAgain();
    assert.deepEqual([me.key, me.code, me.bridge.health], [key, undefined, 'no-hub']);
    fs.rmdirSync(list);
    fs.renameSync(`${list}.kept`, list);
    me.bridge.ensureConnected();
    await me.reaches('connected');
    assert.deepEqual([me.key, (await status()).pairedBrowsers.map((b) => b.browserId)], [key, [me.id]]);
  });
  test('of the browser: without the key it pairs again under its id, without anything as a new browser', async () => {
    const me = await paired();
    const [id, first] = [me.id, me.key];
    me.stop();
    delete me.local.nsmHubKey;
    await me.start();
    await me.reaches('unpaired');
    await me.pair();
    assert.equal(me.id, id);
    assert.notEqual(me.key, first);
    assert.deepEqual((await status()).pairedBrowsers.map((b) => b.browserId), [id]);

    me.stop();
    for (const name of Object.keys(me.local)) delete me.local[name];
    await me.start();
    await me.reaches('unpaired');
    await me.pair();
    assert.notEqual(me.id, id);
    assert.equal(await soon(call('read_page', { tabId: 1 }) as Promise<unknown>), 'done');
  });

  test('of the hub, the whole folder: the browser keeps its key until a new code gives it another', async () => {
    const me = await paired();
    const first = me.key;
    await restartHub(() => fs.rmSync(stateFile('.'), { recursive: true }));
    me.bridge.ensureConnected();
    await me.reaches('unpaired');
    assert.equal(me.key, first);
    await me.pair();
    assert.notEqual(me.key, first);
    assert.equal(await soon(call('read_page', { tabId: 1 }) as Promise<unknown>), 'done');
  });
});

describe('a connection that breaks', () => {
  test('a result whose receipt got lost goes again: one run, one answer, and nothing is held', async () => {
    const me = await paired((args) => ({ page: args.tabId }));
    const results: Json[] = [];
    let receipts = 0;
    onWire((from, m, ws) => {
      if (from === 'extension' && m.type === 'TOOL_RESULT') results.push(m);
      if (from !== 'hub' || m.type !== 'RESULT_ACK' || ++receipts > 1) return;
      ws.terminate();
      return false;
    });
    assert.equal((await soon(call('read_page', { tabId: 7 }))).page, 7);
    await until('the second receipt', () => receipts === 2);
    await until('nothing is held', () => me.held.length === 0);
    assert.equal(results.length, 2);
    assert.deepEqual(results[1], results[0]);
    assert.deepEqual(me.ran, ['read_page']);
  });

  test('a call that ends while there is no hub: the next hub takes the result, and new calls work', async () => {
    const { work, finish, starts } = gate();
    const me = await paired(work);
    const asked = call('read_page', { tabId: 1 });
    asked.catch(() => {});
    await starts();
    me.breakConnection();
    const receipts: unknown[] = [];
    await restartHub(() => finish('late'));
    onWire((from, m) => void (from === 'hub' && m.type === 'RESULT_ACK' && receipts.push(m.requestId)));
    await assert.rejects(soon(asked), { name: 'ConnectionLostError' });
    const [id] = me.held;
    await me.reaches('connected');
    await until('nothing is held', () => me.held.length === 0);
    assert.deepEqual(receipts, [id]);
    assert.equal(await soon(call('read_page', { tabId: 1 }) as Promise<unknown>), 'late');
  });

  test('a new name that Chrome saves only after the reconnect is the name of the browser everywhere', async () => {
    const me = await paired();
    const { local } = chrome.storage;
    const save = local.set.bind(local) as (values: object) => Promise<void>;
    const saved = Promise.withResolvers<void>();
    let saving = false;
    Object.assign(local, { set: async (values: object) => ((saving = true), await saved.promise, save(values)) });
    const renaming = call('browser_targets', { action: 'rename', label: 'Work' });
    await until('the new name arrives', () => saving);
    const before = peer(me.id);
    me.breakConnection();
    await until('a new connection', () => peer(me.id) && peer(me.id) !== before);
    saved.resolve();
    assert.equal((await soon(renaming)).label, 'Work');
    assert.deepEqual([me.bridge.view().browserLabel, (await status()).browsers[0].label], ['Work', 'Work']);
  });

  test('a deadline that passes meanwhile is kept by both sides: one answer, no next step, no late result', async () => {
    let next: unknown;
    const me = await paired(async (_args, own) => {
      await own.race(sleep(700)).catch(() => {});
      try {
        own.throwIfStopped();
        next = 'started';
      } catch (err) {
        next = (err as Error).name;
      }
    });
    const results: unknown[] = [];
    onWire((from, m) => void (from === 'extension' && m.type === 'TOOL_RESULT' && results.push(m)));
    const asked = hub.callExtensionTool('s1', 'read_page', { tabId: 1 }, { timeoutMs: 400 });
    asked.catch(() => {});
    await until('the call to start', () => me.ran.length);
    const away = mock.method(me.bridge as unknown as { connect(): Promise<void> }, 'connect', () => Promise.reject(new Error('no hub')));
    me.breakConnection();
    await assert.rejects(soon(asked), { name: 'TimeoutError' });
    away.mock.restore();
    me.bridge.ensureConnected();
    await me.reaches('connected');
    await until('the tool to end', () => next);
    await sleep(100);
    assert.deepEqual([next, results], ['TimeoutError', []]);
  });
});

describe('files', () => {
  const file = (name: string, contents: string | Buffer) => {
    fs.writeFileSync(path.join(home, name), contents);
    return path.join(home, name);
  };
  const size = (base64: string) => Buffer.from(base64, 'base64').length;

  test('come for the paths of the call and while it runs, and a refused one does not end the connection', async () => {
    const [mine, other] = [file('mine.txt', 'mine'), file('other.txt', 'other')];
    let ask = [mine];
    let wait = 0;
    const me = await paired(async (_args, own) => {
      await sleep(wait);
      const [{ name, base64 }] = await (own.readFiles as (paths: string[]) => Promise<{ name: string; base64: string }[]>)(ask);
      return `${name} ${size(base64)}`;
    });
    const upload = (timeoutMs = 5000) => soon(hub.callExtensionTool('s1', 'file_upload', { tabId: 1, paths: [mine] }, { timeoutMs }) as Promise<unknown>);
    assert.equal(await upload(), 'mine.txt 4');
    for (ask of [[other], [mine, other]]) await assert.rejects(upload(), { name: 'FileAccessError', message: /did not name these files/ });

    const given: unknown[] = [];
    onWire((from, m) => void (from === 'hub' && m.type === 'FILES_RESPONSE' && given.push(m.files)));
    [ask, wait] = [[mine], 400];
    await assert.rejects(upload(200), { name: 'TimeoutError' });
    await until('the late request', () => given.length);
    assert.deepEqual(given, [undefined]);
    assert.equal(me.bridge.health, 'connected');
  });

  test('that were on their way when the connection broke end the call once, and the next upload works', async () => {
    const mine = file('mine.txt', 'mine');
    const me = await paired(async (_args, own) => size((await own.readFiles!([mine]))[0].base64));
    let broken = false;
    onWire((from, m, ws) => {
      if (from !== 'hub' || m.type !== 'FILES_RESPONSE' || broken) return;
      broken = true;
      ws.terminate();
      return false;
    });
    const upload = () => soon(call('file_upload', { tabId: 1, paths: [mine] }) as Promise<unknown>);
    await assert.rejects(upload(), { name: 'ConnectionLostError' });
    assert.equal(await upload(), 4);
    assert.equal(me.ran.length, 2);
    await until('nothing is held', () => me.held.length === 0);
  });

  test('and results pass whole up to their limits, also to an agent of another process', async () => {
    const big = file('big.bin', Buffer.alloc(25 * 1024 * 1024, 7));
    // What is around the text in the frame of the answer.
    const frame = (result: string) => JSON.stringify({ type: 'TOOL_RESULT', requestId: `req_${'x'.repeat(36)}`, success: true, result }).length;
    const most = MAX_MESSAGE_BYTES - frame('');
    const me = await paired(async ({ paths, tabId }, own) => (paths ? size((await own.readFiles!([big]))[0].base64) : 'x'.repeat(most + Number(tabId))));
    assert.equal(await soon(call('file_upload', { tabId: 1, paths: [big] }) as Promise<unknown>, 10_000), 25 * 1024 * 1024);
    const second = await agent('agent-2');
    assert.equal(((await soon(second.call({ tabId: 0 }) as Promise<string>, 10_000)) as string).length, most);
    await assert.rejects(soon(second.call({ tabId: 1 }), 10_000), { name: 'TooLargeError' });
    assert.ok(!me.seen.slice(me.seen.indexOf('connected')).includes('no-hub'));
  });
});

describe('several at once', () => {
  test('two browsers: each has its own key and answers its own calls, and a break of one leaves the other alone', async () => {
    const [atWork, atHome] = [gate(), gate()];
    const [a, b] = [await paired(atWork.work), await paired(atHome.work)];
    assert.notEqual(a.key, b.key);
    const [first, second] = [a, b].map(({ id }) => call('read_page', { tabId: 1, browserId: id }) as Promise<unknown>);
    await Promise.all([atWork.starts(), atHome.starts()]);
    a.breakConnection();
    atHome.finish('home');
    assert.equal(await soon(second), 'home');
    await a.reaches('connected');
    atWork.finish('work');
    assert.equal(await soon(first), 'work');
    assert.deepEqual([a.ran.length, b.ran.length, atWork.stopped, b.seen.lastIndexOf('no-hub') < b.seen.indexOf('connected')], [1, 1, [], true]);
    assert.deepEqual((await status()).browsers.map((one) => one.browserId).sort(), [a.id, b.id].sort());
  });

  test('two agents: a cancel or a leave stops the calls of that agent only', async () => {
    const stopped: string[] = [];
    const go = Promise.withResolvers<string>();
    const me = await paired((_args, own, sessionId) => own.race(go.promise).catch((err: Error) => (stopped.push(`${sessionId} ${err.message}`), Promise.reject(err))));
    const [one, two] = [await agent('agent-1'), await agent('agent-2')];
    const cancel = new AbortController();
    const calls = [one.call(), two.call({}, { signal: cancel.signal }), two.call()];
    for (const asked of calls) asked.catch(() => {});
    await until('three calls', () => me.ran.length === 3);
    cancel.abort();
    await assert.rejects(soon(calls[1]), { name: 'CancelledError' });
    await until('the cancelled one', () => stopped.length === 1);
    await two.one.end('agent-2');
    await until('the end of agent-2', () => stopped.length === 2 && me.left.length);
    go.resolve('done');
    assert.equal(await soon(calls[0]), 'done');
    assert.deepEqual([stopped, me.left], [
      ['agent-2 CancelledError: The agent took the call back.', 'agent-2 CancelledError: The agent has left.'],
      ['agent-2'],
    ]);
  });

  test('an agent that leaves while the browser is away: the browser hears of it when it is back, once', async () => {
    const me = await paired();
    const [one, two] = [await agent('agent-1'), await agent('agent-2')];
    await soon(Promise.all([one.call(), two.call()]));
    const away = mock.method(me.bridge as unknown as { connect(): Promise<void> }, 'connect', () => Promise.reject(new Error('no hub')));
    me.breakConnection();
    await me.reaches('no-hub');
    await one.one.end('agent-1');
    await sleep(100);
    assert.deepEqual(me.left, []);
    away.mock.restore();
    me.bridge.ensureConnected();
    await until('the end of agent-1', () => me.left.length);
    const before = peer(me.id);
    me.breakConnection();
    await until('one more connection', () => peer(me.id) && peer(me.id) !== before);
    assert.equal(await soon(two.call()), 'done');
    assert.deepEqual(me.left, ['agent-1']);
  });

  test('the agent with the hub leaves during a call of another: that one takes over, and the browser comes by itself', async () => {
    const { work, stopped, finish, starts } = gate();
    const me = await paired(work);
    await soon(hub.callExtensionTool('agent-1', 'browser_targets', {}));
    const two = await agent('agent-2');
    const asked = two.call();
    asked.catch(() => {});
    await starts();
    await hub.end('agent-1');
    await assert.rejects(soon(asked), { name: 'ConnectionLostError' });
    await until('the stop', () => stopped.length === 1);
    assert.deepEqual(me.left, ['agent-1']);
    finish('again');
    assert.equal(await soon(two.call(), 9000), 'again');
    assert.equal(two.one.isPrimaryHub, true);
    await until('nothing is held', () => me.held.length === 0);
  });
});
