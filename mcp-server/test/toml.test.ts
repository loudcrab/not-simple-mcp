// What setup changes in Codex's config.toml: only the program of its entry, whatever valid TOML is around it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasOnlyProgram, withProgram } from '../src/setup/toml.ts';

const NAME = 'not-simple-mcp';
const entry = (command: string, arg: string, port: string) =>
  `[mcp_servers.not-simple-mcp]\ncommand = "${command}"\nargs = ["${arg}"]\nenv = { "NSM_PORT" = "${port}" }\ntool_timeout_sec = 300\n`;
const program = { command: 'node', args: ['C:/x/index.js'], env: { NSM_PORT: '18991' } };

for (const [what, before] of Object.entries({
  'usual text': '[projects."C:\\\\work"]\ntrust_level = "trusted"\n',
  'a key with an escape that only TOML has': '[projects."C:\\\\\\U0001F600"]\ntrust_level = "trusted"\n',
  'a key with a tab': '[projects."a\tb"]\ntrust_level = "trusted"\n',
  'a comment with a line separator of Unicode': '# one\u2028[mcp_servers.not-simple-mcp]\n',
  "a text in ''' that looks like the entry": "note = '''\n[mcp_servers.not-simple-mcp]\ncommand = \"mine\"\n'''\n",
  'a text in """ with an escaped quote': 'note = """a \\"""\n[mcp_servers.not-simple-mcp]\ncommand = "mine"\n"""\n',
})) {
  test(`only the program changes next to ${what}`, () => {
    assert.equal(withProgram(before + entry('npx', 'not-simple-mcp', '1'), NAME, program), before + entry('node', 'C:/x/index.js', '18991'));
  });
}

test('the port in a table of env is changed in its place', () => {
  const file = (command: string, arg: string, port: string) =>
    `[mcp_servers.not-simple-mcp]\ncommand = "${command}"\nargs = ["${arg}"]\n[mcp_servers.not-simple-mcp.env]\nA = "1"\nNSM_PORT = "${port}" # mine\n`;
  assert.equal(withProgram(file('npx', 'not-simple-mcp', '1'), NAME, program), file('node', 'C:/x/index.js', '18991'));
});

test('an entry in one line has nothing to lose when it holds only the program', () => {
  const has = (inside: string) => hasOnlyProgram(`[mcp_servers]\nnot-simple-mcp = {${inside}}\nother = { command = "o", cwd = "x" }\n`, NAME);
  for (const inside of [' command = "npx", args = ["-y", "not-simple-mcp"] ', 'command="npx"', ' "command" = "a, cwd = 1", env = { A = "b", C = "d" }, args = [] ', ' url = "http://127.0.0.1:18991/mcp" ', ' command = "npx", env.A = "b" ']) {
    assert.equal(has(inside), true, inside);
  }
  for (const inside of [' command = "npx", args = ["a"], tool_timeout_sec = 600 ', ' enabled = false, command = "npx" ', ' command = "npx", tools = { read_page = { approval_mode = "prompt" } } ', ' command = "npx", tools.read_page.approval_mode = "prompt" ', ' command = "npx", env_vars = ["TOKEN"] ']) {
    assert.equal(has(inside), false, inside);
  }
  assert.equal(hasOnlyProgram('[mcp_servers]\nnot-simple-mcp.command = "npx"\nnot-simple-mcp.env_vars = ["TOKEN"]\n', NAME), false);
});
