import assert from 'node:assert/strict';
import { test } from 'node:test';
import { transformSync } from 'esbuild';
import { openBrowser } from './sites.ts';

type Any = any;
const metrics = { cssVisualViewport: { zoom: 1 } };

/** A tab of the agent. `debug` answers the debugger commands it knows; the rest is an empty success. */
const tab = async (html = '<title>x</title><input name="q">', debug: (method: string, params: Any) => unknown = () => undefined) => {
  const b = openBrowser({ sites: () => html, debug: (m, p) => debug(m, p) ?? (m === 'Page.getLayoutMetrics' ? metrics : {}) });
  const tabId = await b.openTab('https://a.example/');
  const page = b.pageOf(tabId);
  return {
    b,
    tabId,
    document: page.document as Any,
    window: page.window as Any,
    sent: (method: RegExp) => b.commands.filter((c) => method.test(c.method)),
    call: (tool: string, args: object = {}) => b.call<Any>(tool, { tabId, ...args }),
  };
};

test('extract_markdown counts a list once, however long it is', async () => {
  const read = async (items: number) => {
    const { call, window } = await tab(`<main><ol>${Array.from({ length: items }, (_, i) => `<li>Item ${i}</li>`).join('')}</ol></main>`);
    const own = Object.getOwnPropertyDescriptor(window.Element.prototype, 'children')!;
    let seen = 0;
    Object.defineProperty(window.Element.prototype, 'children', { ...own, get() { const list = own.get!.call(this); seen += list.length; return list; } });
    await call('extract_markdown', { mode: 'markdown' });
    return seen;
  };
  const small = await read(100);
  const large = await read(400);
  assert.ok(large < Math.max(small, 1) * 8, `4 times the items cost ${(large / small).toFixed(1)} times the work`);
});

test('extract_markdown numbers a list as the browser shows it', async () => {
  const { call } = await tab('<main><ol start="5"><li>a</li><li value="9">b</li><li>c<ol><li>d</li><li>e</li></ol></li></ol><ol reversed><li>x</li><li>y</li></ol><ul><li>z</li></ul></main>');
  const { markdown } = await call('extract_markdown', { mode: 'markdown' });
  assert.deepEqual(markdown.split('\n').map((l: string) => l.trimEnd()).filter(Boolean), ['5. a', '9. b', '10. c', '    1. d', '    2. e', '2. x', '1. y', '- z']);
});

test('extract_markdown reads an article that stands inside a list', async () => {
  const { call } = await tab('<ol start="3"><li>no</li><li><article><p>yes</p></article></li></ol>');
  assert.match((await call('extract_markdown', { mode: 'markdown' })).markdown, /yes/);
});

test('a `debugger;` of the page does not stop it while a logpoint is set', async () => {
  const { call, sent } = await tab(undefined, (m) => (m === 'Debugger.setBreakpointByUrl' ? { breakpointId: 'b1', locations: [{}] } : m.startsWith('Runtime.') ? { result: {} } : undefined));
  await call('set_logpoints', { action: 'add', urlPattern: 'app.js', lineNumber: 3, expression: 'x' });
  const debuggerCommands = sent(/^Debugger\./);
  assert.deepEqual(debuggerCommands.slice(0, 2).map((c) => [c.method, c.params]), [['Debugger.enable', {}], ['Debugger.setSkipAllPauses', { skip: true }]]);
});

test('wipe_logs without a tab clears the trace only when clearTraces asks for it', async () => {
  const { b, call } = await tab();
  await call('get_page_text');
  const spans = async () => (await b.call<Any>('session_trace', { action: 'list_spans' })).spans.filter((s: Any) => s.toolName === 'get_page_text' || /get_page_text/.test(JSON.stringify(s))).length;
  assert.equal(await spans(), 1);
  await assert.rejects(b.call('wipe_logs', {}), /tabId.*clearTraces|clearTraces.*tabId/);
  await assert.rejects(b.call('wipe_logs', { clearTraces: false }), /clearTraces/);
  assert.equal(await spans(), 1);
  assert.ok((await b.call<Any>('wipe_logs', { clearTraces: true })).traceSpansCleared > 0);
  assert.equal(await spans(), 0);
});

/** The title and the text of an exported test, read the way Node reads the file. */
const exported = async (steps: object[], testName: string) => {
  const { b } = await tab();
  await b.call('workflow_recorder', { action: 'save', name: 'S', startUrl: 'https://a.example/', steps });
  const { specCode } = await b.call<Any>('workflow_recorder', { action: 'export_playwright', name: 'S', testName });
  const titles: string[] = [];
  const { code } = transformSync(specCode.replace(/^import .*$/m, ''), { loader: 'ts' });
  new Function('test', 'expect', code)((title: string) => titles.push(title), () => {});
  return { specCode: specCode as string, titles };
};

test('an exported test has exactly the title that was given, of any kind', async () => {
  for (const title of ["it's", 'path C:\\', 'two\nlines', `"a" 'b' \`c\` \\ \u2028 \${d}`]) {
    assert.deepEqual((await exported([{ type: 'click', selector: '#a' }], title)).titles, [title]);
  }
});

test('an exported test finds an element by the attribute the page has', async () => {
  const click = async (selector: string) => (await exported([{ type: 'click', selector, label: 'Buy', tag: 'button' }], 't')).specCode;
  assert.match(await click('button[data-testid="buy"]'), /page\.getByTestId\("buy"\)\.click/);
  for (const name of ['data-qa', 'data-cy', 'data-test-id']) {
    assert.ok((await click(`button[${name}="buy"]`)).includes(`page.locator(${JSON.stringify(`button[${name}="buy"]`)}).click`), name);
  }
});

test('export_playwright makes a Playwright test and nothing else', async () => {
  const { b } = await tab();
  await b.call('workflow_recorder', { action: 'save', name: 'S', startUrl: 'https://a.example/', steps: [{ type: 'click', selector: '#a' }] });
  const made = await b.call<Any>('workflow_recorder', { action: 'export_playwright', name: 'S', framework: 'vitest' });
  assert.equal(made.framework, 'playwright');
  assert.match(made.specCode, /^import \{ test, expect \} from '@playwright\/test';/);
});
