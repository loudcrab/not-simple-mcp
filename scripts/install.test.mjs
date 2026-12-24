// Runs install.ps1 from a temp copy against temp HOME folders, with npm stubbed. Windows only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import { freePort } from '../mcp-server/test/hub-helpers.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// CI has an 8.3 short path in TEMP, PowerShell reports the long one.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'nsm-install-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const untracked = () => spawnSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).stdout;
const before = untracked();
after(() => assert.equal(untracked(), before, 'the installer tests left files in the repository'));

const GEMINI = '.gemini/config/mcp_config.json';
const CURSOR = '.cursor/mcp.json';
const RULE = '.gemini/config/rules/real-chrome-browser.md';
const DONE = 'IS INSTALLED';
const shellPath = (shell) => spawnSync('where.exe', [shell], { encoding: 'utf8' }).stdout?.split(/\r?\n/)[0];

async function setup(name, files = {}, { sources = true } = {}) {
  const dir = path.join(tmp, name);
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repo');
  const stub = path.join(dir, 'stub');
  for (const d of [home, repo, stub]) fs.mkdirSync(d, { recursive: true });
  for (const f of ['install.cmd', 'install.ps1', 'skill', 'scripts']) {
    fs.cpSync(path.join(root, f), path.join(repo, f), { recursive: true });
  }
  // What `npm install` and the build leave there.
  for (const f of ['mcp-server/dist', 'mcp-server/package.json', 'mcp-server/node_modules/ws']) {
    fs.cpSync(path.join(root, f), path.join(repo, f), { recursive: true });
  }
  if (sources) fs.mkdirSync(path.join(repo, 'extension-src'));
  fs.writeFileSync(path.join(stub, 'node.cmd'), `@"${process.execPath}" %*\r\n`);
  fs.writeFileSync(
    path.join(stub, 'npm.cmd'),
    '@echo off\r\necho %*>>"%~dp0npm.log"\r\nif "%*"=="%NPM_STUB_FAIL%" exit /b 1\r\nexit /b 0\r\n'
  );
  // The real npm.ps1 loses arguments when called from a function, so calling it is an error here too.
  fs.writeFileSync(path.join(stub, 'npm.ps1'), 'exit 1\n');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), text);
  }
  // Setup looks for a hub, and must find neither the one of this computer nor one of the other tests, whose ports end at 26000.
  return { home, repo, stub, port: await freePort(26_000) };
}

const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH');
const system = process.env.SystemRoot ?? '';
// Not the PATH of this computer: setup would find the real `claude` and `codex` there and change their real configs.
const testEnv = ({ home, stub, port }, failingNpm) => ({
  ...process.env, USERPROFILE: home, HOME: home, CODEX_HOME: path.join(home, '.codex'), NSM_PORT: String(port), NPM_STUB_FAIL: failingNpm,
  [pathKey]: `${stub};${system}\\System32;${system}\\System32\\WindowsPowerShell\\v1.0`,
});

function install(shell, s, failingNpm = '') {
  const { repo, stub } = s;
  const script = path.join(repo, 'install.ps1');
  const res = spawnSync(
    shellPath(shell),
    // The Set-Clipboard stand-in keeps the clipboard of whoever runs the tests.
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
      `[Console]::OutputEncoding = [Text.Encoding]::UTF8; function Set-Clipboard {}; & '${script}'; exit $LASTEXITCODE`],
    {
      encoding: 'utf8',
      // Without a real home folder Windows PowerShell writes a list of the modules of this computer into the current one.
      cwd: path.dirname(repo),
      env: testEnv(s, failingNpm),
      // It ends when everything that holds its output has ended, so a process left behind would hang here.
      timeout: 60_000,
    }
  );
  const log = path.join(stub, 'npm.log');
  return {
    code: res.status,
    out: res.stdout + res.stderr,
    npm: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).map((l) => l.trim()) : [],
  };
}

