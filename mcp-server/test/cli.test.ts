import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { NotSimpleMcpCoordinator } from '../src/hub.ts';
import { FakeExtension, freePort, tempHome, type Json } from './hub-helpers.ts';

const CLI = path.resolve(import.meta.dirname, '../../skill/not-simple-mcp/scripts/nsm-cli.mjs');
let home = '';
let port = 0;
let hub: NotSimpleMcpCoordinator;
let ext: FakeExtension;

/** Not spawnSync: the hub runs in this process and has to answer meanwhile. */
function cli(...args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  const child = spawn(process.execPath, [CLI, ...args], { cwd: home, env: { ...process.env, NSM_HUB_URL: `http://127.0.0.1:${port}` } });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, out, err })));
}

before(async () => {
  home = tempHome();
  port = await freePort();
  hub = new NotSimpleMcpCoordinator(port);
  await hub.start();
  ext = await FakeExtension.connect(port, {
    label: 'Work',
    answer: ({ tool }) => (tool === 'find' ? { error: 'Nothing found' } : { mimeType: 'image/png', base64: 'aGk=' }),
  });
});
after(async () => {
  ext.close();
  await hub.close();
  fs.rmSync(home, { recursive: true, force: true });
});

test('--save writes next to the caller, and the output is JSON', async () => {
  const { code, out, err } = await cli('call', 'computer', '{"tabId":1,"action":"screenshot"}', '--save', 'shot.png');
  assert.equal(code, 0, err);
  assert.equal((JSON.parse(out) as Json).savedTo, path.join(home, 'shot.png'));
  assert.equal(fs.readFileSync(path.join(home, 'shot.png'), 'utf8'), 'hi');
  const again = await cli('call', 'computer', '{"tabId":1}', '--save', 'shot.png');
  assert.equal(again.code, 1);
  assert.match(again.err, /already exists/);
  assert.equal((await cli('call', 'computer', '{"tabId":1}', '--save', 'shot.png', '--overwrite')).code, 0);
});

test('a failed tool ends with exit code 1', async () => {
  const { code, err } = await cli('call', 'find', '{"tabId":1,"query":"x"}');
  assert.equal(code, 1);
  assert.match(err, /Nothing found/);
});

test('doctor says that an extension connected the old way is not paired', async () => {
  const { code, out } = await cli('doctor');
  assert.equal(code, 1);
  assert.match(out, /Pairing +: NOT DONE, connected the old way: Work/);
  assert.match(out, /ONLINE \(47 tools/);
});
