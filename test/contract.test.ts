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

const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

test('tools/list changes only together with its golden file', () => {
  const golden: unknown = JSON.parse(read('./tools-list.golden.json'));
  assert.equal(JSON.stringify(MCP_TOOLS), JSON.stringify(golden));
});

test('every tool is handled by the extension or lives in the hub', () => {
  const { session, tab } = new BrowserToolExecutor({} as never).buildHandlers();
  // Two tab tools have a part without a tab.
  const { wipe_logs: _logs, pick_from_page: _pick, ...sessionOnly } = session;
  const named = (scope: string) => (Object.values(TOOLS) as ToolDef[]).filter((d) => d.scope === scope).map((d) => d.name);
  assert.deepEqual(Object.keys(sessionOnly).sort(), named('session').sort());
  assert.deepEqual(Object.keys(tab).sort(), named('tab').sort());
  assert.deepEqual(named('hub'), ['browser_targets']);
});

test('the built server lists the same tools over stdio', async () => {
  const entry = fileURLToPath(new URL('../mcp-server/dist/index.js', import.meta.url));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nsm-contract-'));
  const server = spawn(process.execPath, [entry], { env: { ...process.env, NSM_PORT: '18996', HOME: home, USERPROFILE: home } });
  try {
    const lines = createInterface({ input: server.stdout });
    server.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
    const [line] = (await once(lines, 'line', { signal: AbortSignal.timeout(15000) })) as [string];
    assert.deepEqual(JSON.parse(line).result.tools, JSON.parse(read('./tools-list.golden.json')));
  } finally {
    const closed = once(server, 'close');
    server.kill();
    await closed;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
