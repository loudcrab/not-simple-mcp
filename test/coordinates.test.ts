import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { buildSync } from 'esbuild';
import type { PageMessage } from '../extension-src/shared/messages.ts';
import { timesTooLarge } from '../extension-src/background/cdp/image.ts';
import { WorkflowManager } from '../extension-src/background/workflow-manager.ts';
import { prepareCall } from '../mcp-server/src/files.ts';
import { openBrowser } from './browser.ts';
import { imageOf, type ScreenOptions, type Shown } from './screen.ts';

type Point = [number, number];

/** What clients and models take as it is. A larger picture they make smaller, and then its pixels are not those the agent sees. */
const LIMITS = {
  'Claude before 4.7': { edge: 1568, tiles: 1568, tile: 28 },
  'Claude since 4.7, and Claude Code 2.1.354 as measured': { edge: 2576, tiles: 4784, tile: 28 },
  'Claude with more than 20 pictures in a request': { edge: 2000, tiles: Infinity, tile: 28 },
  'Codex 0.178': { edge: 2048, tiles: 2500, tile: 32 },
};

/** The picture in an answer. Whatever tool gave it, it arrives as it is, and the answer has its size and scale. */
function seen(answer: { base64: string; imageSize: number[]; cssPerPixel: number }): Shown & { cssPerPixel: number } {
  const image = imageOf(answer.base64);
  const { width, height } = image;
  for (const [client, { edge, tiles, tile }] of Object.entries(LIMITS)) {
    assert.ok(Math.max(width, height) <= edge && Math.ceil(width / tile) * Math.ceil(height / tile) <= tiles, `${width}x${height} is too large for ${client}`);
  }
  assert.deepEqual([width, height], answer.imageSize, 'the size in the answer is the size of the image');
  const off = Math.abs(image.perPixel - answer.cssPerPixel) * width;
  assert.ok(off <= Math.max(1, answer.cssPerPixel), `cssPerPixel ${answer.cssPerPixel}, but the picture has ${image.perPixel}`);
  return { ...image, cssPerPixel: answer.cssPerPixel };
}

/** What an agent does: finds something in the picture and sends the pixel it is at. */
const pixelOf = (image: Shown, [x, y]: Point): Point => [Math.round((x - image.x) / image.perPixel), Math.round((y - image.y) / image.perPixel)];
/** The same with the number that came with the picture. */
const at = (image: Shown & { cssPerPixel: number }, point: Point) => ({ coordinate: pixelOf(image, point), cssPerPixel: image.cssPerPixel });
const pointIn = (image: Shown, [x, y]: Point): Point => [image.x + x * image.perPixel, image.y + y * image.perPixel];

/** As exact as one pixel of the picture the point was read from. */
function assertClose(actual: Point, wanted: Point, what: string, cssPerPixel = 1) {
  const off = Math.max(Math.abs(actual[0] - wanted[0]), Math.abs(actual[1] - wanted[1]));
  assert.ok(off <= Math.max(1, cssPerPixel), `${what}: ${actual.map((n) => n.toFixed(1))} instead of ${wanted.map((n) => n.toFixed(1))}`);
}

/** Windows up to 3840x2160 on displays from 100 to 300%, plain and zoomed, scrolled and with an emulated density. */
const LARGE: ScreenOptions[] = [[1280, 720], [1536, 864], [1920, 1080], [2560, 1080], [2560, 1440], [3440, 1440], [1440, 2560], [3840, 2160]].flatMap(([width, height]) =>
  [1, 1.25, 1.5, 1.75, 2, 2.5, 3].flatMap((display) => [
    { width, height, display, page: [width, 6000] as Point },
    { width, height, display, page: [width, 6000] as Point, zoom: 1.25, scrollbar: 15, scroll: [0, 1234.5] as Point, emulated: display === 2 ? 3 : 0 },
  ])
);

const SCREENS: ScreenOptions[] = [
  ...LARGE,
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
  assert.ok(SCREENS.length > 390);
  for (const screen of SCREENS) {
    const browser = openBrowser('<p>page</p>', { layout: {}, screen });
    const shot = await browser.call('computer', { action: 'screenshot' });
    const image = seen(shot);
    assertClose([image.width * image.cssPerPixel, image.height * image.cssPerPixel], [shot.viewportWidth, shot.viewportHeight], 'the picture shows the whole view', image.cssPerPixel);
    assert.equal('coordinates' in shot, image.cssPerPixel > 1, 'what to do with a smaller picture is in the answer');
    for (const target of visiblePoints(screen)) {
      await browser.call('computer', { action: 'left_click', ...at(image, target) });
      const [x, y] = browser.clicks().at(-1) as Point;
      assertClose(browser.screen.pointAt(x, y), target, JSON.stringify(screen), image.cssPerPixel);
    }
  }
});

