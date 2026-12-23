// The storage does not answer once when the service worker starts, as LevelDB does when its files are locked. Nothing of the person may be lost or opened by that.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TabGroupManager } from '../extension-src/background/tab-group-manager.ts';
import { settle, startWorker } from './worker.ts';


const registered: { excludeMatches?: string[] }[] = [];
const { fake, ask, restart } = await startWorker(({ fake }) => {
  Object.assign(fake, {
    userScripts: {
      getScripts: async () => registered.map((_, i) => ({ id: `us_${i}` })), configureWorld: async () => {}, unregister: async () => void registered.splice(0),
      register: async (list: object[]) => void registered.push(...list),
    },
  });
});

/** The first read of this key fails, everything else goes on. */
async function restartWithout(key: string) {
  const { get } = fake.storage.local;
  let failed = 0;
  fake.storage.local.get = async (keys) => {
    if (failed || ![keys].flat().includes(key)) return get(keys);
    failed++;
    throw new Error('IO error: could not read the database');
  };
  await restart();
  await settle();
  assert.equal(failed, 1, `${key} is read at the start`);
  fake.storage.local.get = get;
}
const names = (list: unknown) => (list as { name: string }[]).map((item) => item.name).sort();
const steps = [{ type: 'navigate', url: 'https://a.example/' }];

test('the rules hold, and a change of one switch keeps the others', async () => {
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'strict_ask', blockedDomains: ['payroll.example'] } });
  await restartWithout('nsmSecuritySettings');
  assert.match((await ask({ type: 'POPUP_EXECUTE_TOOL', sessionId: 's', tool: 'tabs_create_mcp', arguments: { url: 'https://payroll.example/' } })).error as string, /SecurityBlockedError/);
  await restartWithout('nsmSecuritySettings');
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { confirmAdoptTab: false } });
  await restart();
  const { securitySettings } = await ask({ type: 'UI_GET_STATE' });
  const { preset, blockedDomains, confirmAdoptTab } = securitySettings as Record<string, unknown>;
  assert.deepEqual([preset, blockedDomains, confirmAdoptTab], ['strict_ask', ['payroll.example'], false]);
});

test('the workflows and their schedules are still there after the next one is saved', async () => {
  await ask({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'save', name: 'Mine', steps } });
  await restartWithout('nsmWorkflows');
  await ask({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'save', name: 'New', steps } });
  await restart();
  assert.deepEqual(names((await ask({ type: 'UI_GET_STATE' })).workflows), ['Mine', 'New']);
});

test('the userscripts are still there, and stay off the blocked sites', async () => {
  const create = (name: string) => ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'create', name, js: 'void 0', matches: ['*://*/*'] } });
  await create('Mine');
  await restartWithout('nsmUserscripts');
  await create('New');
  await restart();
  assert.deepEqual(names((await ask({ type: 'UI_GET_STATE' })).userscripts), ['Mine', 'New']);

  await restartWithout('nsmSecuritySettings');
  assert.equal(registered.length, 2);
  for (const { excludeMatches = [] } of registered) assert.ok(excludeMatches.some((p) => p.includes('payroll.example')), JSON.stringify(excludeMatches));
});

test('a save after a failed read of the comfort settings is refused, and the next one keeps what was chosen', async () => {
  await fake.storage.local.set({ nsmSoundSettings: { volume: 0.1 }, nsmLifecycleSettings: { autoIdleTimeoutMinutes: 77 } });
  const sound = (await import(`../extension-src/background/sound.ts?start=${Math.random()}`)) as typeof import('../extension-src/background/sound.ts');
  const groups = new TabGroupManager();
  for (const save of [() => sound.saveSoundSettings({ onError: false }), () => groups.saveLifecycleSettings({ defaultIsolatedWindow: true })]) {
    const { get } = fake.storage.local;
    fake.storage.local.get = async () => { throw new Error('IO error: could not read the database'); };
    await assert.rejects(save(), /IO error/);
    fake.storage.local.get = get;
    await save();
  }
  const { nsmSoundSettings, nsmLifecycleSettings } = (await fake.storage.local.get(null)) as Record<string, Record<string, unknown>>;
  assert.deepEqual([nsmSoundSettings.volume, nsmSoundSettings.onError], [0.1, false]);
  assert.deepEqual([nsmLifecycleSettings.autoIdleTimeoutMinutes, nsmLifecycleSettings.defaultIsolatedWindow], [77, true]);
});
