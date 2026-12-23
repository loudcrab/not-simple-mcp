import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAgentNotification } from '../extension-src/background/notifications.ts';
import { stopCalls } from '../extension-src/background/running-call.ts';
import { TabGroupManager } from '../extension-src/background/tab-group-manager.ts';
import { installFakeChrome } from './fake-chrome.ts';
import { settle, startWorker } from './worker.ts';

const worker = await startWorker();
const { ask, call, fire, notifications, tabs, toPages, toExtension, sounds } = worker;

/** What is on the screen now, as `title: message`. */
const shown = () => [...notifications.values()].map((n) => `${n.title}: ${n.message}`);
const statusOf = async (sessionId: string) => {
  const { sessions } = (await ask({ type: 'UI_GET_STATE' })) as { sessions: { sessionId: string; status: string }[] };
  return sessions.find((s) => s.sessionId === sessionId)?.status;
};

/** An agent that has just used its own tab. */
async function agent(sessionId: string) {
  notifications.clear();
  toPages.length = 0;
  toExtension.length = 0;
  const { createdTabId } = await call(sessionId, 'tabs_create_mcp', { displayName: `Agent ${sessionId}` });
  const tabId = createdTabId as number;
  await call(sessionId, 'handle_dialog', { tabId, action: 'get_last' });
  return tabId;
}

const requestTo = (tabId: number, type: string) => {
  const sent = toPages.findLast((m) => m.tabId === tabId && m.message.type === type);
  assert.ok(sent, `${type} was not sent to the page`);
  return sent.message.requestId;
};

test('silence only makes the session idle; the end of the session is what is reported, once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tabId = await agent('quiet');
  assert.equal(await statusOf('quiet'), 'running');
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(await statusOf('quiet'), 'idle');
  assert.deepEqual([shown(), sounds()], [[], []]);

  await call('quiet', 'tabs_manage_mcp', { action: 'complete' });
  await settle();
  assert.deepEqual(shown(), ['Agent quiet: Finished']);
  assert.deepEqual([...notifications.keys()], [`nsm-agent:${tabId}:quiet`]);
  assert.deepEqual(sounds(), ['complete']);

  await call('quiet', 'tabs_manage_mcp', { action: 'complete' });
  t.mock.timers.tick(60_000);
  await settle();
  assert.deepEqual(sounds(), ['complete'], 'no second report without new work');
});

test('a click opens the tab in its window, or another tab of the agent when that one is gone', async () => {
  const tabId = await agent('clicked');
  await call('clicked', 'tabs_manage_mcp', { action: 'complete' });
  await settle();
  const [id] = notifications.keys();
  Object.assign(tabs.get(tabId) as object, { windowId: 7 });
  await fire('notifications.onClicked', id);
  assert.equal(tabs.get(tabId)?.active, true, 'its own tab');
  assert.deepEqual(await chrome.windows.get(7), { id: 7, focused: true, state: 'normal' });
  assert.equal(notifications.size, 0);

  const { createdTabId } = await call('clicked', 'tabs_create_mcp', {});
  tabs.delete(tabId);
  await fire('notifications.onClicked', id);
  assert.equal(tabs.get(createdTabId as number)?.active, true);
  worker.focus(1);
});

test('a question on a page is announced and goes away with its answer', async () => {
  const tabId = await agent('asks');
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { enableInteractiveTabUi: true } });
  const answer = call('asks', 'tab_ui_overlay', { tabId, action: 'ask', title: 'Which one?', focusTab: false });
  await settle();
  assert.deepEqual(shown(), ['Agent asks: Waiting for you']);
  assert.equal(await statusOf('asks'), 'waiting');
  await ask({ type: 'TAB_UI_RESPONSE', requestId: requestTo(tabId, 'TAB_UI_SHOW_ASK'), payload: { status: 'submitted' } });
  await answer;
  await settle();
  assert.deepEqual(shown(), []);
  assert.equal(await statusOf('asks'), 'running');
});

for (const [what, tool, args, shownBy, reply] of [
  ['the element picker', 'pick_from_page', {}, 'NSM_START_PICKER', { type: 'NSM_PICKER_RESULT', status: 'cancelled' }],
  ['the question about a tab', 'request_user_tab', {}, 'SHOW_TAB_ASK', { type: 'TAB_ASK_RESPONSE', decision: 'deny' }],
  ['notes on the page', 'page_annotate', { action: 'start_stickers' }, 'NSM_START_STICKER_MODE', { type: 'NSM_STICKER_SESSION_DONE', status: 'done' }],
] as const) {
  test(`${what} is announced and goes away with its answer`, async () => {
    const tabId = await agent(tool);
    worker.focus(7);
    const done = call(tool, tool, { tabId, ...args }).catch(() => 'declined');
    await settle();
    assert.deepEqual(shown(), [`Agent ${tool}: Waiting for you`]);
    await ask({ ...reply, requestId: requestTo(tabId, shownBy) });
    await done;
    await settle();
    assert.deepEqual(shown(), []);
    worker.focus(1);
  });
}

