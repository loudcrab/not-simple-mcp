import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { type EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import { connect, createServer, type Socket as TcpSocket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { codeIdOf, extensionProof, hubProof, newNonce, newPairingCode, pairedKey } from '../../protocol/handshake.ts';
import { PROTOCOL_VERSION } from '../../protocol/messages.ts';
import type { NativeMessage } from '../../protocol/native.ts';
import { NotSimpleMcpCoordinator } from '../src/hub.ts';

export { WebSocket, WebSocketServer };
export type Json = Record<string, unknown>;
export const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
const ORIGIN = `chrome-extension://${EXTENSION_ID}`;

const homes: string[] = [];
// At the end of the process, so that a test that fails leaves nothing either.
process.once('exit', () => {
  for (const dir of homes) fs.rmSync(dir, { recursive: true, force: true });
});

/** Moves ~ for this process, and the folders of agents that do not go by ~. Nothing here sees the real ones. */
export function tempHome({ oldToken = true } = {}): string {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'nsm-hub-')));
  homes.push(home);
  process.env.HOME = process.env.USERPROFILE = home;
  process.env.CODEX_HOME = path.join(home, '.codex');
  delete process.env.CLAUDE_CONFIG_DIR;
  if (oldToken) {
    fs.mkdirSync(path.join(home, '.not-simple-mcp'));
    fs.writeFileSync(path.join(home, '.not-simple-mcp', 'bridge-token'), 'a'.repeat(32));
  }
  return home;
}

/**
 * A port nobody listens on, below those the system hands out itself: it gives one of these to two processes within a millisecond.
 * It belongs to this process until its end: a hub takes a moment to start, and other tests look for a port at the same time.
 * UDP has its own numbers, so a UDP socket holds the port for whoever asks here and is in nobody's way.
 */
