import assert from 'node:assert/strict';
import test from 'node:test';
import { HeldState } from '../extension-src/background/cdp/held-state.ts';
import { ToolDispatcher, type DispatcherDeps, type ToolHandlers } from '../extension-src/background/dispatch.ts';
import { inTab, type PageDialog, RunningCall, stopCalls, stoppedByUser } from '../extension-src/background/running-call.ts';
import { MCP_TOOLS } from '../protocol/json-schema.ts';
import { TOOLS, type ToolName } from '../protocol/tools/index.ts';
import { converted, findArgProblems } from '../protocol/validate.ts';

const problems = (name: ToolName, args: object) => findArgProblems(TOOLS[name], args);

test('validation lets through what the handlers accept', () => {
  const accepted: [ToolName, object][] = [
    ['read_page', { tabId: '12', filter: null, ref: undefined }],
    ['navigate', { tabId: 1, url: 'example.com', madeUpKey: { a: 1 } }],
    ['get_page_text', { tabId: 1, maxChars: '500' }],
    ['network_intercept', { tabId: 1, action: 'mock', urlPattern: '*', body: [{ id: 1 }] }],
    ['network_intercept', { tabId: 1, action: 'mock', urlPattern: '*' }],
    ['storage_manager', { tabId: 1, action: 'set_storage', key: 'k', value: 5 }],
    ['storage_manager', { tabId: 1, action: 'import_state', localStorage: [['theme', 'dark'], ['count', 42], ['empty', null], ['flag', true]] }],
    ['tab_ui_overlay', { tabId: 1, action: 'ask', fields: [{ id: 'pick', type: 'select', options: ['a', 2, { value: 'c', label: 'C' }, true, null] }] }],
    ['form_input', { tabId: 1, fields: [{ label: 'Name', value: 'x' }, { ref: 'ref_1', value: true }] }],
    ['browser_batch', { tabId: 1, steps: [{ name: 'navigate', args: { url: 'a.com' } }] }],
    ['userscript_manager', {}],
    ['wipe_logs', {}],
  ];
  for (const [name, args] of accepted) assert.deepEqual(problems(name, args), [], `${name} ${JSON.stringify(args)}`);
});

test('a value gets the type the contract names, also inside a list, and everything else stays', () => {
  const args = { tabId: '12', action: 'close_tabs', tabIds: ['3', 4], maxChars: '', madeUpKey: '5' };
  assert.deepEqual(converted(TOOLS.tabs_manage_mcp, args), { ...args, tabId: 12, tabIds: [3, 4] });
  assert.equal(args.tabIds[0], '3', 'the arguments that were given stay as they are');
  assert.deepEqual(converted(TOOLS.find, { tabId: 1, query: 900 }), { tabId: 1, query: '900' });
  const wrong = { tabId: 'first', query: { a: 1 } };
  assert.equal(converted(TOOLS.find, wrong), wrong);
  const imported = { tabId: 1, action: 'import_state', localStorage: [['k', 42], ['n', null]] };
  assert.deepEqual(converted(TOOLS.storage_manager, imported), imported);
  const overlay = { tabId: 1, action: 'ask', fields: [{ id: 'pick', type: 'select', options: [1, null, true, { value: 'x' }] }] };
  assert.deepEqual(converted(TOOLS.tab_ui_overlay, overlay), overlay);
});

test('validation names what is missing or of the wrong type', () => {

  assert.deepEqual(problems('read_page', {}), ['tabId is required']);
  assert.deepEqual(problems('read_page', { tabId: null }), ['tabId is required']);
  assert.match(problems('read_page', { tabId: 'abc' })[0] ?? '', /^tabId: /);
  assert.match(problems('computer', { tabId: 1, action: 'teleport' })[0] ?? '', /^action: /);
  assert.match(problems('file_upload', { tabId: 1, paths: 'a.txt' })[0] ?? '', /^paths: /);
});

test('a value that is not on the list of a tool is refused, in every tool that has a list', () => {
  // These take the names people know from elsewhere, and the answer says what was used.
  const otherSpellings = ['web_search.engine', 'userscript_manager.runAt', 'userscript_manager.world'];
  const checked: string[] = [];
  for (const { name, inputSchema } of MCP_TOOLS) {
    for (const [key, property] of Object.entries(inputSchema.properties as Record<string, { enum?: string[] }>)) {
      if (!property.enum || otherSpellings.includes(`${name}.${key}`)) continue;
      assert.ok(problems(name as ToolName, { tabId: 1, [key]: 'nonsense' }).some((p) => p.startsWith(`${key}: `)), `${name}.${key}`);
      checked.push(`${name}.${key}`);
    }
  }
  for (const known of ['tabs_manage_mcp.action', 'page_annotate.action', 'session_trace.action', 'capture_page.mode', 'pick_from_page.mode', 'extract_markdown.mode'])
    assert.ok(checked.includes(known), known);
});

