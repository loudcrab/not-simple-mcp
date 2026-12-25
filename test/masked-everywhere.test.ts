import assert from 'node:assert/strict';
import test, { before, beforeEach } from 'node:test';
import { executeIn, type Injection, openPage } from './page.ts';
import { settle, startWorker } from './worker.ts';

let count = 0;
/** Every masked place holds its own, so a leak shows where it comes from. */
const secret = () => `hunter${++count}`;
const LEAK = /hunter\d+/;
const TYPED = secret();
const HTML = `
  <style>.font { font-family: text-security-disc }</style>
  <main>
    <h1>Vault <b class="dots">${secret()}</b></h1>
    <p id="line">Key: <span class="font">${secret()}</span> shown</p>
    <p class="dots" style="color: #eee; background: #fff">${secret()}</p>
    <section><a href="https://b.example/x">Open <i class="dots">${secret()}</i></a> <button id="go">Go <i class="dots">${secret()}</i></button> <button class="dots">${secret()}</button></section>
    <table><tr><td>Token</td><td class="dots">${secret()}</td></tr></table>
    <pre><code>key=<span class="dots">${secret()}</span></code></pre>
    <form>
      <label for="code">Access <i class="dots">${secret()}</i></label><input id="code" class="dots" value="${TYPED}">
      <textarea id="note" class="dots">${secret()}</textarea>
      <textarea id="secret">${secret()}</textarea>
      <select id="pick" class="dots"><option selected>${secret()}</option></select>
      <div id="free" class="dots" contenteditable="true">${secret()}</div>
      <input id="city" value="Oslo">
    </form>
  </main>`;

const page = openPage(HTML, 'https://a.example/', undefined, { bare: true });
const at = (selector: string) => page.document.querySelector(selector) as HTMLElement;
// jsdom drops this property. In Chrome what is inside the element inherits it.
const styleOf = page.window.getComputedStyle.bind(page.window);
page.window.getComputedStyle = (el: Element) =>
  Object.assign(styleOf(el), { webkitTextSecurity: el.closest('.dots') ? 'disc' : 'none' });
const box = { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 };
page.window.Element.prototype.getBoundingClientRect = () => box as DOMRect;
/** A click by coordinates lands here. */
let pointed = '#code';
page.document.elementFromPoint = () => at(pointed);

const worker = await startWorker(({ fake, addTab }) => {
  fake.scripting.executeScript = ((injection: Injection) => executeIn(page, injection)) as never;
  fake.tabs.create = async (props) => ({ ...addTab({ ...props, url: 'https://a.example/' }) });
  page.chrome.runtime.sendMessage = async (m) => void (await worker.ask(m as { type: string }, { url: 'https://a.example/', tab: worker.tabs.get(tabId) }));
});
const { ask, answer, call, areas, toExtension, toPages, notifications } = worker;
let tabId = 0;
const outside = () => JSON.stringify([areas, toExtension, toPages, [...notifications.values()]]);

before(async () => {
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot' } });
  tabId = (await call('s', 'tabs_create_mcp')).createdTabId as number;
  const paint = { startTime: 10, element: at('#line') } as unknown as PerformanceEntry;
  page.window.performance.getEntriesByType = () => [];
  Object.assign(page.window, {
    PerformanceObserver: class {
      seen: PerformanceEntry[] = [];
      observe = ({ type }: { type: string }) => void (this.seen = type === 'largest-contentful-paint' ? [paint] : []);
      takeRecords = () => this.seen;
      disconnect() {}
    },
  });
  // The components of the page keep what was typed, nested and under names of their own.
  const component = (props: object) => ({ type: Object.assign(() => {}, { displayName: 'Field' }), memoizedProps: props });
  Object.assign(at('#code'), { __reactFiber$x: component({ field: { value: TYPED }, initial: TYPED, hint: `was ${TYPED}!`, size: 4 }) });
  Object.assign(at('#line'), { __reactFiber$x: component({ values: [at('#line span').textContent], title: 'Line', children: at('#free').textContent }) });
});

// The page was reloaded: a tool has to bring the script that knows what is masked.
beforeEach(() =>
  page.run(() => {
    Object.assign(window, { __generateAccessibilityTree: undefined, __nsmRedactText: undefined, __nsmIsSensitive: undefined, __nsmSecretFor: undefined });
  })
);

