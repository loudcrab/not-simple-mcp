import assert from 'node:assert/strict';
import test from 'node:test';
import { HeldState } from '../extension-src/background/cdp/held-state.ts';
import { ToolDispatcher, type DispatcherDeps, type ToolHandlers } from '../extension-src/background/dispatch.ts';
import { BatchTools } from '../extension-src/background/tools/batch.ts';
import type { ToolContext } from '../extension-src/background/tools/context.ts';
import { installFakeChrome } from './fake-chrome.ts';

function setup() {
  const { addTab } = installFakeChrome();
  for (const id of [1, 2, 3, 9]) addTab({ id });
  const log: string[] = [];
  const own = new Set([1, 2, 3]);
  const running = new Set<number>();
  const tabGroupManager = {
    assertTabConfinement: async (_s: string, tabId: number) => {
      if (!own.has(tabId)) throw new Error(`TabConfinementError: ${tabId}`);
      return { tab: { id: tabId, url: 'https://a.example/' }, session: { sessionId: 's' } };
    },
    markRunning: async () => {},
    scheduleIdle: () => {},
  };
  const ctx = {
    cdp: { captureScreenshot: async () => null },
    permissions: { isUrlBlocked: () => false },
    tabGroups: tabGroupManager,
    execute: (session: string, tool: string, args: Record<string, unknown>, options?: object) =>
      dispatcher.execute(session, tool, args, options),
  } as unknown as ToolContext;
  const batch = new BatchTools(ctx);
  const dispatcher: ToolDispatcher = new ToolDispatcher({
    tabGroupManager,
    permissions: {
      loadSettings: async () => {},
      checkToolPermission: async () => ({ allowed: true }),
      checkUnexpectedDomainTransition: async () => ({ ok: true }),
      extractDomain: () => 'a.example',
      recordAudit: () => {},
    },
    traceManager: { recordSpan: () => {} },
    downloadTracker: { noteTabAction: () => {}, getRecentForTab: () => [] },
    aim: async (_name: string, _tabId: number, args: object) => ({ args }),
    openDialog: () => null,
    attachDebugger: async () => {},
    guardForms: async () => {},
    held: () => new HeldState(),
    handlers: {
      session: {},
      tab: {
        read_page: async (_args: object, { tabId }: { tabId: number }) => {
          assert.ok(!running.has(tabId), `two calls at once on tab ${tabId}`);
          running.add(tabId);
          log.push(`read ${tabId}`);
          await new Promise((r) => setTimeout(r, 5));
          running.delete(tabId);
          return { tabId };
        },
        browser_batch: (args: never, { tabId }: { tabId: number }) => batch.handleBrowserBatch('s', tabId, args),
      },
    } as unknown as ToolHandlers,
  } as unknown as DispatcherDeps);
  const run = (tabId: number, steps: object[]) =>
    dispatcher.execute('s', 'browser_batch', { tabId, steps }) as Promise<{ results: Record<string, unknown>[] }>;
  return { dispatcher, log, own, run };
}

const read = (tabId?: number) => ({ tool: 'read_page', ...(tabId ? { tabId } : {}) });

test('a step runs on its own tab, or on the tab of the batch', async () => {
  const { log, run } = setup();
  const { results } = await run(1, [read(), read(2), { tool: 'read_page', arguments: { tabId: 3 } }]);
  assert.deepEqual(log, ['read 1', 'read 2', 'read 3']);
  assert.deepEqual(results.map((r) => [r.status, r.tabId]), [['ok', undefined], ['ok', 2], ['ok', 3]]);
});

test('a step on a tab of someone else fails and stops the batch', async () => {
  const { log, run } = setup();
  const { results } = await run(1, [read(9), read()]);
  assert.equal(results.length, 1);
  assert.match(String(results[0].error), /TabConfinementError: 9/);
  assert.deepEqual(log, []);
});

test('confinement is checked again at each step', async () => {
  const { own, run } = setup();
  const pending = run(1, [read(2), read(), read(2)]);
  setTimeout(() => own.delete(2), 2);
  const { results } = await pending;
  assert.deepEqual(results.map((r) => r.status), ['ok', 'ok', 'error']);
});

test('batches that cross each other finish and never share a tab', { timeout: 5000 }, async () => {
  const { dispatcher, run } = setup();
  const done = await Promise.all([
    run(1, [read(2), read()]),
    run(2, [read(), read(1)]),
    run(3, [{ tool: 'browser_batch', tabId: 1, arguments: { steps: [read(2)] } }]),
    dispatcher.execute('s', 'read_page', { tabId: 2 }),
  ]);
  assert.equal(done.length, 4);
  // Two calls at once on a tab fail inside a step, so the batch itself would not show it.
  assert.doesNotMatch(JSON.stringify(done), /"error"/);
});

test('a batch inside a batch keeps its tabs to itself too', async () => {
  const { dispatcher, run } = setup();
  const done = await Promise.all([
    run(3, [{ tool: 'browser_batch', tabId: 1, arguments: { steps: [read(2)] } }]),
    dispatcher.execute('s', 'read_page', { tabId: 2 }),
  ]);
  assert.doesNotMatch(JSON.stringify(done), /"error"/);
});
