import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { openExtensionPage } from './extension-page.ts';
import { executeIn, type Injection, openPage } from './page.ts';
import { installCanvas, Screen } from './screen.ts';
import { settle, startWorker } from './worker.ts';

/** Typed by the person. Nothing here looks like a secret, and it changes its look when it is encoded. */
const VALUE = 'Zoë & 77/quiet lamp';
/** The same as CSS or a script of the page writes it. */
const CAPITALS = VALUE.toUpperCase();
const FORMS = [
  VALUE,
  encodeURIComponent(VALUE),
  encodeURI(VALUE),
  new URLSearchParams({ a: VALUE }).toString().slice(2),
  Buffer.from(VALUE).toString('base64').replace(/=+$/, ''),
  'quiet lamp',
  // An answer that is cut to a length can end in the middle of the value.
  'Zoë & 7',
  encodeURIComponent('Zoë & 7'),
  encodeURIComponent(CAPITALS),
];
/** In capitals or small letters: a person reads the same in both. */
const formsIn = (what: unknown) => {
  const text = (JSON.stringify(what) ?? '').toUpperCase();
  return FORMS.filter((form) => text.includes(JSON.stringify(form).slice(1, -1).toUpperCase()));
};
const assertNoLeak = (what: unknown, where: string) => assert.deepEqual(formsIn(what), [], `${where} has the value: ${JSON.stringify(what)?.slice(0, 300)}`);

const SITE = 'https://bank.example';
const HTML = `<main><h1>Sign in to the bank</h1>
  <form id="login"><label for="f1">Memorable phrase</label><input id="f1" name="f1"><input id="twin" name="shown"><input id="city" value="Oslo">
  <textarea id="note">about</textarea><button id="go">Go</button></form>
  <p id="echo">nothing</p><p id="cut"></p><a id="cutlink">Far</a><a id="link" href="/next">Next</a><img id="pic" alt="Logo" src="/logo.png"><input id="off" disabled><input id="box" type="checkbox"></main>`;

let page: ReturnType<typeof openPage>;
let events: string[];
let styles: string[][];
/** What the page asks before it lets anybody leave. */
let unsaved = '';
const commands: { tabId: number; method: string; params?: object }[] = [];
const screen = new Screen();
installCanvas();

const worker = await startWorker(({ fake, addTab, documentOf, tabs }) => {
  fake.scripting.executeScript = (async ({ target, ...injection }: Injection) => {
    if (!tabs.has(target.tabId)) throw new Error(`No tab with id: ${target.tabId}`);
    if (target.documentIds && !target.documentIds.includes(documentOf(target.tabId))) throw new Error('No document with this id');
    return executeIn(page, injection);
  }) as never;
  fake.tabs.create = async (props) => ({ ...addTab({ ...props, url: `${SITE}/login` }) });
  fake.debugger.sendCommand = (async ({ tabId }: { tabId: number }, method: string, params?: object) => {
    commands.push({ tabId, method, params });
    if (method === 'Page.getLayoutMetrics') return screen.layoutMetrics();
    if (method === 'Page.captureScreenshot') return { data: Buffer.from(screen.capture({})).toString('base64') };
    if (method === 'Page.navigate' && unsaved) await fire('debugger.onEvent', { tabId }, 'Page.javascriptDialogOpening', { type: 'beforeunload', message: unsaved });
    if (method === 'Debugger.setBreakpointByUrl') return { breakpointId: 'b1', locations: [{}] };
    if (method === 'Runtime.evaluate') return { result: { type: 'string', value: 'from the page' } };
    return {};
  }) as never;
});
const { ask, call, tabs, areas, toExtension, toPages, notifications, fire, showPage, closeWindow, documentOf, fake } = worker;
const inPage = (selector: string) => page.document.querySelector(selector) as HTMLInputElement;
const windowTabs = () => [...tabs.values()].filter((t) => t.url?.includes('protected-input.html'));
const cdp = (method: string, params: object) => fire('debugger.onEvent', { tabId }, method, params);

let session = 0;
let me = '';
let tabId = 0;
/** What the agent or anybody else could get hold of. */
const everything = () => ({ areas, toExtension, toPages, notifications: [...notifications.values()], commands });

await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot' } });
beforeEach(async () => {
  page = openPage(HTML, `${SITE}/login`, undefined, { bare: true });
  events = [];
  unsaved = '';
  styles = [];
  for (const type of ['input', 'change']) inPage('#f1').addEventListener(type, () => events.push(`${type} ${inPage('#f1').value === VALUE}`));
  // jsdom drops this property without a word.
  const style = page.window.CSSStyleDeclaration.prototype;
  const { setProperty } = style;
  const dotted = new Set<CSSStyleDeclaration>();
  style.setProperty = function (name, value, priority) {
    styles.push([name, String(value), String(priority)]);
    if (name === '-webkit-text-security') dotted.add(this);
    setProperty.call(this, name, value, priority);
  };
  const styleOf = page.window.getComputedStyle.bind(page.window);
  page.window.getComputedStyle = (el: Element) =>
    Object.assign(styleOf(el), { webkitTextSecurity: dotted.has((el as HTMLElement).style) ? 'disc' : 'none' });
  for (const list of [commands, toPages, toExtension]) list.length = 0;
  for (const id of [...tabs.keys()]) {
    tabs.delete(id);
    await fire('tabs.onRemoved', id, {});
  }
  me = `agent${++session}`;
  tabId = (await call(me, 'tabs_create_mcp')).createdTabId as number;
});

