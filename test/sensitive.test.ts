import assert from 'node:assert/strict';
import test from 'node:test';
import { describeElement } from '../extension-src/page/audits.ts';
import { labelTargets } from '../extension-src/page/input.ts';
import { readVisibleText } from '../extension-src/page/read.ts';
import { extractStructured, previewForSearch } from '../extension-src/page/research.ts';
import { isSensitiveField, redactText } from '../extension-src/shared/sensitive.ts';
import { openPage as openRealPage } from './page.ts';

interface FakeOptions {
  attrs?: Record<string, string>;
  style?: Record<string, string>;
  children?: (FakeElement | string)[];
  value?: string;
}

/** Just enough of an element for the functions under test. */
class FakeElement {
  nodeType = 1;
  isConnected = true;
  id = '';
  className = '';
  type = '';
  autocomplete = '';
  name = '';
  parentElement = null;
  childNodes: unknown[];
  attributes: { name: string; value: string }[];
  constructor(
    readonly tagName: string,
    readonly options: FakeOptions = {}
  ) {
    this.childNodes = (options.children || []).map((c) => (typeof c === 'string' ? { nodeType: 3, textContent: c } : c));
    this.attributes = Object.entries(options.attrs || {}).map(([name, value]) => ({ name, value }));
  }
  get value() {
    return this.options.value || '';
  }
  get innerText(): string {
    return (this.options.children || []).map((c) => (typeof c === 'string' ? c : c.innerText)).join('');
  }
  get textContent() {
    return this.innerText;
  }
  closest() {
    return null;
  }
  matches() {
    return false;
  }
  getAttribute(name: string) {
    return this.options.attrs?.[name] ?? null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 10, height: 10 };
  }
  querySelectorAll(sel: string): FakeElement[] {
    const nested = (this.options.children || []).flatMap((c) => (typeof c === 'string' ? [] : [c, ...c.querySelectorAll('*')]));
    return sel === '*' ? nested : nested.filter((el) => sel.split(', ').includes(el.tagName.toLowerCase()));
  }
  querySelector(sel: string) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

const dots = { webkitTextSecurity: 'disc' };
const dotFont = { fontFamily: 'text-security-disc, sans-serif' };
const el = (tag: string, options?: FakeOptions) => new FakeElement(tag.toUpperCase(), options);
const asElement = (fake: FakeElement) => fake as unknown as HTMLElement;

function openPage(body: FakeElement, pointed?: FakeElement) {
  const window = {
    getComputedStyle: (e: FakeElement) => ({ display: 'block', visibility: 'visible', ...e.options.style }),
    __nsmIsSensitive: isSensitiveField,
    __nsmRedactText: redactText,
  };
  const document = {
    title: 'T',
    body,
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    elementFromPoint: () => pointed ?? null,
  };
  const Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };
  Object.assign(globalThis, { window, document, location: { href: 'https://a.example/' }, Node });
}

test('a field is sensitive when its text is drawn as dots, by a style or by a font', () => {
  openPage(el('body'));
  const sensitive = (options: FakeOptions, tag = 'input') => isSensitiveField(asElement(el(tag, options)));
  assert.equal(sensitive({ style: dots }), true);
  assert.equal(sensitive({ style: dotFont }), true);
  assert.equal(sensitive({ style: dots }, 'div'), true);
  assert.equal(sensitive({ attrs: { type: 'password' } }), true);
  assert.equal(sensitive({ style: { webkitTextSecurity: 'none', fontFamily: 'Arial' } }), false);
  assert.equal(sensitive({ attrs: { name: 'city' } }), false);
});

test('a field is sensitive by the label a screen reader says, as people write it', () => {
  openPage(el('body'));
  const sensitive = (label: string) => isSensitiveField(asElement(el('input', { attrs: { 'aria-label': label } })));
  for (const label of ['API key', 'Security code', 'Credit card', 'Card number*', 'Social Security number', 'Password:', 'api_key', 'card-number']) assert.equal(sensitive(label), true, label);
  for (const label of ['Passenger', 'Cardholder', 'Security questions', 'Access to the building', 'Social media', 'Promo code']) assert.equal(sensitive(label), false, label);
});

test('no page reader returns masked text, and the text around it stays', () => {
  const { window, run } = openRealPage(`<p>Key: <span id="dots">hunter2</span> shown</p><h2>Code <b style="font-family: ${dotFont.fontFamily}">4821</b></h2>`);
  // jsdom does not know this style.
  const { getComputedStyle } = window;
  window.getComputedStyle = (of) => (of.id === 'dots' ? Object.assign(getComputedStyle(of), dots) : getComputedStyle(of));

  const extract = (mode: 'markdown' | 'text' | 'all') =>
    run(extractStructured, { mode, maxChars: 5000, linkPattern: '', cssSelectors: { key: 'p' } });
  const outputs = [run(readVisibleText, 5000), extract('markdown'), extract('text'), extract('all'), run(previewForSearch, ['key'])];
  for (const out of outputs) {
    const json = JSON.stringify(out);
    assert.doesNotMatch(json, /hunter2|4821/);
    assert.match(json, /\[REDACTED\]/);
    assert.match(json, /shown/);
  }
});

