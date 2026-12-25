// The lists of the popup and the side panel are drawn again every 1.6 to 1.8 seconds, also while a person uses them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openPage } from './extension-page.ts';

const session = (sessionId: string, tabCount: number, status = 'running') => ({
  sessionId, groupTitle: `Group ${sessionId}`, groupColor: 'blue' as const, tabCount, status: status as 'running', lifecycle: 'auto' as const,
  tabs: Array.from({ length: tabCount }, (_, i) => ({ tabId: i, id: i, title: `Tab ${i}`, url: `https://site.test/${i}`, active: false, status: 'complete' as const, groupId: 1, windowId: 1 })),
});
const approval = (requestId: string, summary: string) => ({ requestId, agentName: 'agent', toolName: 'form_input', domain: 'site.test', riskTier: 'sensitive' as const, summary });
const LISTS = { popup: ['sessions-list', 'approvals-container'], sidepanel: ['sp-sessions', 'sp-approvals'] } as const;

for (const name of ['popup', 'sidepanel'] as const) {
  test(`${name}: a redraw keeps the button a person is on, and a click that has begun`, async () => {
    const page = await openPage(name, { health: 'connected', paired: true });
    const { document } = page.window;
    const [sessions, approvals] = LISTS[name].map((id) => document.getElementById(id)!);
    page.state.sessions = [session('a', 1), session('b', 2)];
    page.state.pendingApprovals = [approval('r1', 'Send the form')];
    await page.tick();

    const close = sessions.children[1].querySelectorAll('button')[2];
    const icon = close.querySelector('path')!;
    close.focus();
    // Another group is gone, a new one is there, and this one has one tab more.
    page.state.sessions = [session('b', 3), session('c', 1)];
    await page.tick();
    assert.equal(document.activeElement, close);
    assert.ok(icon.isConnected, 'the pressed icon was replaced, so the browser would send no click');
    assert.deepEqual([...sessions.querySelectorAll('.nsm-row-title')].map((el) => el.textContent), ['Group b', 'Group c']);
    assert.match(sessions.children[0].textContent!, /3 tabs/);
    // The question above has just come and has moved the list.
    page.window.performance.now = () => 1e6;
    close.click();
    assert.deepEqual(page.sent.at(-1), { type: 'UI_CLOSE_SESSION_GROUP', sessionId: 'b' });
    await page.settle();

    const deny = [...approvals.querySelectorAll('button')].find((b) => b.textContent === 'Deny')!;
    deny.focus();
    page.state.pendingApprovals = [approval('r0', 'Open a page'), approval('r1', 'Send the form')];
    await page.tick();
    assert.equal(document.activeElement, deny);
    assert.deepEqual([...approvals.children].map((card) => /Open a page|Send the form/.exec(card.textContent!)?.[0]), ['Open a page', 'Send the form']);
    // A click in the first moment was meant for what stood there before.
    page.window.performance.now = () => Infinity;
    deny.click();
    assert.deepEqual(page.sent.at(-1), { type: 'UI_RESOLVE_APPROVAL', requestId: 'r1', decision: 'deny' });
    await page.settle();

    page.state.sessions = [];
    page.state.pendingApprovals = [];
    await page.tick();
    assert.match(sessions.textContent!, /No agent tab groups yet/);
    assert.equal(approvals.children.length, 0);
    page.state.sessions = [session('d', 1)];
    await page.tick();
    assert.doesNotMatch(sessions.textContent!, /No agent tab groups yet/);
  });
}

