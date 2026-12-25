import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test, { beforeEach } from 'node:test';
import { openExtensionPage } from './extension-page.ts';
import { settle, startWorker } from './worker.ts';

/** The tabs that a debugger or a script came to. */
const touched: number[] = [];
const worker = await startWorker(({ fake }) => {
  const { attach } = fake.debugger;
  fake.debugger.attach = async (target) => {
    touched.push(target.tabId);
    await attach(target);
  };
  fake.scripting.executeScript = (async ({ target }: { target: { tabId: number } }) => {
    touched.push(target.tabId);
    return [];
  }) as never;
});
const { ask, answer, call, questions, tabs, toPages, addTab, closeWindow } = worker;

const windows = () => [...tabs.values()].filter((t) => t.url === 'chrome-extension://self/approval.html');
const preset = (name: string) => ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: name } });
const mail = addTab({ active: true, url: 'https://mail.example/', title: 'Mail' }).id as number;
await preset('autopilot');
const open = async (session: string) => (await call(session, 'tabs_create_mcp')).createdTabId as number;
const [mine, other] = [await open('mine'), await open('other')];
/** A call that needs the person's answer. */
const risky = (session = 'mine', tabId = mine) =>
  call(session, 'javascript_tool', { tabId, text: '1' }).then(() => 'allowed', (err: Error) => err.message);
const asked = async (count: number) => {
  for (let i = 0; i < 20 && questions().length < count; i++) await settle();
  assert.equal(questions().length, count);
};

beforeEach(async () => {
  await preset('strict_ask');
  touched.length = 0;
  toPages.length = 0;
});

test('one window shows the whole queue, and it is gone before the last call goes on', async () => {
  const first = risky();
  await asked(1);
  const [shown] = windows();
  assert.ok(worker.fake.windows.get(shown.windowId), 'it is a window of its own');
  assert.equal((await worker.fake.windows.get(shown.windowId)).focused, true);
  const second = risky('other', other);
  await asked(2);
  await worker.fire('windows.onRemoved', 50);
  assert.equal(questions().length, 2, 'another window of the person says nothing');
  assert.deepEqual(windows().map((t) => t.id), [shown.id]);
  await answer('allow_once');
  assert.equal(await first, 'allowed');
  assert.equal(windows().length, 1, 'one question is still open');
  await answer('deny');
  assert.match(await second.finally(() => assert.equal(windows().length, 0)), /User denied/);
});

test('closing the window refuses what is in it, and the next question opens a new one', async () => {
  const calls = [risky(), risky('other', other)];
  await asked(2);
  await closeWindow(windows()[0].windowId);
  for (const result of await Promise.all(calls)) assert.match(result, /PermissionDeniedError.*\(deny\)/);
  assert.deepEqual([questions(), windows()], [[], []]);
  const next = risky();
  await asked(1);
  assert.equal(windows().length, 1);
  await answer('allow_once');
  assert.equal(await next, 'allowed');
});

/** What a script in the page sends. */
const fromPage = (message: { type: string; [field: string]: unknown }) =>
  Promise.race([ask(message, { url: 'https://a.example/', tab: tabs.get(mine) }), settle().then(() => 'no handler')]);

test('from a page a question can be refused and its window brought to the front, never allowed', async () => {
  const waiting = risky();
  await asked(1);
  const [{ requestId }] = questions();
  for (const type of ['PERMISSION_PROMPT_RESPONSE', 'UI_RESOLVE_APPROVAL'])
    for (const decision of ['allow_once', 'allow_hour', 'allow_session', 'allow_domain']) await fromPage({ type, requestId, decision });
  assert.equal(questions().length, 1, 'still open');

  const [{ windowId }] = windows();
  await worker.fake.windows.update(1, { focused: true });
  await fromPage({ type: 'PERMISSION_PROMPT_SHOW' });
  assert.equal((await worker.fake.windows.get(windowId)).focused, true);
  assert.equal(windows().length, 1, 'the same window');

  assert.deepEqual(await fromPage({ type: 'PERMISSION_PROMPT_DENY', requestId, decision: 'allow_once' }), { ok: true });
  assert.match(await waiting, /User denied/);
  await fromPage({ type: 'PERMISSION_PROMPT_SHOW' });
  assert.equal(windows().length, 0, 'no question, no window');
});