export async function freePort(from = 20_000): Promise<number> {
  for (;;) {
    const port = from + Math.floor(Math.random() * 6_000);
    const holder = createSocket('udp4').unref();
    holder.bind(port, '127.0.0.1');
    if (!(await once(holder, 'listening').then(() => true, () => false))) continue;
    const server = createServer().listen(port, '127.0.0.1');
    if (!(await once(server, 'listening').then(() => true, () => false))) continue;
    await new Promise((resolve) => server.close(resolve));
    return port;
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The limit only ends a test that hangs. A process on a busy computer needs many seconds to start. */
export async function until(what: string, ready: () => unknown, ms = 30_000) {
  for (const end = Date.now() + ms; !(await ready()); await sleep(20)) if (Date.now() > end) throw new Error(`Never happened: ${what}`);
}

type Answer = (call: Json, ext: FakeExtension) => unknown;
/** What the extension uses of a WebSocket, so that native messaging can stand in for it. */
export type Socket = Pick<EventEmitter, 'on' | 'once'> & { send(frame: string): void; close(): void };

/** One connection of a browser. Without `secret` it speaks the protocol of 2.4. */
export class FakeExtension {
  readonly seen: Json[] = [];
  key = '';
  closed: number | null = null;
  private constructor(readonly ws: Socket) {}

  static async connect(
    port: number,
    { id = 'brw_a', label = id, answer = () => ({ from: id }), secret, mode = 'paired', calls = [], url = '', socket }: {
      id?: string; label?: string; answer?: Answer; secret?: string; mode?: 'paired' | 'pairing'; calls?: string[]; url?: string; socket?: Socket;
    } = {}
  ): Promise<FakeExtension> {
    const at = url || (secret ? `/extension?v=${PROTOCOL_VERSION}` : '/extension');
    const ws = socket ?? new WebSocket(`ws://127.0.0.1:${port}${at}`, { origin: ORIGIN, maxPayload: 0 });
    const ext = new FakeExtension(ws);
    ws.on('close', (code) => (ext.closed = code));
    ws.on('message', async (raw) => {
      const msg = JSON.parse(String(raw)) as Json;
      ext.seen.push(msg);
      if (msg.type === 'PING') ext.send({ type: 'PONG' });
      if (msg.type !== 'TOOL_CALL') return;
      try {
        const result = await answer(msg, ext);
        if (result !== undefined) ext.send({ type: 'TOOL_RESULT', requestId: msg.requestId, success: true, result });
      } catch (err) {
        ext.send({ type: 'TOOL_RESULT', requestId: msg.requestId, success: false, error: (err as Error).message, errorName: 'TestError' });
      }
    });
    // A socket that is handed in is open already.
    if (!socket) {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
    }
    if (!secret) {
      ext.send({ type: 'HELLO_EXTENSION', name: 'not-simple-mcp', version: '2.4.0', browserId: id, browserLabel: label });
      await sleep(60);
      return ext;
    }
    const hello = {
      type: 'HELLO', protocolVersion: PROTOCOL_VERSION, extensionVersion: '3.0.0', browserId: id, browserLabel: label,
      userAgent: 'test', nonce: newNonce(), mode, ...(mode === 'pairing' ? { codeId: await codeIdOf(secret) } : {}),
    } as const;
    ext.send(hello);
    const first = await ext.next('HELLO_CHALLENGE', 'HELLO_REJECTED');
    if (first.type === 'HELLO_REJECTED') throw new Error(`rejected: ${String(first.reason)}`);
    const transcript = { port, hello, challenge: { hubId: String(first.hubId), listenId: String(first.listenId), nonce: String(first.nonce) } };
    if (first.proof !== (await hubProof(secret, transcript))) throw new Error('the hub did not prove the secret');
    ext.send({ type: 'HELLO_PROOF', proof: await extensionProof(secret, transcript), calls });
    const second = await ext.next('HELLO_OK', 'HELLO_REJECTED');
    if (second.type === 'HELLO_REJECTED') throw new Error(`rejected: ${String(second.reason)}`);
    ext.key = mode === 'pairing' ? await pairedKey(secret, transcript) : secret;
    return ext;
  }

  send(message: object) {
    this.ws.send(JSON.stringify(message));
  }

  async next(...types: string[]): Promise<Json> {
    const find = () => this.seen.find((m) => types.includes(String(m.type)));
    await until(types.join(' or '), () => find() ?? this.closed !== null);
    const found = find();
    if (!found) throw new Error(`closed with ${this.closed}`);
    return found;
  }

  close() {
    this.ws.close();
  }
}

// ─── a hub for each test, on its own port and in its own home ───────────────

export let home = '';
export let port = 0;
export let hub: NotSimpleMcpCoordinator;
/** Closed after the test, the last one first. */
export const open: { close(): unknown }[] = [];

export function useHub() {
  beforeEach(async () => {
    home = tempHome();
    port = await freePort();
    hub = await startHub();
  });
  afterEach(async () => {
    for (const item of open.splice(0).reverse()) await item.close();
  });
}

export async function startHub() {
  const started = new NotSimpleMcpCoordinator(port);
  open.push(started);
  await started.start();
  assert.ok(started.isPrimaryHub, `another program listens on the port ${port} of this test`);
  return started;
}
export async function restartHub(meanwhile = () => {}) {
  await hub.close();
  meanwhile();
  hub = await startHub();
}

export const stateFile = (name: string) => path.join(home, '.not-simple-mcp', name);
const hubKey = () => (fs.existsSync(stateFile('hub-key')) ? fs.readFileSync(stateFile('hub-key'), 'utf8').split('\n')[0] : 'none');
export const auth = () => ({ Authorization: `Bearer ${hubKey()}`, 'Content-Type': 'application/json' });
export const post = (at: string, body: unknown, headers: Record<string, string> = auth()) =>
  fetch(`http://127.0.0.1:${port}${at}`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
export const call = (tool: string, args: Json = {}, session = 's1') => hub.callExtensionTool(session, tool, args) as Promise<Json>;

/** The host process as Chrome starts it, only without its launcher: JSON with its length in 4 bytes before it. */
export function startNativeHost(onMessage: (message: NativeMessage, bytes: number) => void, hubAt = port) {
  const entry = path.resolve(import.meta.dirname, '../src/index.ts');
  const host = spawn(process.execPath, [entry, 'native-host', `${ORIGIN}/`, '--parent-window=0'], {
    env: { ...process.env, NSM_PORT: String(hubAt), NODE_OPTIONS: `--import=${import.meta.resolve('tsx')}` },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  open.push({ close: () => host.kill() });
  let rest = Buffer.alloc(0);
  host.stdout.on('data', (data: Buffer) => {
    rest = Buffer.concat([rest, data]);
    while (rest.length >= 4 && rest.length >= 4 + rest.readUInt32LE()) {
      const size = rest.readUInt32LE();
      const message = JSON.parse(rest.toString('utf8', 4, 4 + size)) as NativeMessage;
      rest = rest.subarray(4 + size);
      onMessage(message, size);
    }
  });
  const write = (message: unknown) => {
    const body = Buffer.from(JSON.stringify(message));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(body.length);
    host.stdin.write(Buffer.concat([length, body]));
  };
  return { host, write };
}

type BrowserOptions = Parameters<typeof FakeExtension.connect>[1];
export async function browser(options: BrowserOptions = {}) {
  const ext = await FakeExtension.connect(port, options);
  open.push(ext);
  return ext;
}
/**
 * A program that has the port before the hub. It takes connections and says nothing, until `passOn` joins each of them
 * to the hub that has come. `toClients` and `toHub` are the bytes that went through it.
 */
export async function earlierProgram(host = '127.0.0.1') {
  const held: TcpSocket[] = [];
  const passed = { toClients: '', toHub: '' };
  const server = createServer({ pauseOnConnect: true }, (socket) => void held.push(socket.on('error', () => {})));
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  open.push({ close: () => (held.forEach((socket) => socket.destroy()), server.close()) });
  return {
    held,
    passed,
    /** Only the listener ends. The connections stay. */
    letGo: () => void server.close(),
    passOn() {
      for (const socket of held) {
        const hubSide = connect(port, '127.0.0.1').on('error', () => {});
        hubSide.on('data', (data) => (passed.toClients += String(data)));
        socket.on('data', (data) => (passed.toHub += String(data)));
        socket.pipe(hubSide).pipe(socket);
      }
    },
  };
}
/** What `setup --pair` does: gives the hub the code and waits for the browser. */
export const giveCode = async (code: string) => (await (await post('/api/pair', { code })).json()) as Json;
/** Up to the moment when the hub knows the code. `answer` comes when a browser has used it, which may be at once. */
export async function offerCode(code: string) {
  let used = false;
  const answer = giveCode(code).finally(() => (used = true));
  const { browsers } = hub as unknown as { browsers: { codes: Map<string, unknown> } };
  const codeId = await codeIdOf(code);
  await until('the hub knows the code', () => used || browsers.codes.has(codeId));
  return { answer };
}
export async function pair(options: BrowserOptions = {}) {
  const code = newPairingCode();
  const { answer } = await offerCode(code);
  const ext = await browser({ ...options, secret: code, mode: 'pairing' });
  assert.equal((await answer).paired, true);
  return ext;
}

/** Makes one timer of the hub, known by its length, short enough for a test. */
export function shorten(timer: 'setTimeout' | 'setInterval', longMs: number, ms: number) {
  const real = globalThis[timer] as (act: () => void, delay: number, ...given: unknown[]) => unknown;
  return mock.method(globalThis, timer, ((act: () => void, delay: number, ...given: unknown[]) => real(act, delay === longMs ? ms : delay, ...given)) as never);
}

/** The outcome within `ms`, so that a call that hangs fails here and not after minutes. */
export const soon = <T>(promise: Promise<T>, ms = 3000): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms)));
  // A timer left behind would keep the test process alive for its whole time.
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};
