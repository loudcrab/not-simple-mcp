import assert from 'node:assert/strict';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { NotSimpleMcpCoordinator } from '../src/hub.ts';
import { auth, browser, call, hub, open, pair, port, post, restartHub, soon, stateFile, tempHome, until, useHub, type Json } from './hub-helpers.ts';

const STATE = pathToFileURL(path.resolve(import.meta.dirname, '../src/state.ts')).href;
/** What the module says in a process that has not seen this home yet. */
const fresh = (n = Math.random()) => import(`${STATE}?${n}`) as Promise<typeof import('../src/state.ts')>;
function newHome(files: Record<string, string> = {}) {
  const home = tempHome({ oldToken: false });
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(home, '.not-simple-mcp'), { recursive: true });
    fs.writeFileSync(path.join(home, '.not-simple-mcp', name), text);
  }
  return (name: string) => path.join(home, '.not-simple-mcp', name);
}
const TOKEN = 'a'.repeat(32);

/** Who may open each file of the folder, as SDDL names: SY is SYSTEM, BA the administrators, LA the built-in one. */
function holders(dir: string): string[][] {
  const sid = /S-1-5-21-[\d-]+/.exec(spawnSync(path.join(process.env.SystemRoot ?? '', 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).stdout)?.[0] ?? '';
  const names = [sid, ...(sid.endsWith('-500') ? ['LA'] : [])];
  const saved = path.join(os.tmpdir(), `nsm-acl-test-${process.pid}`);
  spawnSync('icacls', [dir, '/save', saved, '/T']);
  const text = fs.readFileSync(saved, 'utf16le');
  fs.rmSync(saved);
  const lists = text.split(/\r?\n/).filter((line) => line.startsWith('D:'));
  return lists.map((list) => [...list.matchAll(/;([^;)]*)\)/g)].map(([, who]) => (names.includes(who) ? 'user' : who)).sort());
}

const PROCESSES = 6;
/** Runs `work` in several processes at the same moment, once in every home. Returns what each process got. */
async function atOnce<T>(homesOfRounds: string[], work: string): Promise<T[][]> {
  // Each round is a new home and a new copy of the module, and all processes wait for the same moment.
  const code = `
    const at = Number(process.argv[1]); const results = [];
    for (const [r, home] of ${JSON.stringify(homesOfRounds)}.entries()) {
      process.env.HOME = process.env.USERPROFILE = home;
      const state = await import(${JSON.stringify(STATE)} + '?' + r);
      while (Date.now() < at + r * 600) {}
      results.push(${work});
    }
    console.log(JSON.stringify(results));`;
  const at = Date.now() + 1500;
  return Promise.all(
    Array.from({ length: PROCESSES }, async () => {
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code, String(at)], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      await new Promise((resolve) => child.on('close', resolve));
      return JSON.parse(out) as T[];
    })
  );
}

describe('the hub key', () => {
  test('is the same for all processes that start at the same moment', async () => {
    const folders = Array.from({ length: 6 }, () => newHome({ 'bridge-token': TOKEN }));
    const results = await atOnce<string>(folders.map((at) => path.dirname(at('.'))), 'state.loadHubKey()');
    const [first] = results;
    assert.equal(first.length, folders.length);
    assert.deepEqual(results, results.map(() => first));
    for (const at of folders) {
      assert.match(fs.readFileSync(at('hub-key'), 'utf8'), /^[0-9a-f]{64}\nold extensions allowed\n$/);
      assert.deepEqual(fs.readdirSync(at('.')).sort(), ['bridge-token', 'hub-key']);
    }
  });

  test('is made even when Windows refuses the new file for a moment', async (t) => {
    const at = newHome();
    refuseThreeTimes(t, 'linkSync');
    const key = (await fresh()).loadHubKey();
    assert.equal(fs.readFileSync(at('hub-key'), 'utf8').split('\n')[0], key);
  });

  test('a damaged one is replaced, a lost one is made again, and a running hub follows', async () => {
    const at = newHome({ 'hub-key': 'damaged' });
    const state = await fresh();
    const first = state.loadHubKey();
    assert.match(first, /^[0-9a-f]{64}$/);
    fs.rmSync(at('.'), { recursive: true });
    const second = state.loadHubKey();
    assert.notEqual(second, first);
    assert.equal((await fresh()).loadHubKey(), second);
  });
});

