import assert from 'node:assert/strict';
import test from 'node:test';
import { stopCalls, stoppedByUser } from '../extension-src/background/running-call.ts';
import { coverSecrets, uncoverSecrets } from '../extension-src/page/cover.ts';
import { type BrowserOptions, openBrowser } from './browser.ts';
import { executeIn, type Injection, openPage, type Page } from './page.ts';
import { settle } from './worker.ts';

type Field = HTMLInputElement | HTMLTextAreaElement;
const DOTS = '-webkit-text-security';
const NOTE = /drawn as dots in the picture: the dots are not their value/;
const FORM = '<input id="pw" name="password" value="hunter2" style="color:red"><input id="city" value="Oslo">';

/**
 * jsdom drops the property of the dots. Here the attribute keeps it under another name, and the look of a field follows it.
 * A field with the class `fit` is as wide as its text.
 */
function withDots(page: Page) {
  const { window } = page;
  const style = window.CSSStyleDeclaration.prototype as unknown as Record<string, (name: string, ...rest: string[]) => string>;
  for (const method of ['setProperty', 'getPropertyValue', 'getPropertyPriority', 'removeProperty']) {
    const real = style[method];
    style[method] = function (this: unknown, name, ...rest) { return real.call(this, name === DOTS ? '--dots' : name, ...rest); };
  }
  const styleOf = window.getComputedStyle.bind(window);
  window.getComputedStyle = (el: Element) => {
    const masked = (el as HTMLElement).style.getPropertyValue(DOTS) === 'disc' || el.matches('.dots');
    const fit: PropertyDescriptorMap = el.matches('.fit') ? { fieldSizing: { value: 'content' }, width: { value: '173px' }, height: { value: '24px' } } : {};
    return Object.defineProperties(styleOf(el), { webkitTextSecurity: { value: masked ? 'disc' : 'none' }, ...fit });
  };
  return page;
}

/** Text fields of a page, also those inside closed shadow roots. */
function fieldsOf({ document, chrome }: Page): Field[] {
  const inside = (root: ParentNode): Field[] =>
    [...root.querySelectorAll('*')].flatMap((el) => {
      const inner = 'offsetWidth' in el ? chrome.dom.openOrClosedShadowRoot(el) : null;
      return [...(el.matches('input, textarea') ? [el as Field] : []), ...(inner ? inside(inner) : [])];
    });
  return inside(document);
}

function canBeRead(el: Field) {
  const { webkitTextSecurity, fontFamily } = el.ownerDocument.defaultView!.getComputedStyle(el) as CSSStyleDeclaration & { webkitTextSecurity: string };
  return el.type !== 'password' && el.type !== 'hidden' && webkitTextSecurity === 'none' && !/text-security/.test(fontFamily);
}

interface SiteOptions extends BrowserOptions {
  /** Pages of other sites in frames of this one. */
  frames?: string[];
  /** What happens while Chrome takes the picture. */
  meanwhile?: () => unknown;
}

/** `pictures` has, for every picture Chrome took, the texts that can be read in the fields on it. */
function openSite(html: string, { frames = [], meanwhile, reply, ...options }: SiteOptions = {}) {
  const pictures: string[][] = [];
  const photograph = async () => {
    pictures.push(pages.flatMap(fieldsOf).filter(canBeRead).map((el) => el.value));
    await meanwhile?.();
  };
  const browser = openBrowser(html, {
    layout: { '#city': [10, 10, 100, 20] },
    ...options,
    reply: async (method, params) => {
      const other = await reply?.(method, params);
      if (method === 'Page.captureScreenshot' || method === 'Page.printToPDF') await photograph();
      return other ?? (method === 'Page.printToPDF' ? { data: 'JVBERg==' } : undefined);
    },
  });
  const pages = [browser.page, ...frames.map((frame) => openPage(frame, 'https://pay.example/', undefined, { bare: true }))].map(withDots);
  /** What was put into every frame. */
  const scripts: Injection[] = [];
  const { tabs, scripting, runtime } = browser.chrome as unknown as Record<string, Record<string, (...args: never[]) => Promise<unknown>>>;
  const { captureVisibleTab } = tabs;
  tabs.captureVisibleTab = async () => (await photograph(), captureVisibleTab());
  scripting.executeScript = async (injection: Injection) => {
    if (injection.target.allFrames) scripts.push(injection);
    const frames = injection.target.allFrames ? pages : [browser.page];
    return (await Promise.all(frames.map(async (page) => (await executeIn(page, injection)).map((out) => ({ ...out, documentId: `doc${pages.indexOf(page)}` }))))).flat();
  };
  runtime.sendMessage = async () => ({ success: true, base64: 'R0lG', frameCount: 1, width: 1, height: 1, byteLength: 1 });
  return {
    ...browser,
    pages,
    pictures,
    scripts,
    scripting,
    tabs,
    field: (id: string) => browser.document.getElementById(id) as HTMLInputElement,
    html: () => pages.map(({ document }) => document.documentElement.outerHTML).join('\n'),
    screenshot: () => browser.call('computer', { action: 'screenshot' }),
    fullPage: () => browser.call('capture_page', {}),
  };
}
type Site = ReturnType<typeof openSite>;

