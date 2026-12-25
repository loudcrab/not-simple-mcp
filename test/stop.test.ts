import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { settle, startWorker } from './worker.ts';

type Params = Record<string, unknown>;
const never = () => new Promise<never>(() => {});

/** What the page was told over the debugger. */
let sent: { method: string; params: Params }[] = [];
/** Answers a command instead of `{}`: the page of a test. */
let page: (method: string, params: Params) => unknown = () => undefined;
/** Answers a script put into the page. */
let script: (name: string) => unknown = () => undefined;
let attached = 0;
let attach = async () => {};

const { ask, call, tabs, fire, toPages, questions } = await startWorker(({ fake }) => {
  fake.debugger.attach = async () => (attached++, attach());
  fake.debugger.sendCommand = (async (_target: object, method: string, params: Params) => {
    sent.push({ method, params });
    return (await page(method, params)) ?? {};
  }) as never;
  fake.scripting.executeScript = (async ({ func }: { func?: () => void }) => [{ result: await script(func?.name || '') }]) as never;
});

// Questions belong to other tests.
await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' });
await ask({ type: 'UI_UPDATE_SECURITY', settings: { enableInteractiveTabUi: true } });

const newTab = async (session: string) => (await call(session, 'tabs_create_mcp')).createdTabId as number;
const methods = () => sent.map((c) => c.method);
const told = (method: string) => sent.filter((c) => c.method === method);
const js = (text: string, tabId?: number) => ({ tool: 'javascript_tool', arguments: { text, ...(tabId ? { tabId } : {}) } });
const click = { tool: 'computer', arguments: { action: 'left_click', coordinate: [5, 5] } };
const batch = (session: string, tabId: number, steps: object[]) => call(session, 'browser_batch', { tabId, steps });
const opens = (tabId: number, message: string) => void fire('debugger.onEvent', { tabId }, 'Page.javascriptDialogOpening', { type: 'confirm', message });
const stopFromPage = (tabId: number) => ask({ type: 'STOP_AGENT_FROM_PAGE' }, { tab: tabs.get(tabId) });
type Steps = { status: string; result?: { status?: string } }[];

/** A page of which `code` never ends. */
const stuckIn = (code: string) => (method: string, params: Params) => (method === 'Runtime.evaluate' && params.expression === code ? never() : undefined);

beforeEach(() => {
  sent = [];
  page = () => undefined;
  script = () => undefined;
  attach = async () => {};
});

test('a dialog in the middle of a batch ends it with what was done, and its answer does not wait in the queue', async () => {
  const tabId = await newTab('dialog');
  page = (method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') {
      opens(tabId, 'Delete all?');
      return never();
    }
    if (method === 'Page.handleJavaScriptDialog') void fire('debugger.onEvent', { tabId }, 'Page.javascriptDialogClosed', {});
    return undefined;
  };
  const out = await batch('dialog', tabId, [js('1'), click, js('2')]);
  assert.deepEqual((out.results as Steps).map((r) => [r.status, r.result?.status]), [['ok', undefined], ['ok', 'dialog_open']]);
  assert.deepEqual((out.dialog as { message: string }).message, 'Delete all?');
  assert.deepEqual(told('Runtime.evaluate').map((c) => c.params.expression), ['1']);

  await assert.rejects(call('dialog', 'computer', { tabId, action: 'key', text: 'a' }), /DialogOpenError: .*Delete all\?/);
  await call('dialog', 'handle_dialog', { tabId, action: 'respond', accept: false });
  assert.deepEqual(told('Page.handleJavaScriptDialog').map((c) => c.params.accept), [false]);
  await call('dialog', 'javascript_tool', { tabId, text: '3' });
});

test('a dialog that opens after a step keeps the results of the batch too', async () => {
  const tabId = await newTab('late');
  page = (method) => {
    if (method === 'Runtime.evaluate') Object.assign(tabs.get(tabId) as object, { status: 'loading' });
    return undefined;
  };
  const running = batch('late', tabId, [js('1'), js('2')]);
  await settle();
  opens(tabId, 'Later');
  const out = await running;
  assert.equal((out.results as Steps).length, 1);
  assert.equal((out.dialog as { message: string }).message, 'Later');
});

test('a step on another tab of the batch that shows a dialog is refused at once, without a picture of it', async () => {
  const [a, b] = [await newTab('two'), await newTab('two')];
  await call('two', 'javascript_tool', { tabId: b, text: '0' });
  opens(b, 'On the other tab');
  sent = [];
  const out = await batch('two', a, [js('1'), js('2', b)]);
  assert.match(String((out.results as { error?: string }[])[1].error), /DialogOpenError: .*On the other tab/);
  assert.deepEqual(methods(), [...methods().filter((m) => m.endsWith('enable')), 'Emulation.setFocusEmulationEnabled', 'Runtime.evaluate', 'Runtime.releaseObjectGroup']);
});