test('what a person has typed is found in the letters CSS and languages make of it, and a short value takes no words with it', () => {
  const { document, run, window } = openRealPage('<input id="typed"><input id="copy"><p>It is <b id="dots">Rest</b>, and the rest is REST.</p>');
  const { getComputedStyle } = window;
  window.getComputedStyle = (of) => (of.id === 'dots' ? Object.assign(getComputedStyle(of), dots) : getComputedStyle(of));
  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  run(() => { window.__nsmProtectedFields = [document.getElementById('typed') as HTMLInputElement]; });
  /** `text` as an agent gets it once `typed` is in the field. */
  const seen = (typed: string, text: string) => {
    field('typed').value = typed;
    return run((from) => window.__nsmHideProtected!(from), text);
  };

  for (const [typed, shown] of [
    ['zebra-77', 'ZEBRA-77'], ['ZEBRA-77', 'zebra-77'], ['zebra-77', 'Zebra-77'], ['zebra-77', 'ｚｅｂｒａ－７７'],
    ['straße 9', 'STRASSE 9'], ['STRASSE 9', 'straße 9'], ['STRAẞE 9', 'straße 9'], ['straße 9', 'STRAẞE 9'], ['ﬁle 9', 'FILE 9'],
    ['ılık iris', 'ILIK İRİS'], ['ILIK İRİS', 'ılık iris'], ['İRİS', 'İRİS'.toLowerCase()],
    ['άλφα Σας', 'ΑΛΦΑ ΣΑΣ'], ['Zoë 77', 'ZOE\u0308 77'], ['quiet  lamp', 'Quiet Lamp'], ['quiet lamp', 'QUIET\u00a0LAMP'],
    ['zoë/77', encodeURIComponent('ZOË/77')], ['zoë/77', encodeURIComponent('zoë/77').toLowerCase()],
  ]) assert.equal(seen(typed, `Ünal ß ${shown}, ẞ ${shown}${shown}!`), 'Ünal ß [REDACTED], ẞ [REDACTED][REDACTED]!', `${typed} as ${shown}`);

  const words = 'An ABC: Abc, cab. SS ß [REDACTED] 1';
  for (const typed of ['a', 'B', 'ab', 'aBc', 'ss', 'ß', '1 a', '1', 'a\u0301b\u0301']) assert.equal(seen(typed, words), words, `${typed} hides nothing`);
  assert.equal(seen('a\u0301b\u0301', 'ab a\u0301b\u0301'), 'ab [REDACTED]', 'too short without its accents, so only as it is');
  assert.equal(seen('acted', '[REDACTED] Acted'), '[REDACTED] [REDACTED]');

  // Another field with the same text is a copy of it, and one with other short letters is not.
  const isCopy = (typed: string, value: string) => {
    Object.assign(field('typed'), { value: typed });
    Object.assign(field('copy'), { value });
    return run(() => window.__nsmIsSensitive!(document.getElementById('copy')!));
  };
  assert.deepEqual([['zebra-77', 'ZEBRA-77'], ['ab', 'ab'], ['ab', 'AB'], ['a', 'A']].map(([typed, value]) => isCopy(typed, value)), [true, true, false, false]);

  // What the page draws as dots was typed by nobody: only the very same letters are hidden.
  field('typed').value = 'is REST, and';
  assert.equal(run(readVisibleText, 500).text, 'It [REDACTED] the rest is REST.', 'one lies in the other');
  field('typed').value = 'zebra-77';
  assert.equal(run(readVisibleText, 500).text, 'It is [REDACTED], and the rest is REST.');
});

test('inspection and approval texts do not carry the value of a masked field', () => {
  const input = el('input', { style: dots, value: 'hunter2', attrs: { value: 'hunter2', 'aria-label': 'Access code' } });
  openPage(el('body', { children: [input] }), input);
  const described = describeElement(null, 'input', 'mark') as { attributes: Record<string, string> };
  assert.equal(described.attributes.value, '[REDACTED]');
  assert.deepEqual(labelTargets([{ point: [1, 1] }], null), { targetLabel: 'Access code', isSensitiveField: true, pressed: [{ name: 'Access code', at: 'input' }], fields: [] });
});