test('what reading hides is what a picture hides, in every kind of field', async () => {
  const site = openSite(`<style>.font { font-family: text-security-disc }</style>
    <input id="name" name="password" value="v-name"><input id="key" aria-label="API key" value="v-key"><input id="card" value="4111 1111 1111 1111">
    <input id="code" type="number" autocomplete="one-time-code" value="123456"><textarea id="secret">v-secret</textarea>
    <input id="tel" type="tel" autocomplete="cc-number" value="v-tel"><input id="month" type="month" autocomplete="cc-exp" value="2029-11">
    <input id="styled" class="dots" value="v-styled"><input id="font" class="font" value="v-font"><input id="closed" type="password" value="v-closed">
    <label>API key <input id="label" value="v-label"></label><input id="hint" placeholder="Card number" value="v-hint">
    <input id="shown" value="typed-in-the-window"><input id="field" value="typed-in-the-window">
    <input id="city" value="Oslo"><input id="passenger" name="passenger" value="v-passenger"><textarea id="note">v-note</textarea>`);
  site.page.run(() => { window.__nsmProtectedFields = [document.getElementById('field') as HTMLInputElement]; });
  const hidden = site.page.run(() => [...document.querySelectorAll('input, textarea')].filter((el) => window.__nsmIsSensitive?.(el)).map((el) => el.id));
  await site.screenshot();
  const others = fieldsOf(site.page).filter((el) => !hidden.includes(el.id)).map((el) => el.value);
  assert.deepEqual(others, ['Oslo', 'v-passenger', 'v-note']);
  assert.deepEqual(site.pictures, [others]);
});

test('a field that only a font hides has dots too: the file of the font may not have come', async () => {
  const seen: string[] = [];
  const site: Site = openSite('<style>.font { font-family: text-security-disc, Arial }</style><input id="pw" class="font" name="password" value="hunter2">', {
    meanwhile: () => seen.push(site.field('pw').style.getPropertyValue(DOTS)),
  });
  assert.match((await site.screenshot()).note, NOTE);
  assert.deepEqual(seen, ['disc']);
});

test('a half-typed number has no value, and is covered all the same', async () => {
  const site = openSite('<input id="code" type="number" name="cvv">');
  Object.defineProperty(site.field('code'), 'validity', { value: { badInput: true } });
  assert.match((await site.screenshot()).note, NOTE);
});

test('a field in a frame of another site and in a closed shadow root is covered too', async () => {
  const site = openSite(`${FORM}<my-login></my-login>`, { frames: [FORM, '<x-card></x-card>', '<p>an ad</p>'] });
  const closed = [site.document.querySelector('my-login')!, site.pages[2].document.querySelector('x-card')!].map((host) => {
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = '<div><input name="cvv" value="123"></div>';
    return root;
  });
  const before = [site.html(), ...closed.map((root) => root.innerHTML)];
  assert.match((await site.screenshot()).note, NOTE);
  assert.deepEqual(site.pictures, [['Oslo', 'Oslo']]);
  assert.deepEqual([site.html(), ...closed.map((root) => root.innerHTML)], before);
});

/** The person has marked a region when the picker opens. */
const marksAtOnce = ({ tabs, executor }: Site) => {
  tabs.sendMessage = async (...[, { type, requestId }]: [number, { type: string; requestId: string }]) => {
    if (type === 'NSM_START_PICKER') executor.picker.pickers.answer(requestId, { status: 'picked', region: [0, 0, 50, 50] } as never);
  };
};
const marksRegion = (site: Site) => {
  marksAtOnce(site);
  return site.call('pick_from_page', { mode: 'region' });
};
const failingBatch = async ({ call }: Site) => call('browser_batch', { steps: [{ tool: 'computer', arguments: { action: 'scroll_to', ref: 'ref_0' } }] });
const recordsGif = async ({ call }: Site) => {
  await call('gif_creator', { action: 'start_recording' });
  await call('computer', { action: 'left_click', coordinate: [20, 20] });
  await call('gif_creator', { action: 'stop_recording' });
  return call('gif_creator', { action: 'export', download: false });
};
const zoom = ({ call }: Site) => call('computer', { action: 'zoom', region: [0, 0, 100, 100] });
const noDebugger = (method: string) => { if (method === 'Page.getLayoutMetrics') throw new Error('no debugger'); };

