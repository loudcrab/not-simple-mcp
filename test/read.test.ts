import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrowserOptions, openBrowser } from './browser.ts';

const lines = (out: { pageContent: string }) => out.pageContent.split('\n').map((line) => line.trim().replace(/ \[ref_\d+\]/, ''));
const read = async (html: string, args: object = {}, options?: BrowserOptions) => lines(await openBrowser(html, options).call('read_page', args));

test('a control is named by its label, without its own text', async () => {
  const found = await read(
    `<label>Email <input id="a"></label>
     <label>Country <select><option>Georgia</option><option selected>France</option></select></label>
     <span id="t1">Delivery</span><span id="t2">city</span><input aria-labelledby="t1 t2" placeholder="Batumi">
     <label for="q">Search site</label><input id="q" placeholder="Type here">
     <label><input type="checkbox"> I agree</label>
     <button>Save <b>all</b></button><div role="button"><span>Send</span></div><div contenteditable="true" aria-label="Message"></div>`,
    { filter: 'interactive' }
  );
  assert.deepEqual(found, [
    'textbox "Email"',
    'combobox "Country" value="France"',
    'textbox "Delivery city"',
    'textbox "Search site"',
    'checkbox "I agree" type="checkbox" value="on" checked=false',
    'button "Save all"',
    'button "Send"',
    'textbox "Message"',
  ]);
});

test('a list shows what is chosen now, and controls show their state', async () => {
  const browser = openBrowser(`<select id="s"><option value="r" selected>Red</option><option value="g">Green</option></select>
    <fieldset disabled><input id="off"></fieldset><input readonly value="7"><button aria-expanded="false">Menu</button>
    <div role="tab" aria-selected="true">Info</div><button aria-pressed="true">Bold</button><div role="switch" aria-checked="false" aria-disabled="true">Dark</div>`);
  browser.page.document.querySelector<HTMLSelectElement>('#s')!.value = 'g';
  assert.deepEqual(lines(await browser.call('read_page', { filter: 'interactive' })), [
    'combobox value="Green"',
    'textbox disabled',
    'textbox value="7" readonly',
    'button "Menu" expanded=false',
    'tab "Info" selected=true',
    'button "Bold" pressed=true',
    'switch "Dark" disabled checked=false',
  ]);
});

test('a label names what it belongs to, however it is tied to it', async () => {
  const { page, call } = openBrowser(`<label for="twice">First</label><label for="twice">Second</label><input id="twice"><input id="twice">
    <label for="box">Custom</label><div id="box" role="checkbox"></div><label for="in">From outside</label><x-in></x-in>
    <label>Around <select><option>One</option></select></label><label for="">Nobody</label><input id="">
    <label for="mail">Mail <a href="#">why?</a><button>Help</button></label><input id="mail">`);
  const root = page.document.querySelector('x-in')!.attachShadow({ mode: 'open' });
  root.innerHTML = '<input id="in"><label for="own">Own</label><input id="own">';
  const controls = lines(await call('read_page', { filter: 'interactive' })).filter((line) => /^(?:textbox|combobox|checkbox)/.test(line));
  assert.deepEqual(controls, [
    'textbox "First Second"',
    'textbox "First"',
    'checkbox "Custom"',
    'textbox "From outside"',
    'textbox "Own"',
    'combobox "Around" value="One"',
    'textbox',
    'textbox "Mail why?"',
  ]);
});

test('labels are looked up once for a page, and the text of a container is read once, however many elements it has', async () => {
  const work = async (rows: number) => {
    const { page, call } = openBrowser(`<section>${'<div><label>Open <input value="1"></label><button id="b">Buy</button></div>'.repeat(rows)}</section>`);
    const { Element, Document, Node, HTMLInputElement, HTMLButtonElement } = page.window;
    const count = { labels: 0, container: 0 };
    for (const proto of [HTMLInputElement.prototype, HTMLButtonElement.prototype]) {
      Object.defineProperty(proto, 'labels', { get: () => void count.labels++ });
    }
    for (const proto of [Element.prototype, Document.prototype]) {
      for (const name of ['querySelector', 'querySelectorAll'] as const) {
        const own = proto[name] as (selector: string) => unknown;
        Object.assign(proto, { [name](this: object, selector: string) { if (/^label/.test(selector)) count.labels++; return own.call(this, selector); } });
      }
    }
    const text = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')!;
    Object.defineProperty(Node.prototype, 'textContent', { ...text, get(this: Element) { if (this.tagName === 'SECTION') count.container++; return text.get!.call(this); } });
    assert.ok((await call('find', { query: 'Buy' })).matches.length > 0);
    return count;
  };
  assert.deepEqual(await work(5), await work(20));
});

test('an element that web components show through slots is there once, however deep they lie in each other', async () => {
  const { page, call } = openBrowser('<x-0></x-0><x-named><button slot="end">Close</button></x-named><x-own></x-own>');
  let host = page.document.querySelector('x-0') as Element;
  for (let depth = 1; depth <= 4; depth++) {
    host.attachShadow({ mode: depth % 2 ? 'open' : 'closed' }).innerHTML = '<section><slot></slot></section>';
    host = host.appendChild(page.document.createElement(depth < 4 ? `x-${depth}` : 'p'));
  }
  host.innerHTML = '<button>Buy</button>';
  page.document.querySelector('x-named')!.attachShadow({ mode: 'open' }).innerHTML = '<slot name="end"></slot>';
  page.document.querySelector('x-own')!.attachShadow({ mode: 'open' }).innerHTML = '<slot><button>Help</button></slot>';

  const buttons = lines(await call('read_page', {})).filter((line) => line.startsWith('button'));
  assert.deepEqual(buttons, ['button "Buy"', 'button "Close"', 'button "Help"']);
  assert.equal((await call('find', { query: 'Buy' })).matches.length, 1);
});

