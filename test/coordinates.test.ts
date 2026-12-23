import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { buildSync } from 'esbuild';
import type { PageMessage } from '../extension-src/shared/messages.ts';
import { openBrowser } from './browser.ts';
import { imageOf, type ScreenOptions, type Shown } from './screen.ts';

type Point = [number, number];

/** What an agent does: finds something in the picture and sends the pixel it is at. */
const pixelOf = (image: Shown, [x, y]: Point): Point => [Math.round((x - image.x) / image.perPixel), Math.round((y - image.y) / image.perPixel)];
const pointIn = (image: Shown, [x, y]: Point): Point => [image.x + x * image.perPixel, image.y + y * image.perPixel];

function assertClose(actual: Point, wanted: Point, what: string) {
  const off = Math.max(Math.abs(actual[0] - wanted[0]), Math.abs(actual[1] - wanted[1]));
  assert.ok(off <= 1, `${what}: ${actual.map((n) => n.toFixed(1))} instead of ${wanted.map((n) => n.toFixed(1))}`);
}

const SCREENS: ScreenOptions[] = [
  ...[1, 1.25, 1.5, 1.75, 2, 3].flatMap((display) =>
    [0.5, 0.9, 1, 1.1, 1.5, 1.75].flatMap((zoom) =>
      [0, 1, 2.625, 3].flatMap((emulated) => [
        { display, zoom, emulated },
        { display, zoom, emulated, scrollbar: 15, scroll: [40, 1234.5] as Point },
      ])
    )
  ),
  // The mobile preset on a page without a viewport tag, and a page zoomed with two fingers and moved.
  { width: 390, height: 844, emulated: 3, pageScale: 390 / 980, page: [980, 4000] },
  { width: 390, height: 844, emulated: 3, pageScale: 390 / 980, page: [980, 4000], scroll: [0, 700] },
  { pageScale: 2, pan: [120, 80], scroll: [0, 300] },
  { display: 1.5, zoom: 1.25, pageScale: 1.5, pan: [33, 21] },
];

/** Three points of the document that are visible on this screen. */
function visiblePoints(screen: ScreenOptions): Point[] {
  const { width = 1000, height = 700, zoom = 1, pageScale = 1, scroll = [0, 0], pan = [0, 0], scrollbar = 0 } = screen;
  const [w, h] = [(width - scrollbar) / zoom / pageScale, height / zoom / pageScale];
  return [[0.02, 0.03], [0.5, 0.4], [0.97, 0.98]].map(([x, y]) => [scroll[0] + pan[0] + x * w, scroll[1] + pan[1] + y * h]);
}

test('a click on a pixel of the screenshot lands on what the pixel shows', async () => {
  assert.ok(SCREENS.length > 280);
  for (const screen of SCREENS) {
    const browser = openBrowser('<p>page</p>', { layout: {}, screen });
    const shot = await browser.call('computer', { action: 'screenshot' });
    const image = imageOf(shot.base64);
    assert.deepEqual([image.width, image.height], [shot.viewportWidth, shot.viewportHeight], 'the size in the answer is the size of the image');
    for (const target of visiblePoints(screen)) {
      await browser.call('computer', { action: 'left_click', coordinate: pixelOf(image, target) });
      const [x, y] = browser.clicks().at(-1) as Point;
      assertClose(browser.screen.pointAt(x, y), target, JSON.stringify(screen));
    }
  }
});

test('a crop shows the region that was asked for, twice as large', async () => {
  for (const screen of SCREENS) {
    const browser = openBrowser('<p>page</p>', { layout: {}, screen });
    const image = imageOf((await browser.call('computer', { action: 'screenshot' })).base64);
    const [from, to] = visiblePoints(screen);
    const crop = imageOf((await browser.call('computer', { action: 'zoom', region: [...pixelOf(image, from), ...pixelOf(image, to)] })).base64);
    assertClose([crop.x, crop.y], from, `corner ${JSON.stringify(screen)}`);
    assertClose(pointIn(crop, [crop.width, crop.height]), to, `far corner ${JSON.stringify(screen)}`);
    assert.ok(Math.abs(crop.perPixel - 0.5) < 0.02, `scale ${crop.perPixel}`);
    assert.ok(!crop.blank, 'no part of the crop is outside the page');
  }
});