const WAYS: Record<string, [take: (site: Site) => Promise<{ note?: string }>, pictures?: number, reply?: BrowserOptions['reply']]> = {
  screenshot: [(site) => site.screenshot()],
  'screenshot of the window': [(site) => site.screenshot(), 1, noDebugger],
  zoom: [zoom],
  'zoom of the window': [zoom, 1, noDebugger],
  element: [({ call }) => call('capture_page', { mode: 'element', selector: '#city' })],
  'full page': [(site) => site.fullPage()],
  'full page into a file': [({ call }) => call('capture_page', { savePath: 'C:/page.png' })],
  PDF: [({ call }) => call('capture_page', { mode: 'pdf', savePath: 'C:/page.pdf' })],
  'step of a batch': [async ({ call }) => (await call('browser_batch', { steps: [{ tool: 'computer', arguments: { action: 'screenshot' } }] })).results[0].result],
  'failed step of a batch': [async (site) => (await failingBatch(site)).failureScreenshot],
  GIF: [recordsGif, 3],
  'region the person marks': [marksRegion],
};
for (const [name, [take, pictures = 1, reply]] of Object.entries(WAYS)) {
  test(`${name}: what is open is covered, the answer says so, and the page is as before`, async () => {
    const site = openSite(FORM, { frames: [FORM], reply });
    const before = site.html();
    const { note } = await take(site);
    assert.deepEqual(site.pictures, Array(pictures).fill(['Oslo', 'Oslo']));
    assert.match(note ?? '', NOTE);
    assert.equal(site.html(), before);
  });
}

test('the panels of the extension are not in a PDF either', async () => {
  const told: string[] = [];
  const site = openSite(FORM, { meanwhile: () => told.push('picture') });
  site.tabs.sendMessage = async (...[, { type }]: [number, { type: string }]) => void told.push(type);
  await site.call('capture_page', { mode: 'pdf' });
  assert.deepEqual(told, ['HIDE_FOR_TOOL_USE', 'picture', 'SHOW_AFTER_TOOL_USE']);
});

test('the field keeps its size, and afterwards its text, focus, selection, scroll and style are as they were', async () => {
  const sizes: string[][] = [];
  const site = openSite(`${FORM}<input id="fit" class="fit" name="token" value="abc" style="width: 5em"><textarea id="long" name="secret">1</textarea>`, {
    meanwhile: () => {
      top = 0;
      sizes.push([site.field('fit').style.width, site.field('fit').style.height, site.field('pw').style.width]);
    },
  });
  const pw = site.field('pw');
  pw.focus();
  pw.setSelectionRange(1, 4, 'backward');
  // Under the dots, which are narrower, the text moves.
  const long = site.field('long');
  let top = 30;
  Object.defineProperty(long, 'scrollTop', { get: () => top });
  long.scrollTo = (({ top: to = 0 }: ScrollToOptions) => { top = to; }) as never;
  const before = site.html();
  // The selection above says so a moment later.
  await settle();
  const events: string[] = [];
  for (const type of ['input', 'beforeinput', 'change', 'focus', 'blur', 'select', 'keydown']) site.document.addEventListener(type, () => events.push(type), true);

  await site.screenshot();
  assert.deepEqual(sizes, [['173px', '24px', '']]);
  assert.equal(site.html(), before);
  assert.deepEqual([pw.value, site.document.activeElement?.id, pw.selectionStart, pw.selectionEnd, pw.selectionDirection, top], ['hunter2', 'pw', 1, 4, 'backward', 30]);
  assert.deepEqual(events, []);
});

test('the picture waits until the dots are painted, but not for a frame that paints nothing', async () => {
  const order: string[] = [];
  const site = openSite(FORM, { frames: [FORM], meanwhile: () => order.push('picture') });
  const [top, frame] = site.pages.map(({ window }) => window);
  top.requestAnimationFrame = (act) => top.setTimeout(() => (order.push('painted'), act(0)), 30);
  frame.requestAnimationFrame = () => 0;
  await site.screenshot();
  assert.deepEqual(order, ['painted', 'painted', 'picture']);
});

test('a style the page sets in the middle stays', async () => {
  const site = openSite(FORM, { meanwhile: () => { site.field('pw').style.color = 'blue'; } });
  await site.screenshot();
  assert.equal(site.field('pw').getAttribute('style'), 'color: blue;');
});

const never = () => new Promise<never>(() => {});
/** Lets seconds pass, also for the page. */
async function pass(seconds: number, { mock }: test.TestContext) {
  for (let i = 0; i <= seconds; i++) {
    await settle();
    if (i < seconds) mock.timers.tick(1000);
  }
}

const ENDS: Record<string, [meanwhile: () => unknown, end: (t: test.TestContext) => unknown, error: RegExp]> = {
  'an error': [() => { throw new Error('the GPU is gone'); }, () => {}, /the GPU is gone/],
  'a timeout': [never, (t) => pass(31, t), /TimeoutError: Page\.captureScreenshot/],
  'a stop by the person': [never, () => stopCalls(stoppedByUser()), /CancelledError/],
};
for (const [name, [meanwhile, end, error]] of Object.entries(ENDS)) {
  test(`after ${name} the page is as it was`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const site = openSite(FORM, { frames: [FORM], meanwhile });
    const before = site.html();
    const failed = assert.rejects(site.fullPage(), error);
    await pass(1, t);
    assert.deepEqual(site.pictures, [['Oslo', 'Oslo']]);
    await end(t);
    await failed;
    await settle();
    assert.equal(site.html(), before);
  });
}

test('a tab closed in the middle ends the call with its own error', async () => {
  const site = openSite(FORM, {
    meanwhile: () => {
      site.scripting.executeScript = async () => { throw new Error('No tab with id: 1.'); };
      throw new Error('Target closed.');
    },
  });
  await assert.rejects(site.fullPage(), /Target closed/);
});

