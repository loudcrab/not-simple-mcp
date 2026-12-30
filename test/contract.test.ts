import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BrowserToolExecutor } from '../extension-src/background/tools.ts';
import type { ToolDef } from '../protocol/define.ts';
import { MCP_TOOLS } from '../protocol/json-schema.ts';
import { TOOLS } from '../protocol/tools/index.ts';
import { VERSION } from '../protocol/version.ts';

const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

test('tools/list changes only together with its golden file', () => {
  const golden: unknown = JSON.parse(read('./tools-list.golden.json'));
  assert.equal(JSON.stringify(MCP_TOOLS), JSON.stringify(golden));
});

test('every array schema in tools/list defines a non-empty items schema', () => {
  const missing: string[] = [];
  const visit = (node: unknown, at: string) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    const obj = node as Record<string, unknown>;
    if (obj.type === 'array') {
      const items = obj.items;
      if (!items || typeof items !== 'object' || Array.isArray(items) || Object.keys(items).length === 0) {
        missing.push(at);
      }
    }
    if (obj.properties && typeof obj.properties === 'object') {
      for (const [key, val] of Object.entries(obj.properties as Record<string, unknown>)) visit(val, `${at}.${key}`);
    }
    if (obj.items) visit(obj.items, `${at}[]`);
  };
  for (const tool of MCP_TOOLS) visit(tool.inputSchema, tool.name);
  assert.deepEqual(missing, []);
});

test('every tool is handled by the extension or lives in the hub', () => {
  const { session, tab } = new BrowserToolExecutor({ cdpManager: {} } as never).buildHandlers();
  // Two tab tools have a part without a tab, and a userscript that is run by hand runs in one.
  const { wipe_logs: _logs, pick_from_page: _pick, ...sessionOnly } = session;
  const { userscript_manager: _run, ...tabOnly } = tab;
  const named = (scope: string) => (Object.values(TOOLS) as ToolDef[]).filter((d) => d.scope === scope).map((d) => d.name);
  assert.deepEqual(Object.keys(sessionOnly).sort(), named('session').sort());
  assert.deepEqual(Object.keys(tabOnly).sort(), named('tab').sort());
  assert.deepEqual(named('hub'), ['browser_targets']);
});

test('the documents say what the code has: tools and their fields, permissions, version', () => {
  const texts = Object.fromEntries(
    ['README.md', 'INSTALL.md', 'AGENT_PROMPT.md', 'CHROME_WEB_STORE.md', 'skill/not-simple-mcp/SKILL.md', 'package.json', 'install.ps1'].map((name) => [name, read(`../${name}`)])
  );
  for (const [name, text] of Object.entries(texts)) {
    for (const [said, count] of text.matchAll(/(\d+)[- ]tools?\b/gi)) assert.equal(Number(count), MCP_TOOLS.length, `${name}: ${said}`);
    for (const [said, version] of text.matchAll(/\bv(\d+\.\d+(?:\.\d+)?)\b/g)) assert.ok(VERSION === version || VERSION.startsWith(`${version}.`), `${name}: ${said}`);
  }

  const described = [...texts['AGENT_PROMPT.md'].matchAll(/^\d+\. `(\w+)`: `(.*?)`/gm)];
  assert.deepEqual(described.map(([, name]) => name).sort(), MCP_TOOLS.map((tool) => tool.name).sort());
  for (const [, name, fields] of described) {
    const { properties } = MCP_TOOLS.find((tool) => tool.name === name)!.inputSchema as { properties: object };
    for (const [, field] of fields.replace(/"[^"]*"|\[.*?\]/g, '').matchAll(/[{,]\s*(\w+)/g)) assert.ok(field in properties, `AGENT_PROMPT.md: ${name} has no ${field}`);
  }

  const manifest = JSON.parse(read('../extension-src/manifest.json')) as Record<'permissions' | 'optional_permissions', string[]>;
  const explained = [...texts['CHROME_WEB_STORE.md'].matchAll(/^\| \*\*(.*?)\*\* \|/gm)].map(([, what]) => what).join();
  for (const permission of [...manifest.permissions, ...manifest.optional_permissions]) assert.match(explained, new RegExp(`\\b${permission}\\b`));
});

test('the built server lists the same tools over stdio', async () => {
  const entry = fileURLToPath(new URL('../mcp-server/dist/index.js', import.meta.url));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nsm-contract-'));
  const server = spawn(process.execPath, [entry], { env: { ...process.env, NSM_PORT: '0', HOME: home, USERPROFILE: home } });
  try {
    const lines = createInterface({ input: server.stdout });
    server.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
    const [line] = (await once(lines, 'line', { signal: AbortSignal.timeout(60_000) })) as [string];
    assert.deepEqual(JSON.parse(line).result.tools, JSON.parse(read('./tools-list.golden.json')));
  } finally {
    const closed = once(server, 'close');
    server.kill();
    await closed;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
