import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { settle, startWorker } from './worker.ts';

/** An agent may use a tab it opened or one the person gave it, whatever way it asks. */

const { ask, answer, questions, call, tabs, addTab, fire, toPages, fake } = await startWorker(({ fake }) => {
  fake.scripting.executeScript = async () => [{ result: { origin: '', localStorage: [] } }];
  Object.assign(fake, { cookies: { getAll: async () => [{ name: 'theme', value: 'dark', domain: 'localhost' }] } });
});
// The mode without questions: a tab of the person takes one even here.
await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' });
const mail = addTab({ url: 'https://mail.example/inbox', title: 'Inbox', active: true }).id as number;
const board = addTab({ url: 'https://board.example/', title: 'Team board' }).id as number;

const newTab = async (session: string) => (await call(session, 'tabs_create_mcp', { url: `https://${session.toLowerCase()}.example/` })).createdTabId as number;
const has = async (session: string, tabId: number) => call(session, 'handle_dialog', { tabId, action: 'get_last' }).then(() => true, (err) => (assert.match(String(err), /TabConfinementError/), false));
const question = (tabId: number) => questions().find((q) => q.tabId === tabId);
/** The person answers the question about this tab. */
async function reply(tabId: number, decision: 'allow_once' | 'deny') {
  await settle();
  const asked = question(tabId);
  assert.ok(asked, `nobody was asked about tab ${tabId}`);
  await ask({ type: 'UI_RESOLVE_APPROVAL', requestId: asked.requestId, decision });
  return asked;
}

beforeEach(() => {
  toPages.length = 0;
});

test('an agent asks for one tab and never gets another instead', async () => {
  await newTab('one');
  await assert.rejects(call('one', 'request_user_tab', { tabId: 9999 }), /InvalidArgsError: Tab 9999 does not exist/);
  assert.equal(question(mail), undefined);

  const shared = call('one', 'request_user_tab', { tabId: String(board) });
  await reply(board, 'allow_once');
  assert.equal((await shared).sharedTabId, board);
  assert.deepEqual([await has('one', board), await has('one', mail)], [true, false]);
});

test('a hint finds the tab it names, and without one the page in front is asked about, by name', async () => {
  const named = call('hint', 'request_user_tab', { hint: 'inbox' });
  await reply(mail, 'deny');
  await assert.rejects(named, /TabShareDeclinedError/);

  const inFront = call('hint', 'request_user_tab', { hint: 'to read my notes' });
  await reply(mail, 'deny');
  await assert.rejects(inFront, /TabShareDeclinedError/);
  assert.equal(await has('hint', mail), false);
});

test('taking a tab of the person is always a question to them', async () => {
  await newTab('auto');
  const wanted = call('auto', 'request_user_tab', { tabId: mail });
  await reply(mail, 'deny');
  await assert.rejects(wanted, /TabShareDeclinedError/);

  const adopted = assert.rejects(call('auto', 'tabs_manage_mcp', { action: 'adopt_tab', tabId: mail }), /PermissionDeniedError/);
  assert.equal((await answer('deny')).domain, 'mail.example');
  await adopted;

  // A page that takes no panel changes nothing: the question is not there.
  const { sendMessage } = fake.tabs;
  fake.tabs.sendMessage = async (tabId, message) => (tabId === mail ? Promise.reject(new Error('no receiver')) : sendMessage(tabId, message));
  const elsewhere = assert.rejects(call('auto', 'request_user_tab', { tabId: mail }), /TabShareDeclinedError/);
  await answer('deny');
  await elsewhere;
  fake.tabs.sendMessage = sendMessage;
  assert.equal(await has('auto', mail), false);
});

test('a page can point to the question about its tab and refuse it, never give the tab', async () => {
  await newTab('asks');
  const wanted = call('asks', 'request_user_tab', { tabId: mail, hint: 'to read the invoice' });
  await settle();
  const shown = toPages.filter((m) => m.tabId === mail).map((m) => m.message);
  assert.deepEqual(shown.map((m) => m.type), ['SHOW_PERMISSION_PROMPT']);
  const { requestId } = shown[0] as { requestId: string };
  const fromPage = { id: 'self', url: 'https://mail.example/inbox', tab: tabs.get(mail) };
  // Unknown messages get no reply at all.
  for (const message of [{ type: 'TAB_ASK_RESPONSE', decision: 'allow' }, { type: 'UI_RESOLVE_APPROVAL', decision: 'allow_once' }]) void ask({ ...message, requestId }, fromPage);
  await settle();
  const { summary, detailPreview } = question(mail)!;
  assert.deepEqual([summary, detailPreview], ['Give the agent your tab on mail.example: "Inbox"', `hint: to read the invoice\ntabId=${mail}`]);
  assert.equal(await has('asks', mail), false);
  await ask({ type: 'PERMISSION_PROMPT_DENY', requestId }, fromPage);
  await assert.rejects(wanted, /TabShareDeclinedError: Tab \d+ was not shared.*User denied/);
});

