import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { settle, startWorker } from './worker.ts';

const LIMIT = 10 * 60_000;
const SITE = 'https://a.example/';
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 0, 1) });

/** A script of the page that never ends. */
const ENDLESS = 'endless()';
const answers: Record<string, unknown> = {
  'Debugger.setBreakpointByUrl': { breakpointId: 'b1', locations: [{}] },
  'Page.addScriptToEvaluateOnNewDocument': { identifier: 'i1' },
  'Page.getLayoutMetrics': { cssVisualViewport: { zoom: 1 } },
  'WebAuthn.addVirtualAuthenticator': { authenticatorId: 'a1' },
};
const { ask, call: send, tabs, areas, attached, fire, fake, focus, listeners, toPages } = await startWorker(({ fake }) => {
  const { sendCommand } = fake.debugger;
  Object.assign(fake.debugger, {
    sendCommand: async (target: { tabId: number }, method: string, params: { expression?: string } = {}) => {
      await sendCommand(target);
      return params.expression === ENDLESS ? new Promise(() => {}) : (answers[method] ?? {});
    },
  });
});
await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' });
await ask({ type: 'UI_UPDATE_SECURITY', settings: { enableInteractiveTabUi: true } });

/** Time goes on while a call waits. */
async function call(...args: Parameters<typeof send>) {
  let done = false;
  const work = send(...args).finally(() => (done = true));
  work.catch(() => {});
  for (await settle(5); !done; await settle(5)) mock.timers.tick(25);
  return work;
}
const newTab = async (session: string, args: object = {}) => (await call(session, 'tabs_create_mcp', args)).createdTabId as number;
const mode = (session: string, tabId: number) => call(session, 'emulate_environment', { tabId, colorScheme: 'dark' });
const read = (session: string, tabId: number) => call(session, 'read_console_messages', { tabId });
const manage = (session: string, args: object) => call(session, 'tabs_manage_mcp', args);
const sweep = () => fire('alarms.onAlarm', { name: 'tab-group-idle-sweep' });

/** Time goes by, and Chrome wakes the worker every minute. */
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 60_000) {
    mock.timers.tick(Math.min(left, 60_000));
    await settle();
    if (left >= 60_000) await sweep();
  }
}

test('what the agent has set on a tab stays while it thinks, an ordinary tab gives the debugger back', async () => {
  const tabId = await newTab('thinks', { url: SITE });
  await call('thinks', 'network_intercept', { tabId, action: 'mock', urlPattern: '*api*', body: {} });
  const plain = await newTab('thinks');
  await read('thinks', plain);
  await pass(30_000);
  assert.deepEqual([attached.has(tabId), attached.has(plain)], [true, false]);

  for (const [tool, args] of [
    ['network_intercept', { action: 'set_extra_headers', headers: { 'X-Mode': 'test' } }],
    ['emulate_environment', { colorScheme: 'dark' }],
    ['set_logpoints', { action: 'add', urlPattern: 'app.js', lineNumber: 1, expression: '1' }],
    ['navigate', { url: 'about:blank', initScript: 'window.x = 1' }],
    ['configure_webauthn', { action: 'enable' }],
    ['handle_dialog', { action: 'set_policy', accept: true }],
    ['performance_audit', { action: 'start_trace' }],
  ] as [string, object][]) {
    const tab = await newTab('thinks', { url: SITE });
    await call('thinks', tool, { tabId: tab, ...args });
    await pass(30_000);
    assert.ok(attached.has(tab), tool);
  }
});

test('the debugger of a silent agent goes after the limit, its tabs stay, and it is told what is gone', async () => {
  const tabId = await newTab('silent', { url: SITE });
  await call('silent', 'network_intercept', { tabId, action: 'mock', urlPattern: '*api*', body: {} });
  await mode('silent', tabId);
  await pass(LIMIT / 2);
  assert.ok(attached.has(tabId));
  await pass(LIMIT);
  assert.ok(!attached.has(tabId));
  assert.ok(tabs.has(tabId));

  const first = await call('silent', 'network_intercept', { tabId, action: 'list' });
  assert.deepEqual(first.routes, []);
  assert.match(String(first.notice), /network mocks.*emulation/);
  assert.equal((await read('silent', tabId)).notice, undefined);
});

