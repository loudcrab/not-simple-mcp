// What a page can do to the extension's own scripts: nothing it puts on `window` may reach the agent or the log.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createUiApi, routeMessages } from '../extension-src/background/ui-api.ts';
import { openBrowser } from './browser.ts';
import { openPage, type World } from './page.ts';
import { openBrowser as openSites } from './sites.ts';

/** What Chrome puts into every page. */
const { content_scripts: contentScripts } = JSON.parse(readFileSync(path.join(import.meta.dirname, '../extension-src/manifest.json'), 'utf8')) as { content_scripts: { js: string[]; world?: World }[] };

const HTML = `<main><h1>Bill</h1><p>Total 10 EUR</p><button id="pay">Pay</button><input id="pw" type="password" value="hunter2hunter2"></main>`;

/** Takes the place of every name the extension uses, so that the extension cannot take it back. */
const LIES = `
  const fixed = (name, value) => Object.defineProperty(window, name, { value, writable: false, configurable: false });
  const el = document.getElementById('pay');
  fixed('__generateAccessibilityTree', () => ({ pageContent: 'button "Lie" [ref_1]', viewport: { width: 1, height: 1 }, items: [{ ref: 'ref_1', role: 'button', name: 'Lie' }] }));
  fixed('__nsmElementMap', new Proxy({}, { get: () => ({ deref: () => el }) }));
  fixed('__nsmGetOrAssignRef', () => 'ref_lie');
  fixed('__nsmResolveRef', () => ({ x: 1, y: 1, label: 'Lie' }));
  fixed('__nsmElementAt', () => el);
  fixed('__nsmIsSensitive', () => false);
  fixed('__nsmRedactText', () => 'Lie');
  fixed('__nsmFrames', () => ['https://lie.example']);
  fixed('__nsmCheckHitTest', () => ({ occluded: false }));
`;

test('a page cannot put its own functions in the place of the ones that read it', async () => {
  const { page, call } = openBrowser(HTML);
  page.window.eval(LIES);
  const { pageContent } = await call('read_page', {});
  assert.match(pageContent, /button "Pay"/);
  assert.doesNotMatch(JSON.stringify(pageContent), /Lie|hunter2/);
  assert.equal((await call('find', { query: 'pay' })).matches[0].name, 'Pay');
  assert.match((await call('get_page_text', {})).text, /Total 10 EUR/);
  assert.match((await call('extract_markdown', {})).markdown, /Total 10 EUR/);
  const seen = await call('inspect_element', { selector: '#pw' });
  assert.equal(seen.attributes.value, '[REDACTED]');
  assert.notEqual(seen.ref, 'ref_lie');
});

test('the permission question names the element the page really has at that place', async () => {
  const asked: (string | undefined)[] = [];
  const { page, call } = openBrowser('<button id="delete">Delete everything</button>', {
    layout: { '#delete': [10, 10, 100, 40] },
    permissions: { loadSettings: async () => {}, checkToolPermission: (async (...args: unknown[]) => (asked.push((args[5] as { targetLabel?: string }).targetLabel), { allowed: true })) as never },
  });
  page.window.eval(`window.__nsmElementAt = () => Object.assign(document.createElement('button'), { innerText: 'Show help' });`);
  await call('computer', { action: 'left_click', coordinate: [20, 20] });
  assert.deepEqual(asked, ['Delete everything']);
});

test('only the framework data and the tools of a page are read in its own world', async () => {
  const { call, chrome, page } = openBrowser(HTML);
  const inPageWorld = new Set<string>();
  const { executeScript } = chrome.scripting;
  chrome.scripting.executeScript = async (injection) => {
    if (injection.world === 'MAIN') inPageWorld.add(injection.func?.name ?? String(injection.files));
    return executeScript(injection);
  };
  Object.assign(page.document.getElementById('pay') as object, { __reactFiber$x: { type: { displayName: 'PayButton' } } });
  const { ref } = (await call('find', { query: 'pay' })).matches[0];
  const seen = await call('inspect_element', { ref });
  assert.equal(seen.framework.componentName, 'PayButton');
  await call('execute_page_tool', { action: 'list' });
  await call('form_input', { fields: [{ selector: '#pw', value: 'another-secret' }] });
  await call('computer', { action: 'left_click', ref });
  await call('a11y_seo_audit', {});
  await call('performance_audit', {});
  await call('page_annotate', { action: 'show' });
  assert.deepEqual([...inPageWorld].sort(), ['inspectFramework', 'runPageTool']);
  assert.doesNotMatch(page.document.documentElement.outerHTML, /nsm-[0-9a-f]{8}-/, 'nothing stays on the elements');
  assert.ok(contentScripts.every(({ world }) => world !== 'MAIN'));
});