test('a crop shows the region that was asked for, twice as large where it fits, and says how to click in it', async () => {
  let twice = 0;
  for (const screen of SCREENS) {
    const browser = openBrowser('<p>page</p>', { layout: {}, screen });
    const image = seen(await browser.call('computer', { action: 'screenshot' }));
    const [from, to] = visiblePoints(screen);
    const { cssPerPixel } = image;
    const answer = await browser.call('computer', { action: 'zoom', region: [...pixelOf(image, from), ...pixelOf(image, to)], cssPerPixel });
    const crop = seen(answer);
    assertClose([crop.x, crop.y], from, `corner ${JSON.stringify(screen)}`, cssPerPixel);
    assertClose(pointIn(crop, [crop.width, crop.height]), to, `far corner ${JSON.stringify(screen)}`, cssPerPixel);
    if (crop.cssPerPixel === 0.5) twice++;
    else assert.ok(crop.cssPerPixel > 0.5 && Math.max(crop.width, crop.height) > 1050, `${crop.width}x${crop.height} could be larger`);
    assert.ok(!crop.blank, 'no part of the crop is outside the page');

    const target = pointIn(crop, [crop.width / 2, crop.height / 2]);
    const [x, y] = pixelOf(crop, target);
    const [, left, perX, top, perY] = answer.coordinates.match(/\[([\d.]+) \+ x \* ([\d.]+), ([\d.]+) \+ y \* ([\d.]+)\] and cssPerPixel: 1\./).map(Number);
    await browser.call('computer', { action: 'left_click', coordinate: [left + x * perX, top + y * perY], cssPerPixel: 1 });
    assertClose(browser.screen.pointAt(...(browser.clicks().at(-1) as Point)), target, `click in the crop ${JSON.stringify(screen)}`);
  }
  assert.ok(twice > 200);
});

test('a full page picture has page pixels, and later clicks still follow the screenshot', async () => {
  for (const screen of SCREENS) {
    const browser = openBrowser('<p>page</p>', { layout: {}, screen });
    const image = seen(await browser.call('computer', { action: 'screenshot' }));
    const full = await browser.call('capture_page', { mode: 'fullpage_screenshot' });
    const { x, y, width, height, cssPerPixel } = seen(full);
    const page = screen.page ?? [1000, 3000];
    assert.deepEqual([full.width, full.height], page);
    assertClose([width * cssPerPixel, height * cssPerPixel], page, JSON.stringify(screen), cssPerPixel);
    assertClose([x, y], [0, 0], JSON.stringify(screen));
    assert.ok(full.coordinates.includes(`(x * ${cssPerPixel}, y * ${cssPerPixel})`));
    const file = await browser.call('capture_page', { mode: 'fullpage_screenshot', savePath: 'C:/page.png' });
    assertClose([imageOf(file.base64).width, imageOf(file.base64).height], page, 'a file has page pixels');
    assert.ok(Math.abs(imageOf(file.base64).perPixel - 1) < 0.001);
    assert.equal(file.cssPerPixel, 1);
    const [, target] = visiblePoints(screen);
    await browser.call('computer', { action: 'left_click', ...at(image, target) });
    assertClose(browser.screen.pointAt(...(browser.clicks().at(-1) as Point)), target, JSON.stringify(screen), image.cssPerPixel);
  }
});

test('a picture of one element shows that element at any zoom, scrolled or not', async () => {
  for (const screen of SCREENS.filter((s) => (s.scroll?.[1] ?? 0) < 1300)) {
    const browser = openBrowser('<b id="far">x</b>', { layout: { '#far': [200, 1500, 40, 30] }, screen });
    const shot = seen(await browser.call('capture_page', { mode: 'element', selector: '#far', padding: 10, scale: 2 }));
    assertClose([shot.x, shot.y], [190, 1490], JSON.stringify(screen));
    assert.deepEqual([shot.width, shot.height], [120, 100]);
  }
});