test('a full page picture has page pixels, and later clicks still follow the screenshot', async () => {
  for (const screen of SCREENS) {
    const browser = openBrowser('<p>page</p>', { layout: {}, screen });
    const image = imageOf((await browser.call('computer', { action: 'screenshot' })).base64);
    const full = await browser.call('capture_page', { mode: 'fullpage_screenshot' });
    const { x, y, width, height, perPixel } = imageOf(full.base64);
    const page = screen.page ?? [1000, 3000];
    assertClose([width, height], page, JSON.stringify(screen));
    assertClose([x, y], [0, 0], JSON.stringify(screen));
    assert.ok(Math.abs(perPixel - 1) < 0.001);
    const [, target] = visiblePoints(screen);
    await browser.call('computer', { action: 'left_click', coordinate: pixelOf(image, target) });
    assertClose(browser.screen.pointAt(...(browser.clicks().at(-1) as Point)), target, JSON.stringify(screen));
  }
});

test('a picture of one element shows that element at any zoom, scrolled or not', async () => {
  for (const screen of SCREENS.filter((s) => (s.scroll?.[1] ?? 0) < 1300)) {
    const browser = openBrowser('<b id="far">x</b>', { layout: { '#far': [200, 1500, 40, 30] }, screen });
    const shot = imageOf((await browser.call('capture_page', { mode: 'element', selector: '#far', padding: 10, scale: 2 })).base64);
    assertClose([shot.x, shot.y], [190, 1490], JSON.stringify(screen));
    assert.deepEqual([shot.width, shot.height], [120, 100]);
  }
});

test('what the person marks on the page is what the agent gets, and where', async () => {
  const script = path.join(import.meta.dirname, '../extension-src/content/agent-visual-indicator.ts');
  const source = buildSync({ entryPoints: [script], bundle: true, write: false, format: 'iife' }).outputFiles[0].text;
  // The content script takes long to start: a tenth of the screens, the last four with all the special ones.
  for (const screen of SCREENS.filter((_, i) => i % 11 === 0 || i >= SCREENS.length - 4)) {
    const [from, to] = visiblePoints(screen);
    const browser = openBrowser('<b id="b">x</b>', { layout: { '#b': [from[0], from[1], 40, 30] }, screen });
    const { window } = browser.page;
    const listeners: ((message: PageMessage, sender: object, reply: () => void) => void)[] = [];
    const answer = ({ type, requestId, ...picked }: { type: string; requestId: string }) => {
      if (type === 'NSM_PICKER_RESULT') browser.executor.picker.pickers.answer(requestId, picked as never);
    };
    Object.assign(window, { chrome: { runtime: { id: 'self', onMessage: { addListener: (l: () => void) => listeners.push(l) }, sendMessage: async (m: never) => answer(m) } } });
    window.eval(source);
    const mouse = (type: string, [x, y]: Point) =>
      window.document.getElementById('b')?.dispatchEvent(new window.MouseEvent(type, { bubbles: true, clientX: x - window.scrollX, clientY: y - window.scrollY }));
    const pick = (mode: 'region' | 'element', person: () => void) => {
      browser.chrome.tabs.sendMessage = async (...[, message]: unknown[]) => {
        listeners.forEach((listen) => listen(message as PageMessage, {}, () => {}));
        if ((message as PageMessage).type === 'NSM_START_PICKER') setTimeout(person);
      };
      return browser.call('pick_from_page', { mode });
    };

    const marked = imageOf((await pick('region', () => (mouse('mousedown', from), mouse('mouseup', to)))).base64);
    assertClose([marked.x, marked.y], from, `corner ${JSON.stringify(screen)}`);
    assertClose(pointIn(marked, [marked.width, marked.height]), to, `far corner ${JSON.stringify(screen)}`);

    const picked = await pick('element', () => (mouse('mousemove', from), mouse('click', from)));
    const crop = imageOf(picked.base64);
    assertClose([crop.x, crop.y], from, `element ${JSON.stringify(screen)}`);
    await browser.call('computer', { action: 'left_click', coordinate: picked.element.coordinate });
    assertClose(browser.screen.pointAt(...(browser.clicks().at(-1) as Point)), [from[0] + 20, from[1] + 15], `click ${JSON.stringify(screen)}`);
  }
});

