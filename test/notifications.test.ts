import assert from 'node:assert/strict';
import test from 'node:test';
import { notifyAgent, parseAgentNotification } from '../extension-src/background/notifications.ts';
import { saveSoundSettings } from '../extension-src/background/sound.ts';
import { TabGroupManager } from '../extension-src/background/tab-group-manager.ts';
import { installFakeChrome } from './fake-chrome.ts';

const agent = { sessionId: 'mcp:1:a', agentName: 'Claude' };

function withNotifications() {
  const chromeParts = installFakeChrome();
  const shown: string[] = [];
  Object.assign(chromeParts.fake, { notifications: { create: (id: string) => shown.push(id), clear() {} } });
  return { ...chromeParts, shown };
}

test('the id of a notification leads back to its tab and session', () => {
  assert.deepEqual(parseAgentNotification('nsm-agent:42:mcp:1:a'), { tabId: 42, sessionId: 'mcp:1:a' });
  assert.equal(parseAgentNotification('perm_1_x'), null);
});

test('no notification for the tab the person looks at, and none when turned off', async () => {
  const { shown, addTab } = withNotifications();
  await saveSoundSettings({ systemNotifications: true });
  await notifyAgent('waiting', agent, addTab({ active: true }).id as number);
  assert.deepEqual(shown, []);
  const hidden = addTab().id as number;
  await notifyAgent('waiting', agent, hidden);
  assert.deepEqual(shown, [`nsm-agent:${hidden}:mcp:1:a`]);
  await saveSoundSettings({ systemNotifications: false });
  await notifyAgent('finished', agent, hidden);
  assert.equal(shown.length, 1);
});

test('the end is reported once, with the last tab, and not when the person closed the group', async () => {
  installFakeChrome();
  const states: [string, number | undefined][] = [];
  const manager = new TabGroupManager({
    onAgentState: (state, _session, tabId) => {
      if (state !== 'running') states.push([state, tabId]);
    },
  });
  const tabId = await manager.ownTabId('s');
  await manager.assertTabConfinement('s', tabId);
  await manager.markRunning('s');
  await manager.manageSessionGroup('s', { action: 'complete' });
  await manager.handleSessionDisconnected('s');
  assert.deepEqual(states, [['finished', tabId]]);

  await manager.ownTabId('other');
  await manager.markRunning('other');
  await manager.closeSessionGroup('other');
  assert.equal(states.length, 1);
});
