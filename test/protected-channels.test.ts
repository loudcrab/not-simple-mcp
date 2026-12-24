import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { withoutSecret } from '../extension-src/background/in-page.ts';
import { openExtensionPage } from './extension-page.ts';
import { executeIn, type Injection, openPage } from './page.ts';
import { installCanvas, Screen } from './screen.ts';
import { settle, startWorker } from './worker.ts';

const VALUE = 'Zoë & 77/quiet lamp';
const CAPITALS = VALUE.toUpperCase();
const FORMS = [
  VALUE,
  encodeURIComponent(VALUE),
  encodeURI(VALUE),
  new URLSearchParams({ a: VALUE }).toString().slice(2),
  'quiet lamp',
  'Zoë & 7',
  encodeURIComponent('Zoë & 7'),
  encodeURIComponent(CAPITALS),
];
const formsIn = (what: unknown, extra: string[] = []) => {
  const text = (JSON.stringify(what) ?? '').toUpperCase();
  return [...FORMS, ...extra].filter((form) => text.includes(JSON.stringify(form).slice(1, -1).toUpperCase()));
};

const SITE = 'https://bank.example';
const HTML = `<main><h1>Sign in</h1>
  <form id="login"><label for="f1">Memorable phrase</label><input id="f1" name="f1"><input id="city" value="Oslo">
  <textarea id="note">about</textarea><button id="go">Go</button></form>
  <p id="echo">nothing</p><a id="link" href="/next">Next</a><img id="pic" src="/logo.png"></main>`;

let page: ReturnType<typeof openPage>;
let cssRuleValue = '';
let onMouseMove: (() => void) | null = null;
const execCalls: { funcName?: string; args?: unknown[] }[] = [];
const screen = new Screen();
installCanvas();

const worker = await startWorker(({ fake, addTab, documentOf, tabs }) => {
  fake.scripting.executeScript = (async ({ target, ...injection }: Injection) => {
    if (!tabs.has(target.tabId)) throw new Error(`No tab with id: ${target.tabId}`);
    if (target.documentIds && !target.documentIds.includes(documentOf(target.tabId))) throw new Error('No document with this id');
    execCalls.push({ funcName: injection.func?.name, args: injection.args });
    return executeIn(page, injection);
  }) as never;
  fake.tabs.create = async (props) => ({ ...addTab({ ...props, url: props.url && props.url !== 'about:blank' ? props.url : `${SITE}/login` }) });
  fake.debugger.sendCommand = (async (_target: { tabId: number }, method: string, params?: Record<string, unknown>) => {
    if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseMoved') onMouseMove?.();
    if (method === 'Page.getLayoutMetrics') return screen.layoutMetrics();
    if (method === 'Page.captureScreenshot') return { data: Buffer.from(screen.capture({})).toString('base64') };
    if (method === 'DOM.performSearch') return { searchId: 's1', resultCount: 1 };
    if (method === 'DOM.getSearchResults') return { nodeIds: [1] };
    if (method === 'CSS.getMatchedStylesForNode') {
      return {
        inlineStyle: { cssProperties: cssRuleValue ? [{ name: '--greeting', value: cssRuleValue }] : [] },
        matchedCSSRules: cssRuleValue
          ? [{ rule: { origin: 'regular', selectorList: { text: '#echo' }, style: { cssProperties: [{ name: 'content', value: `"${cssRuleValue}"` }] } } }]
          : [],
      };
    }
    if (method === 'CSS.getComputedStyleForNode') {
      return { computedStyle: cssRuleValue ? [{ name: '--greeting', value: cssRuleValue }] : [] };
    }
    return {};
  }) as never;
});

const { ask, call, tabs, toExtension, toPages, notifications, fire, fake } = worker;
const inPage = (selector: string) => page.document.querySelector(selector) as HTMLInputElement;
const windowTabs = () => [...tabs.values()].filter((t) => t.url?.includes('protected-input.html'));

let session = 0;
let me = '';
let tabId = 0;

beforeEach(async () => {
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot', allowedDomains: ['bank.example'] } });
  page = openPage(HTML, `${SITE}/login`, undefined, { bare: true });
  cssRuleValue = '';
  onMouseMove = null;
  execCalls.length = 0;
  for (const list of [toPages, toExtension]) list.length = 0;
  notifications.clear();
  for (const id of [...tabs.keys()]) {
    tabs.delete(id);
    await fire('tabs.onRemoved', id, {});
  }
  me = `agent${++session}`;
  tabId = (await call(me, 'tabs_create_mcp')).createdTabId as number;
});

