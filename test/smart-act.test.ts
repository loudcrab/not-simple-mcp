import assert from 'node:assert/strict';
import test from 'node:test';
import { pickElement, scoreFindItems } from '../extension-src/background/tools/find.ts';
import { parseInstruction } from '../extension-src/background/tools/instruction.ts';
import { startWorkflowRecorder } from '../extension-src/page/workflow-recorder.ts';
import { openBrowser } from './browser.ts';
import type { Layout, Page } from './page.ts';

const item = (role: string, name: string, extra: Partial<NsmFindItem> = {}): NsmFindItem => ({
  ref: name || role, role, name, value: '', placeholder: '', ariaLabel: '', labelText: '', title: '', alt: '', containerText: '', idAttr: '', testId: '', ...extra,
});

test('an element is acted on only when every word stands on it', () => {
  const items = [
    item('button', 'Sign up'), item('link', 'Sign in'), item('button', 'Deleted items'), item('button', 'Delete', { containerText: 'Invoice 7 Delete' }),
    item('button', 'Delete all'), item('button', '×'), item('button', 'C++'), item('textbox', 'constructor'), item('button', 'Отправить заявку'),
    item('button', '', { ariaLabel: 'Close dialog', ref: 'close' }), item('button', '购物车结算'), item('button', 'Save', { idAttr: 'submitOrder' }), item('link', 'Café Ёлка'),
  ];
  const pick = (target: string) => pickElement(items, target).match.ref;
  for (const [target, expected] of [
    ['the Sign in button', 'Sign in'], ['Sign up', 'Sign up'], ['Delete', 'Delete'], ['"Delete all"', 'Delete all'], ['×', '×'], ['C++', 'C++'],
    ['constructor', 'constructor'], ['кнопку Отправить', 'Отправить заявку'], ['close dialog', 'close'], ['结算', '购物车结算'], ['submit order', 'Save'], ['cafe елка', 'Café Ёлка'],
  ]) assert.equal(pick(target), expected, target);
  for (const target of ['Sign', 'Sign out', 'Delet', 'Delete invoice', 'C#', 'C', '+', 'button', 'Sign in checkbox', 'toString', '']) {
    assert.throws(() => pick(target), /could not find|name the one you mean/, target);
  }
});

test('of several that fit equally well none is taken, and each is listed with what is around it', () => {
  const row = (n: number, extra: Partial<NsmFindItem> = {}) => item('button', 'Delete', { ref: `ref_${n}`, containerText: `Order ${n} Delete`, ...extra });
  const text = item('generic', 'Delete', { ref: 'text' });
  const refuses = (items: NsmFindItem[], target: string, said: RegExp) => assert.throws(() => pickElement(items, target), said, target);
  refuses([row(1), row(2, { offscreen: true }), text], 'Delete', /fits 2 elements.*\[ref_1\] in "Order 1 Delete"; .*\[ref_2\] in "Order 2 Delete"\..*longer.*ref/);
  refuses([1, 2, 3, 4, 5, 6, 7].map((n) => row(n)), 'the Delete button', /fits 7 elements.*\[ref_5\][^;]*; and 2 more\./);
  refuses([item('button', 'Delete row'), item('button', 'Delete all')], 'Delete', /fits 2 elements.*"Delete row".*"Delete all"/);
  refuses([item('link', 'Open order', { ref: 'a' }), item('link', 'Open order', { ref: 'b' })], 'open', /fits 2 elements/);

  const pick = (items: NsmFindItem[], target: string) => pickElement(items, target).match.ref;
  // The very name before a part of a longer one, and what was named by its kind before the rest.
  assert.equal(pick([item('button', 'Delete everything'), text, row(1)], 'Delete'), 'ref_1');
  assert.equal(pick([item('link', 'Sign in', { ref: 'link' }), item('button', 'Sign in', { ref: 'button' })], 'the Sign in button'), 'button');
  // One element twice, and a button inside a link of the same name, are one thing to click.
  assert.equal(pick([row(1), row(1)], 'Delete'), 'ref_1');
  assert.equal(pick([item('link', 'Buy', { ref: 'out' }), item('button', 'Buy', { ref: 'in', within: ['out'] })], 'Buy'), 'out');
  assert.equal(pick([item('link', 'Buy', { ref: 'out', offscreen: true }), item('button', 'Buy', { ref: 'in', within: ['out'] })], 'Buy'), 'in');
});

test('find lists what is missing, and does not return what only looks alike', () => {
  const items = [item('button', 'Delete row', { containerText: 'Anna Delete row' }), item('button', 'Edit'), item('link', 'Sign in')];
  assert.deepEqual(scoreFindItems(items, 'delete invoice').map((m) => [m.name, m.missing]), [['Delete row', ['invoice']]]);
  assert.deepEqual(scoreFindItems(items, 'anna').map((m) => m.name), ['Delete row']);
  assert.deepEqual(scoreFindItems(items, 'export in the button'), []);
  assert.deepEqual(scoreFindItems(items, 'button').map((m) => m.name), ['Delete row', 'Edit']);
  assert.deepEqual(scoreFindItems([item('button', 'Test1')], 'test2'), []);
});

test('an instruction is read the way it is written', () => {
  for (const [text, expected] of [
    ['click Submit', { act: 'click', target: 'Submit' }],
    ['Submit', { act: 'click', target: 'Submit' }],
    ['double-click on Row 1', { act: 'double_click', target: 'Row 1' }],
    ['hover over Profile', { act: 'hover', target: 'Profile' }],
    ['fill Search with mcp tools', { act: 'fill', target: 'Search', value: 'mcp tools' }],
    ['fill in Comment with see you in Batumi', { act: 'fill', target: 'Comment', value: 'see you in Batumi' }],
    ['type "sign in" in Search in site', { act: 'fill', target: 'Search in site', value: 'sign in' }],
    ['enter a@b.example into Email', { act: 'fill', target: 'Email', value: 'a@b.example' }],
    ['type Email: "a in b"', { act: 'fill', target: 'Email', value: 'a in b' }],
    ['fill Website = https://a.example', { act: 'fill', target: 'Website', value: 'https://a.example' }],
    ['введи Батуми в Город', { act: 'fill', target: 'Город', value: 'Батуми' }],
    ['uncheck I agree', { act: 'check', target: 'I agree', value: false }],
    ['сними галочку с Рассылка', { act: 'check', target: 'Рассылка', value: false }],
    ['select Monthly', { act: 'click', target: 'Monthly' }],
    ['choose Red from Color', { act: 'select', target: 'Color', value: 'Red' }],
  ] as const) assert.deepEqual(parseInstruction(text), expected, text);
  assert.throws(() => parseInstruction('type sign in in Search'), /in quotes/);
  assert.throws(() => parseInstruction('fill Email'), /what to type and where/);
  assert.deepEqual(parseInstruction('fill Search in site', 'x'), { act: 'fill', target: 'Search in site', value: 'x' });
  assert.deepEqual(parseInstruction('fill Email with x', 'x'), { act: 'fill', target: 'Email', value: 'x' });
});

const act = (html: string) => {
  const browser = openBrowser(html);
  return { ...browser, act: (instruction: string, more: object = {}) => browser.call('smart_act', { instruction, ...more }) };
};

test('press means the key, unless a button has that name', async () => {
  const { act: say, keys, clicks } = act('<button>Delete</button><button>Save</button>');
  await say('press ctrl+a');
  await say('press Tab');
  await say('press Delete key');
  assert.deepEqual(keys().map((k) => k.key), ['a', 'Tab', 'Delete']);
  await assert.rejects(say('press Delete'), /Delete key or button "Delete"/);
  await say('press Save');
  assert.equal(clicks().length, 1);
});

