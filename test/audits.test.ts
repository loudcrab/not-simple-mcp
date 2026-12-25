import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser } from './sites.ts';

const SHOP = 'https://shop.example/';

async function shop(html = '<title>Shop</title>') {
  const env = openBrowser({ sites: () => html });
  const tabId = await env.openTab(SHOP);
  return { ...env, tabId, window: env.pageOf(tabId).window, document: env.pageOf(tabId).document };
}

/** Chrome gives these entries to an observer that asks for the buffered ones, and to nobody else. */
function measure(window: object, entries: Record<string, object[]>) {
  class PerformanceObserver {
    records: object[] = [];
    observe({ type, buffered }: { type: string; buffered?: boolean }) {
      if (buffered) this.records = [...(entries[type] ?? [])];
    }
    takeRecords() {
      return this.records.splice(0);
    }
    disconnect() {}
  }
  Object.assign(window, { PerformanceObserver });
}

interface Audit {
  webVitals: { lcpMs: number | null; cls: number };
  insights?: { lcpCulprit: { element: { selector: string } } | null; clsCulprits: { shiftScore: number; element: { selector: string } }[]; longMainThreadFrames: { durationMs: number }[]; recommendations: string[] };
}

test('LCP, CLS and long tasks come from the entries Chrome keeps for observers', async () => {
  const { call, tabId, window, document } = await shop('<h1 id="big">Sale</h1><div id="ad"></div>');
  const shift = (startTime: number, value: number, more: object = {}) => ({ startTime, value, sources: [{ node: document.querySelector('#ad') }], ...more });
  measure(window, {
    'largest-contentful-paint': [{ startTime: 300, size: 10 }, { startTime: 876, size: 900, element: document.querySelector('#big') }],
    // Two bursts: the worse one counts, what follows a click does not.
    'layout-shift': [shift(100, 0.05), shift(600, 0.04), shift(700, 0.5, { hadRecentInput: true }), shift(9000, 0.03)],
    longtask: [{ name: 'self', startTime: 50, duration: 120 }],
  });
  const audit = await call<Audit>('performance_audit', { tabId });
  assert.deepEqual([audit.webVitals.lcpMs, audit.webVitals.cls], [876, 0.09]);
  assert.equal(audit.insights?.lcpCulprit?.element.selector, 'h1#big');
  assert.deepEqual(audit.insights?.clsCulprits.map((c) => [c.shiftScore, c.element.selector]), [[0.12, 'div#ad']]);
  assert.deepEqual(audit.insights?.longMainThreadFrames.map((f) => f.durationMs), [120]);
  const brief = await call<Audit>('performance_audit', { tabId, includeInsights: false });
  assert.deepEqual([brief.webVitals.lcpMs, brief.webVitals.cls, brief.insights], [876, 0.09, undefined]);
});

test('an LCP that was not measured is explained', async () => {
  const { call, tabId, window } = await shop();
  measure(window, {});
  const { webVitals, insights } = await call<Audit>('performance_audit', { tabId });
  assert.equal(webVitals.lcpMs, null);
  assert.match(insights?.recommendations.join() as string, /LCP.*visible/);
});

test('low contrast is found in any element with text', async () => {
  const rows = Array.from({ length: 60 }, (_, i) => `<li style="color:#000">row ${i}</li>`).join('');
  const { call, tabId, window } = await shop(`<html lang="en"><title>t</title><body style="background-color:rgb(255,255,255)">
    <ul>${rows}</ul>
    <div id="pale" style="color:rgb(200,200,200)">pale <b style="color:rgb(0,0,0)">bold</b></div>
    <table><tr><td id="cell" style="color:rgb(210,210,210)">cell</td></tr></table>
    <div style="color:rgb(255,255,255);background-image:url(dark.png)">on a picture</div>
    <div id="hidden" style="color:rgb(200,200,200);display:none">hidden</div>`);
  // jsdom has no layout.
  window.Element.prototype.getBoundingClientRect = function (this: Element) {
    return { width: this.id === 'hidden' ? 0 : 100, height: 30 } as DOMRect;
  };
  const { issues } = await call<{ issues: { category: string; message: string; tag: string }[] }>('a11y_seo_audit', { tabId });
  const contrast = issues.filter((i) => i.category === 'contrast');
  assert.deepEqual(contrast.map((i) => [i.tag, i.message.match(/"(.*)"/)?.[1]]), [['div', 'pale'], ['td', 'cell']]);
});

