// The host process as Chrome talks to it. Nothing here starts it through its launcher, as Chrome does: only its text is checked.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { beforeEach, describe, test } from 'node:test';
import { newPairingCode } from '../../protocol/handshake.ts';
import { ChunkJoiner, chunksOf, type NativeMessage } from '../../protocol/native.ts';
import { launcherText } from '../src/native-host.ts';
import { EXTENSION_ID, FakeExtension, auth, giveCode, hub, open, port, post, sleep, until, useHub, type Json } from './hub-helpers.ts';

const ENTRY = path.resolve(import.meta.dirname, '../src/index.ts');
/** What Chrome takes from a host. */
const CHROME_LIMIT = 1024 * 1024;

/** chrome.runtime.connectNative, with the frames cut and joined as in protocol/native.ts. */
class NativePort extends EventEmitter {
  readonly sizes: number[] = [];
  port = 0;
  code: number | null = null;
  private constructor(readonly host: ChildProcess) {
    super();
  }

  static async open(): Promise<NativePort> {
    const host = spawn(process.execPath, [ENTRY, 'native-host', `chrome-extension://${EXTENSION_ID}/`, '--parent-window=0'], {
      env: { ...process.env, NSM_PORT: String(port), NODE_OPTIONS: `--import=${import.meta.resolve('tsx')}` },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const native = new NativePort(host);
    open.push({ close: () => host.kill() });
    const joiner = new ChunkJoiner(100 * 1024 * 1024);
    let rest = Buffer.alloc(0);
    host.stdout?.on('data', (data: Buffer) => {
      rest = Buffer.concat([rest, data]);
      while (rest.length >= 4 && rest.length >= 4 + rest.readUInt32LE()) {
        const size = rest.readUInt32LE();
        const message = JSON.parse(rest.toString('utf8', 4, 4 + size)) as NativeMessage;
        rest = rest.subarray(4 + size);
        native.sizes.push(size);
        if (message.type === 'NATIVE_OPEN') native.port = message.port;
        const frame = message.type === 'NATIVE_CHUNK' ? joiner.add(message) : null;
        if (frame !== null) native.emit('message', frame);
      }
    });
    host.on('close', (code) => native.emit('close', (native.code = code)));
    await until('the host is open', () => native.port || native.code !== null, 10_000);
    return native;
  }

  write(message: unknown) {
    const body = Buffer.from(JSON.stringify(message));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(body.length);
    this.host.stdin?.write(Buffer.concat([length, body]));
  }
  send(frame: string) {
    for (const chunk of chunksOf(frame)) this.write(chunk);
  }
  close() {
    this.host.stdin?.end();
  }
}

async function pairThrough(native: NativePort, options: Parameters<typeof FakeExtension.connect>[1] = {}) {
  const code = newPairingCode();
  const asked = giveCode(code);
  await sleep(100);
  const ext = await FakeExtension.connect(native.port, { ...options, socket: native, secret: code, mode: 'pairing' });
  assert.equal((await asked).paired, true);
  return ext;
}

const big = 'ж'.repeat(3 * 1024 * 1024);
const upload = async () =>
  (await (await post('/api/tool', { tool: 'javascript_tool', arguments: { tabId: 1, text: big } }, auth())).json()) as { ok: boolean; result: Json };

describe('the native host', () => {
  useHub();
  beforeEach(() => {
    process.env.NSM_PORT = String(port);
  });

  test('passes messages of any size both ways, in pieces Chrome accepts, and ends with the hub', async () => {
    const native = await NativePort.open();
    assert.equal(native.port, port);
    const ext = await pairThrough(native, { answer: ({ arguments: args }) => ({ back: (args as Json).text }) });
    assert.equal((await upload()).result.back, big);
    assert.ok(Math.max(...native.sizes) < CHROME_LIMIT);
    assert.ok(ext.seen.length > 0);
    await hub.close();
    await until('the host ends', () => native.code !== null);
    assert.equal(native.code, 1);
  });

  test('is the hub when none runs, and leaves with the browser', async () => {
    await hub.close();
    const native = await NativePort.open();
    await pairThrough(native, { answer: () => ({ from: 'native' }) });
    assert.deepEqual((await upload()).result.from, 'native');
    native.close();
    await until('the host ends', () => native.code !== null);
    assert.equal(native.code, 0);
    await assert.rejects(upload());
  });

  test('passes on why the hub refused, and does not live on with garbage', async () => {
    const refused = await NativePort.open();
    await assert.rejects(FakeExtension.connect(port, { socket: refused, secret: newPairingCode(), mode: 'pairing' }), /rejected: unpaired/);
    await until('the host ends', () => refused.code !== null);
    const garbage = await NativePort.open();
    garbage.write({ type: 'NATIVE_CHUNK' });
    await until('the host ends', () => garbage.code !== null);
    assert.notEqual(garbage.code, 0);
  });

  test('its launcher keeps spaces, quotes, percent signs and letters of any alphabet', () => {
    assert.equal(
      launcherText('C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\Жанна О’Нил\\100% mine\\dist\\index.js', true),
      '@chcp 65001 >nul\r\n@"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Жанна О’Нил\\100%% mine\\dist\\index.js" native-host %*\r\n'
    );
    assert.equal(
      launcherText('/opt/node js/bin/node', "/home/о'нил/$HOME/index.js", false),
      `#!/bin/sh\nexec '/opt/node js/bin/node' '/home/о'\\''нил/$HOME/index.js' native-host "$@"\n`
    );
  });
});