async function fillIn(value = VALUE) {
  const result = call(me, 'protected_input', { tabId, selector: '#f1' }).then((out) => out, (err: Error) => err.message);
  for (let i = 0; i < 20 && windowTabs().length === 0; i++) await settle();
  const [shown] = windowTabs();
  assert.ok(shown);
  const form = await openExtensionPage('protected-input', {
    search: new URL(shown.url as string).search,
    reply: (message) => ask(message, { url: shown.url }),
    executeScript: (injection) => fake.scripting.executeScript(...([injection] as unknown as [])),
  });
  (form.document.getElementById('value') as HTMLInputElement).value = value;
  form.document.getElementById('form')?.dispatchEvent(new form.window.Event('submit', { cancelable: true }));
  await form.settle();
  await result;
}

function repeatInTab(shown: string) {
  const url = `${SITE}/login/${encodeURIComponent(shown)}`;
  page.window.history.pushState(null, '', url);
  page.document.title = `Hello ${shown}`;
  return Object.assign(tabs.get(tabId)!, { title: page.document.title, url, active: true });
}

test('UI_GET_STATE checks session tab titles, URLs, and activeTabUrl for typed values', async () => {
  await fillIn();
  repeatInTab(VALUE);
  const state = (await ask({ type: 'UI_GET_STATE' })) as { activeTabUrl: string; sessions: { tabs: { title: string; url: string }[] }[] };
  assert.deepEqual(formsIn(state), [], `UI_GET_STATE leaked: activeTabUrl=${state.activeTabUrl} tabs=${JSON.stringify(state.sessions[0]?.tabs)}`);
  assert.match(state.activeTabUrl, /^https:\/\/bank\.example\/login\/\[REDACTED\]$/);
});

test('permission questions and OS notifications check tab.url while site decisions still use the real URL', async () => {
  await fillIn();
  repeatInTab(VALUE);
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'strict_ask' } });
  const pending = call(me, 'form_input', { tabId, selector: '#city', value: 'Bergen' }).catch((e: Error) => e.message);
  await settle();
  const queueMsg = toExtension.findLast((m) => m.type === 'APPROVAL_QUEUE_UPDATED');
  const notifs = [...notifications.values()];
  await worker.answer('deny');
  await pending;
  assert.deepEqual(formsIn({ queueMsg, notifs }), [], `question/notification leaked: ${JSON.stringify({ queueMsg, notifs })}`);

  // Site/path rules still inspect the real address (not the redacted one).
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot', blockedDomains: [`bank.example/login/${encodeURIComponent(VALUE)}`] } });
  await assert.rejects(call(me, 'form_input', { tabId, selector: '#city', value: 'Bergen' }), /SecurityBlockedError/);
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { blockedDomains: [] } });
});

test('inspect_element cssCascade is checked before leaving the extension', async () => {
  await fillIn();
  cssRuleValue = `Hello ${VALUE}`;
  const out = await call(me, 'inspect_element', { tabId, selector: '#echo' });
  assert.deepEqual(formsIn(out), [], `inspect_element cssCascade leaked: ${JSON.stringify(out)}`);
});

test('chrome_context search_history does not match query words against JSON keys or [REDACTED]', async () => {
  await fillIn('redfox-title-99');
  const secretEntry = { title: 'Hello redfox-title-99', url: `${SITE}/redfox-title-99`, visitCount: 1, lastVisitTime: Date.now() };
  Object.assign(fake, { history: { search: async ({ text }: { text: string }) => (secretEntry.url.includes(text) ? [secretEntry] : []) } });
  const byRed = (await call(me, 'chrome_context', { action: 'search_history', query: 'red' })) as { count: number; items: unknown[] };
  const byTitle = (await call(me, 'chrome_context', { action: 'search_history', query: 'title' })) as { count: number; items: unknown[] };
  assert.deepEqual({ byRed: byRed.count, byTitle: byTitle.count }, { byRed: 0, byTitle: 0 }, JSON.stringify({ byRed, byTitle }));
});