test('a diff shows changes of the page only, whatever was read in between', async () => {
  const { call, document } = openBrowser(`<button id="a">One</button><p>Text</p>${'<button>More</button>'.repeat(50)}`);
  const diff = async (args = {}) => {
    const { addedCount, changedCount, removedCount } = await call('read_page', { diff: true, ...args });
    return [addedCount, changedCount, removedCount];
  };
  await call('read_page', {});
  await call('read_page', { filter: 'interactive' });
  await call('read_page', { max_chars: 40 });
  await call('read_page', { boxes: true });
  assert.deepEqual(await diff(), [0, 0, 0]);
  assert.deepEqual(await diff({ filter: 'interactive' }), [0, 0, 0]);
  assert.equal((await call('read_page', { diff: true, depth: 3 })).mode, 'full_baseline');
  (document.getElementById('a') as HTMLElement).textContent = 'Two';
  assert.deepEqual(await diff({ max_chars: 40 }), [0, 1, 0]);
});

test('a diff after scrolling says that the page was scrolled', async () => {
  const { call, page } = openBrowser('<button id="a">A</button><button id="b">B</button>', { layout: { '#a': [0, 0, 50, 20], '#b': [0, 1500, 50, 20] } });
  await call('read_page', {});
  page.window.scrollTo(0, 1400);
  const out = await call('read_page', { diff: true });
  assert.deepEqual([out.addedCount, out.removedCount], [1, 1]);
  assert.match(out.scrolled, /scrolled/);
  assert.equal('scrolled' in (await call('read_page', { diff: true })), false);
});

const FRAMES = '<iframe src="https://pay.example/form?card=1"></iframe><iframe hidden style="display:none" src="https://track.example/"></iframe>';

test('reading says what it left out, and nothing when it read everything', async () => {
  const layout = { '#a': [0, 0, 50, 20], '#b': [0, 1500, 50, 20], '#c': [0, 1600, 50, 20] } as const;
  const { call } = openBrowser(`<button id="a">A</button><button id="b">B</button><button id="c">C</button>${FRAMES}`, { layout: layout as never });
  const { notShown } = await call('read_page', {});
  assert.match(notShown, /^2 elements outside the visible part.*1 frame .*\(https:\/\/pay\.example\/form\)/);
  assert.doesNotMatch(notShown, /track|card/);
  assert.match((await call('get_page_text', {})).notShown, /1 frame/);
  assert.match((await call('find', { query: 'b' })).notShown, /1 frame/);

  const nested = openBrowser('<ul><li><ul><li><button>Deep</button></li></ul></li></ul>');
  assert.match((await nested.call('read_page', { depth: 2 })).notShown, /below depth 2/);
  for (const tool of ['read_page', 'get_page_text'] as const) assert.equal('notShown' in (await nested.call(tool, {})), false, tool);
});

test('get_page_text reads all articles of a list, and says what is outside the one it read', async () => {
  const list = openBrowser('<article>First</article><article>Second</article>');
  assert.match((await list.call('get_page_text', {})).text, /First\s*Second/);
  const one = openBrowser('<header>Shop of the year</header><article>Story</article>');
  const out = await one.call('get_page_text', {});
  assert.equal(out.text, 'Story');
  assert.match(out.notShown, /Only <article> was read: about 16 characters/);
});

test('find looks at the whole page, but not at what cannot be scrolled to', async () => {
  const { call } = openBrowser('<a id="skip" href="#x">Skip to checkout</a><button id="low">Checkout</button>', {
    layout: { '#skip': [-9999, 0, 50, 20], '#low': [0, 9000, 50, 20] },
  });
  const { matches } = await call('find', { query: 'checkout' });
  assert.deepEqual(matches.map((m: { name: string; offscreen?: boolean }) => [m.name, m.offscreen]), [['Checkout', true]]);
});

test('a ref of the previous page does not work on the next one', async () => {
  const before = openBrowser('<button>Cancel</button><button>Back</button>');
  await before.call('read_page', {});
  const old = before.page.refOf('button');
  const after = openBrowser('<button>Delete</button><button>Pay</button>');
  await after.call('read_page', {});
  for (const [tool, args] of [['computer', { action: 'left_click', ref: old }], ['form_input', { ref: old, value: 'x' }], ['read_page', { ref_id: old }], ['file_upload', { ref: old, files: [{ name: 'a', base64: '' }] }]] as const) {
    await assert.rejects(after.call(tool, args as never), /is not on this page/, tool);
  }
  assert.deepEqual(after.clicks(), []);
});

test('wait_for names a wrong selector at once, and frames when time runs out', async () => {
  const { call } = openBrowser(`<p>Ready</p>${FRAMES}`);
  const started = Date.now();
  await assert.rejects(call('wait_for', { selector: 'div[', timeoutMs: 5000 }), /'div\[' is not a valid CSS selector/);
  assert.ok(Date.now() - started < 1000);
  await assert.rejects(call('wait_for', { selector: '#none', timeoutMs: 500 }), /timed out after 500ms.*pay\.example/);
  assert.equal((await call('wait_for', { text: 'Ready' })).matched, true);
});