test('when the service worker ends in the middle, the page puts itself back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const site = openSite(FORM);
  const before = site.html();
  site.page.inject('content/cover-secrets.js');
  const covering = site.page.run(coverSecrets, 5000);
  await pass(1, t);
  assert.equal(await covering, 1);
  assert.notEqual(site.html(), before);
  await pass(5, t);
  assert.equal(site.html(), before);
  t.mock.timers.reset();

  await site.screenshot();
  await site.call('capture_page', { mode: 'pdf' });
  const times = site.scripts.filter(({ func }) => func?.name === 'coverSecrets').map(({ args }) => Number(args?.[0]));
  assert.ok(times[0] >= 30_000 && times[0] <= 60_000, 'longer than a picture may take, and not much longer');
  assert.ok(times.at(-1)! > 90_000, 'a PDF may take longer');
});

test('where the fields cannot be covered there is no picture, and the error says why', async () => {
  const refused = openSite(FORM);
  refused.scripting.executeScript = async () => { throw new Error('Cannot access contents of the page.'); };
  await assert.rejects(refused.screenshot(), /^SecurityBlockedError: SecurityBlockedError: No picture was taken: .*Cannot access contents of the page/);
  assert.deepEqual(refused.pictures, []);

  const silent = openSite(FORM);
  silent.scripting.executeScript = async () => [{ result: 0 }, { result: null }];
  await assert.rejects(silent.screenshot(), /No picture was taken: .*A frame of the page did not answer/);
  assert.deepEqual(silent.pictures, []);
});

test('a frame that hangs ends the call after ten seconds, and is not covered when it wakes up', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const site = openSite(FORM);
  const { executeScript } = site.scripting;
  const { promise: awake, resolve } = Promise.withResolvers<{ result: null }[]>();
  site.scripting.executeScript = ((injection: Injection) => (injection.target.allFrames ? awake : executeScript(injection as never))) as never;
  const failed = assert.rejects(site.screenshot(), /TimeoutError: Covering the passwords on the page got no answer from the page in 10s/);
  await pass(13, t);
  await failed;
  const before = site.html();
  site.scripting.executeScript = executeScript;
  resolve([{ result: null }]);
  await settle();
  assert.deepEqual([site.pictures, site.html(), site.scripts], [[], before, []]);
});

test('a password that is opened while the picture is taken is not given out', async () => {
  let open = () => { site.field('closed').type = 'text'; };
  const site = openSite('<input id="closed" type="password" name="password" value="hunter2">', { meanwhile: () => open() });
  await assert.rejects(site.screenshot(), /No picture was taken: a password, a card number or a code was open on the page/);
  // The next one covers it, unless the time of the page is over before the picture is there.
  open = () => {};
  assert.match((await site.screenshot()).note, NOTE);
  open = () => { site.page.run(uncoverSecrets); };
  await assert.rejects(site.screenshot(), /No picture was taken/);
});

/** The page shows it while its button is pressed: open after the cover, hidden again before the last look. */
const CLOSED = '<input id="closed" type="password" name="password" value="hunter2">';
const OPEN = '<input id="open" name="password" value="hunter2">';
const shadowOf = (host: Element, html: string) => Object.assign(host.attachShadow({ mode: 'closed' }), { innerHTML: html });
const MOMENTS: Record<string, (site: Site) => { show: () => unknown; hide: () => unknown }> = {
  'the same field': ({ field }) => ({ show: () => (field('closed').type = 'text'), hide: () => (field('closed').type = 'password') }),
  'another field in its place': ({ field }) => ({ show: () => (field('closed').outerHTML = OPEN), hide: () => (field('open').outerHTML = CLOSED) }),
  'another component in its place': ({ document, field }) => {
    const box = document.createElement('div');
    const login = document.createElement('my-login');
    box.append(login);
    shadowOf(login, OPEN);
    return { show: () => field('closed').replaceWith(box), hide: () => (box.outerHTML = CLOSED) };
  },
  'a field in a closed shadow root': ({ document }) => {
    const field = shadowOf(document.querySelector('my-login')!, CLOSED).querySelector('input')!;
    return { show: () => (field.type = 'text'), hide: () => (field.type = 'password') };
  },
};
for (const [what, moment] of Object.entries(MOMENTS)) {
  test(`a password that is shown only for the moment of the picture is not given out: ${what}`, async () => {
    let page: ReturnType<typeof moment>;
    const site = openSite(`<my-login></my-login>${CLOSED}`, { reply: (method) => void (method === 'Page.captureScreenshot' && page.show()), meanwhile: () => void page.hide() });
    page = moment(site);
    await assert.rejects(site.screenshot(), /No picture was taken: a password, a card number or a code was open on the page/);
    assert.ok(site.pictures.flat().includes('hunter2'), 'the picture had it');
  });
}