test('a stop ends a real batch at once, frees the tab and leaves its queue', async () => {
  const tabId = await newTab('stopped');
  page = stuckIn('endless');
  const running = batch('stopped', tabId, [js('1'), js('endless'), js('3')]);
  const queued = call('stopped', 'javascript_tool', { tabId, text: '4' });
  await settle();
  const ends = Promise.all([running, queued].map((c) => assert.rejects(c, /CancelledError/)));
  await stopFromPage(tabId);
  await ends;
  assert.deepEqual(told('Runtime.evaluate').map((c) => c.params.expression), ['1', 'endless']);
  assert.equal(told('Runtime.terminateExecution').length, 1);
  await call('stopped', 'javascript_tool', { tabId, text: '5' });
});

test('"stop all" ends every session, and nothing attaches the debugger again', async () => {
  const [a, b] = [await newTab('one'), await newTab('other')];
  page = stuckIn('endless');
  const calls = [batch('one', a, [js('endless'), js('2')]), call('other', 'javascript_tool', { tabId: b, text: 'endless' })];
  const ends = Promise.all(calls.map((c) => assert.rejects(c, /CancelledError/)));
  await settle();
  const before = attached;
  await ask({ type: 'UI_EMERGENCY_STOP' });
  await ends;
  await settle();
  assert.equal(attached, before);
});

test('a page that never answers ends the call in time and frees the tab', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tabId = await newTab('stuck');
  await call('stuck', 'javascript_tool', { tabId, text: '0' });
  page = stuckIn('endless');
  const running = assert.rejects(call('stuck', 'javascript_tool', { tabId, text: 'endless' }), /TimeoutError: Runtime\.evaluate got no answer from the page in 90s/);
  const queued = call('stuck', 'javascript_tool', { tabId, text: '2' });
  await settle();
  t.mock.timers.tick(90_000);
  await running;
  await queued;
});

test('a dialog from before the agent came is named as a possible reason', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tabId = await newTab('before');
  page = never;
  const failed = assert.rejects(call('before', 'computer', { tabId, action: 'key', text: 'a' }), /dialog that was open before the agent came/);
  for (let i = 0; i < 12; i++) {
    await settle();
    t.mock.timers.tick(5000);
  }
  await failed;
});

test('a form that opens a dialog says so: the debugger is there before the page runs', async () => {
  const tabId = await newTab('form');
  script = (name) => {
    if (name !== 'fillControl') return true;
    // Chrome tells only a debugger that has asked for page events.
    if (told('Page.enable').length > 0) opens(tabId, 'Too long');
    return never();
  };
  const out = await call('form', 'form_input', { tabId, selector: '#name', value: 'x' });
  assert.equal(out.status, 'dialog_open');
});

test('a dialog policy works from the moment it is set', async () => {
  const tabId = await newTab('policy');
  const before = attached;
  await call('policy', 'handle_dialog', { tabId, action: 'set_policy', accept: true });
  assert.equal(attached, before + 1);
  opens(tabId, 'Sure?');
  await settle();
  assert.deepEqual(told('Page.handleJavaScriptDialog').map((c) => c.params.accept), [true]);
});

test('a stop while the debugger attaches does not open the address', async () => {
  const tabId = await newTab('nav');
  let refuse = () => {};
  attach = () => new Promise((_, reject) => (refuse = () => reject(new Error('No debugger on this page'))));
  const running = assert.rejects(call('nav', 'navigate', { tabId, url: 'https://b.example/' }), /CancelledError/);
  await settle();
  await stopFromPage(tabId);
  refuse();
  await running;
  assert.equal(tabs.get(tabId)?.url, 'about:blank');
});

test('a stopped picture of an element gives the page its background back', async () => {
  const tabId = await newTab('shot');
  script = (name) => (name === 'measureElement' ? { x: 0, y: 0, width: 10, height: 10 } : name === 'pixelRatio' ? 1 : true);
  page = (method) => {
    if (method === 'Page.getLayoutMetrics') {
      return { cssVisualViewport: { clientWidth: 100, clientHeight: 100, pageX: 0, pageY: 0, scale: 1 }, visualViewport: { clientWidth: 100 }, cssContentSize: { width: 100, height: 100 } };
    }
    return method === 'Page.captureScreenshot' ? never() : undefined;
  };
  const running = assert.rejects(call('shot', 'capture_page', { tabId, mode: 'element', selector: '#a', omitBackground: true }), /CancelledError/);
  await settle();
  assert.equal(told('Page.captureScreenshot').length, 1);
  await stopFromPage(tabId);
  await running;
  assert.deepEqual(told('Emulation.setDefaultBackgroundColorOverride').map((c) => 'color' in c.params), [true, false]);

  const again = assert.rejects(call('shot', 'capture_page', { tabId, mode: 'element', selector: '#a', omitBackground: true }), /CancelledError/);
  await settle();
  const before = attached;
  await fire('debugger.onDetach', { tabId }, 'canceled_by_user');
  await stopFromPage(tabId);
  await again;
  assert.equal(attached, before, 'without the debugger there is nothing to give back');
});

