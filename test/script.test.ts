import assert from 'node:assert/strict';
import inspector from 'node:inspector';
import test, { after } from 'node:test';
import { parseHtmlToStructured } from '../extension-src/background/research-engine.ts';
import { openBrowser } from './browser.ts';

// V8 of Node answers the Runtime commands: the same code as in Chrome.
const v8 = new inspector.Session();
v8.connect();
after(() => v8.disconnect());

const run = async (text: string) => {
  const { call } = openBrowser('<p>x</p>', {
    reply: (method, params) =>
      /^Runtime\.(evaluate|awaitPromise|callFunctionOn|releaseObjectGroup)$/.test(method)
        ? new Promise((resolve, reject) => v8.post(method, params, (err, result) => (err ? reject(err) : resolve(result))))
        : undefined,
  });
  return (await call('javascript_tool', { text })).result;
};

test('a promise is waited for, wherever it comes from', async () => {
  for (const [code, expected] of [
    ['Promise.resolve({ a: 1 })', { a: 1 }],
    ['new Promise((r) => setTimeout(() => r([1, 2]), 5))', [1, 2]],
    ['await Promise.resolve(3)', 3],
    ['return Promise.resolve("x")', 'x'],
    ['(async () => ({ b: [2] }))()', { b: [2] }],
    ['const answer = 42; answer', 42],
    ['({ a: { b: null } })', { a: { b: null } }],
    ['null', null],
    ['undefined', undefined],
    ['0', 0],
  ] as const) assert.deepEqual(await run(code), expected, code);
});

test('an exception is an error, thrown at once or later', async () => {
  await assert.rejects(run('null.x'), /TypeError: Cannot read properties of null/);
  await assert.rejects(run('throw new Error("mine")'), /Error: mine/);
  await assert.rejects(run('Promise.reject(new RangeError("late"))'), /RangeError: late/);
  await assert.rejects(run('(async () => { throw "text"; })()'), /text/);
  await assert.rejects(run('return (() => { throw new Error("after return"); })()'), /after return/);
  await assert.rejects(run('const = 1'), /SyntaxError/);
});

test('what cannot be copied is described instead of {}', async () => {
  assert.equal(await run('new Map([[1, 2]])'), 'Map(1)');
  assert.equal(await run('/a+/g'), '/a+/g');
  assert.equal(await run('NaN'), 'NaN');
  assert.match(await run('new Error("as a value")'), /^Error: as a value/);
  assert.match(await run('new Date(0)'), /1970/);
});

test('a secret is hidden and a text is cut however deep they lie, and a list that was cut says so', async () => {
  const deep = await run('let at = { password: "made-up", price: 42, text: "x".repeat(130000) }; for (let i = 0; i < 50; i++) at = { in: [at] }; at');
  let inner = deep;
  while (inner.in) [inner] = inner.in;
  assert.deepEqual([inner.password, inner.price, inner.text.length < 121_000], ['[REDACTED]', 42, true]);

  const { rows, few } = await run('({ rows: Array.from({ length: 5000 }, (_, i) => i), few: [1, 2] })');
  assert.deepEqual([rows.length, rows[999], rows.at(-1), few], [1001, 999, '... [4000 more items, truncated]', [1, 2]]);
  // Of the whole answer the count stands next to it.
  assert.deepEqual(await run('Array.from({ length: 1002 }, (_, i) => i)'), Array.from({ length: 1000 }, (_, i) => i));
});

const LIST = `<ol start="3"><li>Mix<ol><li>Flour</li><li>Water</li></ol></li><li>Bake<ul><li>Oven</li></ul></li><li value="9">Eat</li><li>Rest</li></ol><ul><li>Salt</li></ul>`;

test('numbered lists keep their numbers in Markdown', async () => {
  const { markdown } = await openBrowser(`<main>${LIST}</main>`).call('extract_markdown', {});
  assert.deepEqual(markdown.split('\n').filter((line: string) => line.trim()), ['3. Mix', '   1. Flour', '   2. Water', '4. Bake', '   - Oven', '9. Eat', '10. Rest', '- Salt']);
  const fetched = parseHtmlToStructured('<ol start="3"><li>Mix<ol><li>Flour</li></ol></li><li>Bake</li></ol><ul><li>Salt</li></ul>', 'https://a.example/', { mode: 'markdown' }).markdown;
  assert.deepEqual(fetched?.split('\n').map((line) => line.trim()).filter(Boolean), ['3. Mix', '1. Flour', '4. Bake', '- Salt']);
});