test('a page that adds ordinary fields in the middle of a picture does not cost the picture', async () => {
  const site: Site = openSite(FORM, { reply: (method) => void (method === 'Page.captureScreenshot' && site.document.body.insertAdjacentHTML('beforeend', '<p>new <input name="street" value="Main"></p>')) });
  assert.match((await site.screenshot()).note, NOTE);
});

/** Everything that gives an agent the text of a field. */
const READS: Record<string, (site: Site) => Promise<unknown>> = {
  'a picture': async (site) => (await site.fullPage(), site.pictures.splice(0)),
  read_page: ({ call }) => call('read_page', { filter: 'all' }),
  find: ({ call }) => call('find', { query: 'field' }),
  inspect_element: ({ call }) => call('inspect_element', { selector: '#field1' }),
};
const FIRST: Record<string, (site: Site) => Promise<unknown>> = {
  'a picture': READS['a picture'],
  read_page: READS.read_page,
  'a click elsewhere': ({ call }) => call('computer', { action: 'left_click', coordinate: [20, 15] }),
  wait_for: ({ call }) => call('wait_for', { selector: '#city' }),
  a11y_seo_audit: ({ call }) => call('a11y_seo_audit', {}),
  page_annotate: ({ call }) => call('page_annotate', { action: 'show' }),
};
for (const [first, act] of Object.entries(FIRST)) {
  test(`a password with a name that does not say it stays hidden after its "show" button when an agent came before: ${first}`, async () => {
    const site = openSite('<button id="city">Next</button><input id="field1" type="password"><input id="field2" value="hunter3">');
    // The field is still empty.
    await act(site);
    site.pictures.length = 0;
    const field = site.field('field1');
    field.value = 'hunter2';
    field.type = 'text';
    for (const [name, read] of Object.entries(READS)) {
      const got = JSON.stringify(await read(site));
      assert.doesNotMatch(got, /hunter2/, name);
      // An ordinary field next to it is read as before.
      if (['a picture', 'read_page'].includes(name)) assert.match(got, /hunter3/, name);
    }
  });
}

/** A page uses the element of a password again for its next field, as React does for two fields in the same place. */
const AGAIN: Record<string, { label: string } & Partial<HTMLInputElement>> = {
  'the city': { type: 'text', name: 'city', value: 'Riga-123', label: 'City' },
  'the city, without a type': { type: '', name: 'city', value: 'Riga-123', label: 'City' },
  'an e-mail': { type: 'email', name: 'email', value: 'ann@example.com', label: 'Email' },
  'a search': { type: 'search', name: 'q', value: 'flights', label: 'Search' },
  'a number': { type: 'number', name: 'port', value: '8080', label: 'Port' },
};
for (const [what, { label, ...next }] of Object.entries(AGAIN)) {
  for (const attributes of ['name="password" id="field1"', '']) {
    test(`the element of a password that asks for ${what} is an ordinary field${attributes ? '' : ', also when only its label is new'}`, async () => {
      const site = openSite(`<label>Password <input ${attributes} type="password" value="hunter2"></label>`);
      await READS.read_page(site);
      const field = site.document.querySelector('input')!;
      const { name, ...rest } = next;
      Object.assign(field, rest, attributes ? { name } : {});
      field.parentElement!.firstChild!.textContent = label;
      assert.match(JSON.stringify(await READS.read_page(site)), new RegExp(next.value!));
      assert.equal((await site.screenshot()).note, undefined);
      // The page asks for the password again.
      Object.assign(field, { type: 'password', name: 'field1' });
      field.parentElement!.firstChild!.textContent = 'Phrase';
      await READS.read_page(site);
      Object.assign(field, { type: 'text', value: 'hunter3' });
      assert.doesNotMatch(JSON.stringify(await READS.read_page(site)), /hunter3/);
    });
  }
}

/** The person marks a region on the tab an agent works in: that picture is the first one, and it does not wait for the calls of the agent. */
async function personAndAgent({ beforePhoto, afterPhoto }: { beforePhoto: (shoot: () => Promise<unknown>) => unknown; afterPhoto?: (shoot: () => Promise<unknown>) => unknown }) {
  const ofAgent: Promise<unknown>[] = [];
  /** The agent takes a picture now, or waits for its turn until that of the person is there. */
  const shoot = () => {
    ofAgent.push(site.screenshot().catch(() => {}));
    return Promise.race([ofAgent.at(-1), new Promise((r) => setTimeout(r, 400))]);
  };
  let asked = 0;
  let isOfPerson = false;
  const site: Site = openSite(FORM, {
    reply: async (method) => {
      if (method !== 'Page.captureScreenshot' || ++asked > 1) return;
      await beforePhoto(shoot);
      isOfPerson = true;
    },
    meanwhile: async () => {
      if (!isOfPerson) return;
      isOfPerson = false;
      await afterPhoto?.(shoot);
    },
  });
  marksAtOnce(site);
  const { imageId, note } = (await site.executor.picker.pick(1, { mode: 'region' })) as { imageId?: string; note?: string };
  await Promise.all(ofAgent);
  return { imageId, note, readable: site.pictures.flat().filter((text) => text !== 'Oslo') };
}

