import assert from 'node:assert/strict';
import test from 'node:test';
import { SecurityManager } from '../extension-src/background/security-manager.ts';
import { createUiApi, routeMessages } from '../extension-src/background/ui-api.ts';
import { installFakeChrome } from './fake-chrome.ts';

const { areas } = installFakeChrome();
const route = routeMessages(createUiApi({ securityManager: new SecurityManager() } as unknown as Parameters<typeof createUiApi>[0]));
const TAB = { id: 5, url: 'https://a.test/' };

const send = (type: string, sender: object, fields: object = {}) =>
  new Promise<{ ok?: boolean; error?: string }>((resolve) =>
    route({ type, ...fields }, sender as chrome.runtime.MessageSender, (reply) => resolve(reply as { ok?: boolean }))
  );
const setTone = async (tone: string, sender: object) => {
  const { ok } = await send('UI_UPDATE_SOUND', sender, { settings: { tone } });
  return { ok, saved: (areas.local.nsmSoundSettings as { tone: string }).tone };
};

test('the settings page saves, although it is open in a tab', async () => {
  const settings = { id: 'self', url: 'chrome-extension://self/options.html', tab: { id: 9 } };
  assert.deepEqual(await setTone('bell', settings), { ok: true, saved: 'bell' });
  assert.deepEqual(await setTone('ping', { id: 'self', url: 'chrome-extension://self/popup.html' }), { ok: true, saved: 'ping' });
});

test('content scripts, web pages and other extensions cannot act as the settings page', async () => {
  const senders = [
    { id: 'self', url: 'https://a.test/', tab: TAB },
    { id: 'self', url: 'https://a.test/#chrome-extension://self/options.html', tab: TAB },
    // A page inside the side panel or a popup of the browser has no tab.
    { id: 'self', url: 'https://a.test/' },
    { id: 'self', url: 'chrome-extension://self2/options.html', tab: TAB },
    { id: 'other', url: 'chrome-extension://self/options.html' },
    { id: 'self' },
  ];
  for (const sender of senders) assert.deepEqual(await setTone('bell', sender), { ok: false, saved: 'ping' }, JSON.stringify(sender));
});
