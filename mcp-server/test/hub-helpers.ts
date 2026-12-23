import fs from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { codeIdOf, extensionProof, hubProof, newNonce, pairedKey } from '../../protocol/handshake.ts';
import { PROTOCOL_VERSION } from '../../protocol/messages.ts';

export type Json = Record<string, unknown>;
export const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
const ORIGIN = `chrome-extension://${EXTENSION_ID}`;

/** Moves ~ for this process. The hub never sees the real one. */
export function tempHome({ oldToken = true } = {}): string {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'nsm-hub-')));
  process.env.HOME = process.env.USERPROFILE = home;
  if (oldToken) {
    fs.mkdirSync(path.join(home, '.not-simple-mcp'));
    fs.writeFileSync(path.join(home, '.not-simple-mcp', 'bridge-token'), 'a'.repeat(32));
  }
  return home;
}

export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(what: string, ready: () => unknown, ms = 5000) {
  for (const end = Date.now() + ms; !(await ready()); await sleep(20)) if (Date.now() > end) throw new Error(`Never happened: ${what}`);
}

type Answer = (call: Json, ext: FakeExtension) => unknown;

/** One connection of a browser. Without `secret` it speaks the protocol of 2.4. */
export class FakeExtension {
  readonly seen: Json[] = [];
  key = '';
  closed: number | null = null;
  private constructor(readonly ws: WebSocket) {}

  static async connect(
    port: number,
    { id = 'brw_a', label = id, answer = () => ({ from: id }), secret, mode = 'paired', calls = [], url = '' }: {
      id?: string; label?: string; answer?: Answer; secret?: string; mode?: 'paired' | 'pairing'; calls?: string[]; url?: string;
    } = {}
  ): Promise<FakeExtension> {
    const at = url || (secret ? `/extension?v=${PROTOCOL_VERSION}` : '/extension');
    const ws = new WebSocket(`ws://127.0.0.1:${port}${at}`, { origin: ORIGIN, maxPayload: 0 });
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
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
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
    const transcript = { hello, challenge: { hubId: String(first.hubId), nonce: String(first.nonce) } };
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
    await until(types.join(' or '), find);
    return find() as Json;
  }

  close() {
    this.ws.close();
  }
}