test('without the debugger the window is photographed at the same scale', async () => {
  for (const screen of SCREENS.filter((s) => !s.emulated && !s.pageScale)) {
    const reply = (method: string) => { if (method === 'Page.getLayoutMetrics') throw new Error('no debugger'); };
    const browser = openBrowser('<p>page</p>', { layout: {}, screen, reply });
    const image = imageOf((await browser.call('computer', { action: 'screenshot' })).base64);
    assert.ok(Math.abs(image.perPixel - 1) < 0.002, `${JSON.stringify(screen)}: ${image.perPixel}`);
    const [from, to] = visiblePoints(screen);
    const crop = imageOf((await browser.call('computer', { action: 'zoom', region: [...pixelOf(image, from), ...pixelOf(image, to)] })).base64);
    assertClose([crop.x, crop.y], from, `crop ${JSON.stringify(screen)}`);
    assertClose(pointIn(crop, [crop.width, crop.height]), to, `crop ${JSON.stringify(screen)}`);
    await assert.rejects(browser.call('capture_page', { mode: 'fullpage_screenshot' }), /no debugger/);
  }
});

test('a page longer than Chrome can photograph is cut, and the answer says so', async () => {
  const browser = openBrowser('<p>page</p>', { layout: {}, screen: { display: 1.5, page: [1000, 144_000] } });
  const out = await browser.call('capture_page', { mode: 'fullpage_screenshot' });
  assert.equal(imageOf(out.base64).height, 16_384);
  assert.equal(out.truncated, true);
  assert.equal(out.pageHeight, 144_000);
  const short = await openBrowser('<p>page</p>', { layout: {} }).call('capture_page', { mode: 'fullpage_screenshot' });
  assert.equal('truncated' in short, false);
});

test('an emulated viewport gives the page the size and density that were asked for', async () => {
  for (const [display, zoom] of [[1, 1], [1.5, 1], [1, 1.5], [1.5, 1.75], [2, 0.9]]) {
    for (const args of [{ width: 400, height: 300, deviceScaleFactor: 2 }, { preset: 'mobile' as const }, { preset: 'desktop' as const }]) {
      const browser = openBrowser('<p>page</p>', { screen: { display, zoom } });
      await browser.call('emulate_environment', args);
      const [width, density] = 'width' in args ? [400, 2] : args.preset === 'mobile' ? [390, 3] : [1440, 1];
      assert.equal(browser.page.window.innerWidth, width, `zoom ${zoom}`);
      assert.ok(Math.abs(browser.page.window.devicePixelRatio - density) < 0.001, `density at zoom ${zoom}`);
    }
  }
});

test('without the debugger a picture of another tab the person switched to is refused', async () => {
  const refuse = (method: string) => {
    if (method === 'Page.captureScreenshot') throw new Error('not allowed here');
  };
  const browser = openBrowser('<p>page</p>', { layout: {}, reply: refuse });
  assert.ok((await browser.call('computer', { action: 'screenshot' })).base64);
  const { tabs } = browser.chrome as unknown as { tabs: { captureVisibleTab: () => Promise<string>; get: () => Promise<{ active: boolean }> } };
  const capture = tabs.captureVisibleTab;
  tabs.captureVisibleTab = async () => ((await tabs.get()).active = false, capture());
  await assert.rejects(browser.call('computer', { action: 'screenshot' }), /Another tab came to the front/);
});