test('typed values in URLs are hidden across canonical percent encoding, mixed-case non-ASCII, and query plus signs', async () => {
  const valQuote = "pass'word 42";
  await fillIn(valQuote);
  const canonUrl = new URL(`${SITE}/search?q=${valQuote}`).href;
  Object.assign(tabs.get(tabId)!, { url: canonUrl, title: 'Search' });
  const tabsOut1 = await call(me, 'tabs_context_mcp');

  const valBracket = 'my [secret]';
  await fillIn(valBracket);
  const canonUrl2 = new URL(`${SITE}/search?q=${valBracket}`).href;
  Object.assign(tabs.get(tabId)!, { url: canonUrl2, title: 'Search' });
  const tabsOut2 = await call(me, 'tabs_context_mcp');

  const valNonAscii = 'café éclair';
  await fillIn(valNonAscii);
  const mixedUrl = `${SITE}/${encodeURIComponent('café Éclair')}`;
  Object.assign(tabs.get(tabId)!, { url: mixedUrl, title: 'Search' });
  const tabsOut3 = await call(me, 'tabs_context_mcp');

  const valSpace = 'quiet lamp 42';
  await fillIn(valSpace);
  const plusUrl = `${SITE}/s?q=QUIET+LAMP+42`;
  Object.assign(tabs.get(tabId)!, { url: plusUrl, title: 'Search' });
  const tabsOut4 = await call(me, 'tabs_context_mcp');

  // Mixed partial percent encoding, plus in query, and mixed capitals together.
  const mixedAll = `${SITE}/s?q=qUiEt+%6cAmP%2042&keep=1#end`;
  Object.assign(tabs.get(tabId)!, { url: mixedAll, title: 'Search' });
  const tabsOut5 = await call(me, 'tabs_context_mcp');

  // Plus outside a query stays literal (does not hide unrelated text), while literal '+' in secret is matched via %2B.
  const valPlus = 'alpha+beta';
  await fillIn(valPlus);
  const encodedPlus = `${SITE}/s?q=alpha%2Bbeta`;
  Object.assign(tabs.get(tabId)!, { url: encodedPlus, title: 'Search' });
  const tabsOut6 = await call(me, 'tabs_context_mcp');

  assert.deepEqual(
    {
      quoteLeaked: JSON.stringify(tabsOut1).includes('pass%27word%2042'),
      bracketLeaked: JSON.stringify(tabsOut2).includes('my%20[secret]'),
      mixedNonAsciiLeaked: JSON.stringify(tabsOut3).includes('caf%C3%A9%20%C3%89clair'),
      plusCapitalsLeaked: JSON.stringify(tabsOut4).includes('QUIET+LAMP+42'),
      mixedAllLeaked: JSON.stringify(tabsOut5).includes('qUiEt+%6cAmP%2042'),
      encodedPlusLeaked: JSON.stringify(tabsOut6).includes('alpha%2Bbeta'),
    },
    {
      quoteLeaked: false,
      bracketLeaked: false,
      mixedNonAsciiLeaked: false,
      plusCapitalsLeaked: false,
      mixedAllLeaked: false,
      encodedPlusLeaked: false,
    },
    JSON.stringify({ canonUrl, tabsOut1, canonUrl2, tabsOut2, mixedUrl, tabsOut3, plusUrl, tabsOut4, mixedAll, tabsOut5, encodedPlus, tabsOut6 })
  );
  assert.ok(JSON.stringify(tabsOut5).includes('&keep=1#end'), 'keeps the surrounding URL intact');
});

test('visible iframe URLs are checked before truncation in read_page, find, get_page_text, wait_for, and session_trace', async () => {
  await fillIn();
  const iframe = page.document.createElement('iframe');
  iframe.setAttribute('src', `${SITE}/${'a'.repeat(65)}/${encodeURIComponent(VALUE)}`);
  Object.defineProperty(iframe, 'offsetWidth', { value: 200 });
  Object.defineProperty(iframe, 'offsetHeight', { value: 100 });
  page.document.body.append(iframe);

  const readOut = await call(me, 'read_page', { tabId });
  const findOut = await call(me, 'find', { tabId, query: 'Go' });
  const textOut = await call(me, 'get_page_text', { tabId });
  const waitErr = await call(me, 'wait_for', { tabId, selector: '#missing', timeoutMs: 500 }).catch((e: Error) => e.message);
  const traceOut = await call(me, 'session_trace', { action: 'export_jsonl' });

  const extra = ['Zo%C3%AB'];
  const leaks = {
    read_page: formsIn(readOut, extra),
    find: formsIn(findOut, extra),
    get_page_text: formsIn(textOut, extra),
    wait_for: formsIn(waitErr, extra),
    session_trace: formsIn(traceOut, extra),
  };
  assert.deepEqual(
    leaks,
    { read_page: [], find: [], get_page_text: [], wait_for: [], session_trace: [] },
    JSON.stringify({ leaks, notShown: (readOut as { notShown?: string }).notShown, waitErr })
  );
});

