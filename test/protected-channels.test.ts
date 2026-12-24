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