test('a picture is not lost because another one of the same tab ends first', async () => {
  const { imageId, note } = await personAndAgent({ beforePhoto: (shoot) => shoot() });
  assert.ok(imageId, note);
});

test('pictures of the person and of an agent on one tab do not open the fields for each other', async () => {
  // One picture of the agent wants to begin and end before Chrome comes to that of the person, the next one to cover again before its last look.
  const { readable } = await personAndAgent({ beforePhoto: (shoot) => shoot(), afterPhoto: (shoot) => shoot() });
  assert.deepEqual(readable, []);
});

test('a stopped call does not wait for the picture of the person', async () => {
  const { promise: goesOn, resolve } = Promise.withResolvers<void>();
  const { promise: hasBegun, resolve: begin } = Promise.withResolvers<void>();
  const site = openSite(FORM, { meanwhile: () => (begin(), goesOn) });
  marksAtOnce(site);
  const picked = site.executor.picker.pick(1, { mode: 'region' });
  await hasBegun;
  const failed = assert.rejects(site.screenshot(), /CancelledError/);
  await settle();
  stopCalls(stoppedByUser());
  await failed;
  resolve();
  await picked;
  assert.equal(site.pictures.length, 1);
});

test('a frame that comes while the picture is taken does not cost the picture, unless a field is open in it', async () => {
  for (const [frame, isRefused] of [['<p>an ad</p>', false], [FORM, true]] as const) {
    const site: Site = openSite(FORM, { meanwhile: () => site.pages.push(withDots(openPage(frame, 'https://ads.example/', undefined, { bare: true }))) });
    const before = site.html();
    const answer = await site.screenshot().catch((err: Error) => err);
    assert.equal(answer instanceof Error && /No picture was taken/.test(answer.message), isRefused, frame);
    assert.ok(site.html().startsWith(before), 'the page is as before');
  }
});

test('a picture that is missing from a longer answer is named there with the reason', async () => {
  const opens = () => {
    const field = site().field('closed');
    field.type = 'text';
    queueMicrotask(() => setTimeout(() => { field.type = 'password'; }, 60));
  };
  let site = () => batch;
  const PASSWORD = '<input id="closed" type="password" name="password" value="hunter2">';
  const batch = openSite(PASSWORD, { meanwhile: opens });
  const out = await failingBatch(batch);
  assert.equal(out.failureScreenshot, undefined);
  assert.match(out.results[0].screenshotError, /No picture was taken/);

  const region = openSite(PASSWORD, { meanwhile: opens });
  site = () => region;
  const picked = await marksRegion(region);
  assert.deepEqual([picked.status, picked.imageId], ['picked', undefined]);
  assert.match(picked.note, /No picture was taken/);

  for (const refused of [2, 3]) {
    let frames = 0;
    const gif = openSite(PASSWORD, { meanwhile: () => (++frames === refused ? opens() : undefined) });
    site = () => gif;
    assert.match((await recordsGif(gif)).note ?? '', /^Some steps have no frame\. .*No picture was taken/, `frame ${refused}`);
  }
});

test('a GIF says it when only one of its frames has something covered', async () => {
  for (const covered of [0, 1, 2]) {
    const { call, field, pictures } = openSite('<input id="closed" type="password" name="password" value="hunter2">');
    const steps = [
      () => call('gif_creator', { action: 'start_recording' }),
      () => call('computer', { action: 'left_click', coordinate: [20, 20] }),
      () => call('gif_creator', { action: 'stop_recording' }),
    ];
    for (const [i, step] of steps.entries()) {
      field('closed').type = i === covered ? 'text' : 'password';
      await step();
    }
    assert.equal(pictures.length, 3);
    assert.match((await call('gif_creator', { action: 'export', download: false })).note ?? '', NOTE, `frame ${covered}`);
  }
});

test('on a page without open fields nothing is touched, nothing waits, and the answer has no note', async () => {
  const site = openSite(`<input type="password" name="password" value="hunter2"><input type="hidden" name="token" value="t0k3n">
    <input name="card-number" placeholder="Card"><input type="checkbox" name="show_password" checked><input type="submit" name="password" value="Sign in">
    <input class="dots" name="password" value="masked"><input id="city" value="Oslo">`, { frames: ['<p>an ad</p>'] });
  const touched: MutationRecord[] = [];
  const frames: unknown[] = [];
  for (const { window, document } of site.pages) {
    new window.MutationObserver((list) => touched.push(...list)).observe(document, { attributes: true, childList: true, subtree: true });
    window.requestAnimationFrame = (act) => frames.push(act);
  }
  for (const picture of ['first', 'second']) {
    site.scripts.length = 0;
    const answer = await site.screenshot();
    assert.ok(answer.base64);
    assert.equal('note' in answer, false);
    // The first picture of a page brings the script.
    const names = site.scripts.map(({ func, files }) => func?.name ?? files?.[0]).filter((name) => name !== 'content/form-send-guard.js');
    if (picture === 'second') assert.deepEqual(names, ['coverSecrets', 'uncoverSecrets']);
  }
  await settle();
  assert.deepEqual([touched, frames], [[], []]);
});