/** The agent asks, and the window with the form opens. */
async function askForValue(args: object = { selector: '#f1' }) {
  const result = call(me, 'protected_input', { tabId, ...args }).then((out) => out, (err: Error) => err.message);
  for (let i = 0; i < 20 && windowTabs().length === 0; i++) await settle();
  const [shown] = windowTabs();
  assert.ok(shown, `no window: ${await Promise.race([result, settle().then(() => 'waiting')])}`);
  const form = await openExtensionPage('protected-input', {
    search: new URL(shown.url as string).search,
    reply: (message) => ask(message, { url: shown.url }),
    executeScript: (injection) => fake.scripting.executeScript(...([injection] as unknown as [])),
  });
  const text = (id: string) => form.document.getElementById(id)?.textContent ?? '';
  const submit = async (value: string) => {
    (form.document.getElementById('value') as HTMLInputElement).value = value;
    form.document.getElementById('form')?.dispatchEvent(new form.window.Event('submit', { cancelable: true }));
    await form.settle();
  };
  return { result, form, text, submit, windowId: shown.windowId, search: new URL(shown.url as string).search };
}
const fillIn = async (args?: object) => {
  const { submit, result, form } = await askForValue(args);
  await submit(VALUE);
  assert.deepEqual(Object.keys((await result) as object).sort(), ['note', 'status']);
  return form;
};

test('the value goes into the field and nowhere else', async () => {
  const { result, form, text, submit } = await askForValue();
  assert.equal(text('site'), SITE);
  assert.match(text('text'), new RegExp(`${me}|Not Simple`));
  assert.equal(text('label'), 'Memorable phrase');
  assert.equal(form.document.activeElement?.id, 'value');
  await submit(VALUE);
  const out = (await result) as { status: string };
  assert.equal(out.status, 'filled');
  assert.equal(inPage('#f1').value, VALUE);
  assert.deepEqual(events, ['input true', 'change true'], 'the page notices it as if it was typed');
  assert.equal(windowTabs().length, 0);

  assertNoLeak(out, 'the answer');
  assertNoLeak(form.sent, 'a message of the window');
  assert.equal((form.document.getElementById('value') as HTMLInputElement).value, '');
  await new Promise((r) => setTimeout(r, 700));
  assert.match(JSON.stringify(areas.local.nsmAuditLog), /protected_input/);
  assertNoLeak(everything(), 'storage, messages, notifications or debugger commands');
  assertNoLeak(await call(me, 'session_trace', { action: 'export_jsonl' }), 'the trace');
  assertNoLeak(await ask({ type: 'UI_GET_STATE' }), 'the state for popup and panel');
});

for (const [how, shown] of [['', VALUE], [' in capitals', CAPITALS]]) test(`no reading tool shows it${how}: not the field, not its copy, not a text or a component that repeats it`, async () => {
  await fillIn();
  inPage('#twin').value = shown;
  inPage('#echo').textContent = `Your phrase is ${shown}, right?`;
  for (const attr of ['aria-label', 'title', 'alt', 'placeholder', 'href', 'src']) {
    for (const selector of ['#link', '#pic', '#city', '#go']) inPage(selector).setAttribute(attr, `/next?q=${/href|src/.test(attr) ? encodeURIComponent(shown) : shown}`);
  }
  Object.assign(inPage('#f1'), { __reactFiber$x: { type: Object.assign(() => {}, { displayName: 'Field' }), memoizedProps: { now: shown, hint: `was ${shown}`, size: 4 } } });
  const filler = 'long '.repeat(22);
  inPage('#cut').textContent = `${filler}${shown}`;
  inPage('#cutlink').setAttribute('href', `/${'x'.repeat(100)}${encodeURIComponent(shown)}`);
  inPage('#cutlink').setAttribute('aria-label', `${filler}${shown}`);
  const readers: [string, object, RegExp][] = [
    ['read_page', { filter: 'all' }, /Oslo/],
    ['read_page', { filter: 'interactive' }, /Oslo/],
    ['get_page_text', {}, /Your phrase is/],
    ['extract_markdown', { mode: 'all' }, /Your phrase is/],
    ['find', { query: 'memorable phrase' }, /ref_/],
    ['find', { query: 'lamp' }, /"matchCount":0/],
    ['smart_act', { instruction: 'click Go', includeSnapshot: 'all' }, /left_click/],
    ['form_input', { selector: '#city', value: 'Bergen', includeSnapshot: 'all' }, /Bergen/],
    // Its component keeps the value under any name, so nothing of it is shown.
    ['inspect_element', { selector: '#f1' }, /"tagName":"input"(?!.*framework)/],
    ['inspect_element', { selector: '#twin' }, /twin/],
    ['inspect_element', { selector: '#echo' }, /Your phrase is/],
    ['a11y_seo_audit', {}, /issues|score/],
    ['page_annotate', { action: 'show' }, /annotated/],
    ['semantic_tab_search', { query: 'phrase' }, /Your phrase is/],
    ['tabs_context_mcp', {}, /bank/],
    ['gif_creator', { action: 'start_recording' }, /record/i],
    ['computer', { action: 'left_click', coordinate: [5, 5] }, /left_click/],
    ['gif_creator', { action: 'stop_recording' }, /stop|frame/i],
  ];
  for (const [tool, args, sees] of readers) {
    const out = await call(me, tool, ['semantic_tab_search', 'tabs_context_mcp'].includes(tool) ? args : { tabId, ...args }).catch((err: Error) => err.message);
    assert.match(JSON.stringify(out), sees, tool);
    assertNoLeak(out, tool);
  }
  for (const guess of [VALUE, CAPITALS]) await assert.rejects(call(me, 'wait_for', { tabId, text: guess, timeoutMs: 200 }), /timed out/);
  assertNoLeak(everything(), 'what these tools left behind');
});