test('dismiss ends a question on the page, it does not wait for its answer', async () => {
  const tabId = await newTab('ask');
  const question = call('ask', 'tab_ui_overlay', { tabId, action: 'ask', title: 'Which one?' });
  await settle();
  assert.ok(toPages.some((m) => m.tabId === tabId && m.message.type === 'TAB_UI_SHOW_ASK'));
  await call('ask', 'tab_ui_overlay', { tabId, action: 'dismiss', target: 'ask' });
  assert.equal((await question).status, 'dismissed');
});

test('a click that failed after the button went down is not repeated by the page', async () => {
  const tabId = await newTab('double');
  const scripts: string[] = [];
  script = (name) => (scripts.push(name), name === 'dispatchMouse' || undefined);
  page = (method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased' && params.clickCount === 2) throw new Error('gone');
    return undefined;
  };
  await assert.rejects(call('double', 'computer', { tabId, action: 'double_click', coordinate: [5, 5] }), /gone/);
  assert.equal(scripts.includes('dispatchMouse'), false);

  page = (method) => {
    if (method === 'Input.dispatchMouseEvent') throw new Error('no input here');
    return undefined;
  };
  await call('double', 'computer', { tabId, action: 'left_click', coordinate: [5, 5] });
  assert.equal(scripts.filter((s) => s === 'dispatchMouse').length, 1, 'before the press the page may still do it');
});

test('a stop ends parallel_extract while a page is read', async () => {
  await newTab('extract');
  script = (name) => (name === 'extractStructured' ? never() : true);
  const running = call('extract', 'parallel_extract', { urls: ['https://a.example/1', 'https://a.example/2'], concurrency: 1 });
  const ended = running.then((out) => out, (err) => err);
  await new Promise((r) => setTimeout(r, 400));
  const own = [...tabs.values()].find((tab) => tab.url === 'https://a.example/1');
  assert.ok(own, 'the first page is open');
  await stopFromPage(own.id as number);
  const started = Date.now();
  await ended;
  assert.ok(Date.now() - started < 1000);
  assert.equal([...tabs.values()].some((tab) => tab.url?.startsWith('https://a.example/')), false, 'the second page was not opened');
});

test('a question that a stop ended is in the log as refused', async () => {
  const tabId = await newTab('asked');
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'strict_ask' });
  const running = assert.rejects(call('asked', 'javascript_tool', { tabId, text: '1' }), /CancelledError/);
  await settle();
  assert.equal(questions().length, 1);
  await ask({ type: 'UI_EMERGENCY_STOP' });
  await running;
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' });
  const { auditLog } = await ask({ type: 'UI_GET_AUDIT_LOG', sessionId: 'asked' });
  const [last] = auditLog as { tool: string; status: string; decision: string }[];
  assert.deepEqual([last?.tool, last?.status, last?.decision], ['javascript_tool', 'denied', 'cancelled']);
});

test('a stop just before a question to the person ends the call as cancelled and takes the question down', async (t) => {
  for (const [tool, args, shown, hidden] of [
    ['pick_from_page', { mode: 'element' }, 'NSM_START_PICKER', 'NSM_STOP_PICKER'],
    ['tab_ui_overlay', { action: 'ask', title: 'Which one?' }, 'TAB_UI_SHOW_ASK', 'TAB_UI_DISMISS'],
  ] as const) {
    const tabId = await newTab(`early ${tool}`);
    toPages.length = 0;
    const { update } = chrome.tabs;
    const focus = t.mock.method(chrome.tabs, 'update', async (...given: Parameters<typeof update>) => {
      await stopFromPage(tabId);
      return update(...given);
    });
    const ended = await call(`early ${tool}`, tool, { tabId, ...args }).then(({ status }) => String(status), String);
    assert.match(ended, /cancelled/i, tool);
    focus.mock.restore();
    await settle();
    const last = toPages.map(({ message }) => message.type).findLast((type) => type === shown || type === hidden);
    assert.notEqual(last, shown, `${tool} is still on the page`);
  }
});

test('a stop between key down and key up lets go of the key', async () => {
  const tabId = await newTab('key');
  const types = () => told('Input.dispatchKeyEvent').map(({ params }) => params.type);
  page = (method, params) => {
    if (method === 'Input.dispatchKeyEvent' && params.type === 'rawKeyDown') void stopFromPage(tabId);
    return undefined;
  };
  await assert.rejects(call('key', 'computer', { tabId, action: 'key', text: 'ArrowDown', repeat: 3 }), /CancelledError/);
  await settle();
  assert.deepEqual(types(), ['rawKeyDown', 'keyUp']);
});