test('side panel: the workflows, the userscripts and the log keep their elements, and show what has changed', async () => {
  const page = await openPage('sidepanel', { health: 'connected', paired: true });
  const { document } = page.window;
  const script = (enabled: boolean) => ({ id: 'u1', name: 'Hide banners', enabled, matches: ['*://*/*'], matchesCurrentTab: false });
  const entry = (id: string, tool: string) => ({ id, ts: 1, agentName: 'agent', tool, domain: '', status: 'ok', durationMs: 5 });
  page.state.workflows = [{ id: 'w1', name: 'checkout', stepCount: 2 }];
  page.state.userscripts = [script(false)];
  page.state.auditLog = [entry('1', 'read_page')];
  await page.tick();
  const run = document.querySelector<HTMLElement>('#sp-workflows button')!;
  const box = document.querySelector<HTMLInputElement>('#sp-userscripts input')!;
  const line = document.querySelector('#sp-audit .nsm-row')!;

  run.focus();
  page.state.workflows = [{ id: 'w1', name: 'checkout', stepCount: 3, leftOut: 1 }];
  page.state.userscripts = [script(true)];
  page.state.auditLog = [entry('2', 'navigate'), entry('1', 'read_page')];
  await page.tick();
  assert.equal(document.activeElement, run);
  assert.match(document.getElementById('sp-workflows')!.textContent!, /Steps: 3 · secrets left out: 1/);
  assert.ok(box.isConnected);
  assert.equal(box.checked, true);
  assert.equal(document.querySelectorAll('#sp-audit .nsm-row')[1], line);

  box.click();
  assert.deepEqual(page.sent.at(-1), { type: 'UI_USERSCRIPT_ACTION', payload: { action: 'toggle', scriptId: 'u1', enabled: false } });
  await page.settle();
  page.state.userscripts = [script(true)];
  await page.tick();
  assert.equal(box.checked, true, 'the switch shows what is saved');
});

test('sidepanel: a recorded flow, a script and the history are deleted only after a question', async () => {
  const page = await openPage('sidepanel', { health: 'connected', paired: true });
  const { document } = page.window;
  page.state.workflows = [{ id: 'w1', name: 'checkout', stepCount: 2 }];
  page.state.schedules = [{ id: 'sc1', workflowId: 'w1' }];
  page.state.userscripts = [{ id: 'u1', name: 'Hide banners', enabled: true, matches: ['*://*/*'] }];
  await page.tick();
  const asked: string[] = [];
  const press = async (selector: string, answer: boolean) => {
    page.window.confirm = (text) => (asked.push(text ?? ''), answer);
    page.sent.length = 0;
    document.querySelector<HTMLElement>(selector)!.click();
    await page.settle();
    return page.sent.map((m) => m.type).filter((type) => type !== 'UI_GET_STATE');
  };
  for (const [button, message] of [['#sp-workflows .danger', 'UI_WORKFLOW_ACTION'], ['#sp-userscripts .danger', 'UI_USERSCRIPT_ACTION'], ['#sp-clear-audit', 'UI_CLEAR_AUDIT_LOG']]) {
    assert.deepEqual(await press(button, false), [], button);
    assert.deepEqual(await press(button, true), [message], button);
  }
  assert.deepEqual(asked.filter((_, i) => i % 2 === 0), ['Delete "checkout" and its schedules?', 'Delete "Hide banners"?', 'Clear the whole history?']);
});

test('popup: the address a person has typed stays until it is saved', async () => {
  const page = await openPage('popup');
  const input = page.window.document.getElementById('bridge-url') as HTMLInputElement;
  assert.equal(input.value, 'ws://127.0.0.1:18991/extension');
  input.focus();
  input.value = 'ws://127.0.0.1:19500/extension';
  // Tab takes the focus to the Reconnect button.
  page.window.document.getElementById('btn-reconnect')!.focus();
  await page.tick();
  assert.equal(input.value, 'ws://127.0.0.1:19500/extension');
  await page.become({ url: 'ws://127.0.0.1:19600/extension' });
  assert.equal(input.value, 'ws://127.0.0.1:19600/extension');
});