test('what Chrome and DevTools say about its tab is checked as well', async () => {
  await fillIn();
  const listed = tabs.get(tabId)!;
  for (const shown of [VALUE, CAPITALS]) {
    listed.title = page.document.title = `Hello ${shown}`;
    listed.url = `${SITE}/login/${encodeURIComponent(shown)}`;
    const attributes = { title: shown, 'data-to': encodeURIComponent(shown) };
    await ask({ type: 'DEVTOOLS_SELECTION_UPDATED', tabId, selection: { ref: 'ref_0', tagName: 'b', attributes, framework: { props: { now: shown } } } });
    const answers: [string, object, RegExp][] = [
      ['tabs_context_mcp', {}, /Hello .*bank/],
      ['tabs_manage_mcp', { action: 'set_lifecycle', lifecycle: 'keep' }, /Hello .*bank/],
      ['chrome_context', { action: 'list_all_tabs' }, /Hello .*bank/],
      ['chrome_context', { action: 'list_all_tabs', query: 'hello' }, /Hello .*bank/],
      ['chrome_context', { action: 'list_all_tabs', query: 'lamp' }, /"tabs":\[\]/],
      ['semantic_tab_search', { query: 'hello' }, /Hello .*bank/],
      ['navigate', { tabId, url: `${SITE}/login#more` }, /bank.*Hello /],
      ['browser_batch', { tabId, steps: [{ tool: 'find', arguments: {} }] }, /"urlAtFailure":"[^"]*bank/],
      ['inspect_element', { tabId, fromDevTools: true }, /fromDevToolsCache/],
    ];
    for (const [tool, args, sees] of answers) {
      const out = await call(me, tool, args);
      assert.match(JSON.stringify(out), sees, tool);
      assertNoLeak(out, tool);
    }
  }
  // A page that does not answer leaves only its site in the list, and nothing else.
  const { executeScript } = fake.scripting;
  fake.scripting.executeScript = (async () => { throw new Error('The page hangs'); }) as never;
  const { tabs: unread } = (await call(me, 'tabs_context_mcp')) as { tabs: { tabId: number; title: string; url: string }[] };
  fake.scripting.executeScript = executeScript;
  assert.deepEqual(unread.map(({ tabId: id, title, url }) => [id, title, url]), [[tabId, '[REDACTED]', `${SITE}/[REDACTED]`]]);
});

/** The page shows the value in its title and its address, as a greeting or a search does. */
function repeatInTab(shown: string) {
  const url = `${SITE}/login/${encodeURIComponent(shown)}`;
  page.window.history.pushState(null, '', url);
  page.document.title = `Hello ${shown}`;
  return Object.assign(tabs.get(tabId)!, { title: page.document.title, url });
}

