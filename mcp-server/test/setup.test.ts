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
import { hasOnlyProgram, withProgram } from '../src/setup/toml.ts';
import { EXTENSION_ID, browser, FakeExtension, home, hub, pair, port, shorten, stateFile, tempHome, until, useHub, type Json } from './hub-helpers.ts';

const ENTRY = path.resolve(import.meta.dirname, '../src/index.ts');
const ENTRY_IN_CONFIG = ENTRY.replaceAll('\\', '/');
const windows = process.platform === 'win32';
const at = (...parts: string[]) => path.join(home, ...parts);
/** Reads the servers of a config.toml, as far as these tests write one. The stand-in for codex runs it too. */
const TOML = String.raw`
const servers = {};
for (const table of text.split(/^(?=\[)/m)) {
  const [, name, sub] = /^\[mcp_servers\."?([\w-]+)"?(?:\.(.+))?\]/.exec(table) ?? [];
  if (!name) continue;
  let into = (servers[name] ??= {});
  if (sub) into = into[sub] ??= {};
  for (const [, key, value] of table.matchAll(/^([\w-]+) = ("[^"]*"|\[[^\]]*\]|\{.*\}|\S+)/gm)) {
    const text = value.replaceAll(/#.*/g, '').replace(/,\s*\]$/, ']');
    into[key] = JSON.parse(text.startsWith('{') ? text.replaceAll(/"?([\w-]+)"? = /g, '"$1": ') : text);
  }
}
return servers;`;
const readToml = new Function('text', TOML) as (text: string) => Record<string, Json>;
const read = (rel: string) => {
  const text = fs.readFileSync(at(rel), 'utf8');
  return (rel.endsWith('.toml') ? { mcpServers: readToml(text) } : JSON.parse(text)) as { mcpServers: Record<string, Json> } & Json;
};

const HOSTS_KEY = `HKCU\\Software\\not-simple-mcp-test-${process.pid}`;
const reg = (...args: string[]) => spawnSync(path.join(process.env.SystemRoot ?? '', 'System32', 'reg.exe'), args, { encoding: 'utf8' });
after(() => {
  if (windows) reg('delete', HOSTS_KEY, '/f');
});