/** Cookies the way chrome.cookies keeps them: removing one that is not there succeeds, a wrong one is refused. */
function cookieJar(fake: object) {
  const jar = new Map<string, Record<string, unknown>>();
  const cookies = {
    get: async ({ name }: { name: string }) => jar.get(name) ?? null,
    getAll: async () => [...jar.values()],
    remove: async ({ name, url }: { name: string; url: string }) => (jar.delete(name), { name, url }),
    set: async ({ url, ...details }: Record<string, unknown> & { url: string; name: string; domain?: string; expirationDate?: number }) => {
      const host = new URL(url).hostname;
      const domain = details.domain?.replace(/^\./, '');
      if (domain && (details.name.startsWith('__Host-') || (host !== domain && !host.endsWith(`.${domain}`)))) throw new Error(`Failed to parse or set cookie named "${details.name}".`);
      const cookie = { ...details, domain: domain ? `.${domain}` : host, hostOnly: !domain, session: !details.expirationDate, storeId: '0' };
      jar.set(details.name, JSON.parse(JSON.stringify(cookie)));
      return cookie;
    },
  };
  Object.assign(fake, { cookies });
  return jar;
}

test('storage that was not read, set or removed is an error', async () => {
  const { call, tabId, fake, window } = await shop();
  const jar = cookieJar(fake);
  const storage = (args: object) => call('storage_manager', { tabId, ...args });
  await assert.rejects(storage({ action: 'delete_cookie', name: 'nope' }), /nope/);
  await assert.rejects(storage({ action: 'set_storage', value: '1' }), /key is required/);
  await assert.rejects(storage({ action: 'remove_storage' }), /key is required/);
  await assert.rejects(storage({ action: 'remove_storage', key: 'nope' }), /nope/);
  await storage({ action: 'set_cookie', name: 'theme', value: 'dark' });
  assert.deepEqual(await storage({ action: 'delete_cookie', name: 'theme' }), { deleted: true, name: 'theme' });
  assert.equal(jar.size, 0);
  await storage({ action: 'set_storage', key: 'theme', value: 'dark' });
  assert.equal((await storage({ action: 'remove_storage', key: 'theme' })).removed, true);
  assert.equal(window.localStorage.length, 0);

  Object.defineProperty(window, 'localStorage', { get() { throw new Error('Access is denied for this document.'); } });
  for (const action of ['get_storage', 'clear_storage', 'export_state']) await assert.rejects(storage({ action }), /localStorage/, action);
});

test('a stored value that was cut is named with its full length, and one key alone gives more of it', async () => {
  const { call, tabId, window } = await shop();
  type Stored = { items: Record<string, string>; truncated?: Record<string, number> };
  const read = (args: object = {}) => call<Stored>('storage_manager', { tabId, action: 'get_storage', ...args });
  const lengths = ({ items, truncated }: Stored) => [Object.fromEntries(Object.entries(items).map(([name, value]) => [name, value.length])), truncated];
  window.localStorage.setItem('theme', 'x'.repeat(4000));
  assert.deepEqual(lengths(await read()), [{ theme: 4000 }, undefined]);
  window.localStorage.setItem('cart', 'x'.repeat(9000));
  window.localStorage.setItem('huge', 'x'.repeat(250_000));
  window.localStorage.setItem('accessToken', 'x'.repeat(9000));
  assert.deepEqual(lengths(await read()), [{ theme: 4000, cart: 4000, huge: 4000, accessToken: '[REDACTED]'.length }, { cart: 9000, huge: 250_000 }]);
  assert.deepEqual(lengths(await read({ key: 'cart' })), [{ cart: 9000 }, undefined]);
  assert.deepEqual(lengths(await read({ key: 'huge' })), [{ huge: 100_000 }, { huge: 250_000 }]);
  // A secret that lies across the end of what is shown is hidden whole.
  const at = 99_990;
  window.localStorage.setItem('note', `${'x '.repeat(at / 2)}eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U`);
  assert.doesNotMatch((await read({ key: 'note' })).items.note.slice(at), /eyJ/);
});

test('a question about passkeys leaves the real ones to the page, and only a virtual device takes their place', async () => {
  const { call, tabId, commands } = await (async () => {
    const env = openBrowser({ sites: () => '<title>Shop</title>', debug: (method) => (method === 'WebAuthn.addVirtualAuthenticator' ? { authenticatorId: 'a1' } : {}) });
    return { ...env, tabId: await env.openTab(SHOP) };
  })();
  const sent = () => commands.map((c) => c.method).filter((method) => method.startsWith('WebAuthn.'));
  const passkeys = (action: string) => call('configure_webauthn', { tabId, action });
  for (const action of ['list_credentials', 'clear_credentials', 'set_user_verified', 'add_credential']) await assert.rejects(passkeys(action), /No active virtual authenticator/, action);
  assert.deepEqual(sent(), []);
  await passkeys('enable');
  await passkeys('list_credentials');
  assert.deepEqual(sent(), ['WebAuthn.enable', 'WebAuthn.addVirtualAuthenticator', 'WebAuthn.getCredentials']);
});