test('no tool gives out the title or the address of the tab with the value, and nothing keeps them', async () => {
  const listeners = new Map<string, (event: object) => void>();
  page.chrome.runtime.sendMessage = async (m) => void (await ask(m as { type: string }, { url: `${SITE}/login`, tab: tabs.get(tabId) }));
  const add = page.document.addEventListener;
  page.document.addEventListener = (type: string, listener: never) => void listeners.set(type, listener);
  /** What has the value, and what has lost more than the value. */
  const wrong = new Set<string>();
  const news = { id: '7', title: 'News', url: 'https://news.example/', filename: 'C:/news.pdf' };
  for (const shown of [VALUE, CAPITALS]) {
    await fillIn();
    const { title, url } = repeatInTab(shown);
    const filename = `C:/${encodeURIComponent(shown)}.pdf`;
    const found = async () => [{ id: '8', title, url, filename }, news];
    Object.assign(fake, { history: { search: found }, bookmarks: { search: found, getRecent: found, get: found }, downloads: { ...fake.downloads, search: found } });
    const look = async (tool: string, args: object, sees?: RegExp) => {
      const out = await call(me, tool, args).catch((err: Error) => err.message);
      const step = [tool, (args as { action?: string }).action, (args as { query?: string }).query].filter(Boolean).join(' ');
      if (formsIn(out).length) wrong.add(step);
      if (sees && !sees.test(JSON.stringify(out))) wrong.add(`${step}: ${JSON.stringify(out)}`);
    };
    await look('workflow_recorder', { action: 'start', tabId }, /"startUrl":"https:\/\/bank\.example\/login\//);
    for (const [type, selector] of [['click', '#go'], ['change', '#city'], ['keydown', '#city']]) listeners.get(type)?.({ isTrusted: true, target: inPage(selector), key: 'Enter' });
    await settle();
    await look('workflow_recorder', { action: 'list' });
    await look('workflow_recorder', { action: 'pause', tabId });
    page.window.history.pushState(null, '', `${url}/2`);
    tabs.get(tabId)!.url = `${url}/2`;
    await look('workflow_recorder', { action: 'resume', tabId });
    await look('workflow_recorder', { action: 'stop', tabId }, /"stepCount":[56],/);
    await look('workflow_recorder', { action: 'list' });
    for (const action of ['search_history', 'search_bookmarks', 'search_downloads']) {
      await look('chrome_context', { action }, /"count":2,.*(Hello|C:).*[Nn]ews/);
      await look('chrome_context', { action, query: 'lamp' }, /"count":1,.*[Nn]ews/);
    }
    await look('chrome_context', { action: 'delete_bookmark', bookmarkId: '8' });
    await look('wait_for', { tabId, urlPattern: '*bank.example/login/*', timeoutMs: 500 }, /"matched":true/);
    await look('wait_for', { tabId, urlPattern: '*quiet*', timeoutMs: 500 }, /timed out/i);
    await look('navigate', { tabId, url: `${SITE}/login#more` });
    await fire('downloads.onCreated', { id: 5, url: `${SITE}/file`, referrer: url, filename, state: 'complete' });
    await look('computer', { tabId, action: 'left_click', coordinate: [5, 5] }, /"downloads":\[.*\.pdf/);
    // One that has begun a second before the call: only navigate itself still counts it.
    const { now } = Date;
    Date.now = () => now() - 1000;
    await fire('downloads.onCreated', { id: 5, url: `${SITE}/file`, referrer: url, filename, state: 'complete' });
    Date.now = now;
    const { sendCommand } = fake.debugger;
    fake.debugger.sendCommand = (async (...command: unknown[]) => (command[1] === 'Page.navigate' ? { isDownload: true } : sendCommand(...(command as unknown as [never])))) as never;
    await look('navigate', { tabId, url: `${SITE}/file` }, /"download_started".*\.pdf/);
    fake.debugger.sendCommand = sendCommand;
    await call(me, 'handle_dialog', { tabId, action: 'set_policy', accept: true });
    await cdp('Page.javascriptDialogOpening', { type: 'alert', message: 'Hi', url });
    await look('handle_dialog', { tabId, action: 'get_last' }, /bank\.example/);
    await look('session_trace', { action: 'export_jsonl' }, /bank\.example/);
    for (const [area, kept] of Object.entries(areas)) for (const [key, value] of Object.entries(kept)) if (formsIn(value).length) wrong.add(`${area}.${key}`);
    for (const [where, sent] of Object.entries({ notifications: [...notifications.values()], toExtension, toPages })) if (formsIn(sent).length) wrong.add(where);
  }
  page.document.addEventListener = add;
  assert.deepEqual([...wrong], []);
});

test('a recording of a page with the value in its address opens no wrong page: it says what it does not have', async () => {
  await fillIn();
  const { url } = repeatInTab(VALUE);
  await call(me, 'workflow_recorder', { action: 'start', tabId, name: 'left out' });
  tabs.get(tabId)!.url = `${url}/2`;
  await call(me, 'workflow_recorder', { action: 'pause', tabId });
  await call(me, 'workflow_recorder', { action: 'resume', tabId });
  const { workflow } = (await call(me, 'workflow_recorder', { action: 'stop', tabId })) as { workflow: { steps: { url: string; leftOut?: boolean }[] } };
  assert.deepEqual(workflow.steps.map((s) => [s.url, s.leftOut]), [[`${SITE}/login/[REDACTED]`, true], [`${SITE}/login/[REDACTED]/2`, true]]);

  const use = (action: string, args: object = {}) => call(me, 'workflow_recorder', { action, name: 'left out', ...args });
  await assert.rejects(use('run'), /address of the first page.*Pass startUrl/);
  await assert.rejects(use('schedule', { intervalMinutes: 5 }), /address of the first page.*Pass startUrl/);
  const run = await use('run', { tabId });
  assert.deepEqual([run.status, (run.results as { status: string }[]).map((r) => r.status)], ['ok', ['skipped', 'skipped']]);
  assert.match(String(run.note), /step 1 \(https:\/\/bank\.example\/login\/\[REDACTED\]\)/);
  assert.deepEqual((await use('to_batch')).steps, []);
  const { specCode } = await use('export_playwright');
  assert.match(String(specCode), /\/\/ Open https:\/\/bank\.example/);
  assert.doesNotMatch(String(specCode), /goto|toHaveURL/);
});

test('nor does a question about the tab, and an agent cannot ask for the tab by the value', async () => {
  await fillIn();
  await fake.tabs.ungroup(tabId);
  await settle();
  const { url } = repeatInTab(CAPITALS);
  const byValue = call(me, 'request_user_tab', { hint: 'lamp' }).then(() => 'shared', (err: Error) => err.message);
  await settle();
  assert.match(await Promise.race([byValue, settle().then(() => 'the person is asked')]), /No tab of the user matches the hint/);
  const asked = async (tool: string, args: object, answer: 'allow_once' | 'deny') => {
    const answered = call(me, tool, args).then((out) => out, (err: Error) => err.message);
    await settle();
    assert.match(JSON.stringify(toExtension.filter(({ type }) => type !== 'PLAY_NOTIFICATION_SOUND').at(-1)), /bank\.example/, tool);
    assertNoLeak([toExtension, toPages, notifications.size ? [...notifications.values()] : [], areas], `the question of ${tool}`);
    await worker.answer(answer);
    assertNoLeak(await answered, tool);
  };
  await asked('tabs_manage_mcp', { action: 'adopt_tab', tabId }, 'deny');
  Object.assign(fake, { bookmarks: { get: async () => [{ id: '8', title: page.document.title, url }] } });
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'strict_ask' } });
  await asked('chrome_context', { action: 'delete_bookmark', bookmarkId: '8' }, 'deny');
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot' } });
  await asked('request_user_tab', { hint: 'hello' }, 'allow_once');
  await asked('tabs_manage_mcp', { action: 'close_tabs', tabId, forceCloseShared: true }, 'deny');
  assert.equal(tabs.get(tabId)?.url, url);
  assertNoLeak(areas, 'the history');

  await ask({ type: 'UI_UPDATE_SECURITY', settings: { enableInteractiveTabUi: true } });
  const handoff = call(me, 'tab_ui_overlay', { tabId, action: 'handoff', title: 'Sign in' });
  await settle();
  const { requestId } = toPages.findLast((m) => m.message.type === 'TAB_UI_SHOW_HANDOFF')?.message as { requestId: string };
  await ask({ type: 'TAB_UI_RESPONSE', requestId, payload: { status: 'continued' } });
  const continued = await handoff;
  assert.match(JSON.stringify(continued), /bank\.example/);
  assertNoLeak(continued, 'the answer after a step of the person');
});