test('the click that comes right after "Show the question" answers nothing: the window hears of it before it comes to the front', async (t) => {
  const waiting = risky();
  await asked(1);
  const page = await openExtensionPage('approval', { reply: (message) => ask(message) });
  let ms = 20_000;
  t.mock.method(page.window.performance, 'now', () => ms);
  const allow = async () => {
    [...page.document.querySelectorAll('button')].find((b) => b.textContent === 'Allow once')!.click();
    await page.settle();
    return questions().length;
  };
  const { toExtension, fake } = worker;
  await fake.windows.update(1, { focused: true });
  const before = toExtension.length;
  const { update } = fake.windows;
  t.mock.method(fake.windows, 'update', async (id: number, change: chrome.windows.UpdateInfo) => {
    for (const message of toExtension.slice(before)) await page.receive(message);
    return update(id, change);
  });

  await fromPage({ type: 'PERMISSION_PROMPT_SHOW' });
  ms += 150;
  assert.equal(await allow(), 1);
  ms += 400;
  assert.equal(await allow(), 0);
  assert.equal(await waiting, 'allowed');
});

test('the panel in the page opens the window that could not open with the question', async () => {
  const { create } = worker.fake.windows;
  worker.fake.windows.create = async () => { throw new Error('No window'); };
  const waiting = risky();
  await asked(1);
  worker.fake.windows.create = create;
  await fromPage({ type: 'PERMISSION_PROMPT_SHOW' });
  assert.equal(windows().length, 1);
  await answer('allow_once');
  assert.equal(await waiting, 'allowed');
});

test('an answer in the page or the popup closes the window, and a second answer changes nothing', async () => {
  for (const type of ['PERMISSION_PROMPT_DENY', 'UI_RESOLVE_APPROVAL']) {
    const waiting = risky();
    await asked(1);
    const [{ requestId }] = questions();
    assert.deepEqual(await ask({ type, requestId, decision: 'deny' }), { ok: true });
    assert.deepEqual(await ask({ type: 'UI_RESOLVE_APPROVAL', requestId, decision: 'allow_once' }), { ok: false });
    assert.match(await waiting, /User denied/);
    assert.equal(windows().length, 0);
  }
});

test('an answer given while the window still opens leaves no window behind', async () => {
  const { create } = worker.fake.windows;
  const { promise: slow, resolve } = Promise.withResolvers<void>();
  worker.fake.windows.create = async (options) => slow.then(() => create(options));
  const waiting = risky();
  await asked(1);
  await answer('allow_once');
  resolve();
  assert.equal(await waiting, 'allowed');
  worker.fake.windows.create = create;
  assert.equal(windows().length, 0);
});

test('without a window the question is still asked everywhere else', async () => {
  const { create } = worker.fake.windows;
  worker.fake.windows.create = async () => { throw new Error('No window'); };
  const waiting = risky();
  await asked(1);
  assert.ok(toPages.some((m) => m.message.type === 'SHOW_PERMISSION_PROMPT'));
  await answer('allow_once');
  assert.equal(await waiting, 'allowed');
  worker.fake.windows.create = create;
});

test('an emergency stop closes the window', async () => {
  const waiting = risky();
  await asked(1);
  await ask({ type: 'UI_EMERGENCY_STOP' });
  assert.match(await waiting, /CancelledError|stopped/i);
  assert.equal(windows().length, 0);
});

