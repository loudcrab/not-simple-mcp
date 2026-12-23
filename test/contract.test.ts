import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ToolDef } from '../protocol/define.ts';
import { MCP_TOOLS } from '../protocol/json-schema.ts';
import { TOOLS } from '../protocol/tools/index.ts';

const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

test('tools/list is byte for byte what 2.4.0 published', () => {
  const golden: unknown = JSON.parse(read('./tools-list.golden.json'));
  assert.equal(JSON.stringify(MCP_TOOLS), JSON.stringify(golden));
});

test('every tool is handled by the extension or lives in the hub', () => {
  const dispatcher = read('../extension-src/background/tools.js');
  const handled = new Set([...dispatcher.matchAll(/(?:case|toolName ===) '([a-z0-9_]+)'/g)].map((m) => m[1]));
  for (const def of Object.values(TOOLS) as ToolDef[]) {
    assert.equal(handled.has(def.name), def.scope !== 'hub', def.name);
  }
});

test('the built server lists the same tools over stdio', async () => {
  const entry = fileURLToPath(new URL('../mcp-server/dist/index.js', import.meta.url));
  const server = spawn(process.execPath, [entry], { env: { ...process.env, NSM_PORT: '18996' } });
  try {
    const lines = createInterface({ input: server.stdout });
    server.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
    const [line] = (await once(lines, 'line', { signal: AbortSignal.timeout(15000) })) as [string];
    assert.deepEqual(JSON.parse(line).result.tools, JSON.parse(read('./tools-list.golden.json')));
  } finally {
    server.kill();
  }
});