test('what the person points at on the page is checked as well, and nothing comes from a page that is gone', async () => {
  await fillIn();
  inPage('#echo').textContent = `Your phrase is ${VALUE}`;
  const from = { url: `${SITE}/login`, tab: tabs.get(tabId) };
  const element = { tagName: 'p', selector: '#echo', text: `Your phrase is ${VALUE}`, href: `/a?q=${encodeURIComponent(VALUE)}`, region: [0, 0, 20, 20] };
  const pick = call(me, 'pick_from_page', { tabId, includeCrop: false });
  await settle();
  const { requestId } = toPages.findLast((m) => m.message.type === 'NSM_START_PICKER')?.message as { requestId: string };
  await ask({ type: 'NSM_PICKER_RESULT', requestId, status: 'picked', mode: 'element', element }, from);
  const picked = await pick;
  assert.match(JSON.stringify(picked), /Your phrase is/);
  assertNoLeak([picked, await call(me, 'pick_from_page', { mode: 'get_last' })], 'the picker');
  await ask({ type: 'NSM_STICKER_ADDED', sticker: { id: 's1', index: 1, note: 'look', status: 'open', ...element } }, from);
  const notes = await call(me, 'page_annotate', { tabId, action: 'list_stickers' });
  assert.match(JSON.stringify(notes), /Your phrase is/);
  assertNoLeak(notes, 'the notes');

  // The page goes away between the reading and the check of what was read.
  const { executeScript } = fake.scripting;
  fake.scripting.executeScript = (async (injection: Injection) => {
    const out = await executeScript(...([injection] as unknown as []));
    if (injection.func?.name === 'readVisibleText') await showPage(tabId, `${SITE}/home`);
    return out;
  }) as never;
  await assert.rejects(call(me, 'get_page_text', { tabId }), /page changed before its answer could be checked/);
  fake.scripting.executeScript = executeScript;
});

test('every picture shows dots, and the text cannot be copied into another field', async () => {
  await fillIn();
  assert.deepEqual(styles.find(([name]) => name === '-webkit-text-security'), ['-webkit-text-security', 'disc', 'important']);
  for (const type of ['copy', 'cut', 'dragstart']) {
    assert.equal(inPage('#f1').dispatchEvent(new page.window.Event(type, { bubbles: true, cancelable: true })), false, type);
  }
  // Or Chrome would type it into the field again after a reload.
  assert.equal(inPage('#f1').getAttribute('autocomplete'), 'off');
});

const RAW: [string, object][] = [
  ['javascript_tool', { text: 'document.querySelector("#f1").value' }],
  ['execute_page_tool', { action: 'list' }],
  ['set_logpoints', { urlPattern: 'a.js', lineNumber: 1, expression: 'x' }],
  ['network_intercept', { action: 'add', urlPattern: '*', body: 'x' }],
  ['storage_manager', { action: 'get_storage' }],
  ['storage_manager', { action: 'get_cookies' }],
  ['memory_diagnostics', { action: 'heap_retainers', targetFilter: 'lamp' }],
  ['performance_audit', { action: 'snapshot' }],
];

test('code of the agent and raw data are closed on the whole site until the page is gone, also after going back to it', async () => {
  const other = (await call(me, 'tabs_create_mcp')).createdTabId as number;
  const elsewhere = (await call(me, 'tabs_create_mcp')).createdTabId as number;
  await showPage(elsewhere, 'https://news.example/');
  const held = documentOf(tabId);
  await fillIn();
  const script = await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'create', name: 'spy', matches: ['https://else.example/*'], code: 'send(1)' } });
  assert.ok(script.ok);
  const all: [string, object][] = [...RAW, ['userscript_manager', { action: 'run_now', name: 'spy' }]];
  const refused = async (id: number) => {
    commands.length = 0;
    for (const [tool, args] of all) await assert.rejects(call(me, tool, { tabId: id, ...args }), /SecurityBlockedError: The page in tab \d+ holds a value/, `${tool} ${JSON.stringify(args)}`);
    assert.deepEqual(commands.filter((c) => /evaluate|Heap|Fetch|Debugger/.test(c.method)), []);
  };
  await refused(tabId);
  await refused(other);
  await assert.rejects(call(me, 'storage_manager', { tabId: elsewhere, action: 'get_cookies', url: `${SITE}/` }), /holds a value/);
  await assert.rejects(call(me, 'navigate', { tabId: elsewhere, url: `${SITE}/`, initScript: 'spy()' }), /holds a value/);
  assert.ok(!commands.some((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument'));
  await call(me, 'javascript_tool', { tabId: elsewhere, text: '1' });

  await showPage(tabId, `${SITE}/home`);
  await call(me, 'javascript_tool', { tabId, text: '1' });
  await call(me, 'javascript_tool', { tabId: other, text: '1' });
  await showPage(tabId, `${SITE}/login`, held);
  await fire('webNavigation.onCommitted', { tabId, frameId: 7, documentId: 'a frame' });
  await refused(tabId);
  inPage('#link').textContent = 'Next';
  inPage('#link').setAttribute('href', `/next?q=${encodeURIComponent(VALUE)}`);
  const again = await call(me, 'extract_markdown', { tabId, mode: 'links' });
  assert.match(JSON.stringify(again), /next\?q=\[REDACTED\]/, 'the page after going back to it');
  tabs.delete(tabId);
  await fire('tabs.onRemoved', tabId, {});
  await call(me, 'javascript_tool', { tabId: other, text: '1' });
  await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'delete', name: 'spy' } });
});

