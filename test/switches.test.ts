// What the settings say against what a call is really asked. The real service worker, calls as from the hub.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { settle, startWorker } from './worker.ts';

const { ask, call, answer, questions } = await startWorker(({ fake }) => {
  Object.assign(fake, {
    bookmarks: { get: async () => [{ id: '7', title: 'Bank', url: 'https://bank.example/' }], remove: async () => {}, create: async () => ({ id: '8' }), search: async () => [] },
    management: { get: async (id: string) => ({ id, name: 'My tool' }), getAll: async () => [] },
    history: { search: async () => [] },
  });
});
const set = (settings: object) => ask({ type: 'UI_UPDATE_SECURITY', settings });
beforeEach(() => set({ preset: 'smart_guard', allowedDomains: ['a.example'], confirmWorkspaceRead: true }));

/** 'asked', or how the call ended without a question. */
async function outcome(tool: string, args: object) {
  const done = call('me', tool, args).then(() => 'done', (err: Error) => err.message);
  for (let i = 0; i < 20 && questions().length === 0; i++) await settle(5);
  if (questions().length === 0) return done;
  await answer('deny');
  await done;
  return 'asked';
}

test('the switch for reading the browser turns off the question about reading, and none about a change', async () => {
  await set({ confirmWorkspaceRead: false });
  const outcomes: Record<string, string> = {};
  for (const args of [{ action: 'list_all_tabs' }, { action: 'search_history', query: 'x' }, { action: 'search_bookmarks', query: 'x' }, {}]) outcomes[args.action ?? 'no action'] = await outcome('chrome_context', args);
  assert.deepEqual(outcomes, { list_all_tabs: 'done', search_history: 'done', search_bookmarks: 'done', 'no action': 'done' });
  for (const args of [{ action: 'delete_bookmark', bookmarkId: '7' }, { action: 'add_bookmark', url: 'https://a.example/' }, { action: 'reload_extension', extensionId: 'abc' }]) assert.equal(await outcome('chrome_context', args), 'asked', args.action);
});
