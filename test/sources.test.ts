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

const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8');
type Rgb = number[];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const light = (colour: string | Rgb) => {
  const [r, g, b] = (typeof colour === 'string' ? rgb(colour) : colour).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string | Rgb, b: string | Rgb) => {
  const [dim, bright] = [light(a), light(b)].sort((x, y) => x - y);
  return (bright + 0.05) / (dim + 0.05);
};

test('white text stands on a colour it can be read on', () => {
  const styles = ['shared/design-system.css', 'options.html', 'content/agent-visual-indicator.ts'].map(read).join('\n');
  const valueOf = (colour: string) => /#\w{6}/.exec(colour)?.[0] ?? new RegExp(`${/--[\w-]+/.exec(colour)![0]}: (#\\w{6})`).exec(styles)![1];
  const backs = [...styles.matchAll(/\{([^{}]*)\}/g)].map(([, rule]) => rule).filter((rule) => /[^-]color: #ffffff/.test(rule)).map((rule) => valueOf(/background: ([^;]+);/.exec(rule)![1]));
  assert.ok(backs.length > 2);
  for (const back of backs) assert.ok(contrast('#ffffff', back) >= 4.5, back);
});

test('grey, red and blue text can be read on everything it stands on, in light and in dark', () => {
  const [dark, bright] = read('shared/design-system.css').split('@media (prefers-color-scheme: light)');
  /** Every ground a text of this colour can have: hovering a row or a button lays a tint over what is below it. */
  const grounds = {
    '--ink-2': [['--bg'], ['--bg', '--bg-hover'], ['--surface'], ['--bg', '--tint']],
    '--danger-ink': [['--bg'], ['--bg', '--bg-hover'], ['--bg', '--danger-tint'], ['--bg', '--bg-hover', '--danger-tint']],
    '--accent-ink': [['--bg'], ['--bg', '--bg-hover']],
  };
  const pale: string[] = [];
  for (const [scheme, styles] of [['dark', [dark]], ['light', [bright.split('* {')[0], dark]]] as const) {
    const value = (name: string) => styles.map((css) => new RegExp(`${name}: ([^;]+);`).exec(css)?.[1]).find(Boolean)!;
    for (const [ink, places] of Object.entries(grounds)) {
      for (const layers of places) {
        const ground = layers.map(value).reduce<Rgb>((below, colour) => {
          if (colour.startsWith('#')) return rgb(colour);
          const [r, g, b, alpha] = colour.match(/[\d.]+/g)!.map(Number);
          return [r, g, b].map((v, i) => v * alpha + below[i] * (1 - alpha));
        }, []);
        const ratio = contrast(value(ink), ground);
        if (ratio < 4.5) pale.push(`${scheme}: ${ink} on ${layers.join(' + ')} ${ratio.toFixed(2)}`);
      }
    }
  }
  assert.deepEqual(pale, []);

  // The colours of icons and areas are weaker: a text must not take them.
  const pages = files.filter((rel) => /\.(css|html)$/.test(rel)).map(read).join('\n');
  const borrowed = [...pages.matchAll(/([^{}]+)\{[^{}]*[^-]color: var\(--(?:accent|danger|mark)\)/g)].map(([, selector]) => selector.trim().split('\n').at(-1)!.trim());
  assert.deepEqual(borrowed.filter((selector) => !/\.icon|\.nsm-ico/.test(selector)), []);

  // The cards on pages are always black.
  const cards = [...read('content/agent-visual-indicator.ts').matchAll(/\{([^{}]*)\}/g)].map(([, rule]) => rule);
  const onCards = cards.flatMap((rule) => {
    const ink = /(?:^|[\s;{])color: (#\w{6});/.exec(rule)?.[1];
    return ink ? [[ink, /background: [^;]*(#\w{6})/.exec(rule)?.[1] ?? '#000000']] : [];
  });
  assert.ok(onCards.length > 10);
  assert.deepEqual(onCards.filter(([ink, back]) => contrast(ink, back) < 4.5), []);
});