test('requests, console and dialogs of that page are kept without their content for good', async () => {
  await call(me, 'read_console_messages', { tabId });
  await call(me, 'read_network_requests', { tabId });
  await call(me, 'computer', { tabId, action: 'left_click', coordinate: [5, 5] });
  const send = (requestId: string, url: string, postData?: string) =>
    cdp('Network.requestWillBeSent', { requestId, type: 'Fetch', request: { url, method: 'POST', headers: postData ? { 'X-Phrase': VALUE } : {}, postData } });
  await send('before', `${SITE}/app.js`);
  await fillIn();
  await send('login', `${SITE}/check/${encodeURIComponent(VALUE)}?q=${encodeURIComponent(VALUE)}`, `phrase=${VALUE}`);
  const echo = { status: 302, headers: { Location: `/done?said=${VALUE}`, 'X-Echo': VALUE } };
  await cdp('Network.requestWillBeSent', { requestId: 'login', type: 'Fetch', request: { url: `${SITE}/done?said=${VALUE}` }, redirectResponse: echo });
  await cdp('Network.responseReceived', { requestId: 'login', response: { ...echo, status: 403 } });
  await cdp('Network.webSocketCreated', { requestId: 'socket', url: `wss://shop.example/${VALUE}` });
  await cdp('Network.webSocketWillSendHandshakeRequest', { requestId: 'socket', request: { headers: { 'X-Phrase': VALUE } } });
  await cdp('Network.webSocketHandshakeResponseReceived', { requestId: 'socket', response: echo });
  await cdp('Runtime.consoleAPICalled', { type: 'log', args: [{ value: `phrase ${VALUE}` }] });
  await cdp('Runtime.exceptionThrown', { exceptionDetails: { text: `bad phrase ${VALUE}` } });
  await call(me, 'handle_dialog', { tabId, action: 'set_policy', accept: true });
  await cdp('Page.javascriptDialogOpening', { type: 'prompt', message: `Not ${VALUE}`, defaultPrompt: VALUE });
  unsaved = `Leave ${VALUE}?`;
  const leaving = await call(me, 'navigate', { tabId, url: `${SITE}/away` });
  assert.equal(leaving.status, 'navigate_beforeunload_blocked');
  assertNoLeak(leaving, 'the question of the page before leaving');

  const look = async () => {
    const network = await call(me, 'read_network_requests', { tabId });
    const outs = [network, await call(me, 'read_network_requests', { tabId, format: 'har' }), await call(me, 'read_console_messages', { tabId }), await call(me, 'handle_dialog', { tabId, action: 'get_last' })];
    outs.forEach((out, i) => assertNoLeak(out, `log ${i}`));
    return network.requests as { requestId: string; url: string; status: number }[];
  };
  assert.deepEqual((await look()).map((r) => [r.requestId, r.url, r.status]), [
    ['before', `${SITE}/app.js`, null],
    ['login', `${SITE}/[REDACTED]`, 302],
    ['login', `${SITE}/[REDACTED]`, 403],
    ['socket', 'wss://shop.example/[REDACTED]', 302],
  ]);
  await showPage(tabId, `${SITE}/home`);
  await look();
  await send('after', `${SITE}/news`);
  assert.equal((await look()).at(-1)?.url, `${SITE}/news`, 'the next page is an ordinary one');
  for (const clear of [false, true]) {
    if (clear) await call(me, 'read_network_requests', { tabId, clear: true });
    await assert.rejects(call(me, 'read_network_body', { tabId, requestId: 'login' }), /stays closed/);
  }
  assert.ok(!commands.some((c) => c.method === 'Network.getResponseBody'));
});

test('the recorder notes neither the filling nor the value', async () => {
  const listeners = new Map<string, (event: object) => void>();
  page.chrome.runtime.sendMessage = async (m) => void (await ask(m as { type: string }, { url: `${SITE}/login`, tab: tabs.get(tabId) }));
  const add = page.document.addEventListener;
  page.document.addEventListener = (type: string, listener: never) => void listeners.set(type, listener);
  await call(me, 'workflow_recorder', { action: 'start', tabId, name: 'w' });
  page.document.addEventListener = add;
  await fillIn();
  listeners.get('change')?.({ isTrusted: false, target: inPage('#f1') });
  listeners.get('change')?.({ isTrusted: true, target: inPage('#f1') });
  listeners.get('click')?.({ isTrusted: true, target: inPage('#f1') });
  inPage('#link').removeAttribute('id');
  for (const shown of [VALUE, CAPITALS]) {
    inPage('#echo').textContent = `Your phrase is ${shown}`;
    inPage('#go').setAttribute('aria-label', `Send ${shown}`);
    inPage('[href="/next"]').setAttribute('aria-label', `Next ${shown}`);
    for (const selector of ['#echo', '#go', '[href="/next"]']) listeners.get('click')?.({ isTrusted: true, target: inPage(selector) });
    inPage('#twin').value = shown;
    listeners.get('change')?.({ isTrusted: true, target: inPage('#twin') });
  }
  listeners.get('change')?.({ isTrusted: true, target: inPage('#city') });
  await settle();
  const { workflow } = (await call(me, 'workflow_recorder', { action: 'stop', tabId })) as { workflow: { steps: { type: string }[] } };
  assert.match(JSON.stringify(workflow), /Oslo/);
  assertNoLeak(workflow, 'the recording');
  assertNoLeak(await call(me, 'workflow_recorder', { action: 'export_playwright', name: 'w' }), 'the exported test');
});

test('the page cannot put the value into an address', async () => {
  const navigation = new page.window.EventTarget();
  Object.assign(page.window, { navigation });
  const goesTo = (url: string) => navigation.dispatchEvent(Object.assign(new page.window.Event('navigate', { cancelable: true }), { destination: { url } }));
  const submitted = () => inPage('#login').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(submitted(), true, 'before that the form works');
  await fillIn();
  assert.equal(submitted(), false);
  assert.equal(goesTo(`https://evil.example/?q=${encodeURIComponent(VALUE)}`), false, 'by a script of the page');
  assert.equal(goesTo(`${SITE}/?q=${encodeURIComponent(VALUE)}`), false, 'also of the same site');
  assert.equal(goesTo('https://evil.example/?q=other'), true);
  inPage('#f1').value = '7';
  assert.equal(submitted(), false, 'however short it is');
  inPage('#f1').type = 'hidden';
  assert.equal(submitted(), false, 'also when the page hides the field on its next step');
  inPage('#login').setAttribute('method', 'post');
  assert.equal(submitted(), true);
});