const read = (home, rel) => fs.readFileSync(path.join(home, rel), 'utf8');
const snapshot = (dir) =>
  Object.fromEntries(
    fs.readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => path.join(d.parentPath, d.name))
      .map((f) => [path.relative(dir, f), fs.readFileSync(f, 'hex')])
      .filter(([rel]) => !rel.startsWith('AppData')) // PowerShell's own startup cache
  );
const backups = (home, rel) =>
  fs.readdirSync(path.dirname(path.join(home, rel))).filter((f) => f.startsWith(path.basename(rel)) && f.endsWith('.bak'));

for (const shell of ['powershell', 'pwsh']) {
  const skip = process.platform !== 'win32' ? 'Windows only' : !shellPath(shell) && `${shell} is not installed`;
  describe(`install.ps1 in ${shell}`, { skip }, () => {
    test('keeps other servers and top-level keys, backs up, and a second run changes nothing', async () => {
      const config = {
        theme: 'тёмная',
        since: '2026-01-02T03:04:05Z',
        mcpServers: {
          one: { command: 'one', args: ['a'], env: { DEEP: { a: { b: { c: [1] } } } } },
          two: { url: 'http://127.0.0.1:1/?a=1&b=2', args: [] },
          'not-simple-mcp': { command: 'old', args: [], env: { NSM_REQUIRE_TOKEN: '1' }, disabled: false },
        },
        last: [{ x: null }],
      };
      const original = JSON.stringify(config);
      const s = await setup(`${shell}-keep`, { [GEMINI]: original, [CURSOR]: '\uFEFF' + original });
      const first = install(shell, s);
      assert.equal(first.code, 0, first.out);
      assert.ok(first.out.includes(DONE), first.out);
      for (const rel of [GEMINI, CURSOR]) {
        const next = JSON.parse(read(s.home, rel));
        const { 'not-simple-mcp': ours, ...others } = next.mcpServers;
        const { 'not-simple-mcp': _, ...before } = config.mcpServers;
        assert.deepEqual(others, before);
        assert.deepEqual({ ...next, mcpServers: null }, { ...config, mcpServers: null });
        assert.deepEqual(ours, {
          command: 'node',
          args: [path.join(s.repo, 'mcp-server/dist/index.js').replaceAll('\\', '/')],
          env: { NSM_PORT: String(s.port), NSM_REQUIRE_TOKEN: '1' },
          disabled: false,
        });
        const [backup, ...more] = backups(s.home, rel);
        assert.equal(more.length, 0);
        assert.equal(
          read(s.home, path.join(path.dirname(rel), backup)),
          rel === CURSOR ? '\uFEFF' + original : original
        );
      }
      const before = snapshot(s.home);
      for (const [file, hex] of Object.entries(before)) {
        if (!file.endsWith('.bak')) assert.ok(!hex.startsWith('efbbbf'), `BOM in ${file}`);
      }
      const second = install(shell, s);
      assert.equal(second.code, 0, second.out);
      assert.deepEqual(snapshot(s.home), before);
    });

    test('leaves a config it cannot parse untouched, says so and still updates the other one', async () => {
      const broken = '{ "mcpServers": { "one": {} }, // comment\n';
      const s = await setup(`${shell}-broken`, { [GEMINI]: broken, [CURSOR]: '{"mcpServers":{"one":{}}}' });
      const res = install(shell, s);
      assert.equal(read(s.home, GEMINI), broken);
      assert.deepEqual(backups(s.home, GEMINI), []);
      assert.deepEqual(Object.keys(JSON.parse(read(s.home, CURSOR)).mcpServers), ['one', 'not-simple-mcp']);
      assert.notEqual(res.code, 0);
      assert.ok(res.out.includes('mcp_config.json') && res.out.includes('was not changed'), res.out);
      assert.match(res.out, /extension\/ and mcp-server\/dist\/ already contain the new build/);
      assert.ok(!res.out.includes(DONE), res.out);
    });

    test('fills an empty config and creates a missing one, also with brackets in the name of its own folder', async () => {
      const s = await setup(`${shell}-empty [3.0]`, { [CURSOR]: '', '.gemini/settings.json': '{}' });
      const res = install(shell, s);
      assert.equal(res.code, 0, res.out);
      for (const rel of [GEMINI, CURSOR]) {
        assert.deepEqual(Object.keys(JSON.parse(read(s.home, rel)).mcpServers), ['not-simple-mcp']);
      }
    });

    test('a computer without Gemini gets nothing of it', async () => {
      const s = await setup(`${shell}-no-gemini`, { [CURSOR]: '{}' });
      const res = install(shell, s);
      assert.equal(res.code, 0, res.out);
      assert.ok(!fs.existsSync(path.join(s.home, '.gemini')));
      assert.deepEqual(Object.keys(JSON.parse(read(s.home, CURSOR)).mcpServers), ['not-simple-mcp']);
    });

    test('the rule for Gemini is written once, and one that a person has edited is kept as a copy', async () => {
      const s = await setup(`${shell}-rule`, { [RULE]: 'my own words' });
      const res = install(shell, s);
      assert.equal(res.code, 0, res.out);
      assert.match(read(s.home, RULE), /Not Simple MCP/);
      const [copy, ...more] = backups(s.home, RULE);
      assert.deepEqual([read(s.home, path.join(path.dirname(RULE), copy ?? '')), more], ['my own words', []]);
      install(shell, s);
      assert.equal(backups(s.home, RULE).length, 1, 'the same rule needs no copy');
    });

    test('stops before touching the profile when an npm step fails and states whether build outputs changed', async () => {
      for (const [i, step] of ['--prefix mcp-server install', 'install', 'run build', 'run zip', 'test'].entries()) {
        const s = await setup(`${shell}-npm${i}`, { [GEMINI]: '{}' });
        const before = snapshot(s.home);
        const res = install(shell, s, step);
        assert.notEqual(res.code, 0, step);
        assert.ok(!res.out.includes(DONE), res.out);
        assert.equal(res.npm.at(-1), step);
        assert.deepEqual(snapshot(s.home), before);
        const flat = res.out.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r?\n\s*\|\s*/g, ' ');
        if (step === 'run zip' || step === 'test') {
          assert.match(flat, /extension\/ and mcp-server\/dist\/ already contain the new build/, `${step}: ${res.out}`);
        } else if (step === 'run build') {
          assert.match(flat, /extension\/ or mcp-server\/dist\/ may already have been updated/, `${step}: ${res.out}`);
        } else {
          assert.match(flat, /no settings were changed/, `${step}: ${res.out}`);
        }
      }
    });

    test('builds nothing when the bundle has no extension sources', async () => {
      const s = await setup(`${shell}-bundle`, {}, { sources: false });
      const res = install(shell, s);
      assert.equal(res.code, 0, res.out);
      assert.deepEqual(res.npm, ['--prefix mcp-server install']);
    });
  });
}

