import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startWorker } from './worker.ts';

const { fake, areas, ask, answer, call, fire } = await startWorker(({ areas }) => {
  Object.assign(areas.local, { nsmGif_old: { base64: 'R0lG' }, nsmWorkflows: [] });
});
const { set } = fake.storage.local;
const full = (is: boolean) => {
  fake.storage.local.set = is ? () => Promise.reject(new Error('Resource::kQuotaBytes quota exceeded')) : set;
};
const settings = async () => {
  const { securitySettings, soundSettings, lifecycleSettings } = await ask({ type: 'UI_GET_STATE' });
  return structuredClone({ securitySettings, soundSettings, lifecycleSettings });
};

test('settings that Chrome did not save are an error, and the old ones stay in force', async (t) => {
  t.after(() => full(false));
  const before = await settings();
  const changes = [
    { type: 'UI_UPDATE_SECURITY', settings: { blockedDomains: ['a.test'] } },
    { type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' },
    { type: 'UI_UPDATE_SOUND', settings: { enabled: false } },
    { type: 'UI_UPDATE_LIFECYCLE', settings: { autoIdleTimeoutMinutes: 77 } },
  ];
  full(true);
  for (const change of changes) {
    const { ok, error } = await ask(change);
    assert.equal(ok, false, change.type);
    assert.match(String(error), /Chrome did not save this/);
  }
  assert.deepEqual(await settings(), before);
  full(false);
  for (const change of changes) assert.equal((await ask(change)).ok, true);
  assert.notDeepEqual(await settings(), before);
  for (const [type, old] of [['UI_UPDATE_SECURITY', before.securitySettings], ['UI_UPDATE_SOUND', before.soundSettings], ['UI_UPDATE_LIFECYCLE', before.lifecycleSettings]] as const)
    await ask({ type, settings: old });
});

test('"always allow" lets the action happen, also when it cannot be written down', async (t) => {
  t.after(() => full(false));
  t.mock.method(console, 'error', () => {});
  full(true);
  const opening = call('s1', 'tabs_create_mcp', { url: 'https://shop.example/' });
  await answer('allow_domain');
  assert.equal(typeof (await opening).createdTabId, 'number');
});

test('an update clears the GIFs that older versions left, and nothing else', async () => {
  const { nsmGif_old: old, ...rest } = areas.local;
  assert.ok(old);
  await fire('runtime.onInstalled', { reason: 'update' });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(areas.local, rest);
});

test('the history of actions keeps the last 500, and cleared it is gone from the disk too', async () => {
  const saved = () => (areas.local.nsmAuditLog ?? []) as unknown[];
  // It is written 0.6 s after the last action.
  const written = () => new Promise((r) => setTimeout(r, 700));
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot' } });
  const { createdTabId: tabId } = await call('busy', 'tabs_create_mcp');
  for (let i = 0; i < 510; i++) await call('busy', 'handle_dialog', { tabId, action: 'get_last' });
  await written();
  assert.equal(saved().length, 500);
  assert.equal((await ask({ type: 'UI_CLEAR_AUDIT_LOG' })).ok, true);
  await written();
  assert.deepEqual(saved(), []);
});