for (const [name, button, part] of [['popup', '[data-preset=autopilot]', 'POPUP_SET_PERMISSION_MODE'], ['sidepanel', '#sp-rec-toggle', 'UI_WORKFLOW_ACTION']] as const) {
  test(`${name}: an action that failed says why, until the next one works`, async () => {
    const page = await openPage(name, { health: 'connected', paired: true });
    const { document, chrome } = page.window as unknown as { document: Document; chrome: { runtime: { sendMessage(m: { type: string }): Promise<unknown> } } };
    const real = chrome.runtime.sendMessage;
    const press = async () => {
      document.querySelector<HTMLElement>(button)!.click();
      await page.settle();
      return document.getElementById('page-error')!.textContent;
    };
    chrome.runtime.sendMessage = async (message) => (message.type === part ? { ok: false, error: 'Chrome did not save this' } : real(message));
    assert.equal(await press(), 'Chrome did not save this');
    await page.tick();
    assert.equal(document.getElementById('page-error')!.textContent, 'Chrome did not save this', 'a redraw must not take it away');
    chrome.runtime.sendMessage = real;
    assert.equal(await press(), '');
  });
}

for (const [name, button] of [['popup', '#btn-kill-all'], ['sidepanel', '#sp-kill']] as const) {
  test(`${name}: "Stop all" says what became of the schedules, until the next action`, async () => {
    const page = await openPage(name, { health: 'connected', paired: true });
    const { document, chrome } = page.window as unknown as { document: Document; chrome: { runtime: { sendMessage(m: { type: string }): Promise<unknown> } } };
    const real = chrome.runtime.sendMessage;
    const press = async () => {
      document.querySelector<HTMLElement>(button)!.click();
      await page.settle();
      await page.tick();
      return document.querySelector('[role="status"].nsm-window-note')?.textContent;
    };
    chrome.runtime.sendMessage = async (message) => (message.type === 'UI_EMERGENCY_STOP' ? { ok: true, note: 'Schedules paused: 2.', error: '' } : real(message));
    assert.equal(await press(), 'Schedules paused: 2.');
    chrome.runtime.sendMessage = real;
    assert.equal(await press(), '');
  });
}

test('popup: "New group" and "Test cursor" do what they say or tell why not', async () => {
  const page = await openPage('popup', { health: 'connected', paired: true });
  const { document, chrome } = page.window as unknown as { document: Document; chrome: { tabs: object } };
  const press = async (id: string) => {
    document.getElementById(id)!.click();
    await page.settle();
    return document.getElementById('page-error')!.textContent;
  };
  assert.equal(await press('btn-create-group'), '');
  assert.ok(page.sent.some(({ type }) => type === 'UI_NEW_GROUP'));

  const shown: { label: string }[] = [];
  Object.assign(chrome.tabs, { query: async () => [{ id: 1 }], sendMessage: async () => Promise.reject(new Error('Could not establish connection.')) });
  assert.match((await press('btn-test-cursor'))!, /does not reach this page/);
  Object.assign(chrome.tabs, { sendMessage: async (_: number, message: { label: string }) => void shown.push(message) });
  assert.equal(await press('btn-test-cursor'), '');
  assert.equal(shown[0].label, 'Test cursor');
});

for (const name of ['popup', 'sidepanel'] as const) {
  test(`${name}: says when the extension does not answer, until it does`, async () => {
    const page = await openPage(name, { health: 'connected', paired: true });
    const { document, chrome } = page.window as unknown as { document: Document; chrome: { runtime: { sendMessage: unknown } } };
    const real = chrome.runtime.sendMessage;
    const error = async (sendMessage: unknown) => {
      chrome.runtime.sendMessage = sendMessage;
      await page.tick();
      return document.getElementById('page-error')!.textContent;
    };
    assert.match((await error(() => Promise.reject(new Error('Receiving end does not exist'))))!, /does not answer.*chrome:\/\/extensions/);
    assert.equal(await error(real), '');
  });
}

test('popup: each mode says what it allows, also after a redraw, and a screen reader hears which one is chosen', async () => {
  const page = await openPage('popup', { health: 'connected', paired: true });
  const modes = () => [...page.window.document.querySelectorAll<HTMLElement>('#perm-segmented [data-preset]')];
  await page.tick();
  assert.match(modes()[2].title, /banks are open/);
  assert.deepEqual(modes().map((b) => b.getAttribute('aria-pressed')), ['true', 'false', 'false']);
  Object.assign(page.state, { permissionMode: 'autopilot' });
  await page.tick();
  assert.deepEqual(modes().map((b) => b.getAttribute('aria-pressed')), ['false', 'false', 'true']);
});