test('a refused action is an error with the way to go on, and nothing is clicked', async () => {
  const { act: say, clicks, document } = act(`<button>Send invoice</button><label><input type="checkbox" id="ok"> News</label>
    <div role="combobox" aria-label="City">Batumi</div><iframe src="https://pay.example/"></iframe>`);
  await assert.rejects(say('click Pay invoice'), /not on it: pay.*pay\.example/);
  await assert.rejects(say('select Tbilisi in City'), /Click it, then click the option/);
  await assert.rejects(say('check Invoice'), /could not find "Invoice" among/);
  await assert.rejects(say('fill Send invoice with x'), /could not find "Send invoice" among/);
  assert.deepEqual(clicks(), []);
  await say('check News', { value: true });
  assert.equal((document.getElementById('ok') as HTMLInputElement).checked, true);
});

test('one of several equal buttons is clicked by its ref only, and a field is not filled by a name that two have', async () => {
  const { act: say, call, clicks, document } = act(`<table>${[1, 2, 3].map((n) => `<tr><td>Order ${n}</td><td><button>Delete</button></td></tr>`).join('')}</table>
    <a href="#"><span role="button">Buy</span></a><div role="menuitem"><a href="#">Profile</a></div>
    <form aria-label="Log in"><input aria-label="Email"></form><form aria-label="News"><input aria-label="Email"></form>`);
  const refusal = await say('click Delete').catch((err: Error) => err.message);
  assert.match(refusal, /fits 3 elements.*in "Order 1 ?Delete".*in "Order 3 ?Delete"/);
  await assert.rejects(say('click Email'), /fits 2 elements/);
  await assert.rejects(call('form_input', { fields: [{ query: 'Email', value: 'a@b.example' }] }), /fits 2 elements/);
  assert.deepEqual([...document.querySelectorAll('input')].map((el) => el.value), ['', '']);
  assert.deepEqual(clicks(), []);

  const [, , third] = refusal.match(/ref_\d+/g) ?? [];
  await call('computer', { action: 'left_click', ref: third });
  await say('click Buy');
  await say('click Profile');
  assert.equal(clicks().length, 3);
});

/** The id of the element smart_act has acted on. `prepare` gives the page what jsdom does not know. */
async function meant(html: string, instruction: string, { layout, more, prepare }: { layout?: Layout; more?: object; prepare?: (page: Page) => void } = {}) {
  const { call, page } = openBrowser(html, layout && { layout });
  prepare?.(page);
  const { matched } = await call('smart_act', { instruction, ...more });
  return page.run((ref: string) => window.__nsmElementMap[ref].deref()?.id, matched.ref);
}

const sizes = (selector: string, values: object) => ({ document }: Page) => {
  for (const el of document.querySelectorAll(selector)) for (const [name, value] of Object.entries(values)) Object.defineProperty(el, name, { value });
};

test('links with one name are two candidates regardless of address, and the refusal names their place', async () => {
  // One inside the other stays one press.
  assert.equal(await meant('<a id="out" href="/p/1"><button id="in">Red shoes</button></a>', 'click Red shoes'), 'out');

  for (const [html, instruction, said] of [
    ['<a id="pic" href="/p/1" aria-label="Red shoes"><img src="a.png"></a><h3><a id="title" href="/p/1">Red shoes</a></h3>', 'click Red shoes', /fits 2 elements/],
    ['<a href="/p/1"><button>Red shoes</button></a><a href="/p/1"><button>Red shoes</button></a>', 'click Red shoes', /fits 2 elements/],
    ['<header><a id="top" href="/contact">Contact</a></header><footer><a href="https://a.example/contact">Contact</a></footer>', 'click Contact', /fits 2 elements.*\(header\).*\(footer\)/],
    ['<header><ul><li><a id="top" href="/about" data-testid="about">About</a></li></ul></header><footer><ul><li><a href="/about" data-v-1a2b="">About</a></li></ul></footer>', 'click About', /fits 2 elements.*\(header\).*\(footer\)/],
    ['<a id="logo" href="/shop" aria-label="Shop"><img src="l.png"></a><nav><ul><li><a href="/shop">Shop</a><ul><li><a href="/n">News</a></li></ul></li></ul></nav>', 'click Shop', /fits 2 elements.*\(menu\)/],
    ['<header inert><a href="/help">Help</a></header><nav><a id="menu" href="/help">Help</a></nav><footer><a href="/help">Help</a></footer>', 'click Help', /fits 3 elements.*\(menu\).*\(footer\)/],
    ['<header><div>User Anna <a id="h1" href="/remove">Remove</a></div></header><footer><div>Workspace Acme <a id="f1" href="/remove">Remove</a></div></footer>', 'click Remove', /fits 2 elements.*\(header\).*\(footer\)/],
    ['<div><img alt="Anna"><a id="a1" href="/remove">Remove</a></div><p><img alt="Ben"><a id="a2" href="/remove">Remove</a></p>', 'click Remove', /fits 2 elements/],
    ['<div><a id="t1" href="/open" aria-label="Open"><img src="a.png"></a><a id="t2" href="/open" aria-label="Open"><img src="b.png"></a></div>', 'click Open', /fits 2 elements/],
    ['<div class="card"><div><a id="img" href="/p/42" aria-label="Running Shoes"><img src="a.png"></a></div><div><a href="/p/42">Running Shoes</a></div></div>', 'click Running Shoes', /fits 2 elements/],
    ['<div role="banner"><a id="top" href="/cart">Cart</a></div><div role="contentinfo"><a href="/cart">Cart</a></div>', 'click Cart', /fits 2 elements.*\(header\).*\(footer\)/],
    ['<nav><a id="top" href="/deals">Deals</a></nav><nav><a href="/deals">Deals</a></nav>', 'click Deals', /fits 2 elements.*\(menu\).*\(menu\)/],
  ] as [string, string, RegExp][]) {
    await assert.rejects(meant(html, instruction), said, html);
  }
  for (const [a, b] of [['/p/1', '/p/2'], ['#', '#'], ['#remove', '#remove'], ['javascript:void 0', 'javascript:void 0'], ['', '']]) {
    await assert.rejects(meant(`<a href="${a}">Open</a><a href="${b}">Open</a>`, 'click Open'), /fits 2 elements/, a);
  }
  await assert.rejects(meant('<a role="button" href="/cart">Remove</a><a role="button" href="/cart">Remove</a>', 'click Remove'), /fits 2 elements/);
});

test('links with one name and one address are two things where the page says so, or where a script may take the click', async () => {
  const twice = (link: string, [before, after] = ['<div>Anna ', '</div>']) => before + link + after + before.replace('Anna', 'Ben') + link + after;
  for (const html of [
    twice('<a href="/cart">Remove</a>', ['<ul><li>Anna ', '</li></ul>']),
    twice('<a href="/cart">Remove</a>', ['<table><tr><td>Anna</td><td>', '</td></tr></table>']),
    twice('<a href="/cart">Remove</a>'),
    '<header><ul><li>Anna <a href="/cart">Remove</a></li></ul></header><footer><ul><li>Ben <a href="/cart">Remove</a></li></ul></footer>',
    '<section>Anna <a href="/cart">Remove</a></section><aside>Ben <a href="/cart">Remove</a></aside>',
    '<h3>Anna <a href="/cart">Remove</a></h3><p>Ben <a href="/cart">Remove</a></p>',
    '<p><a href="/cart">Remove</a> Anna, <a href="/cart">Remove</a> Ben</p>',
    // What a script reads, a handler, an address that says nothing, and that of the page that is open now.
    ...['data-id="1" href="/cart"', 'data-method="post" href="/cart"', 'onclick="return f()" href="/cart"', '@click="f" href="/cart"', 'href="/cart#"', 'href="?"', 'href="/"', 'href="https://a.example/#top"'].map((attributes) => `<header><a ${attributes}>Remove</a></header><footer><a ${attributes}>Remove</a></footer>`),
  ]) await assert.rejects(meant(html, 'click Remove'), /fits 2 elements/, html);
  // Two names are two things, whatever the address.
  await assert.rejects(meant('<header><a href="/admin">Delete user</a></header><footer><a href="/admin">Delete photo</a></footer>', 'click Delete'), /fits 2 elements/);
});