test('a tab that has gone to another site during the question is not given', async () => {
  const letter = addTab({ url: 'https://letters.example/1', title: 'Letter' }).id as number;
  await newTab('late');
  const wanted = call('late', 'request_user_tab', { tabId: letter });
  await settle();
  Object.assign(tabs.get(letter) as object, { url: 'https://bank.example/' });
  await reply(letter, 'allow_once');
  await assert.rejects(wanted, /TabShareDeclinedError.*went from 'letters\.example' to 'bank\.example'/);
  assert.equal(await has('late', letter), false);
});

test('a tab of another agent is not given, asked for or taken', async () => {
  const theirs = await newTab('theirs');
  await newTab('thief');
  await assert.rejects(call('thief', 'request_user_tab', { tabId: theirs }), /belongs to another agent/);
  await assert.rejects(call('thief', 'tabs_manage_mcp', { action: 'adopt_tab', tabId: theirs }), /belongs to another agent/);
  assert.equal(await has('thief', theirs), false);
});

test('a session without a group of its own does not work in the group of another', async () => {
  const theirs = await newTab('owner');
  assert.equal(await has('stranger', theirs), false);
});

test('no tool takes the number of a tab that is not the session\'s', async () => {
  await newTab('names');
  const calls: [string, object][] = [
    ['tabs_manage_mcp', { action: 'present_result' }],
    ['tabs_manage_mcp', { action: 'close_tabs' }],
    ['session_trace', { action: 'toggle_pill', enabled: true }],
    ['update_plan', { domains: ['a.example'] }],
    ['web_search', { query: 'x' }],
    ['workflow_recorder', { action: 'start' }],
    ['workflow_recorder', { action: 'run', workflowId: 'w' }],
    ['userscript_manager', { action: 'run_now', scriptId: 's' }],
    ['pick_from_page', {}],
  ];
  for (const [tool, args] of calls) {
    await assert.rejects(call('names', tool, { ...args, tabId: mail }), /TabConfinementError/, tool);
  }
  assert.deepEqual([tabs.get(mail)?.url, toPages.filter((m) => m.tabId === mail)], ['https://mail.example/inbox', []]);
});

test('the picker opens on the only tab of the session, never on the page in front', async () => {
  await assert.rejects(call('picks', 'pick_from_page'), /tabId is required, the session has no tab yet/);
  const own = await newTab('picks');
  const picking = call('picks', 'pick_from_page');
  await settle();
  const started = toPages.filter((m) => m.message.type === 'NSM_START_PICKER');
  assert.deepEqual(started.map((m) => m.tabId), [own]);
  await ask({ type: 'NSM_PICKER_RESULT', requestId: started[0].message.requestId, status: 'picked', element: { selector: '#a', region: null } });
  assert.equal((await picking).status, 'picked');

  await newTab('picks');
  await assert.rejects(call('picks', 'pick_from_page'), /several tabs/);
  assert.equal((await call('picks', 'pick_from_page', { mode: 'get_last' })).status, 'ok');
  assert.equal((await call('curious', 'pick_from_page', { mode: 'get_last' })).status, 'empty', 'what one agent asked for is not for another');
});

test('what the person picks on their own, on the page they clicked, is for any agent', async () => {
  void fire('contextMenus.onClicked', { menuItemId: 'nsm-pick-element' }, tabs.get(board));
  await settle();
  const started = toPages.filter((m) => m.message.type === 'NSM_START_PICKER');
  assert.deepEqual(started.map((m) => m.tabId), [board]);
  await ask({ type: 'NSM_PICKER_RESULT', requestId: started[0].message.requestId, status: 'picked', element: { selector: '#b', region: null } });
  await settle();
  const { lastPick } = await call('any', 'pick_from_page', { mode: 'get_last' });
  assert.equal((lastPick as { tabId: number }).tabId, board);
});

