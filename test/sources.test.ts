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

test('white text stands on a colour it can be read on', () => {
  const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8');
  const styles = ['shared/design-system.css', 'options.html', 'content/agent-visual-indicator.ts'].map(read).join('\n');
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const valueOf = (colour: string) => /#\w{6}/.exec(colour)?.[0] ?? new RegExp(`${/--[\w-]+/.exec(colour)![0]}: (#\\w{6})`).exec(styles)![1];
  const backs = [...styles.matchAll(/\{([^{}]*)\}/g)].map(([, rule]) => rule).filter((rule) => /[^-]color: #ffffff/.test(rule)).map((rule) => valueOf(/background: ([^;]+);/.exec(rule)![1]));
  assert.ok(backs.length > 2);
  for (const back of backs) assert.ok(1.05 / (light(back) + 0.05) >= 4.5, back);
});