test('a copy that nobody can press now is no rival, wherever it stands', async () => {
  const live = '<button id="live">Save</button>';
  for (const html of [
    `<div inert><button>Save</button></div>${live}`,
    `<div aria-hidden="true"><button>Save</button></div>${live}`,
    `<button>Save</button><div role="dialog" aria-modal="true">${live}</div>`,
    // The one on top is the last one, and a dialog that is off counts for nothing.
    `<div role="dialog" aria-modal="true"><button>Save</button><div role="dialog" aria-modal="true">${live}</div></div>`,
    `<div role="dialog" aria-modal="true">${live}</div><div role="dialog" aria-modal="true" aria-hidden="true"><button>Save</button></div>`,
  ]) assert.equal(await meant(html, 'click Save', { layout: { '#live': [0, 0, 100, 20], button: [0, 50, 100, 20], '[aria-modal]:not([aria-hidden])': [0, 0, 1024, 768] } }), 'live', html);

  const layout: Layout = { '#shown': [0, 0, 100, 20], '#live': [0, 5000, 100, 20], '#left': [-300, 0, 300, 20], '#right': [2000, 0, 300, 20], '#up': [0, -100, 100, 20] };
  // The copy is on the screen, the one that works is far below.
  assert.equal(await meant(`<div inert><button id="shown">Save</button></div>${live}`, 'click Save', { layout }), 'live');
  // Menus that are pushed over the edge of the page, also one that calls itself a dialog.
  for (const html of ['<button id="left">Save</button>', '<button id="right">Save</button>', '<button id="up">Save</button>', '<div role="dialog" aria-modal="true"><button id="left">Save</button></div>']) {
    assert.equal(await meant(html + live, 'click Save', { layout }), 'live', html);
  }

  const { call, page } = openBrowser(`<div inert><button id="shown">Save</button></div>${live}`, { layout });
  assert.equal((await call('find', { query: 'Save' })).matches[0].ref, page.refOf('#live'));

  // Two that work, or two of which none does, or another name: the doubt stays.
  const copy = (name: string) => `<div inert><button>${name}</button></div>`;
  await assert.rejects(meant(`${copy('Save')}${live}<button>Save</button>`, 'click Save'), /fits 3 elements/);
  await assert.rejects(meant(copy('Save') + copy('Save'), 'click Save'), /fits 2 elements/);
  await assert.rejects(meant(`${copy('Save draft')}<button>Save copy</button>`, 'click Save'), /fits 2 elements/);
  assert.equal(await meant(`${copy('Save changes')}<button id="b">Save changes</button>`, 'click Save'), 'b');
  // One that is switched off is seen, and can be the one that is meant: in the row of the owner, in a form that is not filled in.
  for (const off of ['<button disabled>Save</button>', '<fieldset disabled><button>Save</button></fieldset>', '<div role="toolbar" aria-disabled="true"><button>Save</button></div>']) {
    await assert.rejects(meant(off + live, 'click Save'), /fits 2 elements/, off);
  }
});

