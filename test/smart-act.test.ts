import assert from 'node:assert/strict';
import test from 'node:test';
import { pickElement, scoreFindItems } from '../extension-src/background/tools/find.ts';
import { parseInstruction } from '../extension-src/background/tools/instruction.ts';
import { startWorkflowRecorder } from '../extension-src/page/workflow-recorder.ts';
import { openBrowser } from './browser.ts';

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

test('equal matches are listed, and the first of them is taken', () => {
  const items = [item('button', 'Delete', { ref: 'a' }), item('button', 'Delete', { ref: 'b' }), item('button', 'Delete everything', { ref: 'c' }), item('generic', 'Delete', { ref: 'd' })];
  const { match, alsoMatched } = pickElement(items, 'Delete');
  assert.deepEqual([match.ref, alsoMatched.map((m) => m.ref)], ['a', ['b']]);
  assert.throws(() => pickElement([item('button', 'Delete row'), item('button', 'Delete all')], 'Delete'), /fits 2 elements.*"Delete row".*"Delete all"/);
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

test('a recorded click is found again by its label, however long the name', async () => {
  const name = 'Yes, delete the invoice and everything that was ever attached to it, including the correspondence';
  const { act: say, clicks, page, document } = act(`<button>${name}</button>`);
  const steps: { label: string }[] = [];
  Object.assign(page.window, { chrome: { runtime: { sendMessage: async (m: { step: { label: string } }) => steps.push(m.step) } } });
  // Only real input is recorded, and events made in a test are not.
  document.addEventListener = ((type: string, record: (e: object) => void) => {
    if (type === 'click') record({ isTrusted: true, target: document.querySelector('button') });
  }) as typeof document.addEventListener;
  page.run(startWorkflowRecorder, false, 'Recording');
  assert.ok(steps[0].label.length <= 80);
  await say(`click ${steps[0].label}`);
  assert.equal(clicks().length, 1);
});
