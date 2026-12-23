import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreFindItems } from '../extension-src/background/tools/find.ts';
import { inputTools, SESSION } from './tools.ts';

const item = (ref: string, role: string, name: string, extra: Partial<NsmFindItem> = {}): NsmFindItem => ({
  ref, role, name, value: '', placeholder: '', ariaLabel: '', labelText: '', title: '', alt: '', containerText: '', idAttr: '', testId: '', ...extra,
});
const items = [item('ref_1', 'button', 'Delete everything'), item('ref_2', 'link', 'Home'), item('ref_3', 'searchbox', 'Search the site', { idAttr: 'main' })];
const refs = (query: string) => scoreFindItems(items, query).map((m) => m.ref);

test('find returns nothing when no word of the query is on the page', () => {
  assert.deepEqual(refs('zzz invoice export'), []);
  assert.deepEqual(refs('purple button'), []);
  assert.deepEqual(refs('the purple elephant in'), []);
});

test('find still matches by word, by role alone and with a typo', () => {
  assert.deepEqual(refs('home link'), ['ref_2']);
  assert.deepEqual(refs('button'), ['ref_1']);
  assert.deepEqual(refs('delet everything'), ['ref_1']);
  assert.deepEqual(refs('search input'), ['ref_3']);
});

const PAGE = `<button id="del">Delete everything</button><a href="/home">Home</a>
  <label for="q">Search site</label><input id="q" type="search">
  <label for="ok">I agree</label><input id="ok" type="checkbox">
  <label for="c">Color</label><select id="c"><option value="r">Red</option><option value="g">Green</option></select>`;

/** What the dispatcher does: finds the element, then acts on it. */
async function smartAct({ input }: ReturnType<typeof inputTools>, instruction: string) {
  const args = { tabId: 1, instruction };
  return input.handleSmartAct(SESSION, 1, args, await input.aim('smart_act', 1, args));
}

test('smart_act refuses to act when a word of the instruction is not on the element', async () => {
  const tools = inputTools(PAGE);
  await assert.rejects(smartAct(tools, 'click Purple elephant'), /could not find/);
  await assert.rejects(smartAct(tools, 'click Delete invoice'), /Delete everything/);
  assert.deepEqual(tools.cdp.mouse(), []);
});

test('smart_act types, checks, selects and presses keys as told', async () => {
  const tools = inputTools(PAGE);
  const { cdp, page } = tools;
  const act = (instruction: string) => smartAct(tools, instruction);
  const field = <T extends Element>(id: string) => page.document.getElementById(id) as unknown as T;
  await act('type "Batumi" in Search site');
  assert.equal(field<HTMLInputElement>('q').value, 'Batumi');
  await act('check I agree');
  await act('check I agree');
  assert.equal(field<HTMLInputElement>('ok').checked, true);
  await act('uncheck I agree');
  assert.equal(field<HTMLInputElement>('ok').checked, false);
  await act('select Green in Color');
  assert.equal(field<HTMLSelectElement>('c').value, 'g');
  assert.deepEqual(cdp.mouse(), []);
  await act('press Escape');
  assert.deepEqual(cdp.keys(), ['Escape']);
  await assert.rejects(act('type Batumi'), /what to type and where/);
});
