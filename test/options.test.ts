// The settings page over the real service worker: while something else changes the settings, or a person has not saved yet.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openExtensionPage } from './extension-page.ts';
import { startWorker } from './worker.ts';

const excluded: string[][] = [];
const { ask, call, answer } = await startWorker(({ fake }) => {
  Object.assign(fake, {
    userScripts: {
      getScripts: async () => [], configureWorld: async () => {}, unregister: async () => {},
      register: async (list: { excludeMatches?: string[] }[]) => void excluded.push(...list.map((s) => s.excludeMatches ?? [])),
    },
  });
});
type State = { securitySettings: { preset: string; allowedDomains: string[]; blockedDomains: string[] }; soundSettings: { volume: number } };
const state = async () => (await ask({ type: 'UI_GET_STATE' })) as unknown as State;

async function openSettings() {
  const page = await openExtensionPage('options', { reply: (message) => ask(message) });
  const field = (id: string) => page.document.getElementById(id) as HTMLInputElement;
  return {
    ...page,
    field,
    toast: () => field('saved-toast').textContent,
    save: async () => {
      field('btn-save-all').click();
      await page.settle();
    },
  };
}

test('saving the volume does not take back what was changed elsewhere meanwhile', async () => {
  const { field, save, document } = await openSettings();
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'strict_ask' });
  const opening = call('buyer', 'tabs_create_mcp', { url: 'https://shop.example/' });
  await answer('allow_domain');
  await opening;
  field('snd-volume').value = '20';
  await save();
  const { securitySettings, soundSettings } = await state();
  assert.equal(soundSettings.volume, 0.2);
  assert.equal(securitySettings.preset, 'strict_ask');
  assert.ok(securitySettings.allowedDomains.includes('shop.example'));
  // After saving the page shows what is in force.
  assert.ok(document.querySelector('[data-preset=strict_ask]')!.classList.contains('active'));
  assert.match(field('sec-allowlist').value, /shop\.example/);
});

test('switching a userscript or clearing the history keeps what a person has typed and not saved yet', async () => {
  await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'create', name: 'Hide banners', js: 'void 0', matches: ['*://*/*'] } });
  const { field, save, settle, document } = await openSettings();
  field('sec-blocklist').value = 'bank.example';
  document.querySelector<HTMLElement>('[data-preset=autopilot]')!.click();
  document.querySelector<HTMLInputElement>('#us-list input[type=checkbox]')!.click();
  await settle();
  field('opt-clear-audit').click();
  await settle();
  assert.equal(field('sec-blocklist').value, 'bank.example');
  assert.ok(document.querySelector('[data-preset=autopilot]')!.classList.contains('active'));
  await save();
  const { securitySettings } = await state();
  assert.deepEqual([securitySettings.preset, securitySettings.blockedDomains], ['autopilot', ['bank.example']]);
});

test('a blocked path keeps its case, and userscripts stay off that page', async () => {
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'smart_guard' });
  await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'create', name: 'Everywhere', js: 'void 0', matches: ['*://*/*'] } });
  const { field, save } = await openSettings();
  field('sec-blocklist').value = 'Example.com/Admin';
  excluded.length = 0;
  await save();
  assert.deepEqual((await state()).securitySettings.blockedDomains, ['example.com/Admin']);
  assert.ok(excluded.at(-1)?.some((pattern) => pattern.includes('example.com/Admin')), JSON.stringify(excluded.at(-1)));
});
