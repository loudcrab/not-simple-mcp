import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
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
const screen = new Screen();
installCanvas();

const worker = await startWorker(({ fake, addTab, documentOf, tabs }) => {
  fake.scripting.executeScript = (async ({ target, ...injection }: Injection) => {
    if (!tabs.has(target.tabId)) throw new Error(`No tab with id: ${target.tabId}`);
    if (target.documentIds && !target.documentIds.includes(documentOf(target.tabId))) throw new Error('No document with this id');
    return executeIn(page, injection);
  }) as never;
  fake.tabs.create = async (props) => ({ ...addTab({ ...props, url: props.url && props.url !== 'about:blank' ? props.url : `${SITE}/login` }) });
  fake.debugger.sendCommand = (async (_target: { tabId: number }, method: string) => {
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
});