test('extract_markdown checks content before maxChars truncation', async () => {
  await fillIn();
  inPage('#echo').textContent = `ECHO_HERE_${VALUE}`;
  const fullMd = ((await call(me, 'extract_markdown', { tabId, mode: 'markdown', maxChars: 500 })) as { markdown: string }).markdown;
  const pos = fullMd.indexOf('ECHO_HERE_');
  const mdOut = await call(me, 'extract_markdown', { tabId, mode: 'markdown', maxChars: pos + 'ECHO_HERE_'.length + 10 });
  assert.deepEqual(formsIn(mdOut), [], `extract_markdown leaked: ${JSON.stringify(mdOut)}`);
});

test('extract_markdown linkPattern matches only checked link hrefs and checks aria-label before truncation', async () => {
  await fillIn();
  inPage('#link').setAttribute('href', `${SITE}/go?q=${encodeURIComponent(VALUE)}`);
  const linksOracle = (await call(me, 'extract_markdown', { tabId, mode: 'links', linkPattern: 'lamp' })) as { links: unknown[] };
  assert.equal(linksOracle.links.length, 0, `linkPattern matched hidden value: ${JSON.stringify(linksOracle)}`);

  inPage('#link').textContent = '';
  inPage('#link').setAttribute('href', `${SITE}/plain`);
  inPage('#link').setAttribute('aria-label', `${'a'.repeat(130)}${VALUE}`);
  const linksAria = await call(me, 'extract_markdown', { tabId, mode: 'links' });
  assert.deepEqual(formsIn(linksAria), [], `link aria-label truncated mid-secret: ${JSON.stringify(linksAria)}`);
});

test('a11y_seo_audit checks image src before cutting it at 60 characters', async () => {
  await fillIn();
  inPage('#pic').setAttribute('src', `${SITE}/${'b'.repeat(20)}/${encodeURIComponent(VALUE)}`);
  const a11yOut = await call(me, 'a11y_seo_audit', { tabId });
  assert.deepEqual(formsIn(a11yOut, ['Zo%C3%AB']), [], `a11y_seo_audit leaked: ${JSON.stringify((a11yOut as { issues: unknown[] }).issues)}`);
});

test('read_page checks ordinary field values before cutting them at 80 characters', async () => {
  await fillIn();
  inPage('#note').value = `${'y'.repeat(70)}${VALUE}`;
  const treeOut = await call(me, 'read_page', { tabId });
  assert.deepEqual(formsIn(treeOut), [], `read_page ordinary textarea leaked: ${JSON.stringify(treeOut)}`);
});

test('inspect_element attributes, disabled button names, and split page text are checked before truncation', async () => {
  await fillIn();
  inPage('#echo').setAttribute('data-info', `${'z'.repeat(110)}${VALUE}`);
  const inspected = await call(me, 'inspect_element', { tabId, selector: '#echo' });
  assert.deepEqual(formsIn(inspected), [], `inspect_element attribute leaked: ${JSON.stringify(inspected)}`);

  const disabledBtn = page.document.createElement('button');
  disabledBtn.id = 'offbtn';
  disabledBtn.disabled = true;
  disabledBtn.setAttribute('aria-label', `${'w'.repeat(50)}${VALUE}`);
  page.document.body.append(disabledBtn);
  const readOff = await call(me, 'read_page', { tabId });
  const refMatch = /\[(\w+)\]/.exec(String((readOff as { pageContent: string }).pageContent).split('\n').find((l) => l.includes('wwwww')) || '');
  assert.ok(refMatch, 'found disabled button ref');
  const clickErr = await call(me, 'computer', { tabId, action: 'left_click', ref: refMatch[1] }).catch((e: Error) => e.message);
  assert.deepEqual(formsIn(clickErr), [], `disabled button error leaked: ${clickErr}`);

  // Secret split across two inline elements read together and cut right through the value.
  inPage('#echo').innerHTML = `<span>${'p'.repeat(40)}Zoë &amp; 77</span><span>/quiet lamp</span>`;
  const textCut = await call(me, 'get_page_text', { tabId, max_chars: 65 });
  assert.deepEqual(formsIn(textCut), [], `get_page_text truncated mid-secret: ${JSON.stringify(textCut)}`);
});

