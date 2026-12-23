// Which labels a field has is found for all fields in one pass. It has to be what the browser says, for every field and at every moment.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openBrowser } from './browser.ts';
import { openPage, type Page } from './page.ts';

/** Lists made in the page are lists of another world. */
const here = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Asks the rule and the browser about every field, also inside shadow roots. A label that says "Password" makes a field secret. */
function askBoth(page: Page) {
  return here(page.run(() => {
    const fieldsIn = (root: ParentNode): HTMLInputElement[] =>
      [...root.querySelectorAll('*')].flatMap((el) => [...(el.matches('input') ? [el as HTMLInputElement] : []), ...(el.shadowRoot ? fieldsIn(el.shadowRoot) : [])]);
    return fieldsIn(document).map((el) => ({
      field: el.className,
      byRule: window.__nsmIsSensitive?.(el),
      byBrowser: [...(el.labels ?? [])].some((label) => label.textContent?.includes('Password')),
    }));
  }));
}

test('a field is secret by exactly the labels the browser gives it', () => {
  const page = openPage(`
    <label for="a">Password</label><input id="a" class="for">
    <label>Password <input class="around"></label>
    <label>Password <input class="first of two"><input class="second of two"></label>
    <label for="other">Password <input class="inside a label of another field"></label><input id="other" class="that other field">
    <label for="">Password <input class="inside a label for nothing"></label>
    <label for="missing">Password <input class="inside a label for a missing field"></label>
    <label for="twice">Password</label><input id="twice" class="first with an id"><input id="twice" class="second with the same id">
    <label for="two">City</label><label for="two">Password</label><input id="two" class="two labels">
    <label>Password <label>City <input class="label in a label"></label></label>
    <label>Password <input type="hidden" id="h"><input class="behind a hidden field"></label>
    <label for="inner">Password</label><div class="host"></div><input class="no label"><label for="plain">City</label><input id="plain" class="ordinary label">`);
  const root = page.document.querySelector('.host')!.attachShadow({ mode: 'open' });
  root.innerHTML = '<input id="inner" class="in a shadow root, the label outside"><label for="deep">Password</label><input id="deep" class="in a shadow root with its label">';
  const answers = askBoth(page).filter(({ field }) => field);
  assert.deepEqual(answers.filter(({ byRule, byBrowser }) => byRule !== byBrowser), []);
  assert.deepEqual(new Set(answers.map(({ byRule }) => byRule)), new Set([true, false]));
});

test('what changes on the page counts at once, also within one script', () => {
  const page = openPage('<label id="l" for="b">Password</label><input id="a"><input id="b"><p></p>');
  const steps = page.run(() => {
    const [label, a, b] = ['l', 'a', 'b'].map((id) => document.getElementById(id)!) as [HTMLLabelElement, HTMLInputElement, HTMLInputElement];
    const ask = () => [a, b].map((el) => window.__nsmIsSensitive?.(el));
    const changes: [string, () => unknown][] = [
      ['as it is', () => {}],
      ['the label goes to another field', () => (label.htmlFor = 'a')],
      ['the fields change their ids', () => ((a.id = 'x'), (b.id = 'a'))],
      ['the label has another text', () => (label.firstChild!.nodeValue = 'City')],
      ['and the old one again', () => (label.textContent = 'Password')],
      ['the label is gone', () => label.remove()],
      ['a label comes around a field', () => { document.querySelector('p')!.append(label); label.removeAttribute('for'); label.append(a); }],
      ['another field comes before it', () => a.before(b)],
      ['that one is hidden and has no label any more', () => (b.type = 'hidden')],
    ];
    return changes.map(([what, change]) => (change(), [what, ...ask()]));
  });
  assert.deepEqual(here(steps), [
    ['as it is', false, true],
    ['the label goes to another field', true, false],
    ['the fields change their ids', false, true],
    ['the label has another text', false, false],
    ['and the old one again', false, true],
    ['the label is gone', false, false],
    ['a label comes around a field', true, false],
    ['another field comes before it', false, true],
    // A hidden field is secret by its type.
    ['that one is hidden and has no label any more', true, true],
  ]);
});

test('controls inside a label are not a part of its text', () => {
  const page = openPage(`<label>Login <!-- Password --><input class="login"> <span><a href="/forgot">Forgot password?</a></span> <button>Show password</button></label>
    <label><b>Pass</b>word<input class="split"><select><option>City</option></select></label>`);
  assert.deepEqual(askBoth(page).map(({ field, byRule }) => [field, byRule]), [['login', false], ['split', true]]);
});

test('the labels of many fields are looked up in a pass or two, and nothing watches the page afterwards', async () => {
  const site = openBrowser(Array.from({ length: 200 }, (_, i) => `<label>Row ${i} <input value="${i}"></label>`).join(''));
  const { window } = site.page;
  let passes = 0;
  const { get } = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'labels')!;
  Object.defineProperty(window.HTMLInputElement.prototype, 'labels', { get(this: HTMLInputElement) { passes++; return get!.call(this); } });
  const { querySelectorAll } = window.document;
  window.document.querySelectorAll = (selector: string) => {
    if (selector === 'label') passes++;
    return querySelectorAll.call(window.document, selector) as never;
  };
  let clones = 0;
  const { cloneNode } = window.Node.prototype;
  window.Node.prototype.cloneNode = function (deep) { clones++; return cloneNode.call(this, deep); };
  const watching = new Set<object>();
  const { observe, disconnect } = window.MutationObserver.prototype;
  window.MutationObserver.prototype.observe = function (...args) { watching.add(this); observe.apply(this, args); };
  window.MutationObserver.prototype.disconnect = function () { watching.delete(this); disconnect.call(this); };
  const { base64, note } = await site.call('computer', { action: 'screenshot' });
  assert.ok(base64);
  assert.equal(note, undefined);
  assert.ok(passes >= 1 && passes <= 4, `${passes} passes for 200 fields`);
  assert.equal(clones, 0);
  assert.equal(watching.size, 0);
});