test('an agent without a tab group is announced too when it asks for a tab of the person', async () => {
  notifications.clear();
  const tabId = worker.addTab({ url: 'https://dash.example/', windowId: 7 }).id as number;
  const done = call('newcomer', 'request_user_tab', { tabId }).catch(() => 'declined');
  await settle();
  assert.deepEqual(shown(), ['newcomer: Waiting for you']);
  await ask({ type: 'TAB_ASK_RESPONSE', decision: 'deny', requestId: requestTo(tabId, 'SHOW_TAB_ASK') });
  await done;
  await settle();
  assert.deepEqual(shown(), []);
});

test('an answer that comes before the notification was made leaves none behind', async () => {
  const tabId = await agent('fast');
  const release = Promise.withResolvers<void>();
  const { get } = worker.fake.windows;
  worker.focus(7);
  // The browser is slow to say whether the tab is on the screen.
  worker.fake.windows.get = async (id: number) => (await release.promise, get(id));
  const waiting = call('fast', 'pick_from_page', { tabId });
  await settle();
  const answered = ask({ type: 'NSM_PICKER_RESULT', requestId: requestTo(tabId, 'NSM_START_PICKER'), status: 'cancelled' });
  await settle();
  worker.fake.windows.get = get;
  release.resolve();
  await Promise.all([waiting, answered]);
  await settle();
  assert.deepEqual(shown(), []);
  worker.focus(1);
});

test('nothing is shown for a tab the person looks at', async () => {
  const tabId = await agent('visible');
  Object.assign(tabs.get(tabId) as object, { active: true });
  await call('visible', 'tabs_manage_mcp', { action: 'complete' });
  await settle();
  assert.deepEqual([shown(), sounds()], [[], ['complete']]);
});

test('the switch turns off these notifications and leaves permission requests alone', async () => {
  const tabId = await agent('muted');
  await ask({ type: 'UI_UPDATE_SOUND', settings: { systemNotifications: false } });
  const script = call('muted', 'javascript_tool', { tabId, text: '1' }).catch(() => 'denied');
  await settle();
  const [[id, request]] = notifications;
  assert.match(id, /^perm_/);
  assert.match(String(request.title), /Agent muted/);
  assert.equal(request.buttons?.length, 2);

  await fire('notifications.onClicked', id);
  assert.equal(tabs.get(tabId)?.active, true, 'a click leads to the page that is asked about');
  Object.assign(tabs.get(tabId) as object, { active: false });
  await fire('notifications.onButtonClicked', id, 1);
  assert.equal(await script, 'denied');

  await call('muted', 'tabs_manage_mcp', { action: 'complete' });
  await settle();
  assert.deepEqual(shown(), []);
  await ask({ type: 'UI_UPDATE_SOUND', settings: { systemNotifications: true } });
});

test('what the person did is not reported: closing the group, stopping the agent', async () => {
  await agent('closed');
  await ask({ type: 'UI_CLOSE_SESSION_GROUP', sessionId: 'closed' });
  await settle();
  assert.deepEqual([shown(), sounds()], [[], []]);
  const tabId = await agent('stopped');
  await ask({ type: 'STOP_AGENT_FROM_PAGE' }, { tab: tabs.get(tabId) });
  await call('stopped', 'tabs_manage_mcp', { action: 'close_group' });
  await settle();
  assert.deepEqual([shown(), sounds()], [[], []]);
  await agent('emergency');
  await ask({ type: 'UI_EMERGENCY_STOP' });
  await call('emergency', 'tabs_manage_mcp', { action: 'close_group' });
  await settle();
  assert.deepEqual([shown(), sounds()], [[], ['error']]);
});

test('the switch "when an agent finishes" silences that sound and nothing else', async (t) => {
  t.after(() => ask({ type: 'UI_UPDATE_SOUND', settings: { onComplete: true } }));
  const finish = async (sessionId: string) => {
    await agent(sessionId);
    await call(sessionId, 'tabs_manage_mcp', { action: 'complete' });
    await settle();
    return sounds();
  };
  assert.deepEqual(await finish('loud'), ['complete']);
  await ask({ type: 'UI_UPDATE_SOUND', settings: { onComplete: false } });
  assert.deepEqual(await finish('quiet'), []);
  await ask({ type: 'UI_EMERGENCY_STOP' });
  assert.deepEqual(sounds(), ['error']);
});