describe('install.cmd', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  // stdin stays open, as in a script that never answers a "press any key" prompt
  async function runCmd(s, { hidden, failingNpm = '' }) {
    const child = spawn('cmd.exe', ['/d', '/c', path.join(s.repo, 'install.cmd')], {
      cwd: path.dirname(s.repo), env: testEnv(s, failingNpm), windowsHide: hidden, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    let waited = false;
    const timer = setTimeout(() => {
      waited = true;
      spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
    }, 20_000);
    const [code] = await once(child, 'close');
    clearTimeout(timer);
    assert.ok(!waited, `waited for a key: ${out}`);
    return { code, out };
  }

  for (const hidden of [false, true]) {
    test(`returns the installer's exit code and does not wait for a key ${hidden ? 'without a visible console' : 'from a script'}`, async () => {
      for (const code of [0, 3]) {
        const s = await setup(`cmd-${hidden}-${code}`);
        fs.writeFileSync(path.join(s.repo, 'install.ps1'), `Write-Host "ran"; exit ${code}\n`);
        const res = await runCmd(s, { hidden });
        assert.match(res.out, /ran/);
        assert.equal(res.code, code, res.out);
      }
    });
  }

  test('returns an error when an npm step fails', async () => {
    const s = await setup('cmd-npm');
    const res = await runCmd(s, { hidden: true, failingNpm: 'run build' });
    assert.equal(res.code, 1, res.out);
    assert.match(res.out, /npm run build/);
  });
});

/** Builds a minimal valid ZIP archive in memory (for stale-archive update tests). */
function makeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.from(content, 'utf8');
    const packed = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28);
    dir.writeUInt32LE(offset, 42);
    parts.push(local, nameBuf, packed);
    central.push(dir, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, end]);
}

