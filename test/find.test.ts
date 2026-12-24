import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreFindItems } from '../extension-src/background/tools/find.ts';
import { openBrowser } from './browser.ts';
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
  assert.deepEqual(refs('undefined'), []);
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

/** innerText as Chrome reads it: a block or a cell stands apart, what is not drawn is left out, and the letters are those of the CSS. */
function drawnText(node: Node, styleOf: typeof getComputedStyle): string {
  if (node.nodeType !== 1) return node.textContent ?? '';
  const style = styleOf(node as Element);
  if (style.display === 'none') return '';
  const text = [...node.childNodes].map((child) => drawnText(child, styleOf)).join('');
  const shown = style.getPropertyValue('text-transform') === 'uppercase' ? text.toUpperCase() : text;
  return /^(?:block|list-item|table)/.test(style.display) ? `\n${shown}\n` : shown;
}

test('the text around an element is what the page shows, and a request finds by it what it found before', async () => {
  const { call, page } = openBrowser(`<ul>
    <li><div>Total 1</div><div>42 EUR</div><button>Pay</button></li>
    <li><b>Ship</b>ping 15KG <button>Track</button></li>
    <li><span style="display:none">Invoice 2024</span><div>Draft</div><button>Open</button></li>
    <li><div>Code</div><div style="font-family: text-security-disc">qw  rt</div><button>Reveal</button></li>
    <li><div>Phrase</div><div style="text-transform: uppercase">zebra-77</div><button>Copy</button></li>
    <li><div>${'Terms '.repeat(40)}</div><button>More</button></li>
    </ul><table><tr><td>Amount</td><td>7</td><td>USD</td><td><button>Refund</button></td></tr></table><input id="typed" value="zebra-77">`);
  const styleOf = page.window.getComputedStyle.bind(page.window) as typeof getComputedStyle;
  Object.defineProperty(page.window.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return drawnText(this, styleOf); } });
  page.run(() => { window.__nsmProtectedFields = [document.getElementById('typed') as HTMLInputElement]; });

  const around = async (button: string) => {
    const said = await call('smart_act', { instruction: `click ${button} everything` }).then(() => '', (err: Error) => err.message);
    return new RegExp(`button "${button}" \\[ref_\\d+\\] in "([^"]*)"`).exec(said)?.[1];
  };
  const seen: Record<string, string | undefined> = {};
  for (const button of ['Pay', 'Refund', 'Track', 'Open', 'Reveal', 'Copy', 'More']) seen[button] = await around(button);
  assert.deepEqual(seen, {
    Pay: 'Total 1 42 EUR Pay', Refund: 'Amount 7 USD Refund', Track: 'Shipping 15KG Track', Open: 'Draft Open',
    Reveal: 'Code [REDACTED] Reveal', Copy: 'Phrase [REDACTED] Copy',
    // Too long for a row.
    More: undefined,
  });

  /** The buttons that have every word of the request on them or around them. */
  const found = async (query: string) =>
    (await call('find', { query })).matches.filter((m: { role: string; missing?: string[] }) => m.role === 'button' && !m.missing).map((m: { name: string }) => m.name);
  for (const [query, button] of [
    ['42 EUR', 'Pay'], ['42EUR', 'Pay'], ['total 1', 'Pay'], ['7 usd', 'Refund'], ['7USD', 'Refund'], ['amount', 'Refund'], ['shipping', 'Track'], ['15KG', 'Track'], ['15 kg', 'Track'],
    // By the markup alone, as before.
    ['142', 'Pay'], ['EURPay', 'Pay'], ['Amount7USDRefund', 'Refund'], ['invoice 2024', 'Open'],
  ]) assert.deepEqual(await found(query), [button], query);
  for (const query of ['2 EUR', '5KG', 'qw', 'rt', 'zebra', '77', 'terms']) assert.deepEqual(await found(query), [], query);
});