/** Each reads the page in its own way; `sees` proves that it did. */
const readers: [string, object, RegExp][] = [
  ['read_page', { filter: 'all' }, /Oslo/],
  ['read_page', { filter: 'interactive' }, /Oslo/],
  ['get_page_text', {}, /shown/],
  ['extract_markdown', { mode: 'all', cssSelectors: { key: '#line', cell: 'td', field: '#free' } }, /shown/],
  ['extract_markdown', { mode: 'text' }, /shown/],
  ['find', { query: 'access code' }, /ref_/],
  ['find', { query: 'hunter' }, /matches/],
  ['semantic_tab_search', { query: 'vault' }, /shown/],
  ['web_search', { query: 'x', engine: 'custom', customUrlTemplate: 'https://a.example/?q={query}' }, /b\.example/],
  ['parallel_extract', { urls: ['https://a.example/'] }, /shown/],
  ['inspect_element', { selector: '#code' }, /"componentName":"Field".*"size":4/],
  ['inspect_element', { selector: '#line' }, /"title":"Line"/],
  ['a11y_seo_audit', {}, /Low contrast ratio/],
  ['performance_audit', { action: 'insights' }, /shown/],
  ['page_annotate', { action: 'show' }, /annotated/],
  ['form_input', { selector: '#city', value: 'Bergen' }, /success/],
  ['smart_act', { instruction: 'click Go' }, /left_click/],
];
for (const [tool, args, sees] of readers) {
  test(`${tool} ${JSON.stringify(args)} does not return masked text`, async () => {
    // smart_act presses only what lies there.
    pointed = tool === 'smart_act' ? '#go' : '#code';
    const out = JSON.stringify(await call('s', tool, ['web_search', 'parallel_extract', 'semantic_tab_search'].includes(tool) ? args : { tabId, ...args }));
    assert.match(out, sees);
    assert.doesNotMatch(out, LEAK);
  });
}

test('a component shows no beginning of a masked text where a long value is cut', async () => {
  const hidden = at('#line span').textContent;
  const cutAt = (length: number) => `${'x'.repeat(length - 4)}${hidden}`;
  const props = { children: cutAt(80), hint: cutAt(140), nested: { children: cutAt(140), list: [cutAt(80)] }, title: 'Cut' };
  Object.assign(at('#go'), { __reactFiber$x: { type: Object.assign(() => {}, { displayName: 'Row' }), memoizedProps: props } });
  const out = JSON.stringify(await call('s', 'inspect_element', { tabId, selector: '#go' }));
  assert.match(out, /"title":"Cut"/);
  assert.doesNotMatch(out, /xh/, 'the first letters are there');
});

test('wait_for does not confirm a guess', async () => {
  const wait = (text: string) => call('s', 'wait_for', { tabId, text, timeoutMs: 200 }).then((out) => out.matched, (err: Error) => err.message);
  assert.equal(await wait('shown'), true);
  assert.match(String(await wait(at('#free').textContent ?? '')), /timed out/);
});

test('a question about a click or a fill names its target without the masked text', async () => {
  // The tab was opened in Autopilot, which is no answer about its site.
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'strict_ask', allowedDomains: ['a.example'] } });
  for (pointed of ['#code', '#line', '#go', '#note', '#secret', '#pick', '#free']) {
    const target = pointed;
    for (const [tool, args] of [
      ['computer', { action: 'left_click', coordinate: [1, 1] }],
      ['form_input', { selector: target, value: 'x' }],
    ] as const) {
      const asked = assert.rejects(call('s', tool, { tabId, ...args }), /User denied/);
      const question = JSON.stringify(await answer('deny'));
      await asked;
      assert.match(question, /"summary":".+"/);
      assert.doesNotMatch(question, LEAK, `${tool} ${target}`);
    }
  }
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot' } });
});

test('the recorder keeps no masked text', async () => {
  // Only what the person does is recorded, and events of a test are never that.
  const listeners = new Map<string, (event: object) => void>();
  page.document.addEventListener = (type: string, listener: never) => void listeners.set(type, listener);
  await call('s', 'workflow_recorder', { action: 'start', tabId, name: 'w' });
  for (const selector of ['#line', '#go', '#code', 'tr', '#free']) listeners.get('click')?.({ isTrusted: true, target: at(selector) });
  for (const selector of ['#code', '#note', '#secret', '#pick', '#city']) listeners.get('change')?.({ isTrusted: true, target: at(selector) });
  await settle();
  const { workflow } = (await call('s', 'workflow_recorder', { action: 'stop', tabId })) as { workflow: { steps: { type: string }[] } };
  assert.deepEqual(workflow.steps.map((s) => s.type).slice(-10), [...Array(5).fill('click'), ...Array(5).fill('input')]);
  assert.match(JSON.stringify(workflow), /Bergen/);
  assert.doesNotMatch(JSON.stringify(workflow), LEAK);
});

test('the answer of a fill does not name the field by its old text', async () => {
  for (const selector of ['#secret', '#note']) {
    await call('s', 'read_page', { tabId, filter: 'all' });
    const out = JSON.stringify(await call('s', 'form_input', { tabId, ref: page.refOf(selector), value: 'new' }));
    assert.match(out, /"label"/);
    assert.doesNotMatch(out, LEAK);
  }
});

test('nothing masked was sent to other parts of the extension or stored', async () => {
  await new Promise((r) => setTimeout(r, 700));
  assert.match(JSON.stringify(areas.local.nsmAuditLog), /computer/);
  assert.doesNotMatch(outside(), LEAK);
});