test('a folded field has dots too, because the print style of a page may unfold it in a PDF: nothing waits and the answer has no note', async () => {
  let width = 0;
  const site = openSite(FORM, { meanwhile: () => { width = 100; } });
  Object.defineProperty(site.field('pw'), 'offsetWidth', { get: () => width });
  const frames: unknown[] = [];
  site.page.window.requestAnimationFrame = (act) => frames.push(act);
  const before = site.html();
  for (const take of [site.screenshot, () => site.call('capture_page', { mode: 'pdf' })]) {
    width = 0;
    assert.equal('note' in (await take()), false);
    assert.equal(site.html(), before);
  }
  assert.deepEqual([site.pictures, frames], [[['Oslo'], ['Oslo']], []]);
});

test('a folded field that gets its text or is added while the picture is taken does not cost the picture', async () => {
  const fold = (el: Element) => Object.defineProperty(el, 'offsetWidth', { value: 0 }) as HTMLInputElement;
  const meanwhile: ((site: Site) => unknown)[] = [
    ({ field }) => { field('pw').value = 'hunter3'; },
    ({ document }) => document.body.append(Object.assign(fold(document.createElement('input')), { name: 'cvv', value: '987' })),
  ];
  for (const act of meanwhile) {
    const site: Site = openSite('<input id="pw" name="password"><input id="city" value="Oslo">', { meanwhile: () => act(site) });
    fold(site.field('pw'));
    const answer = await site.screenshot();
    assert.ok(answer.base64);
    assert.equal('note' in answer, false);
  }
});

test('a frame that has no script yet does not make the others forget how their fields were', async () => {
  const site = openSite(FORM);
  await site.screenshot();
  site.pages.push(withDots(openPage(FORM, 'https://pay.example/', undefined, { bare: true })));
  const before = site.html();
  await site.screenshot();
  assert.deepEqual(site.pictures, [['Oslo'], ['Oslo', 'Oslo']]);
  assert.equal(site.html(), before);
});

test('a cover over a cover counts the same fields, and one end puts them back', async () => {
  const site = openSite(FORM);
  const before = site.html();
  site.page.inject('content/cover-secrets.js');
  for (const cover of ['first', 'second']) assert.equal(await site.page.run(coverSecrets, 5000), 1, cover);
  assert.equal(await site.page.run(uncoverSecrets), 0);
  assert.equal(site.html(), before);
});

test('the time limit of one picture does not end the next one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const site = openSite(FORM);
  site.page.inject('content/cover-secrets.js');
  const cover = async () => {
    const covering = site.page.run(coverSecrets, 10_000);
    await pass(1, t);
    assert.equal(await covering, 1);
  };
  await cover();
  await site.page.run(uncoverSecrets);
  await pass(6, t);
  await cover();
  await pass(5, t);
  assert.equal(await site.page.run(uncoverSecrets), 0, 'the fields were covered until now');
});

test('the dots win over a rule of the page', async () => {
  const seen: string[] = [];
  const site: Site = openSite(FORM, { meanwhile: () => seen.push(site.field('pw').style.getPropertyPriority(DOTS)) });
  await site.screenshot();
  assert.deepEqual(seen, ['important']);
});

test('a picture does not wait for a page that is still loading', async () => {
  const site = openSite(FORM);
  await site.screenshot();
  const ofPicture = site.scripts.filter(({ func, files }) => /coverSecrets/i.test(func?.name ?? '') || files?.[0] === 'content/cover-secrets.js');
  assert.ok(ofPicture.length >= 3);
  for (const script of ofPicture) assert.equal((script as { injectImmediately?: boolean }).injectImmediately, true);
});

test('a drawing on the page does not stop the search for fields', async () => {
  const site = openSite(`<svg><path d="M0 0"/><font-face/></svg>${FORM}`);
  // As in Chrome: only HTML elements are taken.
  const { dom } = site.page.chrome;
  const real = dom.openOrClosedShadowRoot;
  dom.openOrClosedShadowRoot = (el: Element) => {
    if (!(el instanceof site.page.window.HTMLElement)) throw new TypeError('not an HTMLElement');
    return real(el);
  };
  assert.match((await site.screenshot()).note, NOTE);
});

test('a page with many open fields is laid out a few times, not once for every field', async () => {
  const site = openSite(Array.from({ length: 50 }, (_, i) => `<input name="cvv" value="${100 + i}">`).join(''));
  const { window } = site.page;
  // Reading a size or a style after a change makes Chrome lay out the whole page.
  let isChanged = false;
  let layouts = 0;
  const read = () => { if (isChanged) layouts++; isChanged = false; };
  const styleOf = window.getComputedStyle;
  window.getComputedStyle = (el: Element) => (read(), styleOf(el));
  Object.defineProperty(window.Element.prototype, 'scrollLeft', { get: () => (read(), 0) });
  Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', { get: () => (read(), 100) });
  const style = window.CSSStyleDeclaration.prototype as unknown as Record<string, (...args: string[]) => string>;
  for (const method of ['setProperty', 'removeProperty']) {
    const real = style[method];
    style[method] = function (this: unknown, ...args) { isChanged = true; return real.apply(this, args); };
  }
  await site.screenshot();
  assert.deepEqual(site.pictures, [[]]);
  assert.ok(layouts <= 4, `${layouts} layouts for 50 fields`);
});