test('no tool sees the window, touches it or takes it for the page of the person', async () => {
  const waiting = risky('other', other);
  await asked(1);
  await preset('autopilot');
  const [{ id: tabId, windowId }] = windows() as { id: number; windowId: number }[];
  Object.assign(tabs.get(tabId) as object, { title: 'Not Simple MCP' });
  touched.length = 0;
  toPages.length = 0;

  for (const [tool, args] of [
    ['computer', { action: 'left_click', coordinate: [10, 10] }],
    ['computer', { action: 'key', text: 'Enter' }],
    ['computer', { action: 'screenshot' }],
    ['capture_page', {}],
    ['read_page', {}],
    ['find', { query: 'Allow' }],
    ['smart_act', { instruction: 'click Allow' }],
    ['form_input', { selector: 'button', value: 'x' }],
    ['javascript_tool', { text: 'document.querySelector("button").click()' }],
    ['inspect_element', { selector: 'button' }],
    ['navigate', { url: 'https://a.example/' }],
    ['resize_window', { width: 500, height: 500 }],
    ['pick_from_page', {}],
    ['workflow_recorder', { action: 'start', name: 'w' }],
    ['request_user_tab', {}],
    ['tabs_manage_mcp', { action: 'adopt_tab' }],
    ['tabs_manage_mcp', { action: 'close_tabs' }],
    ['navigate', { url: 'chrome-extension://self/approval.html', tabId: mine }],
    ['tabs_create_mcp', { url: 'chrome-extension://self/approval.html' }],
  ] as [string, object][]) {
    await assert.rejects(call('mine', tool, { tabId, ...args }), /SecurityBlockedError|TabConfinementError/, `${tool} ${JSON.stringify(args)}`);
  }
  assert.ok(!touched.includes(tabId) && !toPages.some((m) => m.tabId === tabId), 'nothing reached it');

  for (const [tool, args] of [
    ['chrome_context', { action: 'list_all_tabs' }],
    ['chrome_context', { action: 'list_all_tabs', query: 'simple' }],
    ['semantic_tab_search', { query: 'simple', scope: 'all_tabs' }],
    ['tabs_context_mcp', {}],
  ] as const) {
    assert.doesNotMatch(JSON.stringify(await call('mine', tool, args)), new RegExp(`approval|\\b(${tabId}|${windowId})\\b`), tool);
  }
  // It is the active tab of the focused window now, and its title fits the hint.
  for (const args of [{}, { hint: 'simple' }]) {
    const shared = call('mine', 'request_user_tab', args);
    await settle();
    const question = questions().at(-1);
    assert.equal(question?.tabId, mail);
    await ask({ type: 'UI_RESOLVE_APPROVAL', requestId: question?.requestId, decision: 'deny' });
    await assert.rejects(shared, /TabShareDeclinedError/);
    toPages.length = 0;
  }

  assert.equal(questions().length, 1, 'the question is still open');
  await answer('deny');
  assert.match(await waiting, /User denied/);
});

test('no site can open or frame the pages of the extension', () => {
  const manifest = JSON.parse(readFileSync('extension-src/manifest.json', 'utf8'));
  assert.equal(manifest.web_accessible_resources, undefined);
  assert.ok(existsSync('extension-src/approval.html'));
});

const question = (requestId: string, agentName = 'Research') => ({
  requestId, agentName, toolName: 'computer', domain: 'shop.example', riskTier: 'sensitive', summary: 'Click “Pay”', detailPreview: '',
});

