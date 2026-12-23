import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { NotSimpleMcpCoordinator } from '../src/hub.ts';
import { FakeExtension, freePort, sleep, tempHome, until, type Json } from './hub-helpers.ts';

const SKILL_CLI = path.resolve(import.meta.dirname, '../../skill/not-simple-mcp/scripts/nsm-cli.mjs');
const ENTRY = path.resolve(import.meta.dirname, '../src/index.ts');
const LOADER = `--import=${import.meta.resolve('tsx')}`;
let home = '';
let port = 0;
let hub: NotSimpleMcpCoordinator;
let ext: FakeExtension;

/** Not spawnSync: the hub runs in this process and has to answer meanwhile. An empty PATH hides the agents of this computer. */
function run(file: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string; err: string }> {
  const child = spawn(process.execPath, [file, ...args], { cwd: home, env: { ...process.env, PATH: '', NODE_OPTIONS: LOADER, ...env } });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, out, err })));
}
const cli = (...args: string[]) => run(SKILL_CLI, args, { NSM_MCP_ENTRY: ENTRY, NSM_HUB_URL: `http://127.0.0.1:${port}` });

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

test('an unknown command or argument ends with the usage, and no server starts', async () => {
  const wrong = [['fo'], ['--hub'], ['setup', '--pair'], ['setup', '--pair', 'zz'], ['doctor', 'x'], ['call'], ['native-host'], ['native-host', 'https://a.b/']];
  const results = await Promise.all(wrong.map((args) => run(ENTRY, args, {})));
  for (const [i, { code, out, err }] of results.entries()) {
    assert.deepEqual([code, out, /Usage: not-simple-mcp/.test(err)], [2, '', true], `${wrong[i].join(' ')}: ${err}`);
  }
  const help = await run(ENTRY, ['--help'], {});
  assert.deepEqual([help.code, /^Usage/.test(help.out)], [0, true]);
});

test('without a running hub a command is the hub, for other commands too, and leaves nothing behind', async () => {
  const own = tempHome();
  const at = await freePort();
  const env = { HOME: own, USERPROFILE: own, NSM_PORT: String(at) };
  const nobody = () => fetch(`http://127.0.0.1:${at}/api/status`).then(() => false, () => true);
  let browser: FakeExtension | undefined;
  const calls = () => browser?.seen.filter((m) => m.type === 'TOOL_CALL').length;
  const connect = async () => {
    browser = await FakeExtension.connect(at, {
      // The first command gets its answer while the call of the second one is under way.
      answer: async ({ arguments: args }) => (await until('both calls', () => calls() === 2), await sleep((args as Json).tabId === 1 ? 0 : 600), { done: true }),
    });
  };
  const first = run(ENTRY, ['call', 'read_page', '{"tabId":1}'], env);
  await until('a hub', async () => browser || (await connect().then(() => true, () => false)));
  const second = run(ENTRY, ['call', 'read_page', '{"tabId":2}'], env);
  for (const { code, out, err } of await Promise.all([first, second])) assert.deepEqual([code, (JSON.parse(out) as Json).done], [0, true], err);
  assert.ok(await nobody());

  // Now no browser can connect, so there is none to wait for.
  fs.rmSync(path.join(own, '.not-simple-mcp', 'bridge-token'));
  const { code, out, err } = await run(ENTRY, ['setup'], env);
  assert.equal(code, 0, out + err);
  assert.match(out, /Primary Hub +: OK, none runs now/);
  assert.ok(await nobody());
  fs.rmSync(own, { recursive: true, force: true });
});
