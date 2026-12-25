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

test('wait_for reads a page that came while it waited, also before the script of the extension is there', async () => {
  const waitFor = async (text: string) => {
    const b = openBrowser({ sites: (url) => (url.endsWith('/done') ? '<p>Order 7</p><p style="font-family: text-security-disc">secret-1</p>' : '<p>Please wait</p>') });
    const tabId = await b.openTab('https://a.example/');
    const waited = b.call('wait_for', { tabId, text, timeoutMs: 900 }).then(({ matched }) => matched, () => false);
    await new Promise((r) => setTimeout(r, 200));
    await b.fake.tabs.update(tabId, { url: 'https://a.example/done' });
    b.pageOf(tabId).run(() => void Object.assign(window, { __generateAccessibilityTree: undefined, __nsmRedactText: undefined, __nsmTexts: undefined }));
    return waited;
  };
  assert.equal(await waitFor('Order 7'), true);
  assert.equal(await waitFor('secret-1'), false);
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

test('an exported test uses the whole selector when it says more than one attribute', async () => {
  const click = async (selector: string) => (await exported([{ type: 'click', selector, label: 'Buy', tag: 'button' }], 't')).specCode;
  for (const selector of [
    '[data-testid="cart"] > button:nth-of-type(2)', '#cart [data-testid="buy"]', 'button[data-testid="buy"]:first-child', '[data-testid="a"][data-testid="b"]',
    '[aria-label="Menu"] li:nth-child(3)', 'button[aria-label="Buy"].wide', '[data-qa="cart"] button',
  ]) assert.ok((await click(selector)).includes(`page.locator(${JSON.stringify(selector)}).click`), selector);
  assert.match(await click('[data-testid="buy"]'), /getByTestId\("buy"\)/);
  assert.match(await click('button[aria-label="Buy now"]'), /getByRole\("button", \{ name: "Buy now" \}\)/);
});

test('export_playwright makes a Playwright test and nothing else', async () => {
  const { b } = await tab();
  await b.call('workflow_recorder', { action: 'save', name: 'S', startUrl: 'https://a.example/', steps: [{ type: 'click', selector: '#a' }] });
  const made = await b.call<Any>('workflow_recorder', { action: 'export_playwright', name: 'S', framework: 'vitest' });
  assert.equal(made.framework, 'playwright');
  assert.match(made.specCode, /^import \{ test, expect \} from '@playwright\/test';/);
});

/** Whatever is sent to the page does not arrive. */
const deaf = ({ fake }: Any) => void (fake.tabs.sendMessage = async () => { throw new Error('Could not establish connection. Receiving end does not exist.'); });

test('freezing animations is an error when the page did not hear it', async () => {
  const { b, call } = await tab();
  assert.equal((await call('page_annotate', { action: 'freeze_animations' })).status, 'animations_frozen');
  deaf(b);
  for (const action of ['freeze_animations', 'unfreeze_animations']) await assert.rejects(call('page_annotate', { action }), /did not answer.*animations/);
});

test('toggle_pill says when the page does not show the change', async () => {
  const { b, call } = await tab();
  assert.deepEqual(await call('session_trace', { action: 'toggle_pill', enabled: true }), { showTracePill: true });
  deaf(b);
  assert.deepEqual(await call('session_trace', { action: 'toggle_pill', enabled: false }), { showTracePill: false, shownOnPage: false });
});

test('memory that Chrome did not tell is null, not 0 MB', async () => {
  const { call } = await tab(undefined, (m) => { if (m === 'Performance.getMetrics') throw new Error('refused'); return undefined; });
  assert.equal((await call('performance_audit')).cdpMetrics.JSHeapUsedMB, null);
  const { call: told } = await tab(undefined, (m) => (m === 'Performance.getMetrics' ? { metrics: [{ name: 'JSHeapUsedSize', value: 3 * 1024 * 1024 }] } : undefined));
  assert.equal((await told('performance_audit')).cdpMetrics.JSHeapUsedMB, 3);
});

test('a wrong selector or file is named as the reason', async () => {
  const { call } = await tab('<title>x</title><input type="file">');
  await assert.rejects(call('inspect_element', { selector: ':::' }), /':::' is not a valid CSS selector/);
  await assert.rejects(call('capture_page', { mode: 'element', selector: ':::' }), /':::' is not a valid CSS selector/);
  const [, ref] = /\[(ref_\d+)\]/.exec((await call('read_page')).pageContent)!;
  await assert.rejects(call('upload_image', { base64Data: 'not base64!', filename: 'a.png', ref }), /Nothing was uploaded: .*a\.png.*base64/);
});

test('set_storage needs a value, and an empty one is a value', async () => {
  const { call, window } = await tab();
  await assert.rejects(call('storage_manager', { action: 'set_storage', key: 'k' }), /value is required/);
  assert.equal(window.localStorage.getItem('k'), null);
  for (const value of ['', 0, false]) {
    await call('storage_manager', { action: 'set_storage', key: 'k', value });
    assert.equal(window.localStorage.getItem('k'), String(value));
  }
});

test('close_tabs without a tab is an error and closes nothing', async () => {
  const { b, tabId } = await tab();
  const second = await b.openTab('https://b.example/');
  const close = (args: object) => b.call('tabs_manage_mcp', { action: 'close_tabs', ...args });
  for (const args of [{}, { tabIds: [] }]) await assert.rejects(close(args), /close_tabs needs tabId or tabIds/);
  assert.deepEqual([b.tabs.has(tabId), b.tabs.has(second)], [true, true]);
  await close({ tabId: second });
  assert.deepEqual([b.tabs.has(tabId), b.tabs.has(second)], [true, false]);
});

test('form_input with one field and a list of fields fills nothing and says why', async () => {
  const { call, document } = await tab('<title>x</title><input name="a"><input name="b">');
  const fields = [{ selector: '[name=b]', value: '2' }];
  for (const single of [{ selector: '[name=a]', value: '1' }, { value: '1' }]) {
    await assert.rejects(call('form_input', { ...single, fields }), /fields.*not both/);
  }
  assert.deepEqual([...document.querySelectorAll('input')].map((el: Any) => el.value), ['', '']);
  await call('form_input', { fields });
  assert.equal(document.querySelector('[name=b]').value, '2');
});

test('inspect_element says why there are no styles and no framework', async () => {
  let refused = false;
  const { b, call } = await tab('<title>x</title><button>Go</button>', (m) => { if (refused && /^(DOM|CSS)\./.test(m)) throw new Error('No node'); return undefined; });
  refused = true;
  const { scripting }: Any = b.fake;
  const run = scripting.executeScript;
  scripting.executeScript = async (what: Any) => { if (what.world === 'MAIN') throw new Error('Cannot access contents of the page.'); return run(what); };
  const out = await call('inspect_element', { selector: 'button' });
  assert.equal(out.tagName, 'button');
  assert.match(out.cssCascade.error, /No node/);
  assert.match(out.componentNote, /not read: Cannot access/);
  const { cssCascade, componentNote } = await call('inspect_element', { selector: 'button', includeCascade: false, includeFramework: false });
  assert.deepEqual([cssCascade, componentNote], [undefined, undefined]);
});

test('an action whose snapshot failed is reported as done, with the reason', async () => {
  const { b, call, document } = await tab();
  const { scripting }: Any = b.fake;
  const run = scripting.executeScript;
  scripting.executeScript = async (what: Any) => { if (what.func?.name === 'generateTree') throw new Error('The tab was closed.'); return run(what); };
  const out = await call('form_input', { selector: '[name=q]', value: 'x', includeSnapshot: 'all' });
  assert.equal(document.querySelector('[name=q]').value, 'x');
  assert.match(out.snapshot.error, /The tab was closed/);
});

test('semantic_tab_search names the tabs it could not read', async () => {
  const { b, tabId } = await tab('<title>Invoice</title><p>invoice 42</p>');
  const second = await b.openTab('https://b.example/invoice');
  const { scripting }: Any = b.fake;
  const run = scripting.executeScript;
  scripting.executeScript = async (what: Any) => { if (what.target.tabId === second) throw new Error('Cannot access contents of the page.'); return run(what); };
  const out = await b.call<Any>('semantic_tab_search', { query: 'invoice' });
  assert.equal(out.scannedTabs, 1);
  assert.deepEqual(out.notRead.tabIds, [second]);
  assert.deepEqual(out.matches.map((m: Any) => m.tabId).sort(), [tabId, second].sort(), 'its title and address are searched all the same');
});

test('the text of a component is found by semantic_tab_search, and counted when it is outside the article', async () => {
  const { b, call, document } = await tab('<title>Shop</title><article>Main words</article><x-a></x-a>');
  document.querySelector('x-a').attachShadow({ mode: 'open' }).innerHTML = '<p>zebra crossing</p>';
  assert.equal((await b.call<Any>('semantic_tab_search', { query: 'zebra' })).matchCount, 1);
  assert.match((await call('get_page_text')).notShown, /about 14 characters/);
});

test('the styles of an element say how many rules and properties were left out', async () => {
  const properties = Array.from({ length: 50 }, (_, i) => ({ name: `--p${i}`, value: '1', text: `--p${i}: 1` }));
  const rules = Array.from({ length: 40 }, (_, i) => ({ rule: { origin: 'regular', selectorList: { text: `.r${i}` }, style: { cssProperties: i ? [{ name: 'color', value: 'red', text: 'color: red' }] : properties } } }));
  const cascade = async (matchedCSSRules: object[]) => {
    const { call } = await tab('<title>x</title><button>Go</button>', (m) => (m === 'DOM.performSearch' ? { searchId: 's', resultCount: 1 } : m === 'DOM.getSearchResults' ? { nodeIds: [1] } : m === 'CSS.getMatchedStylesForNode' ? { matchedCSSRules } : undefined));
    return (await call('inspect_element', { selector: 'button' })).cssCascade;
  };
  const long = await cascade(rules);
  assert.deepEqual([long.matchedRules.length, long.truncated], [30, 'matchedRules: the first 30 of 40']);
  const [wide] = (await cascade(rules.slice(0, 1))).matchedRules;
  assert.deepEqual([wide.properties.length, wide.truncated], [35, 'properties: the first 35 of 50']);
  const [short, ...rest] = [await cascade(rules.slice(1, 3))].flatMap((c) => [c, ...c.matchedRules]);
  assert.ok([short, ...rest].every((part) => !('truncated' in part)));
});

test('the categories of a trace add up to its events, and the slowest events are the slowest', async () => {
  const { b, tabId, call } = await tab();
  await call('performance_audit', { action: 'start_trace' });
  const part = (cat: string, n: number, dur: number) => b.emit(tabId, 'Tracing.dataCollected', { value: Array.from({ length: n }, () => ({ name: 'e', cat, dur })) });
  await part('early', 14_990, 6000);
  await part('middle', 500, 10);
  await part('late', 500, 900_000);
  const stopped = call('performance_audit', { action: 'stop_trace' });
  await new Promise((r) => setTimeout(r, 20));
  await b.emit(tabId, 'Tracing.tracingComplete', {});
  const { eventCount, categoryCounts, slowEvents, slowEventCount } = await stopped;
  assert.deepEqual([eventCount, categoryCounts], [15_990, { early: 14_990, middle: 500, late: 500 }]);
  assert.deepEqual([slowEvents.length, slowEvents[0].cat, slowEventCount], [25, 'late', 15_490]);
});

/** Types into the element that `focus` has given the focus. */
const typed = async (html: string, focus: (document: Any) => void) => {
  const { b, tabId, document } = await tab(html);
  focus(document);
  return b.call<Any>('computer', { tabId, action: 'type', text: 'hello' });
};
const inFrame = (html: string, selector: string) => (document: Any) => {
  const frame = document.querySelector('iframe');
  frame.contentDocument.body.innerHTML = html;
  // jsdom gives the focus inside a frame to nobody.
  Object.defineProperty(frame.contentDocument, 'activeElement', { value: frame.contentDocument.querySelector(selector) ?? frame.contentDocument.body });
  frame.focus();
};

test('typing into a field inside a shadow root or a frame of the same site has no warning', async () => {
  for (const mode of ['open', 'closed']) {
    const out = await typed('<my-field></my-field>', (document) => {
      const { customElements, HTMLElement } = document.defaultView;
      for (const name of ['my-field', 'my-input']) customElements.define(name, class extends HTMLElement {});
      const outer = document.querySelector('my-field').attachShadow({ mode });
      outer.innerHTML = '<my-input></my-input>';
      const inner = outer.querySelector('my-input').attachShadow({ mode });
      inner.innerHTML = '<input>';
      inner.querySelector('input').focus();
    });
    assert.deepEqual(out, { action: 'type', length: 5 }, mode);
  }
  assert.deepEqual(await typed('<iframe></iframe>', inFrame('<input id="q">', '#q')), { action: 'type', length: 5 });
  assert.deepEqual(await typed('<iframe></iframe>', (document) => {
    inFrame('<p>text</p>', '#none')(document);
    document.querySelector('iframe').contentDocument.designMode = 'on';
  }), { action: 'type', length: 5 }, 'an editor that is a whole frame');
});

test('typing where no field has the focus has a warning, and where the field cannot be seen the answer says so', async () => {
  assert.match((await typed('<p>x</p>', () => {})).noFocusWarning, /No editable field/);
  assert.match((await typed('<iframe></iframe>', inFrame('<p>x</p>', '#none'))).noFocusWarning, /No editable field/);
  const other = await typed('<iframe></iframe>', (document) => {
    const frame = document.querySelector('iframe');
    Object.defineProperty(frame, 'contentDocument', { value: null });
    frame.focus();
  });
  const panel = await typed('<div></div>', (document) => {
    const root = document.querySelector('div').attachShadow({ mode: 'closed' });
    root.innerHTML = '<input>';
    root.querySelector('input').focus();
  });
  for (const [out, tag] of [[other, 'iframe'], [panel, 'div']]) {
    assert.equal(out.noFocusWarning, undefined);
    assert.match(out.note, /frame of another site.*cannot be seen/);
    assert.equal(out.focusedElement, tag);
  }
});

test('an icon that is a control or a picture with a name is on the list, once', async () => {
  const listed = async (html: string) => {
    const { call, window } = await tab(html);
    // jsdom has no boxes, and an svg has no offsetWidth.
    window.SVGElement.prototype.getClientRects = () => [{}];
    const { pageContent } = await call('read_page');
    const { matches } = await call('find', { query: 'close' });
    assert.equal(matches.length, pageContent.split('\n').filter((line: string) => /close/i.test(line)).length);
    return matches.map((m: Any) => m.role);
  };
  assert.deepEqual(await listed('<svg role="button" aria-label="Close" tabindex="0"><path d=""></path></svg>'), ['button']);
  assert.equal((await listed('<svg role="img" aria-label="Close of the month"></svg>')).length, 1);
  assert.equal((await listed('<svg role="img"><title>Close</title></svg>')).length, 1);
  assert.deepEqual(await listed('<svg><title>Close</title><path d=""></path></svg>'), [], 'a picture without a role is a decoration');
  assert.deepEqual(await listed('<svg role="presentation" aria-label="Close"></svg>'), []);
  assert.deepEqual(await listed('<button><svg role="img" aria-label="Close"></svg></button>'), ['img'], 'the button has no name of its own');
  for (const inside of ['role="img" aria-label="Close"', 'aria-label="Close"', 'tabindex="-1" aria-label="Close"']) {
    for (const [open, end] of [['<button aria-label="Close">', '</button>'], ['<a href="#" aria-label="Close">', '</a>'], ['<div role="button" aria-label="Close"><span>', '</span></div>'], ['<div role="link" tabindex="0" aria-label="Close">', '</div>']]) {
      assert.equal((await listed(`${open}<svg ${inside}></svg>${end}`)).length, 1, `${open} ${inside}`);
    }
  }
});

test('an exported test clicks at numbers', async () => {
  const { specCode } = await exported([{ type: 'click', coordinate: ['1e2', 34] }], 't');
  assert.match(specCode, /page\.mouse\.click\(100, 34\);/);
});

test('fields are filled also when the parameters that are not used come empty', async () => {
  for (const empty of [{ value: '' }, { ref: '', selector: '', value: '' }, { value: null }]) {
    const { call, document } = await tab('<title>x</title><input name="a">');
    await call('form_input', { ...empty, fields: [{ selector: '[name=a]', value: '1' }] });
    assert.equal(document.querySelector('[name=a]').value, '1', JSON.stringify(empty));
  }
});

test('close_tabs with an empty list closes the tab in tabId', async () => {
  const { b } = await tab();
  const second = await b.openTab('https://b.example/');
  await b.call('tabs_manage_mcp', { action: 'close_tabs', tabId: second, tabIds: [] });
  assert.equal(b.tabs.has(second), false);
});

test('a picture without a name is not on the list, a control without one is', async () => {
  const { call, window } = await tab('<title>x</title><svg role="img"><path d=""></path></svg><svg role="graphics-symbol"></svg><svg role="img" aria-label="Paid"></svg><svg role="button"></svg>');
  window.SVGElement.prototype.getClientRects = () => [{}];
  const { pageContent } = await call('read_page');
  assert.deepEqual(pageContent.match(/\b(?:img|graphics-symbol|button)\b.*/g)?.map((line: string) => line.split(' ')[0]), ['img', 'button'], pageContent);
});

test('extract_markdown is an error when the page gives no answer', async () => {
  const { b, call } = await tab('<title>x</title><main><p>Text</p></main>');
  const scripting: Any = b.fake.scripting;
  const run = scripting.executeScript;
  scripting.executeScript = async (injection: Any) => (/extract/i.test(injection.func?.name ?? '') ? [{ result: undefined }] : run(injection));
  await assert.rejects(call('extract_markdown'), /Failed to extract page content/);
});