test('the page says who wants what where, ignores a click that was meant for something else, and sends the answer', async (t) => {
  let pendingApprovals = [question('r1')];
  const page = await openExtensionPage('approval', { reply: ({ type }) => (type === 'UI_GET_STATE' ? { version: '1', pendingApprovals } : { ok: true }) });
  const now = t.mock.method(page.window.performance, 'now', () => 10_000);
  const cards = () => [...page.document.querySelectorAll('[role=group]')] as HTMLElement[];
  const buttons = () => [...page.document.querySelectorAll('button')];
  const answers = () => page.sent.filter((m) => m.type === 'UI_RESOLVE_APPROVAL').map(({ requestId, decision }) => [requestId, decision]);

  pendingApprovals = [question('r2')];
  await page.receive({ type: 'APPROVAL_QUEUE_UPDATED' });
  assert.equal(cards()[0].ariaLabel, 'Research wants to use computer');
  for (const text of ['shop.example', 'Click “Pay”']) assert.ok(cards()[0].textContent?.includes(text));
  assert.match(page.document.body.textContent ?? '', /Closing this window refuses/);
  assert.notEqual(page.document.activeElement?.tagName, 'BUTTON', 'a key pressed now answers nothing');
  buttons()[0].click();
  assert.deepEqual(answers(), []);

  now.mock.mockImplementation(() => 10_600);
  buttons()[1].focus();
  await page.tick();
  assert.equal(page.document.activeElement?.textContent, 'Deny', 'an unchanged queue keeps the focus');
  buttons()[1].click();
  await page.settle();
  assert.deepEqual(answers(), [['r2', 'deny']]);

  assert.equal(page.isClosed(), false);
  pendingApprovals = [];
  await page.tick();
  assert.equal(page.isClosed(), true, 'a window left behind by a restarted service worker closes itself');
});

test('the question window opens tall enough and keeps the answer buttons pinned at the bottom', async () => {
  let createdHeight = 0;
  const { create } = worker.fake.windows;
  worker.fake.windows.create = async (options) => {
    createdHeight = (options as { height?: number }).height ?? 0;
    return create(options);
  };
  const waiting = risky();
  await asked(1);
  worker.fake.windows.create = create;
  assert.ok(createdHeight >= 540, `window height ${createdHeight} < 540`);
  await answer('deny');
  await waiting;

  const page = await openExtensionPage('approval', {
    reply: ({ type }) => (type === 'UI_GET_STATE' ? { version: '1', pendingApprovals: [{ ...question('r1'), detailPreview: 'x\n'.repeat(200) }] } : { ok: true }),
  });
  const foot = page.document.querySelector('.nsm-approval-foot');
  assert.ok(foot, 'buttons live inside .nsm-approval-foot');
  assert.ok(foot?.querySelector('.nsm-approval-btns'), 'answer buttons are inside .nsm-approval-foot');
  const css = readFileSync('extension-src/shared/design-system.css', 'utf8');
  assert.match(css, /\.nsm-approval-foot\s*\{[^}]*position:\s*sticky[^}]*bottom:\s*0/s);
  assert.match(css, /@media\s*\([^)]*max-height:\s*400px[^)]*\)[\s\S]*\.nsm-approval-foot\s*\{[^}]*position:\s*static/s);
  assert.match(css, /\.nsm-approval-btns\s+\.nsm-btn\s*\{[^}]*min-width:\s*0/s);
  const html = readFileSync('extension-src/approval.html', 'utf8');
  assert.match(html, /#approvals\s*>\s*\.nsm-approval-card:only-child\s*\{/);
  assert.match(html, /@media\s*\([^)]*max-height:\s*400px/);

  // "Deny" stands in the first row right beside "Allow once" (index 1, never lower than Allow once).
  const btnLabels = [...page.document.querySelectorAll('.nsm-approval-btns button')].map((b) => b.textContent);
  assert.equal(btnLabels[0], 'Allow once');
  assert.equal(btnLabels[1], 'Deny');
});

test('details of a question can be focused with the keyboard to scroll them', async () => {
  const page = await openExtensionPage('approval', {
    reply: ({ type }) => (type === 'UI_GET_STATE' ? { version: '1', pendingApprovals: [{ ...question('r1'), detailPreview: 'line\n'.repeat(50) }] } : { ok: true }),
  });
  const detail = page.document.querySelector('.nsm-approval-preview') as HTMLElement | null;
  assert.ok(detail);
  assert.equal(detail.tabIndex, 0);
  assert.equal(detail.getAttribute('tabindex'), '0');
  assert.equal(detail.getAttribute('role'), 'region');
  detail.focus();
  assert.equal(page.document.activeElement, detail);
});