const AGENT = `
import fs from 'node:fs';
import path from 'node:path';
const [name, , action, ...rest] = process.argv.slice(2);
const claude = name === 'claude';
const file = claude ? path.join(process.env.USERPROFILE, '.claude.json') : path.join(process.env.CODEX_HOME, 'config.toml');
fs.appendFileSync(path.join(process.env.USERPROFILE, 'commands.log'), [name, action, ...rest].join(' ') + '\\n');
const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/^\\uFEFF/, '') : '';
const all = claude ? JSON.parse(text || '{}') : { mcpServers: new Function('text', ${JSON.stringify(TOML)})(text) };
const servers = (all.mcpServers ??= {});
const fail = (why) => (console.error(why), process.exit(1));
if (action === 'list') {
  if (Object.values(servers).some((server) => server.command && server.http_headers)) fail('http_headers is not supported for stdio');
  console.log(JSON.stringify(Object.entries(servers).map(([name, { command, args = [], env = null, url, enabled = true }]) => ({ name, enabled, transport: url ? { url } : { command, args, env, cwd: null } }))));
  process.exit();
}
const words = rest.filter((word, i) => word !== '--scope' && rest[i - 1] !== '--scope');
const server = words.shift();
/** The file says for which server, or nothing. */
const breaks = (what) => {
  const at = path.join(process.env.USERPROFILE, what);
  const when = fs.existsSync(at) && fs.readFileSync(at, 'utf8');
  if (when === 'and breaks the file') fs.writeFileSync(file, '{');
  if (when !== false && [server, '', 'and breaks the file'].includes(when)) fail('EBUSY: the file is held');
};
if (action === 'remove') delete servers[server];
else {
  if (claude && servers[server]) fail('MCP server ' + server + ' already exists');
  breaks('add-fails');
  const end = words.indexOf('--');
  const env = Object.fromEntries(words.slice(0, end).filter((word) => !word.startsWith('-')).map((pair) => pair.split(/=(.*)/s).slice(0, 2)));
  const [command, ...args] = words.slice(end + 1);
  servers[server] = { ...(claude ? { type: 'stdio' } : {}), command, args, env };
}
fs.mkdirSync(path.dirname(file), { recursive: true });
// Codex writes the entry anew and leaves the rest of the file as it is.
const others = text.split(/^(?=\\[)/m).filter((table) => !new RegExp('^\\\\[mcp_servers\\\\."?' + server + '"?[.\\\\]]').test(table)).join('');
const { command, args, env } = servers[server] ?? {};
const table = '\\n[mcp_servers.' + server + ']\\ncommand = ' + JSON.stringify(command) + '\\nargs = ' + JSON.stringify(args) + '\\n\\n[mcp_servers.' + server + '.env]\\n' + Object.entries(env ?? {}).map(([key, value]) => key + ' = ' + JSON.stringify(value) + '\\n').join('');
fs.writeFileSync(file, claude ? JSON.stringify(all) : others + table);
breaks(action + '-fails-late');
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
      assert.ok(out.includes(`${at(file)} is not changed: it is not plain JSON (`), out);
    }
    assert.match(out, /✖ Cursor: .*\)\. Take out the comments and spare commas and run setup again, or add the entry that setup prints yourself$/m);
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
    fs.writeFileSync(at('.codex/config.toml'), '[mcp_servers.npx]\ncommand = "npx"\nargs = ["-y", "not-simple-mcp@2.4.0"]\n');
    const { ok, out } = await run(t);
    assert.ok(ok, out);
    const next = { command: 'node', args: [ENTRY_IN_CONFIG], env: { NSM_AGENT_NAME: 'Ann', NSM_PORT: String(port) } };
    assert.deepEqual(read('.cursor/mcp.json').mcpServers, { chrome: { ...next, disabled: true } });
    assert.deepEqual(read('.claude.json').mcpServers, { chrome: { type: 'stdio', ...next, disabled: true } });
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

  test('the other settings of an entry stay, also when it was an address', async (t) => {
    const [program, address] = [{ command: 'node', args: ['C:/old/dist/index.js'], env: {} }, { type: 'http', url: 'http://127.0.0.1:18991/mcp', httpUrl: 'http://127.0.0.1:18991/mcp', serverUrl: 'http://127.0.0.1:18991/mcp', headers: { A: 'b' } }];
    const settings = { timeout: 600_000, disabled: true };
    fs.mkdirSync(at('.cursor'));
    for (const old of [program, address]) {
      const text = JSON.stringify({ mcpServers: { 'not-simple-mcp': { ...old, ...settings } } });
      for (const file of ['.claude.json', '.cursor/mcp.json']) fs.writeFileSync(at(file), text);
      assert.ok((await run(t)).ok);
      const wanted = { ...ours(), ...settings, ...(old === address ? { headers: address.headers } : {}) };
      assert.deepEqual(read('.claude.json').mcpServers['not-simple-mcp'], { type: 'stdio', ...wanted });
      assert.deepEqual(read('.cursor/mcp.json').mcpServers['not-simple-mcp'], wanted);
      const before = snapshot();
      assert.doesNotMatch((await run(t)).out, /added/);
      assert.deepEqual(snapshot(), before);
    }
  });

  const toml = (...lines: string[]) => {
    fs.mkdirSync(at('.codex'), { recursive: true });
    fs.writeFileSync(at('.codex/config.toml'), lines.join('\r\n') + '\r\n');
  };
  const tomlLines = () => fs.readFileSync(at('.codex/config.toml'), 'utf8').split('\r\n').slice(0, -1);

  test('in the config of Codex only the program of an entry changes: every limit a person has set for a tool stays', async (t) => {
    const args = `args = ${JSON.stringify([ENTRY_IN_CONFIG])}`;
    const cases: [string[], string[]][] = [
      [
        ['# mine', 'model = "x"', '', '[mcp_servers.other]', 'command = "other" # stays', '', '[mcp_servers."not-simple-mcp"]', 'command = "npx" # the program', 'enabled_tools = [', '  "read_page", # to read', ']', 'args = [', '  "-y",', '  "not-simple-mcp@2.4.0",', ']', 'tool_timeout_sec = 600', '', '[mcp_servers.not-simple-mcp.tools.javascript_tool]', 'approval_mode = "prompt"', '', '[mcp_servers.not-simple-mcp.env]', 'A = "100%"', '', '[projects."C:\\\\x"]', "trust_level = 'trusted'"],
        ['# mine', 'model = "x"', '', '[mcp_servers.other]', 'command = "other" # stays', '', '[mcp_servers."not-simple-mcp"]', 'command = "node" # the program', 'enabled_tools = [', '  "read_page", # to read', ']', args, 'tool_timeout_sec = 600', '', '[mcp_servers.not-simple-mcp.tools.javascript_tool]', 'approval_mode = "prompt"', '', '[mcp_servers.not-simple-mcp.env]', `NSM_PORT = "${port}"`, 'A = "100%"', '', '[projects."C:\\\\x"]', "trust_level = 'trusted'"],
      ],
      [
        ['[mcp_servers.not-simple-mcp]', 'tool_timeout_sec = 9', 'url = "http://127.0.0.1:18991/mcp" # the hub'],
        ['[mcp_servers.not-simple-mcp]', 'tool_timeout_sec = 9', 'command = "node" # the hub', `env = { "NSM_PORT" = "${port}" }`, args],
      ],
    ];
    for (const [old, wanted] of cases) {
      toml(...old);
      const { out } = await run(t);
      assert.match(out, /✔ Codex: added to .*\.bak$/m);
      assert.deepEqual(tomlLines(), wanted);
      assert.match((await run(t)).out, /✔ Codex: unchanged/);
      assert.deepEqual(tomlLines(), wanted);
    }
  });

  test('in the config of Codex a text that only looks like the entry is not taken for it', () => {
    const program = { command: 'node', args: ['a b'], env: { NSM_PORT: '7' } };
    const around = ['notes = """', '[mcp_servers.x]', 'command = "no" """', 'lists = [', '["]"], # ]', '[1]', ']', "path = 'C:\\'", '# [mcp_servers.x]'];
    const text = [...around, "[ mcp_servers . 'x' ] # mine", '"command" = \'npx\'', 'args = [', '  "[", # [', ']', '[mcp_servers.x-2]', 'command = "two"'].join('\n');
    const wanted = [...around, "[ mcp_servers . 'x' ] # mine", '"command" = "node"', 'env = { "NSM_PORT" = "7" }', 'args = ["a b"]', '[mcp_servers.x-2]', 'command = "two"'].join('\n');
    assert.equal(withProgram(text, 'x', program), wanted);
    assert.equal(withProgram(text, 'y', program), null);
    assert.deepEqual([hasOnlyProgram(text, 'x'), hasOnlyProgram(`${text}\n[mcp_servers.x.tools.a]`, 'x'), hasOnlyProgram(text, 'y')], [true, false, false]);
  });

  test('an entry of Codex in a form that cannot be changed safely stays as it is, and a person reads what to change', async (t) => {
    const forms = {
      'in one line': ['[mcp_servers]', 'not-simple-mcp = { command = "npx", args = ["not-simple-mcp"], tool_timeout_sec = 600 }'],
      'with dots': ['[mcp_servers]', 'not-simple-mcp.command = "npx"', 'not-simple-mcp.tool_timeout_sec = 600'],
      'an address with headers': ['[mcp_servers.not-simple-mcp]', 'url = "http://127.0.0.1:18991/mcp"', '', '[mcp_servers.not-simple-mcp.http_headers]', 'A = "b"'],
    };
    // This stand-in reads only tables, so it says what codex says of all of these.
    const known = '[{"name":"not-simple-mcp","transport":{"command":"npx","args":["not-simple-mcp"],"env":null}}]';
    fs.writeFileSync(at('bin/agent.mjs'), AGENT.replace("if (action === 'list') {", `if (action === 'list') {\n  if (!claude && !text.includes('command = "node"')) process.exit(console.log(${JSON.stringify(known)}));`));
    for (const [what, lines] of Object.entries(forms)) {
      toml(...lines);
      const { ok, out } = await run(t);
      assert.equal(ok, false, what);
      const [, said, copy] = /✖ Codex: .*config\.toml is not changed: \[mcp_servers\.not-simple-mcp\] has settings of yours.* (Change it yourself: .*[^.])\. The file as it was: (.*\.bak)$/m.exec(out) ?? [];
      assert.ok(said?.startsWith(`Change it yourself: command = "node", args = ${JSON.stringify([ENTRY_IN_CONFIG])}, and in env NSM_PORT = "${port}"`), out);
      assert.deepEqual(tomlLines(), lines, what);
      assert.equal(fs.readFileSync(copy, 'utf8'), fs.readFileSync(at('.codex/config.toml'), 'utf8'));
      assert.match(out, /✔ Claude Code: /);
    }
  });

  test('an entry of Codex in one line that holds only the program is given to its command', async (t) => {
    toml('[mcp_servers]', 'not-simple-mcp = { command = "npx", args = ["not-simple-mcp"], env = { A = "b" } }');
    const known = '[{"name":"not-simple-mcp","transport":{"command":"npx","args":["not-simple-mcp"],"env":{"A":"b"}}}]';
    fs.writeFileSync(at('bin/agent.mjs'), AGENT.replace("if (action === 'list') {", `if (action === 'list') {\n  if (!claude && !text.includes('command = "node"')) process.exit(console.log(${JSON.stringify(known)}));`));
    assert.match((await run(t)).out, /✔ Codex: added/);
    assert.match(fs.readFileSync(at('commands.log'), 'utf8'), /^codex add not-simple-mcp --env A=b --env NSM_PORT=\d+ -- node /m);
  });

  test('an entry that is switched off stays so, and setup and doctor say it for the agents that go by it', async (t) => {
    const old = { command: 'npx', args: ['not-simple-mcp'] };
    toml('[mcp_servers.not-simple-mcp]', 'command = "npx"', 'args = ["not-simple-mcp"]', 'enabled = false');
    fs.mkdirSync(at('.gemini/config'), { recursive: true });
    fs.mkdirSync(at('.cursor'));
    // Claude Code and Cursor do not know this word and start the server.
    for (const file of ['.gemini/config/mcp_config.json', '.cursor/mcp.json', '.claude.json']) fs.writeFileSync(at(file), JSON.stringify({ mcpServers: { 'not-simple-mcp': { ...old, disabled: true } } }));
    const { out } = await run(t);
    for (const name of ['Codex', 'Gemini']) assert.match(out, new RegExp(`✔ ${name}: added to .*\\.bak\\. not-simple-mcp is switched off there, so ${name} does not start it until you switch it on$`, 'm'));
    for (const name of ['Claude Code', 'Cursor']) assert.match(out, new RegExp(`✔ ${name}: added to .*\\.bak$`, 'm'));
    assert.ok(tomlLines().includes('enabled = false'));
    assert.equal(read('.gemini/config/mcp_config.json').mcpServers['not-simple-mcp'].disabled, true);

    const again = await run(t);
    assert.match(again.out, /✔ Codex: unchanged, .*config\.toml\. not-simple-mcp is switched off there/);
    // setup ends with what doctor says.
    for (const name of ['Codex', 'Gemini']) assert.match(again.out, new RegExp(`^ +${name} +: SWITCHED OFF, ${name} does not start not-simple-mcp$`, 'm'));
    for (const name of ['Claude Code', 'Cursor']) assert.match(again.out, new RegExp(`^ +${name} +: OK$`, 'm'));
  });

  test('of two entries only the one that is switched off is called so, and the agent is not', async (t) => {
    const entry = (name: string, ...more: string[]) => [`[mcp_servers.${name}]`, 'command = "npx"', 'args = ["not-simple-mcp"]', ...more];
    toml(...entry('chrome', 'enabled = false'), ...entry('not-simple-mcp'));
    const { out } = await run(t);
    assert.match(out, /✔ Codex: added to .*\. chrome is switched off there/);
    assert.match(out, /^ +Codex +: OK, chrome is switched off$/m);
    toml(...entry('chrome', 'enabled = false'), ...entry('not-simple-mcp', 'enabled = false'));
    assert.match((await run(t)).out, /^ +Codex +: SWITCHED OFF, Codex does not start chrome, not-simple-mcp$/m);
  });

  test('the reason why the command of an agent failed comes before its warnings', async (t) => {
    fs.writeFileSync(at('bin/agent.mjs'), 'console.error("WARNING: a long one.\\nError: the table has no end\\n"); process.exit(1);');
    assert.match((await run(t)).out, /✖ Codex: .* is not changed: ".* mcp list --json" failed: Error: the table has no end\nWARNING: a long one\.$/m);
    fs.writeFileSync(at('bin/agent.mjs'), AGENT.replace('console.error(why)', "console.error('WARNING: a long one.\\nError: ' + why)"));
    fs.writeFileSync(at('add-fails'), '');
    toml('model = "x"');
    assert.match((await run(t)).out, /✖ Codex: .* failed: Error: EBUSY: the file is held\nWARNING: a long one\. The file as it was: /);
  });

  test('when an agent takes the old entry out and then fails, or only the second of two entries fails, all are there as before', async (t) => {
    const old = { type: 'stdio', command: 'npx', args: ['-y', 'not-simple-mcp@2.4.0'], env: { A: 'b' } };
    const cases: [string, string, Record<string, Json>][] = [
      ['remove-fails-late', '', { 'not-simple-mcp': old }],
      ['add-fails', 'two', { one: old, two: old }],
      ['add-fails-late', 'two', { one: old, two: old }],
    ];
    for (const [when, server, servers] of cases) {
      const text = JSON.stringify({ mcpServers: servers });
      fs.writeFileSync(at('.claude.json'), text);
      toml(...Object.keys(servers).flatMap((name) => [`[mcp_servers.${name}]`, 'command = "npx"', `args = ${JSON.stringify(old.args)}`]));
      const before = tomlLines();
      fs.writeFileSync(at(when), server);
      const { out } = await run(t);
      fs.rmSync(at(when));
      assert.match(out, /✖ Claude Code: .*\.claude\.json is not changed: .*EBUSY: the file is held. The file as it was/, when);
      assert.deepEqual(read('.claude.json').mcpServers, servers, when);
      // Codex needs its command only for a new entry.
      assert.match(out, /✔ Codex: added/);
      assert.notDeepEqual(tomlLines(), before);
    }
    fs.rmSync(at('.codex/config.toml'));
    fs.writeFileSync(at('add-fails-late'), '');
    assert.match((await run(t)).out, /✖ Codex: .*config\.toml is not changed: .*EBUSY/);
    assert.deepEqual(read('.codex/config.toml').mcpServers, {});
  });

  test('a config that starts with a BOM is written once without it', async (t) => {
    assert.ok((await run(t)).ok);
    fs.writeFileSync(at('.claude.json'), `\uFEFF${fs.readFileSync(at('.claude.json'), 'utf8')}`);
    assert.match((await run(t)).out, /✔ Claude Code: added/);
    assert.equal(read('.claude.json').mcpServers['not-simple-mcp'].command, 'node');
    assert.match((await run(t)).out, /✔ Claude Code: unchanged/);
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

    if (windows) {
      // Without an answer from the registry it is neither removed nor said to be.
      const { SystemRoot } = process.env;
      process.env.SystemRoot = at('nowhere');
      try {
        const now = snapshot();
        assert.throws(() => removeNativeHost(HOSTS_KEY), /did not run reg\.exe \(ENOENT\)/);
        assert.deepEqual(snapshot(), now);
        const lines: string[] = [];
        const log = t.mock.method(console, 'log', (line: string) => lines.push(line));
        await doctor(ENTRY);
        log.mock.restore();
        assert.match(lines.join('\n'), /Native host +: UNKNOWN, Windows did not run reg\.exe/);
      } finally {
        process.env.SystemRoot = SystemRoot;
      }
    }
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