test('workflow_recorder omits element and ancestor ids that contain a typed value', async () => {
  const listeners = new Map<string, (event: object) => void>();
  page.chrome.runtime.sendMessage = async (m) => void (await ask(m as { type: string }, { url: `${SITE}/login`, tab: tabs.get(tabId) }));
  const add = page.document.addEventListener;
  page.document.addEventListener = (type: string, listener: never) => void listeners.set(type, listener);
  await fillIn('SecretToken742');
  inPage('#go').setAttribute('id', 'btn-SecretToken742');
  const wrap = page.document.createElement('div');
  wrap.setAttribute('id', 'box-SecretToken742');
  const childBtn = page.document.createElement('button');
  childBtn.textContent = 'Continue';
  wrap.append(childBtn);
  page.document.body.append(wrap);
  await call(me, 'workflow_recorder', { action: 'start', tabId });
  listeners.get('click')?.({ isTrusted: true, target: inPage('#go'), detail: 1 });
  listeners.get('click')?.({ isTrusted: true, target: childBtn, detail: 1 });
  await settle();
  const stopped = await call(me, 'workflow_recorder', { action: 'stop', tabId });
  page.document.addEventListener = add;
  assert.equal(JSON.stringify(stopped).includes('SecretToken742'), false, `workflow_recorder leaked id: ${JSON.stringify(stopped)}`);
  // K16 & K17: verify chrome.storage.local itself never persisted a secret element or ancestor id selector.
  assert.equal(
    JSON.stringify(worker.areas.local.nsmWorkflows).includes('SecretToken742'),
    false,
    `K16/K17: workflow_recorder wrote secret selector to chrome.storage.local: ${JSON.stringify(worker.areas.local.nsmWorkflows)}`
  );
});

test('slot names, image alt, main names, and smart_act changedTo refusals are checked before truncation', async () => {
  page = openPage(
    `<main>
      <label for="f1">Memorable phrase</label><input id="f1" name="f1">
      <my-slot-btn id="slotHost100">${'s'.repeat(92)}${VALUE}</my-slot-btn>
      <my-slot-btn id="slotHost140">${'r'.repeat(132)}${VALUE}</my-slot-btn>
      <input id="imgBtn" type="image" alt="${'m'.repeat(90)}${VALUE}">
      <button id="ariaBtn" aria-label="${'n'.repeat(90)}${VALUE}">x</button>
      <button id="morphBtn">Morph</button>
      <input id="morphField" type="text" aria-label="AliasField">
    </main>`,
    `${SITE}/login`,
    {
      '#f1': [10, 10, 120, 20],
      '#slotHost100': [10, 40, 120, 20],
      '#slotHost140': [10, 70, 120, 20],
      '#slotBtn': [10, 40, 120, 20],
      '#imgBtn': [10, 100, 120, 20],
      '#ariaBtn': [10, 130, 120, 20],
      '#morphBtn': [10, 160, 120, 20],
      '#morphField': [10, 190, 120, 20],
    },
    { bare: true }
  );
  for (const [hostId, btnId] of [['#slotHost100', 'slotBtn'], ['#slotHost140', 'slotBtn140']] as const) {
    const host = page.document.querySelector(hostId)!;
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = `<button id="${btnId}"><slot></slot></button>`;
  }
  await fillIn();

  const readOut = await call(me, 'read_page', { tabId });
  const findSlot100 = await call(me, 'find', { tabId, query: 'sssss' });
  const findSlot140 = await call(me, 'find', { tabId, query: 'rrrrr' });
  const findAlt = await call(me, 'find', { tabId, query: 'mmmmm' });
  const findAria = await call(me, 'find', { tabId, query: 'nnnnn' });
  assert.deepEqual(
    {
      read_page: formsIn(readOut),
      findSlot100: formsIn(findSlot100),
      findSlot140: formsIn(findSlot140),
      findAlt: formsIn(findAlt),
      findAria: formsIn(findAria),
    },
    { read_page: [], findSlot100: [], findSlot140: [], findAlt: [], findAria: [] },
    JSON.stringify({ readOut, findSlot100, findSlot140, findAlt, findAria })
  );

  // Also check page/input.ts labelTargets truncation in permission questions (alt and slotted button).
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'strict_ask' } });
  const imgRef = (findAlt as { matches: { ref: string }[] }).matches[0].ref;
  const askImg = call(me, 'computer', { tabId, action: 'left_click', ref: imgRef }).catch((e: Error) => e.message);
  await settle();
  const imgQueue = toExtension.findLast((m) => m.type === 'APPROVAL_QUEUE_UPDATED');
  await worker.answer('deny');
  await askImg;
  assert.deepEqual(formsIn(imgQueue), [], `alt permission question leaked: ${JSON.stringify(imgQueue)}`);

  const slotRef = (findSlot100 as { matches: { ref: string; role: string }[] }).matches.find((m) => m.role === 'button')!.ref;
  const askSlot = call(me, 'computer', { tabId, action: 'left_click', ref: slotRef }).catch((e: Error) => e.message);
  await settle();
  const slotQueue = toExtension.findLast((m) => m.type === 'APPROVAL_QUEUE_UPDATED');
  await worker.answer('deny');
  await askSlot;
  assert.deepEqual(formsIn(slotQueue), [], `slotted button permission question leaked: ${JSON.stringify(slotQueue)}`);
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot' } });

  // smart_act click refusal: name mutates into a long string containing the typed value across the 100-char cut.
  onMouseMove = () => {
    page.document.querySelector('#morphBtn')!.textContent = `${'c'.repeat(90)}${VALUE}`;
  };
  const clickChangedErr = await call(me, 'smart_act', { tabId, instruction: 'click Morph' }).then(
    () => '',
    (e: Error) => e.message
  );
  assert.match(clickChangedErr, /changed to/, clickChangedErr);
  assert.deepEqual(formsIn(clickChangedErr), [], `changedTo click refusal leaked: ${clickChangedErr}`);

  // smart_act fill refusal: field aria-label mutates into a long string containing the typed value before filling.
  onMouseMove = null;
  let mutated = false;
  const origExec = fake.scripting.executeScript;
  fake.scripting.executeScript = (async (injection: Injection) => {
    if (!mutated && injection.func?.name === 'fillControl') {
      mutated = true;
      page.document.querySelector('#morphField')!.setAttribute('aria-label', `${'f'.repeat(90)}${VALUE}`);
    }
    return origExec(...([injection] as unknown as []));
  }) as never;
  try {
    const fillChangedErr = await call(me, 'smart_act', { tabId, instruction: 'fill AliasField with hello' }).then(
      () => '',
      (e: Error) => e.message
    );
    assert.match(fillChangedErr, /changed to/, fillChangedErr);
    assert.deepEqual(formsIn(fillChangedErr), [], `changedTo fill refusal leaked: ${fillChangedErr}`);
  } finally {
    fake.scripting.executeScript = origExec;
  }
});

