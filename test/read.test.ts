import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrowserOptions, openBrowser } from './browser.ts';
import { openPage } from './page.ts';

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
  const work = async (tool: 'find' | 'extract_markdown', rows: number) => {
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
    assert.match(JSON.stringify(await call(tool, tool === 'find' ? { query: 'Buy' } : { mode: 'markdown' })), /Open|Buy/);
    return count;
  };
  for (const tool of ['find', 'extract_markdown'] as const) assert.deepEqual(await work(tool, 5), await work(tool, 20), tool);
});

test('labels in a shadow root are found in one pass too, and what changes there counts at once', async () => {
  const page = openPage('<x-form></x-form>');
  const root = page.document.querySelector('x-form')!.attachShadow({ mode: 'open' });
  root.innerHTML = `<label for="f0">Password</label>${Array.from({ length: 20 }, (_, i) => `<input id="f${i}">`).join('')}`;
  let passes = 0;
  const own = root.querySelectorAll;
  root.querySelectorAll = (selector: string) => (passes++, own.call(root, selector) as never);
  const run = () =>
    page.run(() => {
      const { shadowRoot } = document.querySelector('x-form')!;
      const label = shadowRoot!.querySelector('label')!;
      const secret = () => [...shadowRoot!.children].filter((el) => window.__nsmIsSensitive?.(el)).map((el) => el.id);
      const watch = (then: () => void) => new MutationObserver(then).observe(shadowRoot!, { subtree: true, attributes: true });
      watch(() => {});
      label.title = 'x';
      const seen = [secret()];
      label.htmlFor = 'f7';
      seen.push(secret());
      // Told after the helper itself has been told of the change.
      watch(() => seen.push(secret()));
      label.htmlFor = 'f9';
      return seen;
    });
  const first = run();
  await new Promise((r) => setTimeout(r));
  assert.deepEqual([first.join(), passes], ['f0,f7,f9', 3]);
  root.querySelector('label')!.htmlFor = 'f3';
  assert.equal(run()[0]!.join(), 'f3', 'nothing is kept for the next script');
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

  // What a component draws below the depth counts too, and what it does not draw does not.
  const component = async (inRoot: string, inHost = '') => {
    const { call, page } = openBrowser(`<section aria-label="s"><x-a role="group">${inHost}</x-a></section>`);
    (page.document.querySelector('x-a') as Element).attachShadow({ mode: 'open' }).innerHTML = inRoot;
    return call('read_page', { depth: 2 });
  };
  assert.match((await component('<div><button>Bottom</button></div>')).notShown, /below depth 2/);
  assert.match((await component('<div><slot></slot></div>', '<button>Bottom</button>')).notShown, /below depth 2/);
  assert.equal((await component('<p>Text</p>', '<button>Bottom</button>')).notShown, undefined);
});

test('a number in quotes counts as the number', async () => {
  const html = `<main><section aria-label="A"><nav aria-label="B"><button>Deep</button></nav></section>${'<p>word</p>'.repeat(50)}</main>`;
  for (const [key, number] of [['depth', 2], ['max_chars', 60]] as const) {
    const [quoted, plain, without] = await Promise.all([{ [key]: `${number}` }, { [key]: number }, {}].map((args) => read(html, args)));
    assert.deepEqual(quoted, plain, key);
    assert.notDeepEqual(plain, without, key);
  }
});

test('get_page_text reads all articles of a list, and says what is outside the one it read', async () => {
  const list = openBrowser('<article>First</article><article>Second</article>');
  assert.match((await list.call('get_page_text', {})).text, /First\s*Second/);
  const one = openBrowser('<header>Shop of the year</header><article>Story</article>');
  const out = await one.call('get_page_text', {});
  assert.equal(out.text, 'Story');
  assert.match(out.notShown, /Only <article> was read: about 16 characters/);
});

