import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser } from './browser.ts';

const FORM = `<form action="/go"><input type="hidden" name="id" value="7"><select name="children" aria-label="Kids"><option>0</option><option>1</option></select>
  <label>City <input name="city"></label><button type="button">Search</button></form>`;

test('a form is read whole when a field has the name of one of its properties', async () => {
  const { call, clicks } = openBrowser(FORM);
  const { pageContent } = await call('read_page', {});
  for (const line of [/combobox "Kids"/, /textbox "City"/, /button "Search"/]) assert.match(pageContent, line);
  const found = await call('find', { query: 'city' });
  assert.equal(found.matches[0].name, 'City');
  await call('smart_act', { instruction: 'click Search' });
  assert.equal(clicks().length, 1);
  assert.match((await call('extract_markdown', {})).markdown, /City/);
  assert.equal((await call('inspect_element', { selector: 'button' })).domPath, 'html > body > form > button');
});

/** What a page puts on its button, and what inspect_element says about the framework. */
async function inspect(prepare: (button: any, form: any) => void) {
  const browser = openBrowser(`${FORM}<p>text</p>`);
  prepare(browser.document.querySelector('button'), browser.document.querySelector('form'));
  const out = await browser.call('inspect_element', { selector: 'button', includeFramework: true });
  assert.equal(out.tagName, 'button');
  return out.framework ?? null;
}
const KEY = '__reactFiber$x';
const Save = Object.assign(() => {}, { displayName: 'Save' });

test('inspect_element ends and describes the element whatever the page keeps on it', { timeout: 20_000 }, async () => {
  assert.equal(await inspect((b) => { b[KEY] = null; }), null);
  assert.equal(await inspect((b) => { b[KEY] = 1; }), null);
  assert.equal((await inspect((b, form) => { b[KEY] = null; form[KEY] = { type: Save }; })).componentName, 'Save', 'the next one up is asked');
  // The way up is a circle.
  assert.equal(await inspect((b, form) => Object.defineProperty(form, 'parentElement', { get: () => b })), null);

  const circle: Record<string, unknown> = { type: Save };
  circle.return = circle;
  assert.equal((await inspect((b) => { b[KEY] = circle; })).componentStack.length, 10);
  assert.equal(await inspect((b) => { b[KEY] = { get type() { throw new Error('no'); } }; }), null);
  assert.match((await inspect((b) => { b[KEY] = { type: { displayName: circle } }; })).componentName, /object/, 'a name is always text');
  assert.equal(await inspect((b) => { b.__vueParentComponent = { get type() { throw new Error('no'); } }; }), null);
});

test('a property that cannot be read does not hide the others', async () => {
  const { proxy: gone, revoke } = Proxy.revocable({}, {});
  revoke();
  const props = { title: 'Save', get broken() { throw new Error('no'); }, gone, userStore: gone, list: [1, gone], children: 'Text', token: 'abc' };
  const { props: seen } = await inspect((b) => { b[KEY] = { type: Save, memoizedProps: props }; });
  assert.deepEqual(seen, { title: 'Save', broken: '[unreadable]', gone: '[unreadable]', userStore: '[unreadable]', list: [1, '[unreadable]'], children: 'Text', token: '[REDACTED]' });
});

test('scrolling and the contrast check end when the way up is a circle', { timeout: 20_000 }, async () => {
  const browser = openBrowser(FORM, { layout: { button: [10, 10, 50, 20] } });
  const [form, button] = ['form', 'button'].map((name) => browser.document.querySelector(name) as Element);
  Object.defineProperty(form, 'parentElement', { get: () => button });
  assert.equal((await browser.call('a11y_seo_audit', {})).error, undefined);
  // A page in a minimized window is scrolled by a script.
  browser.chrome.windows.get = async () => ({ id: 1, state: 'minimized' });
  await browser.call('computer', { action: 'scroll', coordinate: [20, 15], scroll_direction: 'down', scroll_amount: 1 });
  assert.ok(browser.page.window.scrollY > 0);
});

test('the source of a React component is the file its stack names, and the answer says why there is no line', async () => {
  const stack = (...frames: string[]) => Object.assign(new Error('react-stack-top-frame'), { stack: ['Error: react-stack-top-frame', ...frames].join('\n    at ') });
  const jsx = 'exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1f2e:250:20)';
  const seen = async (button: object, component: object = {}) => {
    const { source, sourceDetail, sourceNote, componentStack } = await inspect((b) => { b[KEY] = { type: 'button', ...button, return: { type: Save, memoizedProps: {}, ...component } }; });
    return { source, line: sourceDetail?.lineNumber, sourceNote, componentStack };
  };

  const vite = await seen({ _debugStack: stack(jsx, 'Save (http://localhost:5173/src/Save.tsx?t=17:4:25)', 'Object.react_stack_bottom_frame (http://localhost:5173/node_modules/.vite/deps/react-dom_client.js:9:1)') }, { _debugStack: stack(jsx, 'http://localhost:5173/src/main.tsx:15:68') });
  assert.deepEqual([vite.source, vite.line, vite.componentStack], ['/src/Save.tsx', null, ['Save (/src/main.tsx)']]);
  assert.match(vite.sourceNote, /line.*compiled/);
  const next = await seen({ _debugStack: stack('Save (webpack-internal:///(app-pages-browser)/./src/app/(shop)/page.tsx:12:7)') });
  assert.equal(next.source, 'webpack-internal:///(app-pages-browser)/./src/app/(shop)/page.tsx');
  const chunks = 'http://localhost:3000/_next/static/chunks';
  const turbopack = await seen({ _debugStack: stack(`exports.jsxDEV (${chunks}/node_modules_next_dist_compiled_8ca6b690._.js:1262:20)`, `Save (${chunks}/src_app_page_tsx_e8c1f8a1._.js:21:7)`) });
  assert.equal(turbopack.source, '/_next/static/chunks/src_app_page_tsx_e8c1f8a1._.js');

  for (const nothing of [{}, { _debugStack: stack(jsx) }, { _debugStack: 'text' }, { _debugStack: { stack: 5 } }]) {
    const { source, sourceNote } = await seen(nothing);
    assert.equal(source, null);
    assert.match(sourceNote, /production build.*name of the component/);
    assert.doesNotMatch(sourceNote, /\b1[6-9]\b/, 'no version is blamed');
  }
  const exact = await seen({ _debugSource: { fileName: 'src/Save.tsx', lineNumber: 12, columnNumber: 5 }, _debugStack: stack('Save (http://localhost:5173/src/Other.tsx:4:25)') });
  assert.deepEqual([exact.source, exact.sourceNote], ['src/Save.tsx:12:5', undefined]);
});
