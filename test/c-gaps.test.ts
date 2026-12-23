// Review of part C: tests that pass on 53dc658 and turn red when the named line is taken out; no test of the repository does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openBrowser as openPage } from './browser.ts';
import { openBrowser } from './sites.ts';

type Any = any;
const metrics = { cssVisualViewport: { zoom: 1, clientWidth: 1000, clientHeight: 700, pageX: 0, pageY: 0 }, cssContentSize: { width: 1000, height: 700 } };
const tab = async (html = '<title>x</title>') => {
  const b = openBrowser({ sites: () => html, debug: (m) => (m === 'Page.getLayoutMetrics' ? metrics : m === 'Page.captureScreenshot' ? { data: 'iVBORw0KGgo=' } : m === 'WebAuthn.addVirtualAuthenticator' ? { authenticatorId: 'a1' } : {}) });
  const tabId = await b.openTab('https://a.example/');
  return { b, tabId, call: (tool: string, args: object = {}) => b.call<Any>(tool, { tabId, ...args }) };
};

test('C37 import_state puts a partitioned cookie back into its partition (row 86)', async () => {
  const { b, call } = await tab();
  const set: Any[] = [];
  Object.assign(b.fake, { cookies: { set: async (cookie: object) => (set.push(cookie), cookie) } });
  await call('storage_manager', { action: 'import_state', cookies: [{ name: 'a', value: '1', domain: 'a.example', hostOnly: true, path: '/', partitionKey: { topLevelSite: 'https://top.example' } }] });
  assert.deepEqual(set[0].partitionKey, { topLevelSite: 'https://top.example' });
});

test('C38 the audit says that it did not check the contrast of the whole page (row 95)', async () => {
  const { call } = await tab(`<html lang="en"><title>t</title><h1>T</h1>${'<p>text</p>'.repeat(3001)}</html>`);
  const { issues } = await call('a11y_seo_audit', { maxIssues: 100 });
  assert.match(issues.map((i: Any) => i.message).join('\n'), /first 3000 elements/);
});

test('C39 the contrast check ends when the way up from a text is a circle (row 103)', { timeout: 15_000 }, async () => {
  // The test of the repository uses a button, whose own background ends the way at once.
  const { call, document } = openPage('<form><p id="p">text</p></form>', { layout: { '#p': [10, 10, 50, 20], p: [10, 10, 50, 20] } } as Any);
  const [form, p] = ['form', 'p'].map((name) => document.querySelector(name) as Element);
  Object.defineProperty(p, 'getBoundingClientRect', { value: () => ({ width: 50, height: 20, left: 10, top: 10, right: 60, bottom: 30, x: 10, y: 10 }) });
  let steps = 0;
  Object.defineProperty(form, 'parentElement', { get: () => { if (++steps > 5000) throw new Error('goes round for ever'); return p; } });
  await call('a11y_seo_audit', {});
  assert.ok(steps > 0 && steps <= 512, `${steps} times round`);
});

test('C40 a mock with delayMs answers later', async () => {
  const { b, tabId, call } = await tab();
  await call('network_intercept', { action: 'add', urlPattern: '*', body: 'x', delayMs: 200 });
  void b.emit(tabId, 'Fetch.requestPaused', { requestId: 'r', request: { url: 'https://a.example/api', method: 'GET', headers: {} } });
  const answered = () => b.commands.some((c) => c.method === 'Fetch.fulfillRequest');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(answered(), false);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(answered(), true);
});

test('C41 a picture of an element without its background leaves no style on the page', async () => {
  const { b, tabId, call } = await tab('<title>x</title><p id="x">hi</p>');
  const { window, document } = b.pageOf(tabId) as Any;
  window.Element.prototype.getBoundingClientRect = () => ({ width: 50, height: 20, left: 10, top: 10, right: 60, bottom: 30, x: 10, y: 10 });
  window.Element.prototype.scrollIntoView = () => {};
  let seen = 0;
  const { appendChild } = window.Node.prototype;
  window.Node.prototype.appendChild = function (this: Any, node: Any) { if (node.id === 'nsm-temp-isolate-bg') seen++; return appendChild.call(this, node); };
  await call('capture_page', { mode: 'element', selector: '#x', omitBackground: true, isolateElement: true }).catch(() => {}); // the picture here is not one
  assert.equal(seen, 1, 'the style was put on the page');
  assert.equal(document.getElementById('nsm-temp-isolate-bg'), null);
});

test('C42 configure_webauthn disable gives the page its real passkeys back', async () => {
  const { b, call } = await tab();
  await call('configure_webauthn', { action: 'enable' });
  await call('configure_webauthn', { action: 'disable' });
  assert.equal(b.commands.at(-1)?.method, 'WebAuthn.disable');
});