test('what the person marks on the page is what the agent gets, and where', async () => {
  const script = path.join(import.meta.dirname, '../extension-src/content/agent-visual-indicator.ts');
  const source = buildSync({ entryPoints: [script], bundle: true, write: false, format: 'iife' }).outputFiles[0].text;
  // The content script takes long to start: a tenth of the screens, the last four with all the special ones.
  for (const screen of SCREENS.filter((_, i) => i % 13 === 0 || i >= SCREENS.length - 4)) {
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

    const marked = seen(await pick('region', () => (mouse('mousedown', from), mouse('mouseup', to))));
    assertClose([marked.x, marked.y], from, `corner ${JSON.stringify(screen)}`);
    assertClose(pointIn(marked, [marked.width, marked.height]), to, `far corner ${JSON.stringify(screen)}`);

    const picked = await pick('element', () => (mouse('mousemove', from), mouse('click', from)));
    const crop = seen(picked);
    assertClose([crop.x, crop.y], from, `element ${JSON.stringify(screen)}`);
    await browser.call('computer', { action: 'left_click', coordinate: picked.element.coordinate, cssPerPixel: 1 });
    assertClose(browser.screen.pointAt(...(browser.clicks().at(-1) as Point)), [from[0] + 20, from[1] + 15], `click ${JSON.stringify(screen)}`);
  }
});

test('without the debugger the window is photographed at the same scale', async () => {
  for (const screen of SCREENS.filter((s) => !s.emulated && !s.pageScale)) {
    const reply = (method: string) => { if (method === 'Page.getLayoutMetrics') throw new Error('no debugger'); };
    const browser = openBrowser('<p>page</p>', { layout: {}, screen, reply });
    const answer = await browser.call('computer', { action: 'screenshot' });
    const image = seen(answer);
    const { cssPerPixel } = image;
    assertClose([image.width * cssPerPixel, image.height * cssPerPixel], [answer.viewportWidth, answer.viewportHeight], JSON.stringify(screen), cssPerPixel);
    const [from, to] = visiblePoints(screen);
    const crop = seen(await browser.call('computer', { action: 'zoom', region: [...pixelOf(image, from), ...pixelOf(image, to)], cssPerPixel }));
    assertClose([crop.x, crop.y], from, `crop ${JSON.stringify(screen)}`, cssPerPixel);
    assertClose(pointIn(crop, [crop.width, crop.height]), to, `crop ${JSON.stringify(screen)}`, cssPerPixel);
    await assert.rejects(browser.call('capture_page', { mode: 'fullpage_screenshot' }), /no debugger/);
  }
});