/** As an antivirus does that looks into a file just written. */
function refuseThreeTimes(t: TestContext, name: 'renameSync' | 'linkSync') {
  const refused = new Map<unknown, number>();
  const real = fs[name];
  t.mock.method(fs, name, (from: string, to: string) => {
    const times = refused.get(to) ?? 0;
    refused.set(to, times + 1);
    if (times < 3) throw Object.assign(new Error(`EPERM: operation not permitted, ${from}`), { code: 'EPERM' });
    real(from, to);
  });
  return refused;
}

describe('extensions of 2.4', () => {
  test('get in only where an old hub was before the first key, and no pairing', async () => {
    const key = 'b'.repeat(64);
    const cases: [string, Record<string, string>, boolean][] = [
      ['an update', { 'bridge-token': TOKEN }, true],
      ['a new computer', {}, false],
      ['paired once, by the pairings', { 'bridge-token': TOKEN, 'pairings.json': '{' }, false],
      ['paired once, by the old token', { 'bridge-token': TOKEN, 'bridge-token.retired': TOKEN }, false],
      ['a damaged key', { 'bridge-token': TOKEN, 'hub-key': 'x' }, false],
      ['a key made without them', { 'bridge-token': TOKEN, 'hub-key': `${key}\n` }, false],
    ];
    for (const [what, files, expected] of cases) {
      newHome(files);
      const state = await fresh();
      state.loadHubKey();
      assert.equal(state.legacyToken(), expected ? TOKEN : null, what);
    }
  });

  test('do not get in when an old hub starts later or the folder is lost meanwhile', async () => {
    const at = newHome();
    const later = await fresh();
    later.loadHubKey();
    fs.writeFileSync(at('bridge-token'), TOKEN);
    assert.equal(later.legacyToken(), null);
    assert.equal((await fresh()).legacyToken(), null);

    const lostAt = newHome({ 'bridge-token': TOKEN });
    const running = await fresh();
    running.loadHubKey();
    assert.equal(running.legacyToken(), TOKEN);
    fs.rmSync(lostAt('.'), { recursive: true });
    fs.mkdirSync(lostAt('.'));
    fs.writeFileSync(lostAt('bridge-token'), TOKEN);
    assert.equal(running.legacyToken(), null);
    running.loadHubKey();
    for (const state of [running, await fresh()]) {
      state.loadHubKey();
      assert.equal(state.legacyToken(), null);
    }
  });
});