test('"Show tab" and a question on the page only show the tab: the group of the agent stays as it was', async () => {
  const group = async (sessionId: string) => {
    const { sessions } = (await ask({ type: 'UI_GET_STATE' })) as { sessions: { sessionId: string; status: string; lifecycle: string }[] };
    const { status, lifecycle } = sessions.find((s) => s.sessionId === sessionId)!;
    return { status, lifecycle };
  };
  const first = await agent('looked');
  const last = Number((await call('looked', 'tabs_create_mcp')).createdTabId);
  const before = await group('looked');
  Object.assign(tabs.get(first) as object, { active: true });
  Object.assign(tabs.get(last) as object, { active: false, windowId: 7 });
  assert.equal((await ask({ type: 'UI_FOCUS_SESSION', sessionId: 'looked' })).ok, true);
  assert.equal(tabs.get(last)?.active, true, 'the tab it used last');
  assert.equal((await chrome.windows.get(7)).focused, true);
  assert.deepEqual(await group('looked'), before);
  worker.focus(1);
  const gone = await ask({ type: 'UI_FOCUS_SESSION', sessionId: 'nobody' });
  assert.equal(gone.ok, false);
  assert.match(String(gone.error), /tab/);

  await ask({ type: 'UI_UPDATE_SECURITY', settings: { enableInteractiveTabUi: true } });
  const answer = call('looked', 'tab_ui_overlay', { tabId: first, action: 'ask', title: 'Which one?', options: [{ id: 'a', label: 'A' }] });
  await settle();
  assert.equal(tabs.get(first)?.active, true, 'the tab with the question');
  await ask({ type: 'TAB_UI_RESPONSE', requestId: requestTo(first, 'TAB_UI_SHOW_ASK'), payload: { status: 'submitted', values: {} } }, { tab: tabs.get(first) });
  await answer;
  assert.equal((await group('looked')).lifecycle, before.lifecycle);
});

test('a session does not go on looking busy after a question, whatever became of the question', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { answer, addTab, fake } = worker;
  // The page puts the question away last: "stop all" does not wait for it, the call does.
  const { sendMessage } = fake.tabs;
  t.after(() => Object.assign(fake.tabs, { sendMessage }));
  let putAway = () => {};
  Object.assign(fake.tabs, {
    sendMessage: async (...[id, message]: Parameters<typeof sendMessage>) => {
      if (message.type === 'HIDE_PERMISSION_PROMPT') await new Promise<void>((done) => (putAway = done));
      return sendMessage(id, message);
    },
  });
  let asking = '';
  const script = (tabId: number) => call(asking, 'javascript_tool', { tabId, text: '1' });
  const plan = () => call(asking, 'update_plan', { domains: ['a.example'], approach: 'x' });
  const ends: Record<string, [(tabId: number) => Promise<unknown>, () => unknown]> = {
    refused: [script, () => answer('deny')],
    cancelled: [script, () => stopCalls(new Error('The client cancelled the call.'))],
    'allowed, for a tool without a tab': [plan, () => answer('allow_once')],
    stopped: [script, () => ask({ type: 'UI_EMERGENCY_STOP' })],
    'stopped, for a tab of the person': [() => call(asking, 'request_user_tab', { tabId: addTab({ url: 'https://a.example/' }).id }), () => ask({ type: 'UI_EMERGENCY_STOP' })],
  };
  const left: Record<string, unknown> = {};
  for (asking of Object.keys(ends)) {
    const [start, end] = ends[asking];
    const done = start(await agent(asking)).catch(() => {});
    while ((await statusOf(asking)) !== 'waiting') await settle();
    await end();
    await settle();
    putAway();
    await done;
    t.mock.timers.tick(60_000);
    await settle();
    left[asking] = await statusOf(asking);
  }
  assert.deepEqual(left, { refused: 'idle', cancelled: 'idle', 'allowed, for a tool without a tab': 'idle', stopped: 'completed', 'stopped, for a tab of the person': 'completed' });
});

test('the id of a notification leads back to its tab and session', () => {
  assert.deepEqual(parseAgentNotification('nsm-agent:42:mcp:1:a'), { tabId: 42, sessionId: 'mcp:1:a' });
  assert.equal(parseAgentNotification('perm_1_x'), null);
});

test('a closed connection is the end, also after silence and after a restart of the service worker', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { areas } = installFakeChrome();
  const states: [string, number | undefined][] = [];
  const create = () =>
    new TabGroupManager({
      onAgentState: (state, _session, tabId) => {
        if (state !== 'running') states.push([state, tabId]);
      },
    });
  const manager = create();
  const tabId = await manager.ownTabId('s');
  await manager.assertTabConfinement('s', tabId);
  await manager.markRunning('s');
  manager.scheduleIdle('s');
  t.mock.timers.tick(60_000);
  await settle();
  assert.deepEqual(states, []);

  assert.ok(areas.session.nsmSessions);
  const restarted = create();
  await restarted.init();
  await restarted.handleSessionDisconnected('s');
  assert.deepEqual(states, [['finished', tabId]]);

  await restarted.ownTabId('unused');
  await restarted.handleSessionDisconnected('unused');
  assert.equal(states.length, 1, 'an agent that did nothing has not finished anything');
});