test('a page longer than Chrome can photograph is cut, and the answer says so', async () => {
  const browser = openBrowser('<p>page</p>', { layout: {}, screen: { display: 1.5, page: [1000, 144_000] } });
  const out = await browser.call('capture_page', { mode: 'fullpage_screenshot' });
  assert.equal(out.height, 16_384);
  assert.equal(seen(out).cssPerPixel, 10.45);
  assert.equal(imageOf((await browser.call('capture_page', { mode: 'fullpage_screenshot', savePath: 'C:/page.png' })).base64).height, 16_384);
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

test('a picture is no smaller than the limit asks for', () => {
  // The sizes in the documentation of the vision limits.
  for (const [width, height, w, h] of [[1920, 1080, 1456, 819], [3840, 2160, 1456, 819], [2000, 1500, 1269, 952], [1075, 1520, 924, 1307], [1092, 1092, 1092, 1092], [1000, 700, 1000, 700]]) {
    const times = timesTooLarge(width, height);
    assert.ok(width / times <= w + 1 && width / times > w * 0.99, `${width}x${height}: ${width / times} instead of ${w}`);
    assert.ok(height / times <= h + 1 && height / times > h * 0.99, `${width}x${height}: ${height / times} instead of ${h}`);
  }
});

const FULL_HD: ScreenOptions = { width: 1920, height: 1080, page: [1920, 6000] };

test('a coordinate without the scale of its picture, or with another one, is refused and nothing is clicked', async () => {
  const browser = openBrowser('<p>page</p>', { layout: {}, screen: { ...FULL_HD } });
  const image = seen(await browser.call('computer', { action: 'screenshot' }));
  assert.equal(image.cssPerPixel, 1.32);
  const send = (args: object) => browser.call('computer', { action: 'left_click', coordinate: [700, 400], ...args });
  const missing = /cssPerPixel is required here: this page is 1920x1080 CSS pixels.*1\.32 times smaller/;
  await assert.rejects(send({}), missing);
  await assert.rejects(send({ action: 'left_click_drag', start_coordinate: [1, 1] }), missing);
  await assert.rejects(send({ action: 'zoom', coordinate: undefined, region: [0, 0, 100, 100] }), missing);
  await assert.rejects(browser.call('upload_image', { base64Data: 'AAAA', coordinate: [5, 5] }), missing);
  // Rounded, the wrong way round, of a zoomed picture, of a larger window.
  for (const cssPerPixel of [1.3, 0.7576, 0.5, 2.64, 0, -1, NaN]) await assert.rejects(send({ cssPerPixel }), /cssPerPixel/, String(cssPerPixel));
  assert.deepEqual(browser.sent.filter((c) => c.method.startsWith('Input.')), []);

  await send({ cssPerPixel: 1.32 });
  await send({ cssPerPixel: 1 });
  assert.deepEqual(browser.clicks(), [[924, 528], [700, 400]]);
});

test('a picture from before the window or the zoom changed is refused, a page that fits needs no scale', async () => {
  const large = openBrowser('<p>page</p>', { layout: {}, screen: { ...FULL_HD } });
  const image = seen(await large.call('computer', { action: 'screenshot' }));
  // Ctrl and +: the picture would have the same size, but every point has moved.
  large.screen.override({ width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  Object.assign((large.screen as unknown as { o: object }).o, { zoom: 1.25 });
  const zoomed = await large.call('computer', { action: 'screenshot' });
  assertClose(zoomed.imageSize, [image.width, image.height], 'the size of the picture', 12);
  await assert.rejects(large.call('computer', { action: 'left_click', ...at(image, [900, 500]) }), /Take a new screenshot/);
  assert.deepEqual(large.clicks(), []);

  const small = openBrowser('<p>page</p>', { layout: {} });
  await small.call('computer', { action: 'left_click', coordinate: [900, 500] });
  await small.call('computer', { action: 'left_click', coordinate: [900, 500], cssPerPixel: 1 });
  await assert.rejects(small.call('computer', { action: 'left_click', ...at(image, [900, 500]) }), /Take a new screenshot/);
  assert.deepEqual(small.clicks(), [[900, 500], [900, 500]]);
});

test('drag, hover, scroll and dropped files follow the same rule', async () => {
  const layout = { '#zone': [1700, 900, 100, 100] } as const;
  const browser = openBrowser('<div id="zone">Drop here</div>', { layout: layout as never, screen: { ...FULL_HD } });
  const zone = browser.document.getElementById('zone') as HTMLElement;
  let dropped = 0;
  zone.addEventListener('dragover', (e) => e.preventDefault());
  zone.addEventListener('drop', () => dropped++);
  const image = seen(await browser.call('computer', { action: 'screenshot' }));
  const { cssPerPixel } = image;
  const { mouse } = browser;
  const last = (type: string) => [Number(mouse(type).at(-1)?.x), Number(mouse(type).at(-1)?.y)] as Point;

  await browser.call('computer', { action: 'hover', ...at(image, [1800, 1000]) });
  assertClose(last('mouseMoved'), [1800, 1000], 'hover', cssPerPixel);
  await browser.call('computer', { action: 'scroll', ...at(image, [1750, 80]) });
  assertClose(last('mouseWheel'), [1750, 80], 'scroll', cssPerPixel);
  await browser.call('computer', { action: 'scroll' });
  assert.deepEqual(last('mouseWheel'), [960, 540]);
  await browser.call('computer', { action: 'left_click_drag', start_coordinate: pixelOf(image, [100, 1000]), ...at(image, [1750, 950]) });
  assertClose(last('mousePressed'), [100, 1000], 'drag from', cssPerPixel);
  assertClose(last('mouseReleased'), [1750, 950], 'drag to', cssPerPixel);

  await browser.call('upload_image', { base64Data: 'AAAA', ...at(image, [1750, 950]) });
  await browser.call('file_upload', { files: [{ name: 'a.txt', base64: 'AAAA' }], ...at(image, [1750, 950]) } as never);
  assert.equal(dropped, 2);
});

test('batch steps and the picture of a failed step follow the same rule', async () => {
  const browser = openBrowser('<p>page</p>', { layout: {}, screen: { width: 3840, height: 2160, display: 1.5, page: [3840, 6000] } });
  const image = seen(await browser.call('computer', { action: 'screenshot' }));
  const target: Point = [3500, 2000];
  const { cssPerPixel } = image;
  const out = await browser.call('browser_batch', {
    steps: [
      { tool: 'computer', arguments: { action: 'screenshot' } },
      { tool: 'computer', arguments: { action: 'zoom', region: [...pixelOf(image, [3000, 1500]), ...pixelOf(image, target)], cssPerPixel } },
      { tool: 'computer', arguments: { action: 'left_click', ...at(image, target) } },
      { tool: 'computer', arguments: { action: 'left_click', coordinate: pixelOf(image, target) } },
    ],
  });
  const [whole, crop, click, failed] = out.results;
  assert.deepEqual(seen(whole.result), image);
  assertClose([seen(crop.result).x, seen(crop.result).y], [3000, 1500], 'crop', cssPerPixel);
  assert.equal(click.status, 'ok');
  assert.equal(browser.clicks().length, 1);
  assertClose(browser.clicks()[0] as Point, target, 'click', cssPerPixel);
  assert.match(failed.error, /cssPerPixel is required/);
  assert.deepEqual(seen({ ...out.failureScreenshot, base64: out.base64 }), image);
  assert.match(out.failureScreenshot.coordinates, /Send cssPerPixel: 2\.64 /);
});

test('an emulated device larger than the limit follows the same rule', async () => {
  for (const [args, size] of [
    [{ width: 3840, height: 2160, deviceScaleFactor: 3 }, [3840, 2160]],
    [{ width: 1024, height: 1366, deviceScaleFactor: 2, mobile: true }, [1024, 1366]],
    [{ preset: 'mobile' as const }, [390, 844]],
  ] as const) {
    const browser = openBrowser('<p>page</p>', { layout: {}, screen: { display: 1.5, page: [size[0], 6000] } });
    await browser.call('emulate_environment', args);
    const image = seen(await browser.call('computer', { action: 'screenshot' }));
    assert.equal(image.cssPerPixel > 1, size[0] > 390);
    const target: Point = [size[0] * 0.9, size[1] * 0.9];
    await browser.call('computer', { action: 'left_click', ...at(image, target) });
    assertClose(browser.clicks().at(-1) as Point, target, JSON.stringify(args), image.cssPerPixel);
  }
});

test('a file and an upload keep the full size, a picture that is also shown does not', async () => {
  const browser = openBrowser('<b id="big">x</b><input type="file" id="file">', { layout: { '#big': [0, 0, 1800, 1000] }, screen: { ...FULL_HD } });
  const sizeOf = ({ width, height }: Shown) => [width, height];
  const save = (args: object) => prepareCall('computer', { tabId: 1, savePath: path.join(os.tmpdir(), 'nsm-not-there', 'page.png'), ...args }) as never;
  const file = await browser.call('computer', save({ action: 'screenshot' }));
  assert.deepEqual(sizeOf(imageOf(file.base64)), [1920, 1080]);
  assert.equal(file.cssPerPixel, 1);
  seen(await browser.call('computer', save({ action: 'screenshot', includeBase64: true })));

  const shot = await browser.call('computer', { action: 'screenshot' });
  await browser.call('upload_image', { imageId: shot.imageId, ref: browser.page.refOf('#file') });
  const uploaded = (browser.document.getElementById('file') as HTMLInputElement).files?.[0] as File;
  assert.deepEqual(sizeOf(imageOf(Buffer.from(await uploaded.arrayBuffer()).toString('base64'))), [1920, 1080]);

  const element = await browser.call('capture_page', { mode: 'element', selector: '#big' });
  assert.ok(seen(element).cssPerPixel > 1);
  assert.match(element.note, /times smaller than it is/);
  const cutout = await browser.call('capture_page', { mode: 'element', selector: '#big', savePath: 'C:/big.png' });
  assert.deepEqual([sizeOf(imageOf(cutout.base64)), cutout.cssPerPixel], [[3600, 2000], 0.5]);
});

test('boxes, picked elements and recorded clicks are CSS pixels, and that is said', async () => {
  const browser = openBrowser('<button id="b">Go</button>', { layout: { '#b': [1700, 900, 100, 40] }, screen: { ...FULL_HD } });
  const tree = await browser.call('read_page', { boxes: true });
  assert.match(tree.coordinates, /cssPerPixel: 1 /);
  const [x, y, width, height] = JSON.stringify(tree).match(/@\((\d+),(\d+),(\d+),(\d+)\)/)?.slice(1).map(Number) as number[];
  await browser.call('computer', { action: 'left_click', coordinate: [x + width / 2, y + height / 2], cssPerPixel: 1 });
  const manager = new WorkflowManager({ getToolExecutor: () => browser.executor as never });
  const recorded = { id: 'w', name: 'w', steps: [{ type: 'click', coordinate: [1750, 920] }] };
  manager.workflows.set('w', recorded as never);
  assert.partialDeepStrictEqual((await manager.runWorkflow('s', 'w', { tabId: 1 })).results, [{ status: 'ok' }]);
  await browser.call('browser_batch', { steps: manager.toBrowserBatchSteps(recorded as never) as never });
  assert.deepEqual(browser.clicks(), [[1750, 920], [1750, 920], [1750, 920]]);
  assert.equal('coordinates' in (await openBrowser('<button>Go</button>').call('read_page', { boxes: true })), false);
});