test('a page Chrome shows instead of a site, and one of its own, have no fields to cover', async () => {
  const cases: [url: string, error: string][] = [
    ['https://down.example/', 'Frame with ID 0 is showing error page'],
    ['chrome-extension://self/gif_viewer.html', 'Cannot access contents of url "chrome-extension://self/gif_viewer.html".'],
  ];
  for (const [url, error] of cases) {
    const site = openSite('<p>This site can’t be reached</p>', { tab: { url } });
    site.scripting.executeScript = async () => { throw new Error(error); };
    assert.ok((await site.screenshot()).base64, url);
  }
});

const fold = (el: Element) => Object.defineProperty(el, 'offsetWidth', { value: 0, configurable: true }) as HTMLInputElement;

test('a folded field is byte-for-byte identical after screenshot, PDF, and failed picture', async () => {
  const site = openSite(
    `<div style="display:none"><input id="card" name="cardnumber" value="4111222233334444"><input id="cvv" name="cvv" value="789" style="color: red;"></div><input id="city" value="Oslo">`
  );
  fold(site.field('card'));
  fold(site.field('cvv'));
  const before = site.html();
  assert.equal(site.field('card').getAttribute('style'), null);
  assert.equal(site.field('cvv').getAttribute('style'), 'color: red;');

  await site.screenshot();
  assert.equal(site.html(), before);
  assert.equal(site.field('card').getAttribute('style'), null);
  assert.equal(site.field('cvv').getAttribute('style'), 'color: red;');

  await site.call('capture_page', { mode: 'pdf' });
  assert.equal(site.html(), before);
  assert.deepEqual(site.pictures, [['Oslo'], ['Oslo']]);

  const siteFail = openSite(
    `<div style="display:none"><input id="card" name="cardnumber" value="4111222233334444"><input id="cvv" name="cvv" value="789" style="color: red;"></div>`,
    { reply: (method) => { if (method === 'Page.printToPDF') throw new Error('CDP capture failed'); return undefined; } }
  );
  fold(siteFail.field('card'));
  fold(siteFail.field('cvv'));
  const beforeFail = siteFail.html();
  await assert.rejects(siteFail.call('capture_page', { mode: 'pdf' }), /CDP capture failed/);
  assert.equal(siteFail.html(), beforeFail);
  assert.equal(siteFail.field('card').getAttribute('style'), null);
  assert.equal(siteFail.field('cvv').getAttribute('style'), 'color: red;');
});

test('a folded field keeps style, value, removal, setAttribute, and field-sizing width changes made during a picture', async () => {
  const site1 = openSite(`<input id="card" name="cardnumber" value="4111222233334444">`, {
    meanwhile: () => {
      site1.field('card').style.color = 'green';
      site1.field('card').value = '5555666677778888';
    },
  });
  fold(site1.field('card'));
  await site1.screenshot();
  assert.equal(site1.field('card').style.color, 'green');
  assert.equal(site1.field('card').style.getPropertyValue(DOTS), '');
  assert.equal(site1.field('card').value, '5555666677778888');

  const site2 = openSite(`<input id="card" name="cardnumber" value="4111222233334444">`, {
    meanwhile: () => {
      site2.field('card').remove();
    },
  });
  fold(site2.field('card'));
  await site2.screenshot();
  assert.equal(site2.document.getElementById('card'), null);

  const site3 = openSite(`<input id="card" name="cardnumber" value="4111222233334444">`, {
    meanwhile: () => {
      site3.field('card').setAttribute('style', 'background: yellow');
    },
  });
  fold(site3.field('card'));
  await site3.screenshot();
  assert.equal(site3.field('card').style.background, 'yellow');
  assert.equal(site3.field('card').style.getPropertyValue(DOTS), '');

  const site4 = openSite(`<input id="card" class="fit" name="cardnumber" value="4111222233334444">`, {
    meanwhile: () => {
      site4.field('card').style.width = '240px';
    },
  });
  fold(site4.field('card'));
  await site4.screenshot();
  assert.equal(site4.field('card').style.width, '240px', `page's width set during capture was wiped: style="${site4.field('card').getAttribute('style')}"`);
});

test('1000 folded secret fields are covered fast and restored identically after PDF', async () => {
  const inputs = Array.from({ length: 1000 }, (_, i) => `<input id="f${i}" name="cardnumber_${i}" value="411122223333${String(i).padStart(4, '0')}">`).join('');
  const site = openSite(`<div style="display:none">${inputs}</div>`);
  for (let i = 0; i < 1000; i++) fold(site.field(`f${i}`));
  const before = site.html();
  const t0 = performance.now();
  await site.call('capture_page', { mode: 'pdf' });
  const ms = Math.round(performance.now() - t0);
  assert.equal(site.html(), before);
  assert.deepEqual(site.pictures, [[]]);
  assert.ok(ms < 5000, `too slow: ${ms}ms`);
});