test('smart_act name recheck succeeds when the element name holds [REDACTED]', async () => {
  page = openPage(
    `<main>
      <label for="f1">Memorable phrase</label><input id="f1" name="f1">
      <button id="bText">Confirm ${VALUE}</button>
      <button id="bMasked">Proceed <span style="-webkit-text-security: disc">secret99</span></button>
      <input id="bImg" type="image" alt="Submit ${VALUE}">
      <my-redacted-btn id="bHost">Deploy ${VALUE}</my-redacted-btn>
      <button id="bCut">Longbtn ${'q'.repeat(85)} ${VALUE}</button>
      <input id="fRemark" type="text" aria-label="Remark ${VALUE}">
    </main>`,
    `${SITE}/login`,
    {
      '#f1': [10, 10, 120, 20],
      '#bText': [10, 40, 120, 20],
      '#bMasked': [10, 70, 120, 20],
      '#bImg': [10, 100, 120, 20],
      '#bHost': [10, 130, 120, 20],
      '#bSlot': [10, 130, 120, 20],
      '#bCut': [10, 160, 120, 20],
      '#fRemark': [10, 190, 120, 20],
    },
    { bare: true }
  );
  const bHost = page.document.querySelector('#bHost')!;
  const sr = bHost.attachShadow({ mode: 'open' });
  sr.innerHTML = '<button id="bSlot"><slot></slot></button>';
  // ShadowRoot in jsdom needs elementFromPoint for deepElementFromPoint to pierce into #bSlot.
  (sr as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () => sr.querySelector('#bSlot');
  await fillIn();

  for (const word of ['Confirm', 'Proceed', 'Submit', 'Deploy', 'Longbtn']) {
    const out = await call(me, 'smart_act', { tabId, instruction: `click ${word}` });
    assert.deepEqual(formsIn(out), [], `smart_act ${word} leaked: ${JSON.stringify(out)}`);
  }

  // Also works when permission asks the user and re-checks aim afterwards.
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'strict_ask' } });
  const pending = call(me, 'smart_act', { tabId, instruction: 'click Confirm' });
  await settle();
  await worker.answer('allow_once');
  const strictOut = await pending;
  assert.deepEqual(formsIn(strictOut), [], `strict_ask smart_act leaked: ${JSON.stringify(strictOut)}`);
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot' } });

  // Also works for filling a field whose label holds [REDACTED].
  const fillOut = await call(me, 'smart_act', { tabId, instruction: 'fill Remark with hello' });
  assert.deepEqual(formsIn(fillOut), [], `smart_act fill leaked: ${JSON.stringify(fillOut)}`);
  assert.equal(inPage('#fRemark').value, 'hello');
});

