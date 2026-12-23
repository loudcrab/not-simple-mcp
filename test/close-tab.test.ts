import assert from 'node:assert/strict';
import test from 'node:test';
import { closeTab } from '../extension-src/background/close-tab.ts';
import { TabGroupManager } from '../extension-src/background/tab-group-manager.ts';
import { installFakeChrome } from './fake-chrome.ts';

function fakeCdp() {
  const beforeUnloadState = new Map<number, { force: boolean; triggered: boolean; message: string }>();
  const detached: number[] = [];
  const cdp = {
    attachedTabs: new Set<number>(),
    beforeUnloadState,
    ensureAttached: async () => {},
    detach: async (id: number) => void detached.push(id),
  };
  return { cdp, detached };
}

test('a tab without unsaved data is closed', async () => {
  const { addTab, tabs } = installFakeChrome();
  const { cdp } = fakeCdp();
  assert.equal(await closeTab(cdp, addTab().id as number), true);
  assert.equal(tabs.size, 0);
});

test('an unsaved-changes dialog keeps the tab, and the call still returns', { timeout: 2000 }, async () => {
  const { addTab, fake } = installFakeChrome();
  const { cdp, detached } = fakeCdp();
  const id = addTab().id as number;
  fake.tabs.remove = () => {
    const state = cdp.beforeUnloadState.get(id);
    if (state) state.triggered = true;
    return new Promise(() => {});
  };
  assert.equal(await closeTab(cdp, id), false);
  assert.deepEqual(detached, [id]);
  assert.equal(cdp.beforeUnloadState.size, 0);
});

test('without the debugger a tab that does not go away is reported after the timeout', async () => {
  const { addTab, fake } = installFakeChrome();
  const { cdp } = fakeCdp();
  cdp.ensureAttached = async () => Promise.reject(new Error('another debugger'));
  fake.tabs.remove = () => new Promise(() => {});
  assert.equal(await closeTab(cdp, addTab().id as number, 50), false);
});

test('close_tabs and close_group name the tabs that stayed open', async () => {
  const { tabs } = installFakeChrome();
  const unsaved = new Set<number>();
  const manager = new TabGroupManager({
    closeTab: async (id) => !unsaved.has(id) && tabs.delete(id),
  });
  const first = await manager.ownTabId('s');
  const { createdTabId: second } = await manager.createTabInSession('s');
  const { createdTabId: third } = await manager.createTabInSession('s');
  unsaved.add(second);

  const afterTabs = (await manager.manageSessionGroup('s', { action: 'close_tabs', tabIds: [first, second] })) as {
    stayedOpen?: number[];
    tabCount: number;
  };
  assert.deepEqual([afterTabs.stayedOpen, afterTabs.tabCount], [[second], 2]);

  const closed = await manager.closeSessionGroup('s');
  assert.deepEqual([closed.closedTabs, closed.stayedOpen], [1, [second]]);
  assert.equal(tabs.has(third), false);
  assert.equal(tabs.get(second)?.groupId, -1, 'the tab leaves the group and stays with the person');
});