test('an agent sees and clears only its own trace', async () => {
  const [a] = [await newTab('traceA'), await newTab('traceB')];
  await call('traceA', 'handle_dialog', { tabId: a, action: 'get_last' });
  for (const args of [{ allSessions: true }, { targetSessionId: 'traceA' }, { action: 'clear', allSessions: true }]) {
    await assert.rejects(call('traceB', 'session_trace', args), /only the calls of your own session/);
  }
  assert.equal((await call('traceA', 'session_trace', { action: 'list_spans' })).count, 1);
  assert.equal((await call('traceB', 'session_trace', { action: 'list_spans', targetSessionId: 'traceB' })).count, 0);
});

test('a tab taken over from the person is not closed by the agent on its own', async () => {
  const theirs = addTab({ url: 'https://notes.example/' }).id as number;
  await newTab('closes');
  const adopting = call('closes', 'tabs_manage_mcp', { action: 'adopt_tab', tabId: theirs });
  await answer('allow_once');
  await adopting;
  assert.equal(await has('closes', theirs), true);
  await assert.rejects(call('closes', 'tabs_manage_mcp', { action: 'close_tabs', tabId: theirs }), /taken over from them/);
  assert.ok(tabs.has(theirs));
});

test('a tab the person takes back while they are asked is not touched after their answer', async () => {
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'smart_guard' });
  const opening = newTab('taken-back');
  await answer('allow_session');
  const tabId = await opening;
  const sent: string[] = [];
  const { sendCommand } = fake.debugger;
  fake.debugger.sendCommand = (async (_target: object, method: string) => void sent.push(method)) as never;
  const running = call('taken-back', 'javascript_tool', { tabId, text: 'document.title' });
  await settle();
  Object.assign(tabs.get(tabId) as object, { groupId: -1 });
  await fire('tabs.onUpdated', tabId, { groupId: -1 }, tabs.get(tabId));
  await answer('allow_once');
  await assert.rejects(running, /TabConfinementError/);
  assert.ok(!sent.includes('Runtime.evaluate'));
  fake.debugger.sendCommand = sendCommand;
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' });
});

test('a tab of the person is closed only when they say so, in every mode', async () => {
  const own = await newTab('closer');
  const taken = addTab({ url: 'https://notes.example/', title: 'Notes' }).id as number;
  const given = addTab({ url: 'https://wiki.example/', title: 'Wiki' }).id as number;
  const adopting = call('closer', 'tabs_manage_mcp', { action: 'adopt_tab', tabId: taken });
  await answer('allow_session');
  await adopting;
  const shared = call('closer', 'request_user_tab', { tabId: given });
  await reply(given, 'allow_once');
  await shared;

  const close = () => call('closer', 'tabs_manage_mcp', { action: 'close_tabs', tabIds: [own, taken, given], forceCloseShared: true });
  const refused = close();
  assert.equal((await answer('allow_once')).summary, 'Close your tab on notes.example: "Notes"');
  assert.equal((await answer('deny')).summary, 'Close your tab on wiki.example: "Wiki"');
  await assert.rejects(refused, /User denied/);
  assert.deepEqual([own, taken, given].map((id) => tabs.has(id)), [true, true, true]);

  const closed = close();
  await answer('allow_once');
  await answer('allow_once');
  await closed;
  assert.deepEqual([own, taken, given].map((id) => tabs.has(id)), [false, false, false]);
});

test('a tab shared from the menu goes to the agent that worked last', async () => {
  const [early, late] = [await newTab('early'), await newTab('late')];
  await has('late', late);
  await new Promise((r) => setTimeout(r, 5));
  await has('early', early);
  const given = addTab({ url: 'https://given.example/' });
  await fire('contextMenus.onClicked', { menuItemId: 'nsm-share-tab' }, given);
  assert.deepEqual([await has('early', given.id as number), await has('late', given.id as number)], [true, false]);
});

test('cookies of a local app come with the note that other local apps share them', async () => {
  const tabId = await newTab('cookies');
  const cookies = async (url: string) => (await call('cookies', 'storage_manager', { tabId, action: 'get_cookies', url })).note;
  for (const url of ['http://localhost:3000/', 'http://127.0.0.1:8080/', 'http://app.localhost/', 'http://[::1]:5000/']) assert.match(String(await cookies(url)), /another app/, url);
  assert.equal(await cookies('https://cookies.example/'), undefined);
  assert.match(String((await call('cookies', 'storage_manager', { tabId, action: 'export_state', url: 'http://localhost/' })).note), /another app/);
});