describe('the state folder of a hub', () => {
  useHub();

  const mode = (name: string) => fs.statSync(stateFile(name)).mode & 0o077;

  test('belongs to the user, SYSTEM and the administrators', async () => {
    await pair();
    if (process.platform !== 'win32') return assert.deepEqual(['.', 'hub-key', 'pairings.json'].map(mode), [0, 0, 0]);
    const lists = holders(stateFile('.'));
    assert.equal(lists.length, 1 + fs.readdirSync(stateFile('.')).length);
    for (const list of lists) assert.deepEqual(list, ['BA', 'SY', 'user']);
  });

  test('is closed again at the next start, and the hub says so', async (t) => {
    const said: string[] = [];
    t.mock.method(console, 'error', (line: string) => said.push(line));
    await restartHub();
    assert.ok(!said.some((line) => /Other accounts/.test(line)), said.join('\n'));
    const opened: ((dir: string) => unknown)[] = process.platform !== 'win32'
      ? [(dir) => fs.chmodSync(dir, 0o755)]
      : [
          (dir) => spawnSync('icacls', [dir, '/grant', '*S-1-1-0:(OI)(CI)R']),
          (dir) => spawnSync('icacls', [path.join(dir, 'hub-key'), '/grant', '*S-1-5-32-545:R']),
          (dir) => spawnSync('icacls', [dir, '/inheritance:e']),
        ];
    for (const act of opened) {
      said.length = 0;
      await restartHub(() => act(stateFile('.')));
      assert.equal(said.filter((line) => /Other accounts had access/.test(line)).length, 1, said.join('\n'));
      if (process.platform !== 'win32') assert.equal(mode('.'), 0);
      else for (const list of holders(stateFile('.'))) assert.deepEqual(list, ['BA', 'SY', 'user']);
    }
  });

  test('is closed while another hub writes there', { skip: process.platform !== 'win32' && 'POSIX sets the mode of the folder alone' }, async () => {
    const { secureDir } = await fresh();
    const busy = `const fs = require('fs'); const names = [...Array(30).keys()].map((n) => process.argv[1] + '/' + n);
      for (;;) { for (const name of names) fs.writeFileSync(name, ''); for (const name of names) fs.rmSync(name, { force: true, maxRetries: 9 }); }`;
    const other = spawn(process.execPath, ['-e', busy, stateFile('.')], { stdio: 'ignore', windowsHide: true });
    try {
      for (let n = 0; n < 8; n++) {
        spawnSync('icacls', [stateFile('.'), '/inheritance:e'], { windowsHide: true });
        assert.equal(secureDir(), false);
      }
    } finally {
      other.kill();
    }
    await until('the other hub is gone', () => other.exitCode !== null || other.signalCode !== null);
    assert.equal(secureDir(), true);
    for (const list of holders(stateFile('.'))) assert.deepEqual(list, ['BA', 'SY', 'user']);
  });

  test('is closed by one of the hubs that start together, and the others find it closed', { skip: process.platform !== 'win32' && 'POSIX sets the mode of the folder alone' }, async () => {
    const folders = Array.from({ length: 4 }, () => newHome({ 'hub-key': `${'b'.repeat(64)}\n`, 'pairings.json': '{}' }));
    // An entry on the folder itself goes only with a reset, which opens the folder for a moment.
    for (const at of folders) spawnSync('icacls', [at('.'), '/grant', '*S-1-1-0:(OI)(CI)R'], { windowsHide: true });
    const results = await atOnce<boolean>(folders.map((at) => path.dirname(at('.'))), 'state.secureDir()');
    for (const [r, at] of folders.entries()) {
      assert.equal(results.filter((closedByOthers) => !closedByOthers[r]).length, 1, JSON.stringify(results));
      for (const list of holders(at('.'))) assert.deepEqual(list, ['BA', 'SY', 'user']);
      assert.deepEqual(fs.readdirSync(path.dirname(at('.'))), ['.not-simple-mcp']);
    }
  });

  /** From now on the folder is open, and the system answers so to every try to close it. */
  function cannotClose(t: TestContext, answer: object | (() => void) = {}) {
    if (process.platform !== 'win32') {
      fs.chmodSync(stateFile('.'), 0o755);
      return void t.mock.method(fs, 'chmodSync', typeof answer === 'function' ? answer : () => {});
    }
    const real = childProcess.spawnSync;
    const fake = t.mock.method(childProcess, 'spawnSync', ((file: string, args: string[], options: object) => {
      if (!('all' in answer) && !file.endsWith('icacls.exe')) return real(file, args, options);
      // What icacls writes about a FAT32 disk, where every change ends with success.
      if (args[1] === '/save') fs.writeFileSync(args[2], '\r\nD:NO_ACCESS_CONTROL\r\n', 'utf16le');
      return { status: 0, ...answer };
    }) as never);
    syncBuiltinESMExports();
    t.after(() => (fake.mock.restore(), syncBuiltinESMExports()));
  }

  const refusals: [string, object | (() => void), RegExp][] = process.platform === 'win32'
    ? [
        ['a disk without access rights', {}, /disk keeps no access rights.*NTFS/],
        ['icacls blocked', { error: Object.assign(new Error('spawnSync'), { code: 'EACCES' }), status: null }, /did not run icacls\.exe \(EACCES\).*company/],
        ['a folder of another account', { status: 5 }, /icacls\.exe ended with code 5.*another account, delete it/],
        ['no answer from Windows at all', { all: true, status: null, stdout: null }, /whoami\.exe did not name.*company/],
      ]
    : [
        ['a disk without access rights', {}, /disk keeps no access rights/],
        ['a folder of another account', () => assert.fail('EPERM, chmod'), /EPERM, chmod.*another account, delete it/],
      ];
  for (const [what, answer, why] of refusals) {
    test(`that cannot be closed stops the start of a hub, which says what to do: ${what}`, async (t) => {
      await assert.rejects(restartHub(() => cannotClose(t, answer)), (err: Error) => {
        assert.ok(err.message.startsWith('Not Simple MCP does not start, because other accounts could read'), err.message);
        assert.ok(err.message.includes(`${stateFile('.')}. `), err.message);
        assert.match(err.message, why);
        return true;
      });
      await assert.rejects(fetch(`http://127.0.0.1:${port}/api/status`), 'the port is free again');
    });
  }

  test('is the matter of the hub that has the port: it goes on, agents join it, and none takes over in an open folder', async (t) => {
    const ext = await browser();
    cannotClose(t);
    const second = new NotSimpleMcpCoordinator(port);
    open.push(second);
    assert.equal((await second.start()).mode, 'secondary-client');
    assert.equal(((await soon(second.callExtensionTool('s', 'tabs_context_mcp'))) as Json).from, 'brw_a');
    assert.equal(ext.closed, null);
    await hub.close();
    await until('the agent sees that the hub is gone', () => !(second as unknown as { link: { connected: boolean } }).link.connected);
    await assert.rejects(soon(second.callExtensionTool('s', 'tabs_context_mcp'), 15_000), /other accounts could read the keys/);
    assert.equal(second.isPrimaryHub, false);
  });

  test('takes a new pairing even when Windows refuses to move a file for a moment', async (t) => {
    const refused = refuseThreeTimes(t, 'renameSync');
    await pair();
    assert.deepEqual([...refused.keys()].map((to) => path.basename(String(to))).sort(), ['bridge-token.retired', 'pairings.json']);
  });

  test('takes the first pairing while another program keeps the key file open', async () => {
    const held = fs.openSync(stateFile('hub-key'), 'r');
    try {
      const key = auth();
      await browser({ secret: (await pair()).key });
      assert.deepEqual(auth(), key);
      assert.equal(fs.readFileSync(stateFile('hub-key'), 'utf8').split('\n')[1], '');
    } finally {
      fs.closeSync(held);
    }
  });

  test('may break under a running hub: it keeps its key and its browsers', async () => {
    await browser();
    const headers = auth();
    fs.rmSync(stateFile('hub-key'));
    fs.mkdirSync(stateFile('hub-key'));
    assert.equal((await post('/api/tool', { tool: 'tabs_context_mcp' }, headers)).status, 200);
    await assert.rejects(browser({ id: 'brw_b' }), /401/);
    assert.equal((await soon(call('tabs_context_mcp'))).from, 'brw_a');
  });

  test('may be deleted: the hub makes a new key, and other processes still find it', async () => {
    await browser();
    const old = auth();
    fs.rmSync(stateFile('.'), { recursive: true });
    assert.equal((await post('/api/tool', { tool: 'tabs_context_mcp' }, old)).status, 401);
    const second = new NotSimpleMcpCoordinator(port);
    open.push(second);
    await second.start();
    assert.equal(((await soon(second.callExtensionTool('s', 'tabs_context_mcp'))) as Json).from, 'brw_a');
  });
});
