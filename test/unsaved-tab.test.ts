import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { startWorker } from './worker.ts';

/** Tabs whose page asks before it goes away. */
const unsaved = new Set<number>();
const answers: { tabId: number; accept: boolean }[] = [];
const { ask, call, tabs, fire } = await startWorker((browser) => {
  const { fake, tabs } = browser;
  fake.tabs.remove = async (ids) => {
    for (const id of [ids].flat()) {
      if (!unsaved.has(id)) {
        tabs.delete(id);
        continue;
      }
      // Chrome tells the debugger about the dialog, and `remove` waits for as long as the tab is there.
      await browser.fire('debugger.onEvent', { tabId: id }, 'Page.javascriptDialogOpening', { type: 'beforeunload', message: '' });
      if (tabs.has(id)) await new Promise(() => {});
    }
  };
  fake.debugger.sendCommand = (async ({ tabId }: { tabId: number }, method: string, params: { accept: boolean }) => {
    if (method !== 'Page.handleJavaScriptDialog') return {};
    answers.push({ tabId, accept: params.accept });
    if (params.accept) tabs.delete(tabId);
    await fire('debugger.onEvent', { tabId }, 'Page.javascriptDialogClosed', {});
  }) as never;
});
const open = async (session: string) => (await call(session, 'tabs_create_mcp')).createdTabId as number;

beforeEach(() => {
  unsaved.clear();
  answers.length = 0;
});

test('close_tabs keeps the tab with unsaved data, says so, and the agent can go on with it', async () => {
  const [first, second] = [await open('s'), await open('s')];
  unsaved.add(first);
  const out = await call('s', 'tabs_manage_mcp', { action: 'close_tabs', tabIds: [first, second] });
  assert.deepEqual(out.stayedOpen, [first]);
  assert.match(String(out.message), new RegExp(`unsaved changes: ${first}\\b`));
  assert.deepEqual(answers, [{ tabId: first, accept: false }]);
  assert.deepEqual([tabs.has(first), tabs.has(second)], [true, false]);
  await call('s', 'read_console_messages', { tabId: first });
});

test('a group that is closed leaves that tab to the person, whoever closes it', async () => {
  const closing: [string, () => Promise<Record<string, unknown>>][] = [
    ['by agent', () => call('by agent', 'tabs_manage_mcp', { action: 'close_group' })],
    ['by person', async () => (await ask({ type: 'UI_CLOSE_SESSION_GROUP', sessionId: 'by person' })).res as Record<string, unknown>],
    ['cleanup', () => ask({ type: 'UI_CLEANUP_COMPLETED' })],
  ];
  for (const [session, close] of closing) {
    const tabId = await open(session);
    if (session === 'cleanup') await call(session, 'tabs_manage_mcp', { action: 'complete' });
    unsaved.add(tabId);
    const out = await close();
    assert.deepEqual(out.stayedOpen, [tabId], session);
    assert.equal(tabs.get(tabId)?.groupId, -1, session);
    await assert.rejects(call(session, 'read_console_messages', { tabId }), /TabConfinementError/, session);
  }
});