function harness({ allowed = true, handler = async (_args?: { tabId: number }): Promise<unknown> => ({ ok: true }), extra = {} as Record<string, unknown>, openDialog = (): PageDialog | null => null } = {}) {
  const log: string[] = [];
  const deps: DispatcherDeps = {
    tabGroupManager: {
      assertTabConfinement: async (_s, tabId) => {
        log.push(`confine ${tabId}`);
        return { tab: { id: tabId, url: 'https://a.example/' } as chrome.tabs.Tab, session: { sessionId: 's' } };
      },
      ownTabId: async () => 42,
      onlyTabId: async () => 43,
      markRunning: async () => log.push('running'),
      scheduleIdle: () => log.push('completed'),
    },
    permissions: {
      loadSettings: async () => {},
      checkToolPermission: async (_s, _t, _n, url) => {
        log.push(`permission ${url}`);
        return allowed ? { allowed } : { allowed, code: 'PERMISSION_DENIED', error: 'PermissionDeniedError: no' };
      },
      checkSiteInTab: async () => ({ ok: true }),
      settleSite: () => {},
      closedFor: () => null,
      closedInTab: () => null,
      extractDomain: () => 'a.example',
      recordAudit: ({ status }) => log.push(`audit ${status}`),
    },
    traceManager: { recordSpan: ({ status }) => log.push(`trace ${status}`) },
    downloadTracker: { noteTabAction: () => {}, getRecentForTab: () => [] },
    aim: async (_name, _tabId, args) => ({ args }),
    openDialog,
    cancelDialog: async () => {},
    attachDebugger: async () => {},
    guardForms: async () => {},
    held: () => new HeldState(),
    handlers: { session: {}, tab: { navigate: handler, read_page: handler, ...extra } } as unknown as ToolHandlers,
  };
  return { log, dispatcher: new ToolDispatcher(deps) };
}

test('a tab call is confined, permitted, run, then audited', async () => {
  const { log, dispatcher } = harness();
  await dispatcher.execute('s', 'navigate', { tabId: 7, url: 'https://b.example/' });
  assert.deepEqual(log, ['confine 7', 'permission https://b.example/', 'running', 'completed', 'audit ok', 'trace ok']);
});

test('navigate without tabId acts on the tab the session owns, other tools still need one', async () => {
  const { log, dispatcher } = harness();
  await dispatcher.execute('s', 'navigate', { url: 'https://b.example/' });
  assert.equal(log[0], 'confine 42');
  await assert.rejects(dispatcher.execute('s', 'read_page', {}), /tabId is required/);
});

test('a refused call never reaches the handler', async () => {
  let ran = false;
  const { dispatcher } = harness({ allowed: false, handler: async () => (ran = true) });
  await assert.rejects(dispatcher.execute('s', 'read_page', { tabId: 7 }), /PermissionDeniedError: no/);
  await assert.rejects(dispatcher.execute('s', 'read_page', { tabId: 7 }), { code: 'PERMISSION_DENIED', name: 'PermissionDeniedError' });
  assert.equal(ran, false);
});

test('calls on one tab wait for each other, also after a failure', async () => {
  const order: string[] = [];
  let n = 0;
  const { dispatcher } = harness({
    handler: async () => {
      const id = ++n;
      order.push(`start ${id}`);
      await new Promise((r) => setTimeout(r, 5));
      order.push(`end ${id}`);
      if (id === 1) throw new Error('boom');
    },
  });
  const calls = [1, 2].map(() => dispatcher.execute('s', 'read_page', { tabId: 7 }));
  assert.deepEqual((await Promise.allSettled(calls)).map((r) => r.status), ['rejected', 'fulfilled']);
  assert.deepEqual(order, ['start 1', 'end 1', 'start 2', 'end 2']);
});

test('an unknown or hub-only tool is refused before anything runs', async () => {
  const { log, dispatcher } = harness();
  await assert.rejects(dispatcher.execute('s', 'nope', {}), { code: 'UNKNOWN_TOOL', message: 'Unknown tool: nope' });
  await assert.rejects(dispatcher.execute('s', 'browser_targets', {}), { code: 'UNKNOWN_TOOL' });
  assert.deepEqual(log, []);
});

