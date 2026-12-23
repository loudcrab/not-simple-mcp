import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { startWorker } from './worker.ts';

const { commands } = JSON.parse(readFileSync('extension-src/manifest.json', 'utf8')) as { commands: Record<string, { suggested_key: { default: string; mac: string } }> };
const opened: object[] = [];
const { ask, call, fire } = await startWorker(({ fake }) => void Object.assign(fake, { sidePanel: { open: async (where: object) => void opened.push(where) } }));

test('the key opens the side panel of its window while the key press still counts', async () => {
  assert.ok(commands['open-side-panel']);
  const fired = fire('commands.onCommand', 'open-side-panel', { id: 5, windowId: 7 });
  assert.deepEqual(opened, [{ windowId: 7 }], 'Chrome refuses the call once anything was awaited');
  await fired;
  await fire('commands.onCommand', 'open-side-panel', undefined);
  assert.equal(opened.length, 1, 'a window without tabs has no side panel');
});

test('each key does its own job and no two share one', async () => {
  const status = async () => ((await ask({ type: 'UI_GET_STATE' })).sessions as { status: string }[])[0].status;
  await call('me', 'tabs_create_mcp');
  await fire('commands.onCommand', 'open-side-panel', { id: 5, windowId: 7 });
  assert.equal(await status(), 'idle');
  await fire('commands.onCommand', 'emergency-stop-all', { id: 5, windowId: 7 });
  assert.equal(opened.length, 2);
  assert.equal(await status(), 'completed');
  const keys = Object.values(commands).flatMap((c) => [c.suggested_key.default, c.suggested_key.mac]);
  assert.equal(new Set(keys).size, 4);
});
