import assert from 'node:assert/strict';
import { test } from 'node:test';

const registered = new Set<string>();
const never = new Promise(() => {});

/** Any chrome API: calls never answer, so only what runs before the first await is seen. */
function fakeApi(path: string): unknown {
  return new Proxy(() => {}, {
    get: (_target, key) => {
      if (key === 'addListener') return () => registered.add(path);
      return fakeApi(path ? `${path}.${String(key)}` : String(key));
    },
    apply: () => never,
  });
}

test('every event that can wake the service worker has its listener before the first await', async () => {
  Object.assign(globalThis, { chrome: fakeApi('') });
  await import('../extension-src/background/service-worker.ts');
  for (const event of [
    'runtime.onMessage',
    'runtime.onUserScriptMessage',
    'runtime.onInstalled',
    'runtime.onStartup',
    'runtime.onUpdateAvailable',
    'permissions.onAdded',
    'permissions.onRemoved',
    'alarms.onAlarm',
    'tabs.onCreated',
    'tabs.onUpdated',
    'tabs.onRemoved',
    'tabs.onActivated',
    'tabGroups.onRemoved',
    'webNavigation.onCreatedNavigationTarget',
    'webNavigation.onCommitted',
    'windows.onRemoved',
    'downloads.onCreated',
    'downloads.onChanged',
    'storage.onChanged',
    'commands.onCommand',
    'contextMenus.onClicked',
    'notifications.onButtonClicked',
    'notifications.onClicked',
    'debugger.onEvent',
    'debugger.onDetach',
  ]) {
    assert.ok(registered.has(event), `${event} is registered too late`);
  }
});
