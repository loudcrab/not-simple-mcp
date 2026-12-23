// `setup` and `doctor` in temporary homes. The commands `claude` and `codex` are stand-ins that keep their servers there.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, beforeEach, describe, test, type TestContext } from 'node:test';
import { newPairingCode } from '../../protocol/handshake.ts';
import { NATIVE_HOST_NAME } from '../../protocol/native.ts';
import { BROWSER_WAIT_MS } from '../src/hub-client.ts';
import { isNativeHostRegistered, launcherText, removeNativeHost } from '../src/native-host.ts';
import { doctor } from '../src/setup/doctor.ts';
import { setup } from '../src/setup/setup.ts';
import { EXTENSION_ID, browser, FakeExtension, home, hub, pair, port, shorten, stateFile, tempHome, until, useHub, type Json } from './hub-helpers.ts';

const ENTRY = path.resolve(import.meta.dirname, '../src/index.ts');
const ENTRY_IN_CONFIG = ENTRY.replaceAll('\\', '/');
const windows = process.platform === 'win32';
const at = (...parts: string[]) => path.join(home, ...parts);
const read = (rel: string) => JSON.parse(fs.readFileSync(at(rel), 'utf8')) as { mcpServers: Record<string, Json> } & Json;

const HOSTS_KEY = `HKCU\\Software\\not-simple-mcp-test-${process.pid}`;
const reg = (...args: string[]) => spawnSync(path.join(process.env.SystemRoot ?? '', 'System32', 'reg.exe'), args, { encoding: 'utf8' });
after(() => {
  if (windows) reg('delete', HOSTS_KEY, '/f');
});

const AGENT = `
import fs from 'node:fs';
import path from 'node:path';
const [name, , action, ...rest] = process.argv.slice(2);
const file = name === 'claude' ? path.join(process.env.USERPROFILE, '.claude.json') : path.join(process.env.CODEX_HOME, 'config.toml');
fs.appendFileSync(path.join(process.env.USERPROFILE, 'commands.log'), [name, action, ...rest].join(' ') + '\\n');
const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').split('\\n[')[0]) : {};
const servers = (all.mcpServers ??= {});
if (action === 'list') {
  console.log(JSON.stringify(Object.entries(servers).map(([name, transport]) => ({ name, transport: { ...transport, cwd: null } }))));
  process.exit();
}
const words = rest.filter((word, i) => word !== '--scope' && rest[i - 1] !== '--scope');
const server = words.shift();
if (action === 'remove') delete servers[server];
else {
  if (name === 'claude' && servers[server]) { console.error('MCP server ' + server + ' already exists'); process.exit(1); }
  const fails = path.join(process.env.USERPROFILE, 'add-fails');
  if (fs.existsSync(fails)) {
    if (fs.readFileSync(fails, 'utf8') === 'and breaks the file') fs.writeFileSync(file, '{');
    console.error('EBUSY: the file is held');
    process.exit(1);
  }
  const end = words.indexOf('--');
  const env = Object.fromEntries(words.slice(0, end).filter((word) => !word.startsWith('-')).map((pair) => pair.split(/=(.*)/s).slice(0, 2)));
  const [command, ...args] = words.slice(end + 1);
  servers[server] = { ...(name === 'claude' ? { type: 'stdio' } : {}), command, args, env };
}
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(all));
`;