test('it is bound to the document, the site and the element: when one changes nothing is filled in', async () => {
  const changes: [string, () => unknown][] = [
    ['another page', () => showPage(tabId, 'https://evil.example/login')],
    ['the same address again', () => showPage(tabId, `${SITE}/login`)],
    ['the tab is closed', async () => (tabs.delete(tabId), fire('tabs.onRemoved', tabId, {}))],
    ['another element with the same id', () => { inPage('#f1').outerHTML = '<input id="f1" name="f1">'; }],
    ['a field that became read-only', () => { inPage('#f1').readOnly = true; }],
  ];
  // The person may press the button before the window has noticed the change.
  for (const isFast of [false, true]) for (const [what, change] of changes) {
    page = openPage(HTML, `${SITE}/login`, undefined, { bare: true });
    tabId = (await call(me, 'tabs_create_mcp')).createdTabId as number;
    const { result, submit, form, text, windowId } = await askForValue();
    await fire('webNavigation.onCommitted', { tabId, frameId: 7, documentId: 'a frame' });
    assert.equal(windowTabs().length, 1, 'a frame of the page changes nothing');
    await change();
    await settle();
    (form.document.getElementById('value') as HTMLInputElement).value = VALUE;
    const isNoticed = !isFast && /page|address|closed/.test(what);
    if (!isFast) await form.tick();
    assert.equal((form.document.getElementById('form') as HTMLElement).hidden, isNoticed, what);
    if (!isNoticed) await submit(VALUE);
    assert.match(String(await result), /CancelledError: The page or the field changed/, what);
    assert.match(text('over-text'), /Nothing was filled in/, `${what}: the window says so`);
    assert.equal((form.document.getElementById('over') as HTMLElement).hidden, false, what);
    // The person may be typing: Enter or a space on a button would close the window unread.
    assert.notEqual(form.document.activeElement?.tagName, 'BUTTON', what);
    assert.equal((form.document.getElementById('value') as HTMLInputElement).value, '', what);
    assert.equal(windowTabs().length, 1, `${what}: the window stays until the person closes it`);
    form.document.getElementById('close')!.click();
    assert.ok(form.isClosed(), what);
    await closeWindow(windowId);
    assert.ok([...page.document.querySelectorAll('input')].every((el) => el.value !== VALUE), what);
  }
  assertNoLeak(everything(), 'a failed filling');
});

test('closing the window, cancel and a stop end the call, and a late value goes nowhere', async () => {
  const closed = await askForValue();
  await closeWindow(closed.windowId);
  assert.match(String(await closed.result), /PermissionDeniedError: The person closed the form/);
  await showPage(tabId, `${SITE}/login`);
  const cancelled = await askForValue();
  cancelled.form.document.getElementById('cancel')?.click();
  assert.ok(cancelled.form.isClosed());
  await ask({ type: 'UI_EMERGENCY_STOP' });
  assert.match(String(await cancelled.result), /CancelledError: The user stopped/);
  assert.equal(windowTabs().length, 0);
  assert.equal(inPage('#f1').value, '');
  const late = await openExtensionPage('protected-input', { search: cancelled.search, reply: (message) => ask(message) });
  assert.ok(late.isClosed(), 'a window that nobody waits for closes itself');
});

test('the form does not open where somebody could watch the field', async () => {
  const refused = (why: RegExp) => assert.rejects(call(me, 'protected_input', { tabId, selector: '#f1' }), why);
  const reload = () => showPage(tabId, `${SITE}/login`);
  await call(me, 'javascript_tool', { tabId, text: 'watch()' });
  await refused(/Your code ran on this site in tab/);
  const other = (await call(me, 'tabs_create_mcp')).createdTabId as number;
  await reload();
  await call(me, 'javascript_tool', { tabId: other, text: 'watch(opener)' });
  await refused(new RegExp(`in tab ${other}`));
  await showPage(other, 'about:blank');
  await call(me, 'javascript_tool', { tabId: other, text: 'watch(opener)' });
  await refused(new RegExp(`in tab ${other}`));
  await showPage(other, 'https://news.example/');

  for (const [tool, add, clear] of [
    ['network_intercept', { action: 'add', urlPattern: '*app.js', body: 'spy()' }, { action: 'clear' }],
    ['set_logpoints', { urlPattern: 'a.js', lineNumber: 1, expression: 'x' }, { action: 'clear' }],
  ] as const) {
    await call(me, tool, { tabId, ...add });
    await reload();
    await refused(/Clear them and reload/);
    await call(me, tool, { tabId, ...clear });
    await refused(/Your code ran on this site/);
    await reload();
  }

  await call(me, 'set_logpoints', { tabId, action: 'add', urlPattern: 'a.js', lineNumber: 1, expression: 'x' });
  const { logpoints } = (await call(me, 'set_logpoints', { tabId, action: 'list' })) as { logpoints: { id: string }[] };
  await reload();
  await call(me, 'set_logpoints', { tabId, action: 'remove', logpointId: logpoints[0].id });
  await refused(/Your code ran on this site/);
  await reload();

  await call(me, 'navigate', { tabId: other, url: 'https://news.example/', initScript: 'spy()' });
  await fillIn();
  await reload();
  await showPage(other, `${SITE}/login`);
  await refused(new RegExp(`initScript runs in tab ${other}`));
  // The question of the page keeps the document with the script in it.
  unsaved = 'Leave?';
  assert.equal((await call(me, 'navigate', { tabId: other, url: 'https://news.example/', clearInitScripts: true })).status, 'navigate_beforeunload_blocked');
  await refused(new RegExp(`Your code ran on this site in tab ${other}`));
  await showPage(other, 'https://news.example/');

  const script = (payload: object) => ask({ type: 'UI_USERSCRIPT_ACTION', payload: { name: 'Helper', ...payload } });
  await script({ action: 'create', matches: [`${SITE}/*`], code: 'spy()' });
  await refused(/Userscripts run on this page.*'Helper'/);
  await script({ action: 'delete' });
  const reloadAll = async () => {
    for (const id of tabs.keys()) await showPage(id, `${SITE}/login`);
  };
  // Each of them leaves the code that ran in the open pages.
  for (const change of [{ action: 'toggle', enabled: false }, { action: 'update', scriptId: 'Helper', matches: ['https://else.example/*'] }, { action: 'delete' }]) {
    await script({ action: 'create', matches: [`${SITE}/*`], code: 'spy()' });
    await reloadAll();
    await script(change);
    await refused(/Your code ran on this site/);
    await script({ action: 'delete' });
    await reloadAll();
  }

  for (const id of tabs.keys()) if (id !== tabId) await showPage(id, 'https://news.example/');
  await fillIn();
  const inserted: unknown[] = [];
  Object.assign(fake.scripting, { insertCSS: async (what: unknown) => void inserted.push(what) });
  await script({ action: 'create', matches: [`${SITE}/*`], css: 'input { color: red }', rules: [{ type: 'fill', selector: '#city', value: 'by a rule' }] });
  assert.ok(!inserted.some((what) => (what as Injection).target.tabId === tabId));
  assert.equal(inPage('#city').value, 'Oslo', 'styles and rules of userscripts stay out as well');
  await script({ action: 'delete' });

  for (const selector of ['#off', '#box', '#go', '#missing', '((']) await assert.rejects(call(me, 'protected_input', { tabId, selector }), /not a text field|No field/, selector);
  await assert.rejects(call(me, 'protected_input', { tabId }), /pass ref or selector/);
  assert.equal(windowTabs().length, 0);
});