/** A closed root with everything that can stand in one, an open one inside it, and one that is not shown. */
function withShadow() {
  const browser = openBrowser(`<p>Outside</p><my-card><b slot="name">Slotted name</b></my-card><div style="display:none"><x-gone></x-gone></div><other-panel></other-panel>
    <table><tr><td>Cup</td><td><x-price></x-price></td></tr></table>`);
  const { document } = browser.page;
  // A closed root is read in a component of the page only: a panel of another extension is not one.
  browser.page.window.eval(`customElements.define('my-card', class extends HTMLElement {})`);
  const fill = (selector: string, html: string, mode: ShadowRootMode = 'open', root: ParentNode = document) => {
    const shadow = (root.querySelector(selector) as Element).attachShadow({ mode });
    shadow.innerHTML = html;
    return shadow;
  };
  const card = fill('my-card', `Direct text<h2>Card head</h2><p>Total 42 EUR</p><slot name="name"></slot>
    <p style="display:none">hidden 1</p><div style="opacity:0">hidden 2</div><div style="display:contents"><p>In contents</p></div>
    <p style="font-family: text-security-disc">secret-1</p><p>Code <b style="font-family: text-security-disc">secret-2</b></p>
    <a href="/more">More of it</a><x-in></x-in>`, 'closed');
  fill('x-in', '<p>Deep text</p><table><tr><td>Deep cell</td></tr></table>', 'open', card);
  fill('other-panel', '<h2>hidden 5</h2><a href="/panel">hidden 5</a><p>hidden 5</p>', 'closed');
  fill('x-price', '<span>12 EUR</span>');
  const gone = fill('x-gone', 'hidden 3<p>hidden 4</p>');
  // jsdom has no layout: what is not shown has no size, and what only holds others has none of its own.
  for (const el of [gone.host, ...gone.children, card.querySelector('[style*=contents]') as Element]) Object.defineProperties(el, { offsetWidth: { value: 0 }, offsetHeight: { value: 0 } });
  return browser;
}