test('a call with bad arguments is refused before anything runs and says what is wrong', async () => {
  const { log, dispatcher } = harness();
  await assert.rejects(dispatcher.execute('s', 'read_page', {}), {
    code: 'INVALID_ARGS',
    name: 'InvalidArgsError',
    message: 'InvalidArgsError: read_page: tabId is required',
  });
  await assert.rejects(dispatcher.execute('s', 'read_page', { tabId: 'first' }), { code: 'INVALID_ARGS' });
  assert.deepEqual(log, []);
});

const alertBox: PageDialog = { type: 'alert', message: 'Saved!', defaultPrompt: '', url: 'https://a.example/' };
const never = () => new Promise<never>(() => {});

test('a dialog that opens during a call ends the call with its text, and handle_dialog does not wait in the queue', async () => {
  const call = new RunningCall('s');
  const { dispatcher } = harness({
    handler: () => inTab(7, 'click', never),
    extra: { handle_dialog: async () => ({ responded: true }) },
  });
  const click = dispatcher.execute('s', 'read_page', { tabId: 7 }, { call });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await dispatcher.execute('s', 'handle_dialog', { tabId: 7, action: 'respond' }), { responded: true });
  call.stopForDialog(alertBox);
  const out = (await click) as { status: string; dialog: PageDialog };
  assert.equal(out.status, 'dialog_open');
  assert.equal(out.dialog.type, 'alert');
  assert.equal(out.dialog.message, 'Saved!');
});

test('while a dialog is open other tools say so instead of hanging', async () => {
  const { dispatcher } = harness({ openDialog: () => alertBox });
  await assert.rejects(dispatcher.execute('s', 'read_page', { tabId: 7 }), { code: 'DIALOG_OPEN', message: /alert.*Saved!/ });
});

test('a page command that never answers ends in time and frees the tab', async () => {
  let n = 0;
  const { dispatcher } = harness({ handler: async () => (++n === 1 ? inTab(7, 'Runtime.evaluate', never, 20) : 'next') });
  const first = dispatcher.execute('s', 'read_page', { tabId: 7 });
  const second = dispatcher.execute('s', 'read_page', { tabId: 7 });
  await assert.rejects(first, { code: 'TIMEOUT' });
  assert.equal(await second, 'next');
});

test('stop ends the running call and nothing it had left to do starts', async () => {
  const steps: Record<number, number> = { 7: 0, 8: 0 };
  const { dispatcher } = harness({
    handler: async ({ tabId } = { tabId: 0 }) => {
      for (let i = 0; i < 5; i++) await inTab(tabId, 'step', async () => (steps[tabId]++, new Promise((r) => setTimeout(r, 10))));
    },
  });
  const batch = dispatcher.execute('s', 'read_page', { tabId: 7 });
  const queued = dispatcher.execute('s', 'read_page', { tabId: 7 });
  const other = dispatcher.execute('other', 'read_page', { tabId: 8 });
  await new Promise((r) => setTimeout(r, 15));
  stopCalls(stoppedByUser(), 's');
  await Promise.all([batch, queued].map((call) => assert.rejects(call, { code: 'CANCELLED' })));
  await other;
  assert.ok(steps[7] < 5, 'the stopped batch did not finish');
  assert.equal(steps[8], 5, 'another session goes on');
});

test('nothing starts after the deadline of the call, a late permission included', async () => {
  let ran = false;
  const { dispatcher } = harness({ handler: async () => (ran = true) });
  await assert.rejects(dispatcher.execute('s', 'read_page', { tabId: 7 }, { call: new RunningCall('s', { expiresAt: Date.now() - 1 }) }), {
    code: 'TIMEOUT',
  });
  const call = new RunningCall('s', { expiresAt: Date.now() + 20 });
  await assert.rejects(call.race(new Promise((r) => setTimeout(r, 60))), { code: 'TIMEOUT' });
  assert.equal(ran, false);
});

test('a call whose time runs out in the queue ends there, and the ones behind it still wait their turn', async () => {
  const { promise: busy, resolve: done } = Promise.withResolvers<void>();
  const order: string[] = [];
  let n = 0;
  const { dispatcher } = harness({ handler: async () => (++n === 1 ? (await busy, order.push('first')) : order.push('third')) });
  const first = dispatcher.execute('s', 'read_page', { tabId: 7 });
  const late = dispatcher.execute('s', 'read_page', { tabId: 7 }, { call: new RunningCall('s', { expiresAt: Date.now() + 20 }) });
  const third = dispatcher.execute('s', 'read_page', { tabId: 7 });
  await assert.rejects(late, { code: 'TIMEOUT' });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(order, []);
  done();
  await Promise.all([first, third]);
  assert.deepEqual(order, ['first', 'third']);
});