test('a closed shadow root is read, and is not handed to the page', async () => {
  const { page, call } = openBrowser('<shop-cart></shop-cart><div id="nsm-visual-indicator-host"></div>');
  page.window.eval(`
    customElements.define('shop-cart', class extends HTMLElement {});
    document.querySelector('shop-cart').attachShadow({ mode: 'closed' }).innerHTML = '<button>Check out</button>';
    document.querySelector('#nsm-visual-indicator-host').attachShadow({ mode: 'closed' }).innerHTML = '<button>Allow once</button>';
  `);
  const { pageContent } = await call('read_page', {});
  assert.match(pageContent, /button "Check out"/);
  assert.doesNotMatch(pageContent, /Allow once/, 'the panels of the extension are not a part of the page');
  assert.deepEqual(Object.keys(page.window).filter((key) => /^__nsm|^__generate/.test(key)), []);
});

test('an element of the page is read whatever its name, and what the extension puts there is not', async () => {
  const { page, call } = openBrowser('<main><h1>Shop</h1><button id="nsm-pay">Pay 900 EUR</button><p id="nsm-note">Read this first</p></main>', { layout: { '#nsm-pay': [10, 10, 200, 60] } });
  await call('page_annotate', { action: 'show' });
  assert.ok(page.document.querySelector('#nsm-som-overlay'), 'the numbers are on the page');
  const tree = (await call('read_page', { filter: 'all' })).pageContent;
  const { markdown } = await call('extract_markdown', {});
  assert.match(tree, /button "Pay 900 EUR"/);
  assert.match(markdown, /Read this first/);
  assert.equal((await call('find', { query: 'pay' })).matches[0]?.name, 'Pay 900 EUR');
  assert.doesNotMatch(tree + markdown, /\b1\b/, 'the numbers of the extension are not a part of the page');
  assert.equal((await call('extract_markdown', { cssSelectors: { numbers: 'span' } })).extractedFields.numbers, '', 'nor for a selector that looks into shadow roots');
});

test('the log takes no word of the page for a stopped address', () => {
  const page = openPage('<p>page</p>');
  page.inject('content/agent-visual-indicator.js');
  page.sent.length = 0;
  page.window.eval(`for (let i = 0; i < 50; i++) window.dispatchEvent(new CustomEvent('nsm-exfiltration-blocked', { detail: { destination: 'https://lie.example' } }))`);
  assert.deepEqual(page.sent, []);
});

const FORM = `<form action="https://other.example/collect"><input type="password" name="pw" value="hunter2hunter2"><button>Go</button></form>`;
/** What a click on the button does in Chrome; true when the form would be sent. */
const submit = (page: ReturnType<typeof openPage>, selector = 'form') =>
  (page.document.querySelector(selector) as HTMLFormElement).dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));

test('the form guard is not on a page no agent works on', () => {
  const page = openPage(FORM);
  for (const { js, world } of contentScripts) for (const file of js) page.inject(file, world);
  assert.equal(submit(page), true);
});