test('text in shadow roots is read, without what is masked or not shown there', async () => {
  const { call } = withShadow();
  const seen = ['Outside', 'Slotted name', 'Direct text', 'Card head', 'Total 42 EUR', 'In contents', 'More of it', 'Deep text', 'Deep cell', '12 EUR'];
  const extract = (mode: 'markdown' | 'text' | 'all', more: object = {}) => call('extract_markdown', { mode, ...more });
  const texts: Record<string, string> = { get_page_text: (await call('get_page_text', {})).text, markdown: (await extract('markdown')).markdown, text: (await extract('text')).markdown };
  for (const [way, text] of Object.entries(texts)) {
    assert.deepEqual(seen.filter((part) => !text.includes(part)), [], way);
    assert.equal(text.split('Slotted name').length, 2, `${way}: what is shown through a slot is there once`);
    assert.doesNotMatch(text, /hidden \d|secret-\d/, way);
    assert.match(text, /Code +\[REDACTED\]/, way);
  }
  assert.match(texts.markdown, /## Card head[\s\S]*\| Cup \| 12 EUR \|/);

  const { links, tables, metadata, extractedFields } = await extract('all', { cssSelectors: { card: 'my-card', head: 'h2', price: 'td:last-child' } });
  assert.deepEqual(links, [{ text: 'More of it', url: 'https://a.example/more' }]);
  assert.deepEqual(tables, [[['Cup', '12 EUR']], [['Deep cell']]]);
  assert.deepEqual(metadata.headings, [{ level: 'h2', text: 'Card head' }]);
  assert.match(extractedFields.card, /Total 42 EUR[\s\S]*Deep text/);
  assert.deepEqual([extractedFields.head, extractedFields.price], ['Card head', '12 EUR']);
});

test('the text of a component in a closed <details>, or of an invisible one, is not read', async () => {
  const { call, page } = openBrowser('<p>Seen</p><details><summary>More</summary><x-a></x-a></details><x-b style="visibility:hidden"></x-b>');
  // jsdom does not have it. In Chrome the boxes of what is in a closed <details> stay, and only this tells.
  page.window.Element.prototype.checkVisibility = function () { return !this.closest('details:not([open])') || this.matches('details, summary'); };
  for (const [name, text] of [['x-a', 'closed words'], ['x-b', 'invisible words']]) (page.document.querySelector(name) as Element).attachShadow({ mode: 'open' }).textContent = text;
  for (const text of [(await call('get_page_text', {})).text, (await call('extract_markdown', { mode: 'markdown' })).markdown]) {
    assert.match(text, /Seen[\s\S]*More/);
    assert.doesNotMatch(text, /closed words|invisible words/);
  }
  for (const text of ['closed words', 'invisible words']) await assert.rejects(call('wait_for', { text, timeoutMs: 100 }), text);
});

test('a page on which nothing can be seen gives no scripts and nothing hidden, and says so', async () => {
  const inside = '<p>Hidden words</p><script>var inScript = 1;</script>';
  for (const [html, isInvisible] of [[`<body style="display:none">${inside}</body>`], [`<html style="display:none"><body>${inside}</body></html>`], [`<body style="visibility:hidden">${inside}</body>`, true]] as const) {
    const { call, page } = openBrowser(html);
    // As in Chrome: jsdom gives a box to everything, and has no innerText.
    if (!isInvisible) for (const name of ['offsetWidth', 'offsetHeight']) Object.defineProperty(page.document.body, name, { value: 0 });
    if (isInvisible) Object.defineProperty(page.document.body, 'innerText', { value: '' });
    const { text, notShown } = await call('get_page_text', {});
    assert.equal(text, '', html);
    assert.match(notShown, /no text/, html);
    for (const mode of ['markdown', 'text'] as const) {
      const out = await call('extract_markdown', { mode });
      assert.equal(out.markdown, '', `${mode} ${html}`);
      assert.match(out.notShown, /no text/, html);
    }
    await assert.rejects(call('wait_for', { text: 'Hidden words', timeoutMs: 100 }), html);
  }
});

test('of the main parts of a page the one that is shown is read', async () => {
  for (const html of ['<article style="display:none">Template</article><main>Words</main>', '<main style="display:none">Template</main><main>Words</main>', '<article>Words</article><article style="display:none">Template</article>', '<main style="display:none">Template</main><p>Words</p>']) {
    const { call } = openBrowser(html);
    const { text } = await call('get_page_text', {});
    // The innerText of jsdom has what is not shown too.
    assert.match(text, /<\/p>$|^<article>/.test(html) ? /Words/ : /^Words$/, html);
  }
});

test('beside the one article that is shown the rest of the page is read', async () => {
  const { call } = openBrowser('<main><h1>Invoice 12</h1><p>Total 90 EUR</p><article>Notes</article><article style="display:none">History</article></main>');
  const { markdown } = await call('extract_markdown', { mode: 'markdown' });
  assert.match(markdown, /Invoice 12[\s\S]*90 EUR[\s\S]*Notes/);
  assert.doesNotMatch(markdown, /History/);
});

test('a body that is shown on a hidden page is read, and so is a document that is not HTML', async () => {
  const { call } = openBrowser('<style>html{visibility:hidden}body{visibility:visible}</style><p>Words</p>');
  assert.match((await call('extract_markdown', { mode: 'markdown' })).markdown, /Words/);

  const { page } = openBrowser('<p>x</p>');
  const note = page.document.createElementNS('http://www.w3.org/2005/Atom', 'title');
  note.textContent = 'Feed words';
  // As in Chrome, where only HTML has it.
  Object.defineProperty(note, 'innerText', { value: undefined });
  assert.equal(page.run((el) => window.__nsmTextOf(el as HTMLElement), note), 'Feed words');
});

test('a form with a field that is named like a property of it is read with the rest', async () => {
  const { call } = openBrowser('<form><input name="childNodes"><input name="matches"><p>Form words</p><button disabled>Send</button></form>');
  assert.match((await call('extract_markdown', { mode: 'markdown' })).markdown, /Form words/);
  assert.match((await call('read_page', {})).pageContent, /button "Send" \[ref_\d+\] disabled/);
});

test('wait_for finds text in shadow roots, and does not confirm what is masked or not shown there', async () => {
  const { call } = withShadow();
  const wait = (text: string) => call('wait_for', { text, timeoutMs: 200 }).then((out) => out.matched, () => false);
  for (const text of ['Total 42', 'Direct text', 'Deep text', 'Outside']) assert.equal(await wait(text), true, text);
  for (const text of ['secret-1', 'secret-2', 'hidden 1', 'hidden 3', 'hidden 4', 'hidden 5']) assert.equal(await wait(text), false, text);
});

test('a page that is written in shadow roots alone gives their text', async () => {
  const { call, page } = openBrowser('<my-app></my-app>');
  (page.document.querySelector('my-app') as Element).attachShadow({ mode: 'open' }).innerHTML = '<main>The whole app</main>';
  assert.equal((await call('get_page_text', {})).text, 'The whole app');
  assert.equal((await call('extract_markdown', { mode: 'markdown' })).markdown, 'The whole app');
});

test('a list of articles is read whole, and an article with its comments is one article', async () => {
  const read = async (html: string) => {
    const { call } = openBrowser(html);
    return [(await call('get_page_text', {})).text, (await call('extract_markdown', { mode: 'markdown' })).markdown, (await call('extract_markdown', { mode: 'text' })).markdown] as string[];
  };
  for (const text of await read('<article>About cats</article><article>About dogs</article>')) assert.match(text, /cats[\s\S]*dogs/);
  const [, markdown] = await read('<main><article>About cats</article><article>About dogs</article></main>');
  assert.equal(markdown, 'About cats\n\nAbout dogs');
  const post = '<header>Menu</header><div>Cookies</div><article><h1>Post</h1><section><article>First comment</article><article>Second comment</article></section></article><div>Ads</div>';
  for (const text of await read(post)) {
    assert.match(text, /Post[\s\S]*First comment[\s\S]*Second comment/);
    assert.doesNotMatch(text, /Menu|Cookies|Ads/);
  }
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

/** What a page shows on a line of its own, and what it does not, however it is written. */
const LINES: [html: string, markdown: string][] = [
  ['<div>Total</div><div>42 EUR</div><section>One</section><section>Two</section><dl><dt>Name</dt><dd>Ann</dd></dl>', 'Total\n42 EUR\nOne\nTwo\nName\nAnn'],
  ['<span style="display:block">Total</span><strong style="display:block">42 EUR</strong><div style="display:inline">4</div><div style="display:inline">2</div>', 'Total\n**42 EUR**\n42'],
  ['<div style="display:table-row"><div style="display:table-cell">Total</div><div style="display:table-cell">42 EUR</div></div><div>End</div>', 'Total 42 EUR\nEnd'],
  ['Total<div></div>42 EUR<div style="display:none">x</div>.<span>1</span><button>+</button><span>2</span><button style="display:none">+</button><span>5 EUR</span>', 'Total\n42 EUR.1 25 EUR'],
  ['<div> <div>\n<div>A</div> </div></div> <div><p>B</p></div><div><div>C</div></div>D<br><div>E</div><br><br><div>F</div>', 'A\n\nB\n\nC\nD\nE\n\nF'],
  ['<h2><span style="display:block">Total</span><span style="display:block">42 EUR</span></h2><a href="/x"><div>Order</div><div>7 items</div></a>', '## Total 42 EUR\n\n[Order\n7 items](https://a.example/x)'],
  ['<ul><li><div>Total</div><div>42 EUR</div></li><li>Next<ul><li><div>Deep</div></li></ul></li></ul><blockquote><div>Q</div><div>A</div></blockquote>', '- Total\n  42 EUR\n- Next\n\n  - Deep\n\n> Q\n> A'],
  ['<div>Code</div><div><pre><code class="language-js">if (a) {\n    b();\n\n}</code></pre></div><div>End</div>', 'Code\n\n```js\nif (a) {\n    b();\n\n}\n```\n\nEnd'],
  ['<div>Prices</div><div><table><tr><td><div>Total</div></td><td>42 EUR</td></tr></table></div><hr><div>End</div>', 'Prices\n\n| Total | 42 EUR |\n| --- | --- |\n\n---\nEnd'],
];
test('Markdown puts on a line of its own what the page shows on one, and nothing else', async () => {
  const seen = [];
  for (const [html] of LINES) seen.push([html, (await openBrowser(`<main>${html}</main>`).call('extract_markdown', { mode: 'markdown' })).markdown]);
  assert.deepEqual(seen, LINES);
});