test('a virtual passkey device that Chrome refuses leaves the page its real ones', async () => {
  let isRefusing = false;
  const env = openBrowser({
    sites: () => '<title>Shop</title>',
    debug: (method) => {
      if (method !== 'WebAuthn.addVirtualAuthenticator') return {};
      if (isRefusing) throw new Error('The transport is not supported');
      return { authenticatorId: 'a1' };
    },
  });
  const tabId = await env.openTab(SHOP);
  const passkeys = (args: object) => env.call('configure_webauthn', { tabId, ...args });
  await passkeys({ action: 'enable' });
  isRefusing = true;
  await assert.rejects(passkeys({ action: 'enable', protocol: 'u2f', transport: 'hybrid' }), /not supported/);
  assert.equal(env.commands.filter((c) => c.method.startsWith('WebAuthn.')).at(-1)?.method, 'WebAuthn.disable');
  await assert.rejects(passkeys({ action: 'list_credentials' }), /No active virtual authenticator/);
});

test('an exported state comes back whole, and what did not come back is named', async () => {
  const { call, tabId, fake, window } = await shop();
  const jar = cookieJar(fake);
  const storage = <T>(args: object) => call<T>('storage_manager', { tabId, ...args });
  const cookies = [
    { name: 'wide', value: '1', domain: '.shop.example', hostOnly: false, path: '/cart', secure: true, httpOnly: true, sameSite: 'strict', session: false, expirationDate: 1893456000, storeId: '0' },
    { name: 'narrow', value: '2', domain: 'shop.example', hostOnly: true, path: '/', secure: false, httpOnly: false, sameSite: 'lax', session: true, storeId: '0' },
  ];
  for (const cookie of cookies) jar.set(cookie.name, cookie);
  window.localStorage.setItem('theme', 'dark');
  window.localStorage.setItem('token', 'secret-1');
  const state = await storage<{ cookies: object[]; localStorage: string[][] }>({ action: 'export_state' });
  jar.clear();
  window.localStorage.clear();

  const back = await storage({ action: 'import_state', cookies: state.cookies, localStorage: state.localStorage });
  assert.deepEqual([...jar.values()], cookies);
  assert.deepEqual(back, { importedCookies: 2, importedStorageCount: 1, skippedRedacted: ['token'] });
  assert.equal(window.localStorage.getItem('theme'), 'dark');

  const refused = { name: '__Host-id', value: '3', domain: '.shop.example', hostOnly: false, path: '/' };
  const partly = await storage<{ importedCookies: number; failedCookies: { name: string }[] }>({ action: 'import_state', cookies: [state.cookies[0], refused] });
  assert.deepEqual([partly.importedCookies, partly.failedCookies.map((c) => c.name)], [1, ['__Host-id']]);
  await assert.rejects(storage({ action: 'import_state', cookies: [refused] }), /__Host-id/);
});

test('a form whose fields are named like its properties is audited, marked and described with the rest', async () => {
  const names = ['id', 'children', 'childNodes', 'innerText', 'textContent', 'attributes', 'parentElement'];
  const { call, tabId, window } = await shop(`<form role="button">text ${names.map((name) => `<input name="${name}" aria-label="x">`).join('')}</form><img src="a.png"><button aria-label="Pay"></button>`);
  window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(0, 0, 80, 40);
  const { issues } = await call<{ issues: { message: string }[] }>('a11y_seo_audit', { tabId });
  assert.ok(issues.some(({ message }) => /Image missing alt/.test(message)));
  const { elements } = await call<{ elements: { tag: string; name: string }[] }>('page_annotate', { tabId });
  assert.deepEqual(elements.filter(({ tag }) => tag === 'button').map(({ name }) => name), ['Pay']);
  const form = await call<{ tagName: string; textPreview: string }>('inspect_element', { tabId, selector: 'form' });
  assert.deepEqual([form.tagName, typeof form.textPreview], ['form', 'string']);
});