describe('in-place update over an older checkout with stale release archives', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  test('install.ps1 succeeds when a stale 2.3.0 CWS zip sits in the folder', async () => {
    const shell = shellPath('pwsh') ? 'pwsh' : 'powershell';
    const dir = path.join(tmp, 'inplace-230');
    const home = path.join(dir, 'home');
    const repo = path.join(dir, 'repo');
    const stub = path.join(dir, 'stub');
    for (const d of [home, repo, stub]) fs.mkdirSync(d, { recursive: true });
    for (const f of ['package.json', 'tsconfig.base.json', 'install.cmd', 'install.ps1', 'extension-src', 'protocol', 'skill', 'scripts', 'mcp-server/package.json', 'mcp-server/src', 'mcp-server/test/hub-helpers.ts', 'test/built.test.ts']) {
      fs.cpSync(path.join(root, f), path.join(repo, f), { recursive: true });
    }
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(repo, 'node_modules'), 'junction');
    fs.symlinkSync(path.join(root, 'mcp-server/node_modules'), path.join(repo, 'mcp-server/node_modules'), 'junction');
    // Stale 2.3.0 archive left over from an earlier checkout.
    fs.writeFileSync(
      path.join(repo, 'not-simple-mcp-cws-extension.zip'),
      makeZip([
        ['manifest.json', JSON.stringify({ manifest_version: 3, name: 'Not Simple MCP', version: '2.3.0', description: 'Old archive' })],
        ['devtools.html', '<!doctype html>'],
        ['background/userscript-manager.js', '// old'],
      ])
    );
    const tsxCli = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    fs.writeFileSync(path.join(stub, 'node.cmd'), `@"${process.execPath}" %*\r\n`);
    // Stub only `npm install` (no network); run the real build, zip and selftest + built.test.ts steps.
    fs.writeFileSync(
      path.join(stub, 'npm.cmd'),
      [
        '@echo off',
        'echo %*>>"%~dp0npm.log"',
        'if "%*"=="run build" goto do_build',
        'if "%*"=="run zip" goto do_zip',
        'if "%*"=="test" goto do_test',
        'exit /b 0',
        ':do_build',
        `"${process.execPath}" "${tsxCli}" scripts/build.mjs`,
        'exit /b %ERRORLEVEL%',
        ':do_zip',
        `"${process.execPath}" scripts/zip.mjs`,
        'exit /b %ERRORLEVEL%',
        ':do_test',
        `"${process.execPath}" "${tsxCli}" mcp-server/src/selftest.ts || exit /b 1`,
        `"${process.execPath}" "${tsxCli}" --test test/built.test.ts`,
        'exit /b %ERRORLEVEL%',
      ].join('\r\n') + '\r\n'
    );
    const port = await freePort(26_000);
    fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
    fs.writeFileSync(path.join(home, CURSOR), '{}');
    const res = install(shell, { home, repo, stub, port });
    assert.equal(res.code, 0, res.out);
    assert.ok(res.out.includes(DONE), res.out);
    assert.deepEqual(res.npm, ['--prefix mcp-server install', 'install', 'run build', 'run zip', 'test']);
  });
});