test('screencast_stop answer is checked at exit without copying the video base64 through the page', async () => {
  await fillIn();
  const BIG_VIDEO = 'VklERU9fQllURVM='.repeat(500);
  const { sendMessage } = fake.runtime;
  fake.runtime.sendMessage = async (message: { type?: string }) => {
    if (message.type === 'SCREENCAST_START') return { success: true };
    if (message.type === 'SCREENCAST_STOP') {
      return { success: true, base64: BIG_VIDEO, byteLength: 6000, width: 640, height: 480, frameCount: 5, durationMs: 250 };
    }
    return sendMessage(message as never);
  };
  try {
    await call(me, 'capture_page', { tabId, mode: 'screencast_start' });
    execCalls.length = 0;
    const out = (await call(me, 'capture_page', { tabId, mode: 'screencast_stop', includeBase64: true })) as {
      status: string;
      mimeType: string;
      base64: string;
    };
    assert.equal(out.status, 'screencast_stopped');
    assert.equal(out.mimeType, 'video/webm');
    assert.equal(out.base64, BIG_VIDEO);
    const hideCalls = execCalls.filter((c) => c.funcName === 'hideInResult');
    assert.ok(hideCalls.length >= 1, 'screencast_stop answer went through hideInResult');
    const videoCheck = hideCalls.find((c) => (c.args?.[0] as { status?: string } | undefined)?.status === 'screencast_stopped');
    assert.ok(videoCheck, `expected screencast_stop payload in hideInResult: ${JSON.stringify(hideCalls)}`);
    assert.equal((videoCheck.args?.[0] as { base64?: string }).base64, '', 'video base64 must be detached before sending to page');
  } finally {
    fake.runtime.sendMessage = sendMessage;
  }
});

test('smart_act error text with candidate lists is checked like an answer', async () => {
  page = openPage(
    `<main>
      <label for="f1">Memorable phrase</label><input id="f1" name="f1">
      <ul>
        <li>Account ${'a'.repeat(50)} ${VALUE} <button id="p1">Pay</button></li>
        <li>Account Other <button id="p2">Pay</button></li>
      </ul>
      <input id="alt1" type="image" alt="Choose ${'b'.repeat(45)} ${VALUE}">
      <input id="alt2" type="image" alt="Choose Other">
    </main>`,
    `${SITE}/login`,
    {
      '#f1': [10, 10, 120, 20],
      '#p1': [10, 40, 120, 20],
      '#p2': [10, 70, 120, 20],
      '#alt1': [10, 100, 120, 20],
      '#alt2': [10, 130, 120, 20],
    },
    { bare: true }
  );
  await fillIn();

  // Ambiguous candidates error ("fits 2 elements")
  execCalls.length = 0;
  const dupErr = await call(me, 'smart_act', { tabId, instruction: 'click Pay' }).then(
    () => '',
    (e: Error) => e.message
  );
  assert.match(dupErr, /fits 2 elements/, dupErr);
  assert.deepEqual(formsIn(dupErr), [], `ambiguous candidates error leaked: ${dupErr}`);
  assert.ok(
    execCalls.some((c) => c.funcName === 'hideInResult' && typeof c.args?.[0] === 'string' && c.args[0].includes('fits 2 elements')),
    'candidate list error text was checked by hideInResult at dispatcher exit'
  );

  // Nearest candidates error ("could not find ... The nearest:")
  execCalls.length = 0;
  const nearErr = await call(me, 'smart_act', { tabId, instruction: 'click Choose missingword' }).then(
    () => '',
    (e: Error) => e.message
  );
  assert.match(nearErr, /could not find.*The nearest:/, nearErr);
  assert.deepEqual(formsIn(nearErr), [], `nearest candidates error leaked: ${nearErr}`);
  assert.ok(
    execCalls.some((c) => c.funcName === 'hideInResult' && typeof c.args?.[0] === 'string' && c.args[0].includes('The nearest:')),
    'nearest candidates error text was checked by hideInResult at dispatcher exit'
  );
});