/** Puts stand-ins on PATH, and nothing else: the real commands would change the real configs. */
function agentCommands(...names: string[]) {
  const dir = at('bin');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agent.mjs'), AGENT);
  for (const name of names) {
    const line = `"${process.execPath}" "${path.join(dir, 'agent.mjs')}" ${name}`;
    if (windows) fs.writeFileSync(path.join(dir, `${name}.cmd`), `@${line} %*\r\n`);
    else fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec ${line} "$@"\n`, { mode: 0o755 });
  }
  process.env.PATH = dir;
  process.env.CODEX_HOME = at('.codex');
  delete process.env.CLAUDE_CONFIG_DIR;
}

/** Runs it with the output caught. */
async function run(t: TestContext, options: Parameters<typeof setup>[1] = {}) {
  const lines: string[] = [];
  const log = t.mock.method(console, 'log', (line: string) => lines.push(line));
  const ok = await setup(ENTRY, { hostsKey: HOSTS_KEY, ...options });
  log.mock.restore();
  return { ok, out: lines.join('\n') };
}

const snapshot = () =>
  Object.fromEntries(
    fs.readdirSync(home, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile() && d.name !== 'commands.log')
      .map((d) => path.join(d.parentPath, d.name))
      .map((file) => [path.relative(home, file), fs.readFileSync(file, 'utf8')])
  );
const copies = (dir: string) => fs.readdirSync(at(dir)).filter((name) => name.endsWith('.bak'));

describe('setup', () => {
  useHub();
  beforeEach(() => {
    process.env.NSM_PORT = String(port);
    // Without it nothing but a paired browser can connect, and doctor does not wait for one.
    fs.rmSync(stateFile('bridge-token'));
    agentCommands('claude', 'codex');
  });
  /** Tries again until the hub has got the code, as the extension does. */
  async function pairWith(code: string, label = 'Work') {
    let ext: FakeExtension | undefined;
    await until('the code works', () => browser({ secret: code, mode: 'pairing', label }).then((paired) => (ext = paired), () => false));
    return ext as FakeExtension;
  }
  const ours = () => ({ command: 'node', args: [ENTRY_IN_CONFIG], env: { NSM_PORT: String(port) } });

  test('adds the server and the skill to every agent found, and a second run changes nothing', async (t) => {
    fs.mkdirSync(at('.cursor'));
    fs.mkdirSync(at('.gemini/config'), { recursive: true });
    fs.writeFileSync(at('.cursor/mcp.json'), JSON.stringify({ theme: 'x', mcpServers: { other: { url: 'http://127.0.0.1:1' } } }));
    fs.writeFileSync(at('.claude.json'), JSON.stringify({ projects: { a: 1 }, mcpServers: { other: { command: 'x' } } }));
    const first = await run(t);
    assert.ok(first.ok, first.out);
    assert.deepEqual(read('.cursor/mcp.json'), { theme: 'x', mcpServers: { other: { url: 'http://127.0.0.1:1' }, 'not-simple-mcp': ours() } });
    assert.deepEqual(read('.claude.json'), { projects: { a: 1 }, mcpServers: { other: { command: 'x' }, 'not-simple-mcp': { type: 'stdio', ...ours() } } });
    for (const file of ['.codex/config.toml', '.gemini/config/mcp_config.json']) assert.deepEqual(read(file).mcpServers, { 'not-simple-mcp': ours() });
    for (const dir of ['.claude', '.agents', '.gemini/config']) {
      const skill = at(dir, 'skills/not-simple-mcp');
      assert.match(fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8'), /^---\r?\nname: not-simple-mcp/);
      assert.equal((JSON.parse(fs.readFileSync(path.join(skill, 'scripts/nsm-config.json'), 'utf8')) as Json).mcpServerEntry, ENTRY_IN_CONFIG);
    }
    assert.match(first.out, /Restart Claude Code, Codex, Cursor, Gemini/);

    const before = snapshot();
    const second = await run(t);
    assert.ok(second.ok, second.out);
    assert.deepEqual(snapshot(), before);
    assert.doesNotMatch(second.out, /Restart|added|installed/);
  });

  test('leaves a config it cannot parse as it is, says so, and does the rest', async (t) => {
    const broken = '{ "mcpServers": { "one": {} }, // comment\n';
    fs.mkdirSync(at('.cursor'));
    fs.writeFileSync(at('.cursor/mcp.json'), broken);
    fs.writeFileSync(at('.claude.json'), broken);
    const { ok, out } = await run(t);
    assert.equal(ok, false);
    for (const file of ['.cursor/mcp.json', '.claude.json']) {
      assert.equal(fs.readFileSync(at(file), 'utf8'), broken);
      assert.ok(out.includes(`${at(file)} is not changed`), out);
    }
    assert.deepEqual([...copies('.cursor'), ...copies('.')], []);
    assert.deepEqual(Object.keys(read('.codex/config.toml').mcpServers), ['not-simple-mcp']);
    assert.doesNotMatch(fs.readFileSync(at('commands.log'), 'utf8'), /claude/);
  });

  test('updates an entry it finds under another name, with a copy of the config, and adds no second one', async (t) => {
    const program = at('old/mcp-server/dist/index.js');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, '');
    fs.writeFileSync(at('old/mcp-server/package.json'), '{"name":"not-simple-mcp"}');
    const old = { mcpServers: { chrome: { command: 'node', args: [program], env: { NSM_AGENT_NAME: 'Ann', NSM_PORT: '1' }, disabled: true } } };
    fs.mkdirSync(at('.cursor'));
    fs.writeFileSync(at('.cursor/mcp.json'), JSON.stringify(old));
    fs.writeFileSync(at('.claude.json'), JSON.stringify(old));
    fs.mkdirSync(at('.codex'));
    fs.writeFileSync(at('.codex/config.toml'), JSON.stringify({ mcpServers: { npx: { command: 'npx', args: ['-y', 'not-simple-mcp@2.4.0'], env: null } } }));
    const { ok, out } = await run(t);
    assert.ok(ok, out);
    const next = { command: 'node', args: [ENTRY_IN_CONFIG], env: { NSM_AGENT_NAME: 'Ann', NSM_PORT: String(port) } };
    assert.deepEqual(read('.cursor/mcp.json').mcpServers, { chrome: { ...next, disabled: true } });
    assert.deepEqual(read('.claude.json').mcpServers, { chrome: { type: 'stdio', ...next } });
    assert.deepEqual(read('.codex/config.toml').mcpServers, { npx: ours() });
    for (const [dir, name] of [['.cursor', 'mcp.json'], ['.', '.claude.json']]) {
      const [copy, ...more] = copies(dir);
      assert.deepEqual([copy.startsWith(name), more], [true, []]);
      assert.equal(fs.readFileSync(at(dir, copy), 'utf8'), JSON.stringify(old));
    }
  });

  test('an entry with an address becomes a program, because the address needs the hub key now', async (t) => {
    fs.mkdirSync(at('.cursor'));
    fs.writeFileSync(at('.cursor/mcp.json'), JSON.stringify({ mcpServers: { 'not-simple-mcp': { url: 'http://127.0.0.1:18991/mcp' } } }));
    assert.ok((await run(t)).ok);
    assert.deepEqual(read('.cursor/mcp.json').mcpServers, { 'not-simple-mcp': ours() });
  });

  test('an agent whose command fails is reported, and a value the shell would change is not passed on', async (t) => {
    fs.writeFileSync(at('bin/agent.mjs'), 'console.error("no such luck"); process.exit(3);');
    const failed = await run(t);
    assert.equal(failed.ok, false);
    assert.match(failed.out, /✖ Claude Code: .*is not changed: .*no such luck/);
    if (!windows) return;
    fs.writeFileSync(at('bin/agent.mjs'), AGENT);
    fs.writeFileSync(at('.claude.json'), JSON.stringify({ mcpServers: { 'not-simple-mcp': { command: 'x', args: [], env: { A: '%PATH%' } } } }));
    const { ok, out } = await run(t);
    assert.equal(ok, false);
    assert.match(out, /cannot be given A=%PATH%/);
  });

  test('an entry that the agent does not take back in its new form is there as before, and the message names the copy', async (t) => {
    const old = { type: 'stdio', command: 'node', args: ['C:/old/dist/index.js'], env: { NSM_AGENT_NAME: 'QA' }, timeout: 600_000 };
    const start = (env: Json) => fs.writeFileSync(at('.claude.json'), JSON.stringify({ theme: 'dark', mcpServers: { other: { url: 'x' }, 'not-simple-mcp': { ...old, env } } }));
    const failed = async (env: Json, reason: RegExp) => {
      start(env);
      const before = read('.claude.json');
      const { ok, out } = await run(t);
      assert.equal(ok, false);
      assert.match(out, reason);
      assert.deepEqual(read('.claude.json'), before);
      const [, copy] = /Claude Code: .*is not changed: .* The file as it was: (.*\.bak)/.exec(out) ?? [];
      assert.deepEqual(JSON.parse(fs.readFileSync(copy, 'utf8')), before, out);
    };
    // cmd.exe cannot pass this one on, so the command is not even started.
    if (windows) await failed({ NSM_AGENT_NAME: 'QA 100%' }, /cannot be given NSM_AGENT_NAME=QA 100%/);
    fs.writeFileSync(at('add-fails'), '');
    await failed(old.env, /EBUSY: the file is held/);

    // Nothing can be put back into a broken file, and the message does not say that nothing has changed.
    fs.writeFileSync(at('add-fails'), 'and breaks the file');
    start(old.env);
    const { out } = await run(t);
    assert.match(out, /✖ Claude Code: .*\.claude\.json is changed and has no entry that works: .* The file as it was: .*\.bak/);
  });

  test('settings of an entry that the command of an agent cannot take are named, and are in the copy', async (t) => {
    const old = { command: 'node', args: ['C:/old/dist/index.js'], env: {} };
    fs.writeFileSync(at('.claude.json'), JSON.stringify({ mcpServers: { 'not-simple-mcp': { ...old, timeout: 600_000 } } }));
    fs.mkdirSync(at('.cursor'));
    fs.writeFileSync(at('.cursor/mcp.json'), JSON.stringify({ mcpServers: { 'not-simple-mcp': { ...old, timeout: 600_000 } } }));
    // The stand-in for codex reads the first line, the program reads the rest.
    fs.mkdirSync(at('.codex'));
    const toml = ['[mcp_servers.other]', 'cwd = "x"', '', '[mcp_servers."not-simple-mcp"]', 'command = "node"', 'tool_timeout_sec = 600 # it waits for me', 'enabled_tools = [', '  "read_page",', ']', '', '[mcp_servers.not-simple-mcp.env]', 'A = "b"'];
    fs.writeFileSync(at('.codex/config.toml'), `${JSON.stringify({ mcpServers: { 'not-simple-mcp': old } })}\n${toml.join('\n')}\n`);
    const { out } = await run(t);
    assert.match(out, /✔ Claude Code: .*\.bak\. Only there the entry has: timeout$/m);
    assert.match(out, /✔ Codex: .*\.bak\. Only there the entry has: tool_timeout_sec, enabled_tools$/m);
    assert.match(out, /✔ Cursor: .*\.bak$/m);
    assert.equal(read('.cursor/mcp.json').mcpServers['not-simple-mcp'].timeout, 600_000);
  });

  test('keeps a copy of a skill that somebody has changed', async (t) => {
    const skill = '.claude/skills/not-simple-mcp';
    fs.mkdirSync(at(skill), { recursive: true });
    fs.writeFileSync(at(skill, 'SKILL.md'), 'my own words');
    await run(t);
    assert.deepEqual(copies(skill).map((name) => fs.readFileSync(at(skill, name), 'utf8')), ['my own words']);
  });

  test('pairs the browser that has the code, and the same code again changes nothing', async (t) => {
    const code = newPairingCode();
    const done = run(t, { code });
    const ext = await pairWith(code);
    const { ok, out } = await done;
    assert.ok(ok, out);
    assert.match(out, /✔ Pairing: paired with Work/);
    assert.match(out, /Pairing +: OK \(Work\)/);
    assert.match(out, /Chrome Extension +: CONNECTED \(Work\)/);
    const before = snapshot();
    const again = await run(t, { code });
    assert.ok(again.ok, again.out);
    assert.match(again.out, /unchanged, Work is paired/);
    assert.deepEqual(snapshot(), before);

    // The pairing is saved, but the browser is gone or never heard of it.
    ext.close();
    await until('the browser is gone', () => hub.fullStatus().browsers.length === 0);
    shorten('setTimeout', BROWSER_WAIT_MS, 300);
    const late = await run(t, { code });
    assert.equal(late.ok, false);
    assert.match(late.out, /✖ Pairing: Work used this code before and is not connected now/);
  });

  test('registers the native host only when asked, for the paired extension only, and removes it without a trace', async (t) => {
    if (!windows) fs.mkdirSync(at(process.platform === 'darwin' ? 'Library/Application Support/Google/Chrome' : '.config/google-chrome'), { recursive: true });
    const early = await run(t, { nativeHost: true });
    assert.deepEqual([early.ok, /✖ Native host: pair a browser first/.test(early.out)], [false, true]);
    const code = newPairingCode();
    const done = run(t, { code });
    await pairWith(code);
    assert.ok((await done).ok);
    assert.equal(isNativeHostRegistered(HOSTS_KEY), false);
    const before = snapshot();

    assert.ok((await run(t, { nativeHost: true })).ok);
    assert.equal(isNativeHostRegistered(HOSTS_KEY), true);
    const added = Object.keys(snapshot()).filter((name) => !(name in before));
    const file = added.find((name) => name.endsWith(`${NATIVE_HOST_NAME}.json`)) ?? '';
    const launcher = at('.not-simple-mcp/native-host', windows ? 'host.cmd' : 'host.sh');
    assert.deepEqual(added.map((name) => at(name)).sort(), [at(file), launcher].sort());
    assert.deepEqual(read(file), {
      name: NATIVE_HOST_NAME,
      description: 'Not Simple MCP hub',
      path: launcher,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
    });
    assert.equal(fs.readFileSync(launcher, 'utf8'), launcherText(fs.realpathSync(process.execPath), ENTRY));
    if (windows) assert.ok(reg('query', `${HOSTS_KEY}\\${NATIVE_HOST_NAME}`, '/ve').stdout.includes(at(file)));
    else assert.equal(fs.statSync(launcher).mode & 0o777, 0o700);

    removeNativeHost(HOSTS_KEY);
    assert.equal(isNativeHostRegistered(HOSTS_KEY), false);
    if (windows) assert.notEqual(reg('query', `${HOSTS_KEY}\\${NATIVE_HOST_NAME}`).status, 0);
    assert.deepEqual(snapshot(), before);
    removeNativeHost(HOSTS_KEY);
  });

  test('doctor tells which agent has no server, a program that is gone, or a config nobody can read', async (t) => {
    const lines: string[] = [];
    t.mock.method(console, 'log', (line: string) => lines.push(line));
    fs.mkdirSync(at('.cursor'));
    fs.mkdirSync(at('.gemini/config'), { recursive: true });
    fs.writeFileSync(at('.cursor/mcp.json'), JSON.stringify({ mcpServers: { 'not-simple-mcp': { command: 'node', args: [at('gone/index.js')] } } }));
    fs.writeFileSync(at('.gemini/config/mcp_config.json'), '{');
    assert.equal(await doctor(ENTRY), false);
    const out = lines.join('\n');
    assert.match(out, /Claude Code +: NOT SET UP, no skill/);
    assert.match(out, /Cursor +: BROKEN, the program of not-simple-mcp is gone/);
    assert.match(out, /Gemini +: UNREADABLE/);
    assert.match(out, /Chrome Extension +: DISCONNECTED/);
  });

  test('doctor does not say that all is well when the browser works and an agent has a broken entry', async (t) => {
    t.mock.method(console, 'log', () => {});
    await pair({ label: 'Work' });
    fs.mkdirSync(at('.cursor'));
    const states: [string, boolean][] = [
      ['{}', true],
      [JSON.stringify({ mcpServers: { 'not-simple-mcp': { command: 'node', args: [ENTRY] } } }), true],
      [JSON.stringify({ mcpServers: { 'not-simple-mcp': { command: 'node', args: [at('gone/index.js')] } } }), false],
      ['{', false],
    ];
    for (const [config, ok] of states) {
      fs.writeFileSync(at('.cursor/mcp.json'), config);
      assert.equal(await doctor(ENTRY), ok, config);
    }
  });
});

describe('setup without a hub of its own', () => {
  test('names an older hub that holds the port, and does not show it the key', async (t) => {
    const asked: unknown[] = [];
    const old = createServer((req, res) => {
      asked.push(req.headers.authorization);
      res.end(JSON.stringify({ ok: true, name: 'not-simple-mcp', version: '2.4.0', hubPid: 4242 }));
    });
    await new Promise<void>((resolve) => old.listen(0, '127.0.0.1', resolve));
    tempHome();
    try {
      process.env.NSM_PORT = String((old.address() as { port: number }).port);
      process.env.PATH = '';
      const { ok, out } = await run(t, { code: newPairingCode() });
      assert.equal(ok, false);
      assert.match(out, /✖ Hub: .*2\.4\.0 \(process 4242\).*Close the agents/);
      assert.doesNotMatch(out, /Pairing/);
      assert.deepEqual([...new Set(asked)], [undefined]);
    } finally {
      old.close();
    }
  });
});