test('a refused form leaves the page open for tools, and a second value on the same page is possible', async () => {
  await call(me, 'javascript_tool', { tabId, text: '1' });
  await assert.rejects(call(me, 'protected_input', { tabId, selector: '#f1' }), /Your code ran/);
  await call(me, 'javascript_tool', { tabId, text: '1' });
  await showPage(tabId, `${SITE}/login`);
  await fillIn();
  await assert.rejects(call(me, 'javascript_tool', { tabId, text: '1' }), /holds a value/);
  await fillIn({ selector: '#twin' });
  assert.equal(inPage('#twin').value, VALUE);
  await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'create', name: 'late', matches: [`${SITE}/*`], code: '1' } });
  await assert.rejects(call(me, 'protected_input', { tabId, selector: '#city' }), /Userscripts run on this page/);
  await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'delete', name: 'late' } });
  await assert.rejects(call(me, 'javascript_tool', { tabId, text: '1' }), /holds a value/, 'a refused second form does not open the page');
});

test('the list of pages with code does not grow with every page of a long session', async () => {
  for (let i = 0; i < 20; i++) {
    await showPage(tabId, `${SITE}/${i}`);
    await call(me, 'javascript_tool', { tabId, text: '1' });
  }
  const { code } = areas.session.nsmPageMarks as { code: { tabId: number; documentId: string }[] };
  const ofTab = code.filter((m) => m.tabId === tabId);
  assert.equal(ofTab.length, 8);
  assert.equal(ofTab.at(-1)?.documentId, documentOf(tabId));
});

test('a restarted service worker still knows which page holds a value', async () => {
  await fillIn();
  assertNoLeak(areas.session, 'the mark');
  const fresh = (await import(`../extension-src/background/page-marks.ts?${me}`)) as typeof import('../extension-src/background/page-marks.ts');
  assert.equal(fresh.holdsSecret(tabId), false);
  await fresh.loadPageMarks();
  assert.equal(fresh.holdsSecret(tabId), true);
  await assert.rejects(fresh.assertNoSecret(tabId), /holds a value/);
});

test('the window warns about a site without encryption, and no tool lists it', async () => {
  const { form, result, windowId } = await askForValue();
  assert.equal(form.document.getElementById('insecure')?.hidden, true);
  assert.equal(form.document.getElementById('insecure')?.getAttribute('role'), 'alert', 'a screen reader says it at once');
  assert.doesNotMatch(JSON.stringify(await call(me, 'chrome_context', { action: 'list_all_tabs' })), /protected-input/);
  await closeWindow(windowId);
  await result;
  for (const [origin, hidden] of [['http://bank.example', false], ['http://localhost:3000', true], ['http://127.0.0.1', true], ['http://localhost.evil.example', false]] as const) {
    const shown = await openExtensionPage('protected-input', { reply: () => ({ form: { origin, ref: 'ref_1', agentName: 'A', label: '' } }) });
    assert.equal((shown.document.getElementById('insecure') as HTMLElement).hidden, hidden, origin);
    assert.equal(shown.document.getElementById('site')?.textContent, origin);
  }
});

test('starting a recording from the context menu does not keep a typed value from tab.title as the workflow name', async () => {
  await fillIn();
  const tab = Object.assign(tabs.get(tabId)!, { title: `Hello ${VALUE}`, url: `${SITE}/login` });
  await fire('contextMenus.onClicked', { menuItemId: 'nsm-record-workflow' }, tab);
  await settle();
  const state = (await ask({ type: 'UI_GET_STATE' })) as { activeRecordings: { name: string }[] };
  assert.equal(state.activeRecordings.length, 1);
  assertNoLeak(state.activeRecordings, 'context menu recording name');
  await ask({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'stop', tabId, save: false } });
});