test('the mock switcher shows that its mocks are gone, and a person can turn them on again for a while', async () => {
  const tabId = await newTab('switcher', { url: SITE });
  await call('switcher', 'tab_ui_overlay', { tabId, action: 'mock_switcher', applyPresetId: 'server_500' });
  const shown = () => toPages.findLast((m) => m.tabId === tabId && m.message.type === 'TAB_UI_SYNC_MOCK_SWITCHER')?.message.activePresetId;
  assert.equal(shown(), 'server_500');
  await pass(2 * LIMIT);
  assert.deepEqual([attached.has(tabId), shown()], [false, '__live__']);
  await ask({ type: 'TAB_UI_APPLY_MOCK_PRESET', presetId: 'server_500' }, { tab: tabs.get(tabId) });
  await pass(LIMIT / 2);
  assert.deepEqual([attached.has(tabId), shown()], [true, 'server_500']);
  await pass(LIMIT);
  assert.deepEqual([attached.has(tabId), shown()], [false, '__live__']);
});

test('while the page shows a dialog the debugger stays: nobody else could answer it for the agent', async () => {
  const tabId = await newTab('dialog');
  await read('dialog', tabId);
  await fire('debugger.onEvent', { tabId }, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Sure?' });
  await pass(30_000);
  assert.ok(attached.has(tabId));
  await call('dialog', 'handle_dialog', { tabId, action: 'respond', accept: true });
  await pass(30_000);
  assert.ok(!attached.has(tabId));
});

test('settings lost because Chrome or the person ended the debugger are named too, once and not to an error', async () => {
  const tabId = await newTab('cut');
  await mode('cut', tabId);
  await fake.debugger.detach({ tabId });
  await fire('debugger.onDetach', { tabId }, 'canceled_by_user');
  await assert.rejects(call('cut', 'set_logpoints', { tabId, action: 'remove' }), /logpointId is required/);
  assert.match(String((await read('cut', tabId)).notice), /emulation/);
  assert.equal((await read('cut', tabId)).notice, undefined);
  await mode('cut', tabId);
  await call('cut', 'emulate_environment', { tabId, preset: 'reset' });
  assert.equal((await read('cut', tabId)).notice, undefined, 'what the agent took back itself is not lost');
});

test('a short call does not take the debugger from a longer one', async () => {
  const long = await newTab('busy');
  const short = await newTab('busy');
  const running = send('busy', 'javascript_tool', { tabId: long, text: ENDLESS });
  running.catch(() => {});
  await settle();
  await read('busy', short);
  await pass(50_000);
  assert.ok(attached.has(long));
  await pass(120_000);
  await assert.rejects(running, /TimeoutError/);
  assert.ok(!attached.has(long), 'and it goes once the long one has ended');
});

test('a tab the person takes out of the group loses the debugger, and is theirs', async () => {
  const tabId = await newTab('taken');
  await newTab('taken');
  await mode('taken', tabId);
  assert.ok(areas.session[`sessionOpenedTab.${tabId}`]);
  await fake.tabs.ungroup(tabId);
  await settle();
  assert.ok(!attached.has(tabId));
  assert.ok(!(`sessionOpenedTab.${tabId}` in areas.session));
});

test('a shared tab gives the debugger back in a pause like any other', async () => {
  await newTab('guest');
  const tab = await fake.tabs.create({ url: 'https://shop.example/' });
  const tabId = tab.id as number;
  const asking = send('guest', 'request_user_tab', { tabId });
  await settle();
  await ask({ type: 'TAB_ASK_RESPONSE', requestId: toPages.findLast((m) => m.message.type === 'SHOW_TAB_ASK')?.message.requestId, decision: 'allow' });
  await asking;
  await read('guest', tabId);
  await pass(30_000);
  assert.ok(!attached.has(tabId));
});

test('nothing is remembered of a closed tab', async () => {
  const tabId = await newTab('closed');
  await newTab('closed');
  await manage('closed', { action: 'close_tabs', tabId });
  await settle();
  assert.ok(!tabs.has(tabId));
  assert.ok(!(`sessionOpenedTab.${tabId}` in areas.session));
});

test('no timer closes a tab of an agent that only thinks', async () => {
  const auto = await newTab('slow');
  const brief = await newTab('brief', { lifecycle: 'ephemeral' });
  await pass(3 * LIMIT);
  assert.ok(tabs.has(auto) && tabs.has(brief));
  await manage('brief', { action: 'complete' });
  assert.ok(!tabs.has(brief));
});

test('after the end of its agent a tab is closed, unless a person uses it', async () => {
  const made: Record<string, number> = {};
  for (const name of ['unused', 'inFront', 'pinned', 'plays', 'visited']) made[name] = await newTab('done');
  Object.assign(tabs.get(made.inFront) as object, { active: true });
  Object.assign(tabs.get(made.pinned) as object, { pinned: true });
  Object.assign(tabs.get(made.plays) as object, { audible: true });
  await manage('done', { action: 'complete' });
  await pass(60_000);
  Object.assign(tabs.get(made.visited) as object, { lastAccessed: Date.now() });
  await pass(2 * LIMIT);
  assert.deepEqual(Object.keys(made).filter((name) => tabs.has(made[name])), ['inFront', 'pinned', 'plays', 'visited']);
  assert.ok(Object.values(made).every((id) => (tabs.get(id)?.groupId ?? -1) === -1), 'what stays is the person’s, outside the group');
});

test('in the window of an agent the tab in front counts only when a person looks at that window', async () => {
  for (const [session, watched] of [['alone', false], ['watched', true]] as const) {
    const tabId = await newTab(session, { isolatedWindow: true });
    await manage(session, { action: 'complete' });
    if (watched) focus(tabs.get(tabId)?.windowId as number);
    await pass(2 * LIMIT);
    assert.equal(tabs.has(tabId), watched);
  }
  focus(1);
});

test('two first calls of an agent share one group and get a tab each', async () => {
  const [a, b] = await Promise.all([
    call('twice', 'tabs_create_mcp', { url: 'https://a.example/' }),
    call('twice', 'tabs_create_mcp', { url: 'https://b.example/' }),
  ]);
  assert.equal(a.groupId, b.groupId);
  const mine = [...tabs.values()].filter((t) => t.groupId === a.groupId);
  assert.deepEqual(mine.map((t) => t.url).sort(), ['https://a.example/', 'https://b.example/']);
  assert.notEqual(a.createdTabId, b.createdTabId);
});

test('a new session has one tab, and the first address opens in the empty one it began with', async () => {
  const single = await call('single', 'tabs_create_mcp');
  assert.equal(single.tabCount, 1);

  const { tabs: [empty] } = (await call('empty', 'tabs_context_mcp')) as { tabs: { tabId: number }[] };
  const [a, b] = await Promise.all([
    call('empty', 'tabs_create_mcp', { url: 'https://a.example/' }),
    call('empty', 'tabs_create_mcp', { url: 'https://b.example/' }),
  ]);
  assert.equal(a.createdTabId, empty.tabId);
  assert.notEqual(b.createdTabId, empty.tabId);
  assert.equal(tabs.get(empty.tabId)?.url, 'https://a.example/');
});

test('cleaning up for one agent leaves those that only think', async () => {
  const thinking = await newTab('other');
  const done = await newTab('finished');
  await manage('finished', { action: 'complete' });
  await pass(30_000);
  const mine = await newTab('tidy');
  await manage('tidy', { action: 'cleanup_completed' });
  assert.deepEqual([tabs.has(thinking), tabs.has(done), tabs.has(mine)], [true, false, true]);
});

test('after a restart of the worker the tab works on, and the agent is told what is gone', async () => {
  const used = await newTab('restarted');
  const forgotten = await newTab('restarted');
  await mode('restarted', used);
  await mode('restarted', forgotten);
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 0, 2) });
  listeners.clear();
  await import(`../extension-src/background/service-worker.ts?${'restarted'}`);
  await settle();
  assert.ok(!attached.has(forgotten), 'the attachment outlives the worker, and nobody would end it');
  assert.match(String((await read('restarted', used)).notice), /emulation/);
  assert.equal((await read('restarted', used)).notice, undefined);
  attached.add(forgotten);
  const detach = mock.method(fake.debugger, 'detach').mock;
  assert.match(String((await read('restarted', forgotten)).notice), /emulation/, 'a call may come before the old attachments are ended');
  assert.deepEqual(detach.calls.map((each) => each.arguments[0]), [{ tabId: forgotten }], 'what is called gone has to be gone');
});
