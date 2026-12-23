import assert from 'node:assert/strict';
import test from 'node:test';
import manifest from '../extension-src/manifest.json' with { type: 'json' };
import { openExtensionPage } from './extension-page.ts';
import { settle, startWorker } from './worker.ts';

const hosts: string[] = [];
let granted = false;
let consents = true;
const asked: unknown[] = [];
/** Shared by the page and the worker, as in Chrome. */
const permissions = {
  contains: async ({ permissions: [name] }: { permissions: string[] }) => name === 'nativeMessaging' && granted,
  request: async (what: { permissions: string[] }) => {
    asked.push(structuredClone(what));
    if (consents) await change(true, what);
    return consents;
  },
  remove: async (what: { permissions: string[] }) => (await change(false, what), true),
};
async function change(to: boolean, what: object) {
  granted = to;
  await fire(to ? 'permissions.onAdded' : 'permissions.onRemoved', what);
}
const { ask, fire } = await startWorker(({ fake, areas }) => {
  Object.assign(fake.permissions, permissions);
  areas.local.nsmHubKey = 'a'.repeat(64);
  Object.assign(fake.runtime, {
    lastError: { message: 'Specified native messaging host not found.' },
    connectNative: (name: string) => {
      hosts.push(name);
      return { onMessage: { addListener() {} }, onDisconnect: { addListener: (gone: () => void) => setTimeout(gone, 0) }, disconnect() {} };
    },
  });
});
const open = async (lang?: string) => {
  const page = await openExtensionPage('options', { lang, permissions, reply: (message) => ask(message) });
  const box = page.document.querySelector('#opt-native-host') as HTMLInputElement;
  return { ...page, box, status: () => page.document.querySelector('#native-status')!.textContent };
};

test('the permission is optional, and nothing starts before the person turns the switch', async () => {
  assert.ok(manifest.optional_permissions.includes('nativeMessaging'));
  assert.ok(!manifest.permissions.includes('nativeMessaging'));
  const { box, status } = await open();
  assert.deepEqual([box.checked, status(), hosts], [false, '', []]);
});

test('no from Chrome leaves the switch off', async () => {
  consents = false;
  const { box, settle: shown } = await open();
  box.click();
  await shown();
  assert.deepEqual([box.checked, asked, hosts], [false, [{ permissions: ['nativeMessaging'] }], []]);
  consents = true;
});

test('on: the host is tried at once and the page says why it is not used; off: the permission is given back', async () => {
  const page = await open('ru');
  page.box.click();
  await page.settle();
  await settle();
  await page.tick();
  assert.deepEqual([page.box.checked, granted, hosts], [true, true, ['com.not_simple_mcp.hub']]);
  assert.equal(page.status(), 'Не используется, работает обычное соединение: Specified native messaging host not found.');
  assert.equal((await open()).box.checked, true);

  page.box.click();
  await page.settle();
  await page.tick();
  assert.deepEqual([page.box.checked, granted, page.status(), hosts.length], [false, false, '', 1]);
});

test('another permission does not disturb the connection', async () => {
  granted = true;
  await fire('permissions.onAdded', { permissions: ['management'] });
  await settle();
  assert.equal(hosts.length, 1);
  granted = false;
});
