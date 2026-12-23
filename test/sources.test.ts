import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const SRC = path.resolve(import.meta.dirname, '../extension-src');
const files = fs.readdirSync(SRC, { recursive: true, encoding: 'utf8' }).map((rel) => rel.split(path.sep).join('/'));

test('the only JavaScript in the extension sources is the vendored encoder', () => {
  assert.deepEqual(files.filter((rel) => rel.endsWith('.js')).sort(), ['gif.js', 'gif.worker.js']);
});

test('no source opts out of type checking', () => {
  const offenders = files.filter(
    (rel) => rel.endsWith('.ts') && /@ts-(nocheck|ignore)|\bas any\b|: any\b/.test(fs.readFileSync(path.join(SRC, rel), 'utf8'))
  );
  assert.deepEqual(offenders, []);
});

for (const page of ['popup', 'sidepanel', 'options', 'gif_viewer']) {
  test(`${page}.html has every element its script looks up`, () => {
    const html = fs.readFileSync(path.join(SRC, `${page}.html`), 'utf8');
    const script = fs.readFileSync(path.join(SRC, `${page}.ts`), 'utf8');
    const ids = [...script.matchAll(/(?:byId|inputById|splitLines)\('([^']+)'\)/g)].map((m) => m[1]);
    assert.ok(ids.length > 0);
    assert.deepEqual(ids.filter((id) => !html.includes(`id="${id}"`)), []);
  });
}
