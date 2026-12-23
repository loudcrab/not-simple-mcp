import assert from 'node:assert/strict';
import test from 'node:test';
import { TabGroupManager } from '../extension-src/background/tab-group-manager.ts';
import { installFakeChrome } from './fake-chrome.ts';

test('a session without tabs gets one new tab, also when two calls come at once', async () => {
  const { tabs } = installFakeChrome();
  const manager = new TabGroupManager();
  const [first, second] = await Promise.all([manager.ownTabId('s'), manager.ownTabId('s')]);
  assert.equal(first, second);
  assert.equal(tabs.size, 1);
});

test('a new session has one tab, whichever call opened it, so navigate finds it', async () => {
  const { tabs } = installFakeChrome();
  const manager = new TabGroupManager();
  const { createdTabId } = await manager.createTabInSession('s', { displayName: 'Agent' });
  assert.equal(tabs.size, 1);
  assert.equal(await manager.ownTabId('s'), createdTabId);
  const { createdTabId: second } = await manager.createTabInSession('s');
  assert.notEqual(second, createdTabId, 'asked for again, it is another tab');
  assert.equal(tabs.size, 2);
});

test('several own tabs are an error that names them', async () => {
  installFakeChrome();
  const manager = new TabGroupManager();
  const first = await manager.ownTabId('s');
  const { createdTabId } = await manager.createTabInSession('s');
  await assert.rejects(manager.ownTabId('s'), new RegExp(`tabId is required.*${first}, ${createdTabId}`));
});

test('a tab of the user is never chosen, shared or adopted', async () => {
  const { addTab, fake } = installFakeChrome();
  const manager = new TabGroupManager();
  const users = [addTab({ url: 'https://mail.example/' }).id as number, addTab().id as number];
  await manager.grantSharedTab('s', users[0]);
  await manager.manageSessionGroup('s', { action: 'adopt_tab', tabId: users[1] });
  const own = await manager.ownTabId('s');
  assert.ok(!users.includes(own));
  await fake.tabs.remove(own);
  assert.ok(!users.includes(await manager.ownTabId('s')), 'a new tab opens when only user tabs are left');
});
