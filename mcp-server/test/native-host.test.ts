// The host process as Chrome talks to it. Nothing here starts it through its launcher, as Chrome does: only its text is checked.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { beforeEach, describe, test } from 'node:test';
import { newPairingCode } from '../../protocol/handshake.ts';
import { ChunkJoiner, chunksOf } from '../../protocol/native.ts';
import { launcherText } from '../src/native-host.ts';
import { FakeExtension, auth, giveCode, hub, port, post, sleep, startNativeHost, until, useHub, type Json } from './hub-helpers.ts';

/** What Chrome takes from a host. */
const CHROME_LIMIT = 1024 * 1024;

/** chrome.runtime.connectNative, with the frames cut and joined as in protocol/native.ts. */
class NativePort extends EventEmitter {
  readonly sizes: number[] = [];
  port = 0;
  code: number | null = null;
  private readonly joiner = new ChunkJoiner(100 * 1024 * 1024);
  private readonly process = startNativeHost((message, bytes) => {
    this.sizes.push(bytes);
    if (message.type === 'NATIVE_OPEN') this.port = message.port;
    const frame = message.type === 'NATIVE_CHUNK' ? this.joiner.add(message) : null;
    if (frame !== null) this.emit('message', frame);
  });
  readonly write = this.process.write;

  static async open(): Promise<NativePort> {
    const native = new NativePort();
    native.process.host.on('close', (code) => native.emit('close', (native.code = code)));
    await until('the host is open', () => native.port || native.code !== null, 10_000);
    return native;
  }

  send(frame: string) {
    for (const chunk of chunksOf(frame)) this.write(chunk);
  }
  close() {
    this.process.host.stdin.end();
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