/** An audit of a page whose elements all have a size. `css` replaces computed styles, `canvas` is what Chrome paints with a colour. */
async function audited(html: string, { css = () => undefined, canvas = {}, args = {} }: { css?: (el: Element) => Record<string, string> | undefined; canvas?: Record<string, number[]>; args?: object } = {}) {
  const { call, tabId, window } = await shop(`<html lang="en"><title>t</title><h1>T</h1>${html}</html>`);
  window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(0, 0, 80, 40);
  const own = window.getComputedStyle.bind(window);
  window.getComputedStyle = ((el: Element) => new Proxy(own(el), { get: (st, key) => css(el)?.[String(key)] ?? Reflect.get(st, key, st) })) as typeof window.getComputedStyle;
  // jsdom has no canvas. This one keeps its colour when it is given one it does not know, as in Chrome.
  let color = '';
  let painted: number[] = [];
  const pen = { clearRect: () => void (painted = [0, 0, 0, 0]), fillRect: () => void (painted = canvas[color] ?? [1, 2, 3, 255]), getImageData: () => ({ data: painted }) };
  Object.defineProperty(pen, 'fillStyle', { get: () => color, set: (value: string) => void ((value in canvas || value.startsWith('#')) && (color = value)) });
  Object.assign(window, { OffscreenCanvas: class { getContext = () => pen; } });
  const out = await call<{ issues: { severity: string; message: string; ref: string | null }[]; summary: Record<string, number>; contrastNotChecked?: { elements: number; colors: string[] } }>('a11y_seo_audit', { tabId, ...args });
  return { ...out, told: out.issues.map((i) => i.message).filter((m) => /accessible|contrast/i.test(m)) };
}

test('a button with a name of its own is not reported as nameless, one without a name is', async () => {
  const named = '<input type="submit"><input type="reset"><input type="SUBMIT" value="Save"><input type="button" value="Go"><input type="image" src="x" alt="Find"><input name="q" title="Search the site">';
  assert.deepEqual((await audited(named)).told, []);
  assert.equal((await audited('<input type="image" src="x"><input type="button"><input name="q">')).told.length, 3);
});

test('large text starts at 24 px, or at 18.66 px when it is bold', async () => {
  const grey = async (fontSize: string, fontWeight = '400') => (await audited('<p id="g">grey</p>', { css: (el) => (el.id === 'g' ? { color: 'rgb(140, 140, 140)', fontSize, fontWeight } : undefined) })).told.length;
  assert.deepEqual([await grey('20px'), await grey('18px', '700'), await grey('23.9px')], [1, 1, 1]);
  assert.deepEqual([await grey('24px'), await grey('18.7px', '700')], [0, 0]);
});

test('maxIssues keeps the most severe issues, in the order of the page', async () => {
  const { issues, summary } = await audited(`${'<a id="d" href="#">x</a>'.repeat(5)}<input name="q"><img src="a.png"><img src="b.png">`, { args: { maxIssues: 3 } });
  assert.deepEqual(issues.map((i) => i.severity), ['critical', 'serious', 'serious']);
  assert.match(issues[1].message, /a\.png/);
  assert.ok(issues.every((i) => i.ref));
  assert.ok(summary.totalIssues > 3);
});

test('colours of the new kind are read, and one that cannot be read is named instead of guessed', async () => {
  const dark = 'oklch(0.21 0.034 264.665)';
  const pale = 'lab(90 0 0)';
  const canvas = { [dark]: [16, 24, 40, 255], [pale]: [226, 226, 226, 255] };
  const css = (el: Element) => (({ dark: { backgroundColor: dark }, pale: { color: pale }, odd: { color: 'color(--mine 1 2 3)' }, odder: { backgroundColor: 'color(--mine 1 2 3)' } }) as Record<string, Record<string, string>>)[el.id];
  const { told, contrastNotChecked } = await audited('<div id="dark"><p style="color: rgb(255,255,255)">White on dark</p><p style="color: rgb(20,20,20)">Black on dark</p></div><p id="pale">Pale</p><p id="odd">Odd</p><div id="odder"><p>Odder</p></div>', { css, canvas });
  assert.deepEqual(told.map((m) => /"(.*)"/.exec(m)?.[1]), ['Black on dark', 'Pale']);
  assert.deepEqual(contrastNotChecked, { elements: 2, colors: ['color(--mine 1 2 3)'] });
  assert.equal((await audited('<p>x</p>')).contrastNotChecked, undefined);
});

test('text over a picture or a gradient is counted as not checked', async () => {
  const css = (el: Element) => (({ picture: { backgroundImage: 'url("a.png")' }, gradient: { backgroundImage: 'linear-gradient(red, blue)' }, plate: { backgroundColor: 'rgb(255, 255, 255)' }, odd: { color: 'color(--mine 1 2 3)' } }) as Record<string, Record<string, string>>)[el.id];
  const page = '<div id="picture"><p>One</p><p>Two</p><div id="plate"><p>On a plate</p></div></div><p id="gradient">Three</p>';
  assert.deepEqual((await audited(page, { css })).contrastNotChecked, { elements: 3, colors: [], overPicture: 3 });
  assert.deepEqual((await audited(`${page}<p id="odd">Odd</p>`, { css })).contrastNotChecked, { elements: 4, colors: ['color(--mine 1 2 3)'], overPicture: 3 });
});
