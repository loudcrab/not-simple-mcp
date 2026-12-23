import assert from 'node:assert/strict';
import test from 'node:test';
import { pickElement, scoreFindItems } from '../extension-src/background/tools/find.ts';
import { parseInstruction } from '../extension-src/background/tools/instruction.ts';
import { startWorkflowRecorder } from '../extension-src/page/workflow-recorder.ts';
import { openBrowser } from './browser.ts';
import type { Layout } from './page.ts';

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

/** The id of the element smart_act has acted on. */
async function meant(html: string, instruction: string, { layout, more }: { layout?: Layout; more?: object } = {}) {
  const { call, page } = openBrowser(html, layout && { layout });
  const { matched } = await call('smart_act', { instruction, ...more });
  return page.run((ref: string) => window.__nsmElementMap[ref].deref()?.id, matched.ref);
}

test('links with one name and one address are one thing to click', async () => {
  assert.equal(await meant('<a id="pic" href="/p/1" aria-label="Red shoes"><img src="a.png"></a><h3><a id="title" href="/p/1">Red shoes</a></h3>', 'click Red shoes'), 'pic');
  // A button in each of the two is the same thing as well.
  assert.ok(await meant('<a href="/p/1"><button>Red shoes</button></a><a href="/p/1"><button>Red shoes</button></a>', 'click Red shoes') !== undefined);
  assert.equal(await meant('<header><a id="top" href="/contact">Contact</a></header><footer><a href="https://a.example/contact">Contact</a></footer>', 'click Contact'), 'top');
  // Another address, or one that says nothing because a script handles the click.
  for (const [a, b] of [['/p/1', '/p/2'], ['#', '#'], ['#remove', '#remove'], ['javascript:void 0', 'javascript:void 0'], ['', '']]) {
    await assert.rejects(meant(`<a href="${a}">Open</a><a href="${b}">Open</a>`, 'click Open'), /fits 2 elements/, a);
  }
  await assert.rejects(meant('<a role="button" href="/cart">Remove</a><a role="button" href="/cart">Remove</a>', 'click Remove'), /fits 2 elements/);
});

test('a copy that nobody can press now is no rival, wherever it stands', async () => {
  const live = '<button id="live">Save</button>';
  for (const html of [
    `<div inert><button>Save</button></div>${live}`,
    `<div aria-hidden="true"><button>Save</button></div>${live}`,
    `<button disabled>Save</button>${live}`,
    `<fieldset disabled><button>Save</button></fieldset>${live}`,
    `<div role="toolbar" aria-disabled="true"><button>Save</button></div>${live}`,
    `<button>Save</button><div role="dialog" aria-modal="true">${live}</div>`,
    // The one on top is the last one, and a dialog that is off counts for nothing.
    `<div role="dialog" aria-modal="true"><button>Save</button><div role="dialog" aria-modal="true">${live}</div></div>`,
    `<div role="dialog" aria-modal="true">${live}</div><div role="dialog" aria-modal="true" aria-hidden="true"><button>Save</button></div>`,
  ]) assert.equal(await meant(html, 'click Save', { layout: { button: [0, 0, 100, 20] } }), 'live', html);

  const layout: Layout = { '#shown': [0, 0, 100, 20], '#live': [0, 5000, 100, 20], '#left': [-300, 0, 300, 20], '#right': [2000, 0, 300, 20], '#up': [0, -100, 100, 20] };
  // The copy is on the screen, the one that works is far below.
  assert.equal(await meant(`<button id="shown" disabled>Save</button>${live}`, 'click Save', { layout }), 'live');
  // Menus that are pushed over the edge of the page, also one that calls itself a dialog.
  for (const html of ['<button id="left">Save</button>', '<button id="right">Save</button>', '<button id="up">Save</button>', '<div role="dialog" aria-modal="true"><button id="left">Save</button></div>']) {
    assert.equal(await meant(html + live, 'click Save', { layout }), 'live', html);
  }

  const { call, page } = openBrowser(`<button id="shown" disabled>Save</button>${live}`, { layout });
  assert.equal((await call('find', { query: 'Save' })).matches[0].ref, page.refOf('#live'));

  // Two that work, or two of which none does, or another name: the doubt stays.
  await assert.rejects(meant(`<button disabled>Save</button>${live}<button>Save</button>`, 'click Save'), /fits 3 elements/);
  await assert.rejects(meant('<button disabled>Save</button><button disabled>Save</button>', 'click Save'), /fits 2 elements/);
  await assert.rejects(meant('<button disabled>Save draft</button><button>Save copy</button>', 'click Save'), /fits 2 elements/);
});

test('what is squeezed to nothing, faded out or behind an open <dialog> cannot be pressed', async () => {
  const live = '<button id="live">Menu</button>';
  const press = async (html: string) => {
    const { call, page } = openBrowser(html, { layout: { button: [0, 0, 100, 20] } });
    const { document, Element } = page.window;
    for (const flat of document.querySelectorAll('.flat')) Object.defineProperty(flat, 'offsetHeight', { value: 0 });
    // What jsdom does not know.
    Element.prototype.checkVisibility = function (options?: CheckVisibilityOptions) { return !(options?.opacityProperty && this.closest('#faded')); };
    const { matches } = Element.prototype;
    Object.assign(Element.prototype, { matches(this: Element, selector: string) { return selector === ':modal' ? this.id === 'modal' : matches.call(this, selector); } });
    const { matched } = await call('smart_act', { instruction: 'click Menu' });
    return matched.ref === page.refOf('#live');
  };
  for (const html of [
    `<nav class="flat" style="overflow:hidden"><button>Menu</button></nav>${live}`,
    `<nav id="faded"><button>Menu</button></nav>${live}`,
    `${live}<div id="faded" role="dialog" aria-modal="true"><button>Menu</button></div>`,
    `<button>Menu</button><dialog open id="modal">${live}</dialog>`,
  ]) assert.ok(await press(html), html);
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

test('a word that names a kind decides between names, and the very name comes first', async () => {
  assert.equal(await meant('<a href="/help">Search help</a><button id="b">Search products</button><a href="/tips">Search tips</a>', 'click the Search button'), 'b');
  assert.equal(await meant('<a id="a" href="/buy">Buy tickets</a><button>Buy now</button>', 'click the Buy link'), 'a');
  // "Search" and "menu" are names as well as kinds.
  assert.equal(await meant('<button>Advanced search</button><button id="b">Search</button>', 'click the Search button'), 'b');
  assert.equal(await meant('<button>Open menu</button><button id="b">Menu</button>', 'нажми кнопку Menu'), 'b');
  await assert.rejects(meant('<button>Search products</button><button>Search orders</button><a href="/help">Search help</a>', 'click the Search button'), /fits 3 elements/);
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