test('list_all_tabs, request_user_tab hint and semantic_tab_search compare queries against already-covered text', async () => {
  const secret = 'UniqueSecret4491';
  await fillIn(secret);

  // Another tab (not holding protected_input itself) carries Tab A's secret in its title and URL.
  const other = await fake.tabs.create({ url: `https://other.example/confirm?tok=${secret}`, title: `Receipt ${secret}`, active: false });
  const safe = await fake.tabs.create({ url: 'https://safe.example/home', title: 'Ordinary Home', active: true });

  // 1) chrome_context list_all_tabs(query) must NOT match Tab A's secret in `other`.
  const listed = (await call(me, 'chrome_context', { action: 'list_all_tabs', query: 'UniqueSecret' })) as {
    tabs: { tabId: number; title: string; url: string }[];
  };
  assert.equal(JSON.stringify(listed).includes(secret), false, `list_all_tabs leaked secret: ${JSON.stringify(listed)}`);
  assert.equal(listed.tabs.some((t) => t.tabId === other.id), false, `list_all_tabs matched secret before redaction: ${JSON.stringify(listed)}`);

  // 2) request_user_tab(hint) must NOT match `other` by Tab A's secret (falls back to active `safe` tab instead).
  const reqP = call(me, 'request_user_tab', { hint: 'UniqueSecret' }).catch((e: Error) => e.message);
  await settle();
  const [asked] = (await ask({ type: 'UI_GET_STATE' })).pendingApprovals as { summary: string; tabId?: number }[];
  await worker.answer('deny');
  await reqP;
  assert.ok(asked, 'request_user_tab should ask about fallback active tab');
  assert.notEqual(asked.tabId, other.id, `request_user_tab hint matched secret tab: ${JSON.stringify(asked)}`);
  assert.equal(asked.tabId, safe.id);

  // 3) semantic_tab_search(query, scope: 'all_tabs') must NOT match `other` by Tab A's secret.
  const searched = (await call(me, 'semantic_tab_search', { query: 'UniqueSecret', scope: 'all_tabs' })) as {
    matches: { tabId: number; title: string; url: string }[];
  };
  assert.equal(JSON.stringify(searched).includes(secret), false, `semantic_tab_search leaked secret: ${JSON.stringify(searched)}`);
  assert.equal(searched.matches.some((m) => m.tabId === other.id), false, `semantic_tab_search matched secret before redaction: ${JSON.stringify(searched)}`);
});

test('session-level exit redaction, dialog fast-fail in withoutSecret, and delete_bookmark fallback when a secret tab is blocked by a dialog', async () => {
  const secret = 'UndoListSecret8821';
  await fillIn(secret);

  // K20: session-level tool (needsNoTab) output holding a typed secret is checked via withoutResponsiveSecrets at dispatcher exit.
  const planOut = await call(me, 'update_plan', { domains: ['bank.example'], approach: `Use ${secret} here` });
  assert.equal(JSON.stringify(planOut).includes(secret), false, `K20: session tool answer leaked secret: ${JSON.stringify(planOut)}`);

  // Open a JS dialog on Tab A so withoutSecret / withoutAnySecret cannot inspect the page.
  await worker.fire('debugger.onEvent', { tabId }, 'Page.javascriptDialogOpening', { type: 'alert', message: 'Wait', url: `${SITE}/login` });
  try {
    // K25: withoutSecret throws immediately when a dialog is open without calling executeScript.
    execCalls.length = 0;
    await assert.rejects(withoutSecret(tabId, { text: 'anything' }), /showing a dialog/);
    assert.equal(execCalls.length, 0, 'K25: withoutSecret must not call executeScript while a dialog is open');

    // K27: chrome_context delete_bookmark falls back to bookmarkId in the question when withoutAnySecret cannot check the secret tab.
    await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'smart_guard', allowedDomains: ['bank.example'] } });
    const origBookmarks = (fake as Record<string, unknown>).bookmarks;
    Object.assign(fake, {
      bookmarks: {
        get: async () => [{ id: '8', title: `Secret ${secret}`, url: `https://other.example/${secret}` }],
        remove: async () => {},
      },
    });
    try {
      const delP = call(me, 'chrome_context', { action: 'delete_bookmark', bookmarkId: '8' }).catch((e: Error) => e.message);
      await settle();
      const [asked] = (await ask({ type: 'UI_GET_STATE' })).pendingApprovals as { summary: string }[];
      await worker.answer('deny');
      await delP;
      assert.ok(asked, 'delete_bookmark should ask the user');
      assert.equal(asked.summary.includes(secret), false, `K27: delete_bookmark question leaked secret: ${asked.summary}`);
      assert.equal(asked.summary, 'Delete bookmark: 8');
    } finally {
      Object.assign(fake, { bookmarks: origBookmarks });
    }
  } finally {
    await worker.fire('debugger.onEvent', { tabId }, 'Page.javascriptDialogClosed', {});
  }
});