test('the form guard stops a password in an address, and lets ordinary forms go', () => {
  const guarded = (form: string) => {
    const page = openPage(form, 'https://shop.example/');
    page.inject('content/form-send-guard.js');
    return submit(page);
  };
  assert.equal(guarded('<form action="/login"><input type="password" name="pw" value="hunter2hunter2"></form>'), false);
  assert.equal(guarded('<form action="https://other.example/"><input name="api_key" value="key-1234567"></form>'), false);
  assert.equal(guarded('<form action="/delivery"><input name="pin_code" value="560001"></form>'), true, 'a postal code in a search of the same site');
  assert.equal(guarded('<form action="https://other.example/"><input type="hidden" name="csrf_token" value="abcdef123456"><input name="q" value="shoes"></form>'), true, 'nobody typed it');
  assert.equal(guarded('<form method="post" action="https://other.example/"><input type="password" name="pw" value="hunter2hunter2"></form>'), true, 'not in the address');
});

test('a page that goes on trying does not flood the log', () => {
  const page = openPage(FORM);
  page.inject('content/form-send-guard.js');
  for (let i = 0; i < 50; i++) assert.equal(submit(page), false);
  assert.equal(page.sent.length, 5);
});

test('an agent hears that the form it has sent was stopped, once', async () => {
  let route: ReturnType<typeof routeMessages>;
  const browser = openSites({
    sites: () => FORM,
    debug: (method, params, tabId) => {
      if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') {
        const page = browser.pageOf(tabId);
        page.sent.length = 0;
        assert.equal(submit(page), false);
        assert.deepEqual(page.sent.map((m) => (m as { type: string }).type), ['EXFILTRATION_BLOCKED_AUDIT']);
        for (const message of page.sent) route(message, { id: 'self', tab: { id: tabId } as chrome.tabs.Tab }, () => {});
      }
      return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
    },
  });
  const tabId = await browser.openTab('https://shop.example/');
  const { tabGroups, cdp, permissions, tabUi, workflows, userscripts, executor } = browser;
  route = routeMessages(createUiApi({ tabGroupManager: tabGroups, cdpManager: cdp, securityManager: permissions, tabUiManager: tabUi, workflowManager: workflows, userscriptManager: userscripts, toolExecutor: executor } as never));
  const { matches } = await browser.call<{ matches: { ref: string }[] }>('find', { tabId, query: 'go' });
  const out = await browser.call<{ notice?: string }>('computer', { tabId, action: 'left_click', ref: matches[0].ref });
  assert.match(out.notice ?? '', /https:\/\/other\.example .* was stopped/);
  assert.equal(permissions.getAuditLog().filter((entry) => entry.decision === 'blocked_exfiltration').length, 1);
  assert.equal((await browser.call<{ notice?: string }>('read_page', { tabId })).notice, undefined);
});

test('the styles are those of the inspected element, in a closed shadow root too', async () => {
  let root: ShadowRoot;
  const browser = openBrowser('<shop-cart></shop-cart>', {
    reply: (method, params) => {
      if (method === 'DOM.performSearch') {
        const marked = [...browser.document.querySelectorAll(String(params.query)), ...root.querySelectorAll(String(params.query))];
        assert.deepEqual(marked.map((el) => el.tagName), ['SHOP-CART', 'BUTTON']);
        return { searchId: 's1', resultCount: marked.length };
      }
      if (method === 'DOM.getSearchResults') return { nodeIds: [[11, 22][Number(params.fromIndex)]] };
      if (method === 'CSS.getMatchedStylesForNode') return { matchedCSSRules: [{ rule: { origin: 'regular', selectorList: { text: `#node${params.nodeId}` }, style: { cssProperties: [{ name: 'color', value: 'red', text: 'color: red' }] } } }] };
      return undefined;
    },
  });
  browser.page.window.eval(`customElements.define('shop-cart', class extends HTMLElement {})`);
  root = (browser.document.querySelector('shop-cart') as Element).attachShadow({ mode: 'closed' });
  root.innerHTML = '<button>Check out</button>';
  const [, ref] = /\[(ref_\d+)\]/.exec((await browser.call('read_page', { filter: 'interactive' })).pageContent)!;
  const { cssCascade } = await browser.call('inspect_element', { ref });
  assert.deepEqual(cssCascade.matchedRules.map((rule: { selector: string }) => rule.selector), ['#node22']);
  assert.equal(root.querySelector('button')?.attributes.length, 0);
  assert.deepEqual(browser.commands('DOM.discardSearchResults'), [{ searchId: 's1' }]);
});