test('a panel that calls itself modal rules out only what is covered on screen', async () => {
  const page = '<button id="page">Settings</button>', own = '<button id="own">Settings</button>';
  const panel = (inside: string) => `<div id="panel" role="dialog" aria-modal="true">${inside}</div>`;
  const at: Layout = { '#page': [0, 0, 100, 20], '#own': [300, 300, 100, 20], '#panel': [200, 200, 400, 300], '#layer': [0, 0, 1000, 700], '#wrap': [0, 0, 1000, 700] };
  const inWindow = sizes('html', { clientWidth: 1000, clientHeight: 700 });
  const layer = (style: string, inside = '') => `<div id="layer" style="${style}">${inside}</div>`;
  const press = (html: string, layout = at) => meant(html, 'click Settings', { layout, prepare: inWindow });

  assert.equal(await press(page + layer('position:fixed') + panel(own)), 'own');
  assert.equal(await press(`${page}<div id="wrap" style="position:fixed">${panel(own)}</div>`), 'own');
  assert.equal(await press(page + panel(own), { ...at, '#panel': [0, 0, 1024, 768] }), 'own');
  // Another button over the dark layer, which has another name.
  assert.equal(await press(`${page}${layer('position:fixed')}${panel(own)}<button id="chat">Chat</button>`, { ...at, '#chat': [940, 670, 50, 20] }), 'own');

  for (const [html, layout] of [
    // Off-screen behind a dialog that only calls itself modal: the doubt stays.
    [page + layer('position:fixed') + panel(own), { ...at, '#page': [0, 5000, 100, 20], '#own': [300, 2000, 100, 20] }],
    // A bar at the bottom, a chat window, a side panel: the page beside it can be used.
    [page + panel(own), { ...at, '#own': [300, 610, 100, 20], '#panel': [0, 600, 1000, 100] }],
    [page + panel(own), at],
    [page + panel(own), { ...at, '#page': [0, 5000, 100, 20] }],
    // A layer that scrolls away with the page, one that leaves the button uncovered, and one that holds the page.
    [page + layer('position:absolute') + panel(own), { ...at, '#page': [0, 5000, 100, 20] }],
    [page + layer('position:fixed') + panel(own), { ...at, '#layer': [0, 0, 1000, 640], '#page': [0, 650, 100, 20] }],
    [`${layer('position:fixed', page)}${panel(own)}`, { ...at, '#page': [0, 5000, 100, 20] }],
    // Drawn over the dialog, outside of it.
    [`${panel(own)}<div>${page}</div>`, { ...at, '#page': [300, 400, 100, 20], '#panel': [0, 0, 1024, 768] }],
  ] as [string, Layout][]) await assert.rejects(press(html, layout), /fits 2 elements/, html);

  // A fixed top bar above a modal backdrop with a horizontally scrolled button stays a rival.
  await assert.rejects(
    meant(
      '<header id="bar" style="position:fixed;overflow-x:auto"><button id="navSave">Save</button></header><div id="bd" style="position:fixed"></div><div id="dlg" role="dialog" aria-modal="true"><button id="dlgSave">Save</button></div>',
      'click Save',
      {
        layout: { '#bar': [0, 0, 1000, 52], '#navSave': [1500, 10, 80, 24], '#bd': [0, 0, 1000, 700], '#dlg': [200, 200, 400, 200], '#dlgSave': [250, 250, 80, 24] },
        prepare: (p) => { inWindow(p); sizes('#bar', { scrollWidth: 2000, clientWidth: 1000 })(p); },
      }
    ),
    /fits 2 elements/
  );

  // Two stacked native showModal() dialogs do not let the lower one hide an offscreen button of the top one.
  assert.equal(
    await meant('<dialog open id="d1"><button id="b1">Save</button></dialog><dialog open id="d2"><button id="b2">Save</button></dialog>', 'click Save', {
      layout: { '#d1': [100, 100, 400, 300], '#b1': [150, 150, 80, 20], '#d2': [0, 0, 1000, 700], '#b2': [200, 2000, 80, 20] },
      prepare: ({ window }) => {
        const { matches } = window.Element.prototype;
        Object.assign(window.Element.prototype, {
          matches(this: Element, sel: string) {
            return sel === ':modal' ? this.tagName === 'DIALOG' : matches.call(this, sel);
          },
        });
      },
    }),
    'b2'
  );

  // Two of them: the one a click gets to is on top, wherever it stands on the page.
  const two = `<div id="low" aria-modal="true"><button id="page">Settings</button></div>${panel(own)}`;
  assert.equal(await press(two, { ...at, '#low': [0, 0, 1024, 768], '#panel': [0, 0, 1024, 768] }), 'own');
  // One that was left in a hidden part, and nothing else on the page is open. In a part that is switched off it is not.
  assert.equal(await press(`${page}<div aria-hidden="true">${panel(own)}</div>`, { ...at, '#panel': [0, 0, 1024, 768] }), 'own');
  assert.equal(await press(`${page}<div inert>${panel(own)}</div>`), 'page');
  // The panels of the extension lie over everything and cover nothing.
  const panels = (html: string, layout: Layout) => meant(`${html}<div id="panels"></div>`, 'click Settings', { layout: { ...layout, '#panels': [450, 600, 200, 60] }, prepare: (opened) => {
    inWindow(opened);
    opened.run(() => { window.__nsmPanels = document.querySelector('#panels')!; });
  } });
  assert.equal(await panels(page + layer('position:fixed') + panel(own), at), 'own');
  await assert.rejects(panels(page + panel(own), { ...at, '#page': [500, 620, 100, 20] }), /fits 2 elements/);
  await assert.rejects(panels(page, { '#page': [500, 620, 100, 20] }), /pressed nothing: <div#panels> "a panel of this extension"/);
});

test('what a click gets to, or what can be scrolled to, is a rival', async () => {
  const live = '<button id="b">Close</button>';
  const at: Layout = { '#a': [0, 0, 20, 20], '#b': [0, 100, 20, 20] };
  const flat = sizes('.flat', { offsetHeight: 0 });
  // What floats out of a box without height, seen or not, a bar that hides only sideways, and an icon.
  for (const [html, layout] of [
    ['<div class="flat" style="overflow:hidden"><button id="a" style="position:fixed">Close</button></div>', at],
    ['<div class="flat" style="overflow:hidden"><button id="a" style="position:fixed">Close</button></div><i id="over"></i>', { ...at, '#over': [0, 0, 20, 20] }],
    ['<div class="flat" style="overflow:hidden"><div style="position:absolute"><button id="a">Close</button></div></div>', { ...at, '#a': [0, 5000, 20, 20] }],
    ['<div class="flat" style="overflow-x:clip"><button id="a">Close</button></div>', { ...at, '#a': [0, 5000, 20, 20] }],
    ['<svg id="a" role="button" aria-label="Close" style="display:block;overflow:hidden"></svg>', at],
  ] as [string, Layout][]) await assert.rejects(meant(html + live, 'click Close', { layout, prepare: (page) => { flat(page); sizes('svg', { getClientRects: () => [{}] })(page); } }), /fits 2 elements/, html);
  assert.equal(await meant(`<div class="flat" style="overflow:hidden;position:relative"><button id="a" style="position:absolute">Close</button></div>${live}`, 'click Close', { layout: { ...at, '#a': [0, 5000, 20, 20] }, prepare: flat }), 'b');

  // Cards, a wide table and a list that scroll in themselves. The start of the list is found as well.
  const box = (style: string) => `<div id="box" style="${style}"><p>Anna <button id="a">Close</button></p><p>Ben ${live}</p></div>`;
  // One that scrolls in one direction says `auto` for both.
  const both = 'overflow-x:auto;overflow-y:auto';
  const wide = sizes('#box', { scrollWidth: 4000, clientWidth: 1000, scrollLeft: 1000, scrollHeight: 200, clientHeight: 200 });
  const long = sizes('#box', { scrollWidth: 1000, clientWidth: 1000, scrollHeight: 4000, clientHeight: 200, scrollTop: 1000 });
  for (const [a, prepare] of [[[3000, 0, 20, 20], wide], [[-900, 0, 20, 20], wide], [[0, -100, 20, 20], long], [[0, -900, 20, 20], long]] as [Layout[string], typeof wide][]) {
    await assert.rejects(meant(box(both), 'click Close', { layout: { ...at, '#a': a }, prepare }), /fits 2 elements/, String(a));
  }
  // Pushed aside in a box that does not scroll, or not that way, or fixed to the window, or at scrollTop=0.
  for (const [html, a, prepare] of [
    [box('overflow-x:hidden'), [3000, 0, 20, 20], wide],
    [box(both), [-100, 0, 20, 20], long],
    [box(both).replace('<p>', '<p style="position:fixed">'), [-100, 0, 20, 20], wide],
    [
      '<div id="box" style="position:relative;overflow-y:auto"><button id="a" style="position:absolute">Close</button><button id="b">Close</button></div>',
      [10, -400, 80, 20],
      sizes('#box', { scrollHeight: 1200, clientHeight: 200, scrollTop: 0 }),
    ],
  ] as [string, Layout[string], typeof wide][]) assert.equal(await meant(html, 'click Close', { layout: { ...at, '#a': a }, prepare }), 'b', html);

  assert.equal(
    await meant('<style>html{overflow-x:hidden}body{overflow-x:auto}</style><a id="off" href="/main" style="position:absolute">Skip</a><a id="vis" href="/next">Skip</a>', 'click Skip', {
      layout: { '#off': [-9999, 0, 80, 20], '#vis': [20, 20, 80, 20] },
      prepare: sizes('body', { scrollWidth: 2000, clientWidth: 1000 }),
    }),
    'vis'
  );

  // A page that is read from right to left goes on to the left.
  const far: Layout = { ...at, '#a': [-900, 0, 20, 20] };
  const page = sizes('html', { scrollWidth: 3000, clientWidth: 1000 });
  await assert.rejects(meant(`<body dir="rtl"><button id="a">Close</button>${live}</body>`, 'click Close', { layout: far, prepare: page }), /fits 2 elements/);
  assert.equal(await meant(`<button id="a">Close</button>${live}`, 'click Close', { layout: far, prepare: page }), 'b');
});

test('a control that is drawn by the page itself, or only when the pointer comes, is there', async () => {
  // Both the switch of a form and the plain box are called so.
  const other = '<section><input id="plain" type="checkbox" aria-label="Enabled"></section>';
  for (const [html, size] of [
    ['<label>Enabled <span><input id="own" type="checkbox" style="opacity:0"></span></label>', { offsetWidth: 0, offsetHeight: 0 }],
    ['<div><input id="own" type="checkbox" aria-label="Enabled" style="opacity:0"><i></i></div>', {}],
  ] as [string, object][]) {
    await assert.rejects(meant(html + other, 'check Enabled', { prepare: sizes('#own', size) }), /fits 2 elements/, html);
    assert.equal(await meant(html, 'check Enabled', { prepare: sizes('#own', size) }), 'own');
  }
  await assert.rejects(meant('<div>Anna <button style="opacity:0">Delete</button></div><div>Ben <button>Delete</button></div>', 'click Delete'), /fits 2 elements/);
  await assert.rejects(meant('<div>Anna <input id="a" type="checkbox" aria-label="Pick" style="opacity:0"> Ben <input id="b" type="checkbox" aria-label="Pick"></div>', 'check Pick', { layout: { '#a': [0, 0, 20, 20], '#b': [0, 50, 20, 20] } }), /fits 2 elements/);
  // Nobody can press these: the click goes through, or there is nothing to press.
  assert.equal(await meant('<button style="opacity:0;pointer-events:none">Delete</button><button id="live">Delete</button>', 'click Delete'), 'live');
  assert.equal(await meant('<button id="dot" style="opacity:0">Delete</button><button id="live">Delete</button>', 'click Delete', { prepare: sizes('#dot', { offsetWidth: 1, offsetHeight: 1 }) }), 'live');

  // A field over its drawing is one thing with it on press, while select, check and fill find the field itself.
  const at: Layout = { '#drawn': [0, 0, 100, 20], '#field': [0, 0, 100, 20], '#next': [0, 100, 100, 20] };
  for (const html of [
    '<div><button id="drawn">City</button><select id="field" aria-label="City" style="opacity:0"></select></div>',
    '<label><input id="field" type="checkbox" style="opacity:0"><span id="drawn" role="checkbox" aria-label="City" aria-checked="false"></span>City</label>',
    '<div><button id="drawn">City</button><input id="field" type="file" style="opacity:0"></div>',
    '<div><button id="drawn">City <img alt="open"></button><input id="field" type="checkbox" aria-label="City" style="opacity:0"><button id="next">Street</button><input type="checkbox" aria-label="Street" style="opacity:0"></div>',
    // What the form sends for a box that is not ticked.
    '<div><input type="hidden" name="c" value="0"><button id="drawn">City</button><input id="field" type="checkbox" aria-label="City" style="opacity:0"></div>',
  ]) assert.equal(await meant(html, 'click City', { layout: at }), 'drawn', html);

  // Select and check find the transparent field itself, and refuse when there is a second field of the same name.
  assert.equal(
    await meant('<div><button id="drawn">Size</button><select id="field" aria-label="Size" style="opacity:0"><option>S</option><option>M</option></select></div>', 'select Size as M', { layout: at }),
    'field'
  );
  assert.equal(
    await meant('<label><input id="field" type="checkbox" style="opacity:0"><span id="drawn" role="checkbox" aria-label="City" aria-checked="false"></span>City</label>', 'check City', { layout: at }),
    'field'
  );
  await assert.rejects(
    meant(
      '<div><button id="drawn">City</button><select id="field" aria-label="City" style="opacity:0"><option>Berlin</option><option>Paris</option></select></div><select id="next" aria-label="City"><option>Berlin</option><option>Paris</option></select>',
      'select City as Paris',
      { layout: at }
    ),
    /fits 2 elements/
  );
  await assert.rejects(
    meant(
      '<div><button id="drawn">Enabled</button><input id="field" type="checkbox" aria-label="Enabled" style="opacity:0"></div><input id="next" type="checkbox" aria-label="Enabled">',
      'check Enabled',
      { layout: at }
    ),
    /fits 2 elements/
  );
  // A link is never the drawing of a field.
  for (const html of [
    '<label>Newsletter <input id="field" type="checkbox" style="opacity:0"> <a id="drawn" href="/news">Newsletter</a></label>',
    '<label><input id="field" type="checkbox" style="opacity:0"><a id="drawn" href="/news">Newsletter</a></label>',
  ]) await assert.rejects(meant(html, 'click Newsletter'), /fits 2 elements/, html);

  // Offscreen checkbox inside a visible label, 1x1 checkbox with aria-labelledby, 0x0 overflow:hidden input, and offscreen pointer-events:none checkbox all stay rivals.
  await assert.rejects(
    meant('<label>Dark mode <input id="s1" type="checkbox" style="position:absolute;opacity:0"></label><label>Dark mode <input id="s2" type="checkbox"></label>', 'check Dark mode', {
      layout: { '#s1': [-9999, 0, 10, 10], '#s2': [10, 40, 16, 16] },
    }),
    /fits 2 elements/
  );
  await assert.rejects(
    meant('<div><span id="t1">Auto-save</span><input id="c1" type="checkbox" aria-labelledby="t1" style="opacity:0"></div><label><input id="c2" type="checkbox"> Auto-save</label>', 'check Auto-save', {
      prepare: sizes('#c1', { offsetWidth: 1, offsetHeight: 1 }),
    }),
    /fits 2 elements/
  );
  await assert.rejects(
    meant('<label>Enabled <input id="a" type="checkbox" style="opacity:0;overflow:hidden"></label><input id="b" type="checkbox" aria-label="Enabled">', 'check Enabled', {
      layout: { '#a': [10, 5000, 0, 0], '#b': [10, 20, 20, 20] },
      prepare: sizes('#a', { offsetWidth: 0, offsetHeight: 0 }),
    }),
    /fits 2 elements/
  );
  await assert.rejects(
    meant('<div id="faded"><button id="a">Menu</button></div><button id="b">Menu</button>', 'click Menu', {
      layout: { '#a': [0, 0, 80, 20], '#b': [0, 60, 80, 20] },
      prepare: ({ window }) => {
        window.Element.prototype.checkVisibility = function (opts?: CheckVisibilityOptions) {
          return !(opts?.opacityProperty && this.closest('#faded'));
        };
      },
    }),
    /fits 2 elements/
  );
  await assert.rejects(
    meant('<label>Notify <input id="a" type="checkbox" style="opacity:0;pointer-events:none"></label><input id="b" type="checkbox" aria-label="Notify">', 'check Notify', {
      layout: { '#a': [0, 5000, 10, 10], '#b': [0, 20, 16, 16] },
      prepare: ({ window }) => {
        window.Element.prototype.checkVisibility = function (opts?: CheckVisibilityOptions) {
          return !(opts?.opacityProperty && this.id === 'a');
        };
      },
    }),
    /fits 2 elements/
  );
});

test('nothing is pressed when the click would get to something else, and the error says what lies on top', async () => {
  const press = (html: string, layout: Layout, instruction = 'click Save', prepare?: (page: Page) => void) => {
    const browser = openBrowser(html, { layout });
    prepare?.(browser.page);
    return { ...browser, done: browser.call('smart_act', { instruction }) };
  };
  const save = '<button id="save">Save</button>';
  const at: Layout = { '#save': [0, 0, 100, 20], '#over': [0, 0, 300, 300] };
  for (const [html, said, instruction] of [
    [`${save}<div id="over"></div>`, /pressed nothing: <div#over> \[ref_\d+\] lies on top of button "Save" \[ref_\d+\]/],
    [`${save}<button id="over">Delete all</button>`, /<button#over> "Delete all" \[ref_\d+\] lies on top/],
    // A field that belongs to something else, though nobody sees it.
    [`<form>${save}<input id="over" type="file" aria-label="Picture" style="opacity:0"><button>Send</button></form>`, /<input#over> "Picture"/],
    [`<div>${save}<input id="over" aria-label="Save"></div>`, /<input#over> "Save"/],
    // Another button in the middle of what is meant.
    ['<a id="save" href="/a">Anna <button id="over">Delete</button></a>', /<button#over> "Delete"/, 'click Anna'],
    // A button that is off says so, also when a click goes through it.
    [`<div id="over"><button id="save" disabled style="pointer-events:none">Save</button></div>`, /which is disabled/],
    ['<label id="over">I agree to the <a id="save" href="/t" style="pointer-events:none">terms</a><input type="checkbox"></label>', /<label#over>/, 'click terms'],
    [`${save}<div id="over"></div>`, /pressed nothing/, 'right-click Save'],
    [`${save}<div id="over"></div>`, /pressed nothing/, 'double-click Save'],
  ] as [string, RegExp, string?][]) {
    const { done, mouse } = press(html, at, instruction);
    await assert.rejects(done, said, html);
    assert.deepEqual([...mouse('mouseMoved'), ...mouse('mousePressed')], [], html);
  }

  // The element, a part of it, its label, and a field nobody sees over its own drawing.
  for (const [html, instruction] of [
    [save], ['<button id="save">Save <b id="over">now</b></button>', 'click Save now'],
    ['<a id="save" href="/a"><span id="over" role="button">Save</span></a>'],
    ['<input id="save" type="checkbox" aria-label="Save"><label id="over" for="save">Save</label>'],
    ['<label id="over">Dark <span id="save" role="switch" aria-label="Save" style="pointer-events:none"></span><input type="checkbox"></label>'],
    [`<div>${save}<input id="over" type="file" style="opacity:0"></div>`],
    [`<div>${save}<input type="hidden"><input id="over" type="file" style="opacity:0"></div>`],
  ]) {
    const { done, clicks } = press(html, at, instruction);
    await done;
    assert.equal(clicks().length, 1, html);
  }
  // In a component the text is handed over to the button, whether the page can look into it or not.
  for (const mode of ['open', 'closed'] as const) for (const inside of ['<span id="over">Save</span>', 'Save']) {
    const { done, clicks } = press(`<x-button>${inside}</x-button>`, { ...at, 'x-button': [0, 0, 100, 20] }, 'click Save', ({ document }) => {
      document.querySelector('x-button')!.attachShadow({ mode }).innerHTML = '<button aria-label="Close"><slot name="icon"></slot></button><button id="save" aria-label="Save"><slot></slot></button>';
      document.defaultView!.customElements.define('x-button', class extends document.defaultView!.HTMLElement {});
    });
    await done;
    assert.equal(clicks().length, 1, `${mode} ${inside}`);
  }
  // The middle of a link over two lines lies between its parts.
  const lines = press('<p id="text">Read <a id="save" href="/a">the whole story</a></p>', { '#save': [0, 0, 300, 40], '#text': [0, 0, 300, 40] }, 'click the whole story', (page) => {
    sizes('#save', { getClientRects: () => [new page.window.DOMRect(200, 0, 100, 20), new page.window.DOMRect(0, 20, 120, 20)] })(page);
  });
  await lines.done;
  assert.deepEqual(lines.clicks(), [[60, 30]]);
  // What moves aside when the page is scrolled is in nobody's way.
  const aside = press('<a id="save" href="/a">Anna <button id="over">Delete</button></a>', at, 'click Anna', ({ document }) => {
    document.getElementById('save')!.scrollIntoView = () => document.getElementById('over')?.removeAttribute('id');
  });
  await aside.done;
  assert.equal(aside.clicks().length, 1);
  // The pointer may rest on what lies on top.
  const { done, clicks } = press(`${save}<div id="over"></div>`, at, 'hover Save');
  await done;
  assert.deepEqual(clicks(), []);

  // Something comes up when the pointer gets there, or the element goes away.
  for (const [change, said] of [
    [(document: Document) => { document.querySelector('.menu')!.id = 'menu'; }, /pressed nothing: <div#menu>/],
    [(document: Document) => document.querySelector('#save')!.remove(), /pressed nothing: the page did not say/],
  ] as const) {
    const late = openBrowser(`${save}<div class="menu"></div>`, {
      layout: { ...at, '#menu': [0, 0, 300, 300] },
      reply: (method, { type }) => { if (method === 'Input.dispatchMouseEvent' && type === 'mouseMoved') change(late.document); },
    });
    await assert.rejects(late.call('smart_act', { instruction: 'click Save' }), said);
    assert.deepEqual(late.clicks(), []);
  }
  // An agent that says itself where to press is only warned.
  const own = openBrowser(`${save}<div id="over"></div>`, { layout: at });
  assert.match((await own.call('computer', { action: 'left_click', ref: own.page.refOf('#save') })).occlusionWarning, /covered by <div#over>/);
  assert.equal(own.clicks().length, 1);

  // F11: a shadow host background does not count as a hit on a pointer-events:none slotted button.
  {
    const card = openBrowser('<x-card id="host">Save</x-card>', { layout: { '#host': [0, 0, 200, 60], '#save': [0, 30, 60, 20] } });
    const { document } = card.page;
    document.defaultView!.customElements.define('x-card', class extends document.defaultView!.HTMLElement {});
    document.getElementById('host')!.attachShadow({ mode: 'open' }).innerHTML =
      '<button id="del">Cancel</button><button id="save" aria-label="Save" style="pointer-events:none"><slot></slot></button>';
    await assert.rejects(card.call('smart_act', { instruction: 'click Save' }), /pressed nothing/);
    assert.deepEqual(card.clicks(), []);
  }

  // Gap 7: recenterRef uses middleOf for a multi-line link after scrolling past a sticky header.
  {
    const wrapped = openBrowser('<p id="p">Read <a id="lnk" href="/a">the whole story</a></p><div id="hdr"></div>', {
      layout: { '#hdr': [0, 0, 1000, 50], '#lnk': [0, 10, 300, 40], '#p': [0, 10, 300, 40] },
    });
    const lnk = wrapped.document.getElementById('lnk')!;
    let calls = 0;
    lnk.scrollIntoView = () => { if (++calls >= 2) wrapped.document.getElementById('hdr')?.remove(); };
    Object.defineProperty(lnk, 'getClientRects', {
      value: () => [
        new wrapped.page.window.DOMRect(200, 10, 100, 20),
        new wrapped.page.window.DOMRect(0, 30, 120, 20),
      ],
    });
    await wrapped.call('smart_act', { instruction: 'click the whole story' });
    assert.deepEqual(wrapped.clicks(), [[60, 40]]);
  }
});

test('smart_act stops when the chosen element changes its name before press or fill', async () => {
  const at: Layout = { '#act': [20, 20, 100, 30] };
  // Name changes on mouseMoved (hover), including a bracketed counter.
  for (const [before, after, ask] of [
    ['Edit', 'Delete forever', 'click Edit'],
    ['Reply (3)', 'Reply (4)', 'click Reply'],
  ]) {
    const hover = openBrowser(`<button id="act">${before}</button>`, {
      layout: at,
      reply: (method, { type }) => {
        if (method === 'Input.dispatchMouseEvent' && type === 'mouseMoved') {
          hover.document.getElementById('act')!.textContent = after;
        }
      },
    });
    await assert.rejects(hover.call('smart_act', { instruction: ask }), /changed|pressed nothing/i, `${before} -> ${after}`);
    assert.deepEqual(hover.clicks(), []);
  }

  // Name changes on scrollIntoView before press.
  const moved = openBrowser('<button id="act">Save</button>', { layout: { '#act': [20, 2000, 100, 30] } });
  const btn = moved.document.getElementById('act')!;
  const origScroll = btn.scrollIntoView;
  btn.scrollIntoView = function () {
    origScroll.call(this);
    btn.textContent = 'Delete account';
  };
  await assert.rejects(moved.call('smart_act', { instruction: 'click Save' }), /changed to "Delete account"/i);
  assert.deepEqual(moved.clicks(), []);

  // Input label changes before filling.
  const form = openBrowser('<label id="lbl" for="fld">Email</label><input id="fld">', { layout: { '#fld': [20, 2000, 120, 30] } });
  form.document.getElementById('fld')!.scrollIntoView = () => {
    form.document.getElementById('lbl')!.textContent = 'Confirm delete';
  };
  await assert.rejects(form.call('smart_act', { instruction: 'fill Email with a@b.example' }), /changed|filled nothing/i);
  assert.equal((form.document.getElementById('fld') as HTMLInputElement).value, '');
});

test('what is squeezed to nothing, faded out or behind an open <dialog> cannot be pressed', async () => {
  const live = '<button id="live">Menu</button>';
  const press = async (html: string, layout: Layout = {}) => {
    const { call, page } = openBrowser(html, { layout: { ...layout, button: [0, 0, 100, 20] } });
    const { document, Element } = page.window;
    for (const flat of document.querySelectorAll('.flat')) Object.defineProperty(flat, 'offsetHeight', { value: 0 });
    // What jsdom does not know.
    Element.prototype.checkVisibility = function (options?: CheckVisibilityOptions) { return !this.closest('#gone') && !(options?.opacityProperty && this.closest('#faded')); };
    const { matches } = Element.prototype;
    Object.assign(Element.prototype, { matches(this: Element, selector: string) { return selector === ':modal' ? this.id === 'modal' : matches.call(this, selector); } });
    const { matched } = await call('smart_act', { instruction: 'click Menu' });
    return matched.ref === page.refOf('#live');
  };
  for (const html of [
    `<nav class="flat" style="overflow:hidden"><button>Menu</button></nav>${live}`,
    `<nav id="faded"><button>Menu</button></nav>${live}`,
    `${live}<div id="faded" style="pointer-events:none" role="dialog" aria-modal="true"><button>Menu</button></div>`,
    `<button>Menu</button><dialog open id="modal">${live}</dialog>`,
  ]) assert.ok(await press(html), html);
  // Far below nobody sees whether a click gets there: when it goes through, or when nothing is drawn, it does not.
  const below: Layout = { 'nav button': [0, 5000, 100, 20] };
  assert.ok(await press(`<nav id="faded" style="pointer-events:none"><button>Menu</button></nav>${live}`, below));
  assert.ok(await press(`<nav id="gone"><button>Menu</button></nav>${live}`, below));
  await assert.rejects(press(`<nav id="faded"><button>Menu</button></nav>${live}`, below), /fits 2 elements/);
  // What floats out of a box without height is there, and a dialog beside the page leaves the page as it is.
  const boxless = ['', 'overflow:hidden;display:contents', 'overflow:hidden;display:inline'].map((style) => `<nav class="flat" style="${style}"><button>Menu</button></nav>${live}`);
  for (const html of [...boxless, `<button>Menu</button><dialog open>${live}</dialog>`]) {
    await assert.rejects(press(html), /fits 2 elements/, html);
  }
});

test('of a field and a button with one name a verb of pressing means the button, a verb of typing the field', async () => {
  const search = '<input id="field" aria-label="Search"><button id="button">Search</button>';
  for (const verb of ['click', 'press', 'tap', 'double-click', 'right-click', 'нажми']) assert.equal(await meant(search, `${verb} Search`), 'button', verb);
  assert.equal(await meant('<input id="field" placeholder="Search" aria-label="Search the shop"><button id="button">Search</button>', 'click Search'), 'button');
  assert.equal(await meant('<textarea id="field" role="combobox" aria-label="Search"></textarea><a id="link" href="/s">Search</a>', 'click Search'), 'link');
  assert.equal(await meant('<input aria-label="Reports"><div id="tab" role="tab">Reports</div>', 'click Reports'), 'tab');
  // A switched off button is still the one that is meant.
  await assert.rejects(meant('<input aria-label="Search"><button disabled>Search</button>', 'click Search'), /disabled/);
  assert.equal(await meant(search, 'click the Search field'), 'field');
  // Of the two only one can be pressed now: the button that has opened the dialog is behind it, or its menu is closed.
  const over: Layout = { '#open': [0, 0, 100, 20], '#field': [100, 100, 100, 20], '#panel': [0, 0, 1024, 768] };
  assert.equal(await meant('<header><button id="open">Search</button></header><div id="panel" role="dialog" aria-modal="true"><input id="field" aria-label="Search"></div>', 'click Search', { layout: over }), 'field');
  assert.equal(await meant('<input id="field" aria-label="Search"><div inert><button>Search</button></div>', 'click Search'), 'field');
  // "open" presses as well, though it does not choose.
  assert.equal(await meant('<button id="reports">Reports</button>', 'open Reports'), 'reports');

  const news = '<input id="field" aria-label="Email"><label><input id="box" type="checkbox"> Email</label>';
  for (const instruction of ['type "a" in Email', 'enter a into Email', 'fill Email with a', 'введи a в Email']) assert.equal(await meant(news, instruction), 'field', instruction);
  // On and off is said about a checkbox as well.
  await assert.rejects(meant(news, 'fill Email', { more: { value: true } }), /fits 2 elements/);

  for (const [html, instruction] of [
    [search, 'hover Search'], [search, 'open Search'], [search, 'Search'],
    [`${search}<button>Search</button>`, 'click Search'],
    [news, 'click Email'],
    ['<select aria-label="City"><option>Batumi</option></select><button>City</button>', 'click City'],
    ['<input aria-label="Email address"><button>Email support</button>', 'click Email'],
  ]) await assert.rejects(meant(html, instruction), /fits \d elements/, instruction);

  const { call } = openBrowser(search);
  const { matched } = await call('smart_act', { instruction: 'click Search' });
  assert.deepEqual([matched.role, matched.name], ['button', 'Search']);
});

test('a word that names a kind decides between two of one name, and the very name comes first', async () => {
  assert.equal(await meant('<a href="/save">Save changes</a><button id="b">Save changes</button>', 'click the Save button'), 'b');
  assert.equal(await meant('<a id="a" href="/d">Delete</a><button>Delete all data</button>', 'click the Delete button'), 'a');
  // "Search" and "menu" are names as well as kinds.
  assert.equal(await meant('<button>Advanced search</button><button id="b">Search</button>', 'click the Search button'), 'b');
  assert.equal(await meant('<button>Open menu</button><button id="b">Menu</button>', 'нажми кнопку Menu'), 'b');
  await assert.rejects(meant('<button>Search products</button><button>Search orders</button><a href="/help">Search help</a>', 'click the Search button'), /fits 3 elements/);
  // Under different names it says too little: a link can look like the button that is meant.
  await assert.rejects(meant('<a href="/d">Delete this row</a><button>Delete all data</button>', 'click the Delete button'), /fits 2 elements.*Delete all data.*Delete this row/);
  await assert.rejects(meant('<a href="/buy">Buy tickets</a><button>Buy now</button>', 'click the Buy link'), /fits 2 elements/);
});

test('a refusal says where each one stands, as far as the page says it', async () => {
  const email = '<input aria-label="Email">';
  const refusal = await meant(`<header><nav>${email}</nav></header>${email}<div role="dialog"><form>${email}</form></div><footer><form><div>${email}</div></form></footer><nav><ul role="menu"><li role="menuitem">${email}</li></ul></nav>`, 'click Email').catch((err: Error) => err.message);
  assert.deepEqual(refusal?.match(/textbox "Email" \[ref_\d+\][^;.]*/g)?.map((one: string) => one.replace(/^.*?\] ?/, '')), ['(header > menu)', '', '(dialog > form)', '(footer > form)', '(menu)']);
  await assert.rejects(meant('<ul><li>Anna <button>Delete</button></li><li>Ben <button>Delete</button></li></ul>', 'click Delete'), /button "Delete" \[ref_\d+\] in "Anna Delete";/);
});

test('names that differ are a doubt also when one fits a little better, and text is no rival of a button', async () => {
  await assert.rejects(meant('<button>Delete row now</button><button data-testid="row-7">Delete it</button>', 'click delete row'), /fits 2 elements/);
  assert.equal(await meant('<h2>Delete is permanent</h2><p>Delete it</p><button id="b">Delete account</button>', 'click Delete'), 'b');
});

test('image inputs, clickable elements, parents with two same-name children, slots, and title/placeholder exactness', async () => {
  // F4: input[type="image"] is a button, so press verb does not drop it.
  await assert.rejects(
    meant('<form><input id="imgBtn" type="image" alt="Save" src="a.png"></form><form><button id="btn2">Save</button></form>', 'click Save'),
    /fits 2 elements/
  );

  // F5: "fits exactly" goes by the main name only, not by title or placeholder.
  assert.equal(
    await meant('<button id="danger" title="Delete">Delete all data</button><a id="rowLink" href="/row/1">Delete</a>', 'click the Delete button'),
    'rowLink'
  );
  await assert.rejects(
    meant('<button id="danger" title="Delete">Delete all data</button><a id="rowLink" href="/row/1">Delete this row</a>', 'click the Delete button'),
    /fits 2 elements/
  );
  assert.equal(
    await meant('<form><input id="f1" aria-label="Delete"></form><form><button id="b2" title="Delete">Delete everything</button></form>', 'click Delete'),
    'f1'
  );
  await assert.rejects(
    meant('<input id="f1" placeholder="Delete" aria-label="Delete filter"><input id="f2" aria-label="Delete row">', 'fill Delete with x'),
    /fits 2 elements/
  );

  // F8a: clickable non-button (onclick or tabindex >= 0) is a rival; tabindex="-1" is not.
  await assert.rejects(meant('<div onclick="del(1)" tabindex="0">Delete</div><button id="all">Delete</button>', 'click Delete'), /fits 2 elements/);
  await assert.rejects(meant('<div onclick="del(1)" tabindex="0">Delete row</div><button id="all">Delete all</button>', 'click Delete'), /fits 2 elements/);
  await assert.rejects(meant('<div tabindex="0">Continue</div><input id="s1" type="submit" value="Continue">', 'click Continue'), /fits 2 elements/);
  assert.equal(await meant('<h2 tabindex="-1">Delete</h2><button id="b">Delete</button>', 'click Delete'), 'b');

  // F8b: a parent is not one press with two children of the same name.
  await assert.rejects(
    meant('<div id="lb" role="listbox" aria-label="Delete"><div id="o1" role="option">Delete</div><div id="o2" role="option">Delete</div></div>', 'click Delete'),
    /fits 3 elements/
  );
  await assert.rejects(
    meant('<x-panel id="xp" role="button" aria-label="Run" tabindex="0"></x-panel>', 'click Run', {
      prepare: ({ document }) => {
        document.defaultView!.customElements.define('x-panel', class extends document.defaultView!.HTMLElement {});
        document.getElementById('xp')!.attachShadow({ mode: 'open' }).innerHTML = '<button id="r1">Run</button><button id="r2">Run</button>';
      },
    }),
    /fits 3 elements/
  );

  // F8c: text projected into a <slot> names the shadow control (open and closed shadow roots).
  for (const mode of ['open', 'closed'] as const) {
    const pick = (instruction: string) =>
      meant('<ui-button id="uib">Create project</ui-button>', instruction, {
        prepare: ({ document }) => {
          document.defaultView!.customElements.define('ui-button', class extends document.defaultView!.HTMLElement {});
          document.getElementById('uib')!.attachShadow({ mode }).innerHTML = '<button id="innerBtn"><slot></slot></button>';
        },
      });
    assert.equal(await pick('click Create project'), 'innerBtn', mode);
    assert.equal(await pick('click the Create project button'), 'innerBtn', mode);
  }
});

test('a recorded click is found again by its label, however long the name', async () => {
  const name = 'Yes, delete the invoice and everything that was ever attached to it, including the correspondence';
  const { act: say, clicks, page, document } = act(`<button>${name}</button>`);
  // Only real input is recorded, and events made in a test are not.
  document.addEventListener = ((type: string, record: (e: object) => void) => {
    if (type === 'click') record({ isTrusted: true, target: document.querySelector('button') });
  }) as typeof document.addEventListener;
  page.run(startWorkflowRecorder, 'Recording', '');
  const [{ step }] = page.sent as { step: { label: string } }[];
  assert.ok(step.label.length <= 80);
  await say(`click ${step.label}`);
  assert.equal(clicks().length, 1);
});

test('smart_act and computer click a button under the Stop pill instead of hitting the pill', async () => {
  const layout: Record<string, [number, number, number, number]> = {
    '#next': [450, 300, 100, 40],
    '#nsm-agent-shadow-host': [400, 300, 300, 44],
  };
  const tabMessages: { type?: string; action?: string }[] = [];
  const { call, clicks, page } = openBrowser('<button id="next">Next</button><div id="nsm-agent-shadow-host"></div>', { layout });
  const origSend = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = (async (_tabId: number, msg: { type?: string; action?: string }) => {
    tabMessages.push(msg);
    return { ok: true };
  }) as unknown as typeof chrome.tabs.sendMessage;
  try {
    page.runIn('ISOLATED', () => {
      const h = window.document.getElementById('nsm-agent-shadow-host')!;
      const log = { clear: [] as boolean[], restore: 0 };
      (window as unknown as { __testStopLog: typeof log }).__testStopLog = log;
      window.__nsmPanels = h;
      window.__nsmIsStopPillAt = (x: number, y: number) => {
        const r = h.getBoundingClientRect();
        return r.width > 0 && x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8;
      };
      window.__nsmClearStopPill = (_x: number, _y: number, forClick?: boolean) => { log.clear.push(Boolean(forClick)); };
      window.__nsmRestoreStopPill = () => { log.restore++; };
    });

    await call('smart_act', { instruction: 'click Next' });
    assert.equal(clicks().length, 1);
    assert.deepEqual([...page.runIn('ISOLATED', () => (window as unknown as { __testStopLog: { clear: boolean[] } }).__testStopLog.clear)], [], 'read-only smart_act checks must not move the Stop pill');
    assert.equal(tabMessages.some((m) => m.type === 'CURSOR_ACTION' && m.action === 'left_click'), true);
    assert.equal(tabMessages.some((m) => m.type === 'RESTORE_STOP_PILL'), true);

    tabMessages.length = 0;
    const out = (await call('computer', { action: 'left_click', ref: page.refOf('#next') })) as { occlusionWarning?: string };
    assert.equal(out.occlusionWarning, undefined);
    assert.equal(clicks().length, 2);
    assert.deepEqual([...page.runIn('ISOLATED', () => (window as unknown as { __testStopLog: { clear: boolean[] } }).__testStopLog.clear)], [], 'read-only checkPoint must peek through Stop pill without moving it');
    assert.equal(tabMessages.some((m) => m.type === 'RESTORE_STOP_PILL'), true);

    // Fallback DOM mouse dispatch moves the pill only with forClick=true and restores right after.
    const fb = openBrowser('<button id="next">Next</button><div id="nsm-agent-shadow-host"></div>', {
      layout,
      reply: (method) => { if (method === 'Input.dispatchMouseEvent') throw new Error('no cdp'); return undefined; },
    });
    fb.page.runIn('ISOLATED', () => {
      const h = window.document.getElementById('nsm-agent-shadow-host')!;
      const log = { clear: [] as boolean[], restore: 0 };
      (window as unknown as { __testStopLog: typeof log }).__testStopLog = log;
      window.__nsmPanels = h;
      window.__nsmIsStopPillAt = (x: number, y: number) => {
        const r = h.getBoundingClientRect();
        return r.width > 0 && x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8;
      };
      window.__nsmClearStopPill = (_x: number, _y: number, forClick?: boolean) => { log.clear.push(Boolean(forClick)); };
      window.__nsmRestoreStopPill = () => { log.restore++; };
    });
    await fb.call('computer', { action: 'left_click', coordinate: [500, 320] });
    const fbLog = fb.page.runIn('ISOLATED', () => JSON.stringify((window as unknown as { __testStopLog: { clear: boolean[]; restore: number } }).__testStopLog));
    assert.deepEqual(JSON.parse(fbLog), { clear: [true], restore: 1 });

    // putFiles by coordinate under the Stop pill peeks through it without moving the pill.
    const up = openBrowser('<input id="f" type="file"><div id="nsm-agent-shadow-host"></div>', {
      layout: { '#f': [450, 300, 100, 40], '#nsm-agent-shadow-host': [400, 300, 300, 44] },
    });
    up.page.runIn('ISOLATED', () => {
      const h = window.document.getElementById('nsm-agent-shadow-host')!;
      let cleared = 0;
      (window as unknown as { __testUploadClear: () => number }).__testUploadClear = () => cleared;
      window.__nsmPanels = h;
      window.__nsmIsStopPillAt = (x: number, y: number) => {
        const r = h.getBoundingClientRect();
        return r.width > 0 && x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8;
      };
      window.__nsmClearStopPill = () => { cleared++; };
    });
    const upRes = (await up.call('file_upload', { coordinate: [500, 320], files: [{ name: 'a.txt', base64: 'aGk=' }] })) as { success?: boolean; count?: number };
    assert.deepEqual([upRes.success, upRes.count], [true, 1]);
    assert.equal(up.page.runIn('ISOLATED', () => (window as unknown as { __testUploadClear: () => number }).__testUploadClear()), 0);
  } finally {
    chrome.tabs.sendMessage = origSend;
  }
});
