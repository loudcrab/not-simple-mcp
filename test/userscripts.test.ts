import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { urlMatchesPattern } from '../extension-src/background/userscript-manager.ts';
import { openBrowser } from './sites.ts';

const APP = 'http://localhost:3000/app';
const SITE = 'https://site.example/';

type Registered = chrome.userScripts.RegisteredUserScript;
interface Created {
  status: string;
  note?: string;
  script: { id: string; matches: string[] };
}

/** `chrome.userScripts` that refuses what Chrome refuses, and a page that runs what is registered for it. */
async function browser(html = '<title>App</title><p class="ad">ad</p>') {
  const registered = new Map<string, Registered>();
  const env = openBrowser({
    sites: (url) => (url === 'about:blank' ? undefined : html),
    debug: (method, { expression }) => {
      if (method !== 'Runtime.compileScript' && method !== 'Runtime.evaluate') return {};
      try {
        const run = new Function('chrome', 'console', `return ${(expression as string).trim()}`);
        if (method === 'Runtime.evaluate') run({}, { error() {}, log() {} });
        return {};
      } catch (err) {
        return { exceptionDetails: { text: 'Uncaught', exception: { description: String(err) } } };
      }
    },
  });
  const check = (script: Registered) => {
    if (script.matches?.some((m) => !/^(<all_urls>|(\*|https?):\/\/[^/]+\/|file:\/\/\/)/.test(m))) throw new Error('Invalid match pattern');
    // extensions/common/url_pattern.cc: a star is the whole host or stands before its first dot, and the rest is a host that can exist.
    for (const pattern of script.excludeMatches ?? []) {
      const host = /^\*:\/\/(?:\*\.)?([^/]+)\//.exec(pattern)?.[1] ?? '';
      if (host !== '*' && (host.includes('*') || !URL.canParse(`http://${host}/`))) throw new Error(`Invalid host in ${pattern}`);
    }
  };
  Object.assign(env.fake, {
    userScripts: {
      getScripts: async () => [...registered.values()],
      configureWorld: async () => {},
      register: async (scripts: Registered[]) => scripts.forEach((s) => (check(s), registered.set(s.id, s))),
      update: async (scripts: Registered[]) => scripts.forEach((s) => registered.set(s.id, { ...registered.get(s.id), ...s })),
      unregister: async ({ ids }: { ids: string[] }) => ids.forEach((id) => registered.delete(id)),
    },
  });
  const css: { tabId: number; css: string }[] = [];
  Object.assign(env.fake.scripting, {
    insertCSS: async ({ target, css: text }: { target: { tabId: number }; css: string }) => void css.push({ tabId: target.tabId, css: text }),
    removeCSS: async () => {},
  });
  const create = (args: object) => env.call<Created>('userscript_manager', { action: 'create', name: 'Mod', ...args });
  /** The page loads: Chrome runs the registered code, and its messages reach the extension. */
  const visit = async (id: string, url: string, seen: unknown[] = []) => {
    const sendMessage = (message: object) => env.userscripts.handleGmRpc(message as never, { url } as never);
    const { code } = (registered.get(id)?.js as { code: string }[])[0];
    new Function('chrome', 'seen', code)({ runtime: { sendMessage } }, seen);
    await new Promise((r) => setTimeout(r, 20));
    return seen;
  };
  const tabId = await env.openTab(APP);
  return { ...env, registered, css, create, visit, tabId };
}

test('a userscript without sites is refused, not put on every site', async () => {
  const { create, registered, call, tabId, css } = await browser();
  await assert.rejects(create({ css: 'p{color:red}' }), /matches/);
  await assert.rejects(create({ css: 'p{color:red}', matches: [' '] }), /matches/);
  await assert.rejects(create({ code: '// ==UserScript==\n// @name A\n// ==/UserScript==\nlet a;' }), /matches/);
  assert.equal(registered.size, 0);
  assert.equal(css.length, 0);
  assert.equal((await call('userscript_manager', { action: 'list', tabId })).count, 0);
  const { script } = await create({ code: '// ==UserScript==\n// @match https://site.example/*\n// ==/UserScript==\nlet a;' });
  assert.deepEqual(script.matches, ['https://site.example/*']);
  assert.deepEqual((await create({ css: 'p{}', matches: ['<all_urls>'] })).script.matches, ['<all_urls>']);
});

test('a port in the address of a site is understood', async () => {
  const { create, css, tabId, pageOf } = await browser();
  await create({ matches: ['http://localhost:3000/app*'], css: 'p{color:red}', rules: [{ type: 'hide', selector: '.ad' }] });
  assert.deepEqual(css, [{ tabId, css: 'p{color:red}' }]);
  assert.equal(pageOf(tabId).document.querySelector<HTMLElement>('.ad')?.style.display, 'none');
  const matches = (url: string, pattern: string) => urlMatchesPattern(url, pattern);
  assert.deepEqual(
    [
      matches('http://localhost:4000/app', 'http://localhost:3000/*'),
      matches('http://localhost:3000/app', 'http://localhost/*'),
      matches('http://localhost:3000/app', 'http://localhost:*/*'),
      matches('https://a.example/', 'https://*.example:443/*'),
      matches('https://a.example/', 'http://a.example:443/*'),
      matches('http://[::1]:3000/', 'http://[::1]:3000/*'),
      matches('http://[::1]:3000/', 'http://[::1]/*'),
    ],
    [false, true, true, true, false, true, true]
  );
});

test('a value saved with GM_setValue is there after a reload, a deleted one is not', async () => {
  const { create, visit, registered } = await browser();
  const code = `seen.push(GM_getValue('visits', 0), GM_getValue('old', 'none')); GM_setValue('visits', GM_getValue('visits', 0) + 1); GM_setValue('old', 1); GM_deleteValue('old');`;
  const { script } = await create({ matches: [`${SITE}*`], code });
  const before = { ...registered.get(script.id) };
  assert.deepEqual(await visit(script.id, SITE), [0, 'none']);
  assert.deepEqual(await visit(script.id, SITE), [1, 'none']);
  assert.deepEqual(await visit(script.id, SITE), [2, 'none']);
  assert.deepEqual({ ...registered.get(script.id), js: null }, { ...before, js: null });
});

function fakeFetch(t: TestContext, redirects: Record<string, string>) {
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, { redirect = 'follow' }: RequestInit = {}) => {
    requested.push(url);
    if (redirects[url] && redirect === 'manual') return { type: 'opaqueredirect', status: 0, statusText: '', url, headers: new Headers(), text: async () => '' };
    const final = redirects[url] ?? url;
    return { type: 'basic', status: 200, statusText: 'OK', url: final, headers: new Headers({ 'x-a': '1' }), text: async () => `body of ${final}` };
  });
  return requested;
}

test('GM_xmlhttpRequest follows a redirect and does not read a local or a protected address', async (t) => {
  const { create, userscripts } = await browser();
  const requested = fakeFetch(t, {
    'https://api.example/old': 'https://api.example/new',
    'https://api.example/local': 'http://127.0.0.1:18991/api',
    'https://api.example/mail': 'https://mail.google.com/',
  });
  const { script } = await create({ matches: [`${SITE}*`], code: 'let a;' });
  const xhr = (url: string) => userscripts.handleGmRpc({ scriptId: script.id, op: 'xhr', url }, { url: SITE } as never) as Promise<Record<string, unknown>>;
  const { status, finalUrl, responseText } = await xhr('https://api.example/old');
  assert.deepEqual([status, finalUrl, responseText], [200, 'https://api.example/new', 'body of https://api.example/new']);
  for (const url of ['https://api.example/local', 'https://api.example/mail']) await assert.rejects(xhr(url), /blocked/i, url);

  requested.length = 0;
  for (const host of ['localhost.', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::]', '[::1]', 'app.localhost.', '127.1', '2130706433', '[::ffff:169.254.169.254]', '[fe90::1]']) {
    await assert.rejects(xhr(`http://${host}:18991/`), /loopback\/local host/, host);
  }
  assert.deepEqual(requested, []);
  assert.equal((await xhr('https://localhost.example/')).status, 200);
});

test('an update of a script that is not there is an error', async () => {
  const { call, create } = await browser();
  const { script } = await create({ matches: [`${SITE}*`], css: 'p{}' });
  await assert.rejects(call('userscript_manager', { action: 'update', scriptId: 'us_nope', css: 'a{}', matches: [`${SITE}*`] }), /us_nope/);
  await assert.rejects(call('userscript_manager', { action: 'update', css: 'a{}', matches: [`${SITE}*`] }), /scriptId/);
  assert.equal((await call('userscript_manager', { action: 'list' })).count, 1);
  const updated = await call<Created>('userscript_manager', { action: 'update', scriptId: script.id, css: 'a{}' });
  assert.deepEqual([updated.status, updated.script.id, updated.script.matches], ['updated', script.id, [`${SITE}*`]]);
  // Some clients send null for what they leave out.
  const unset = { code: null, js: null, css: null, rules: null, matches: null, enabled: null, allFrames: null, name: null };
  const { script: same } = await call<Created>('userscript_manager', { action: 'update', scriptId: script.id, ...unset, description: 'new' });
  assert.deepEqual({ ...same, description: '', updatedAt: 0 }, { ...updated.script, description: '', updatedAt: 0 });
});

test('code that is not JavaScript, a rule that does nothing and a site Chrome cannot read are refused', async () => {
  const { call, create, registered, commands } = await browser();
  const matches = [`${SITE}*`];
  await assert.rejects(create({ matches, code: 'let a = ;' }), /SyntaxError/);
  assert.ok(!commands.some((c) => c.method === 'Runtime.evaluate'), 'the code is only read, not run');
  for (const [rule, problem] of [
    [{ type: 'hide', sel: '.ad' }, /sel/],
    [{ action: 'hide', selector: '.ad' }, /type/],
    [{ type: 'vanish', selector: '.ad' }, /vanish/],
    [{ type: 'hide' }, /selector/],
    [{ type: 'setStorage', value: '1' }, /key/],
    [{ type: 'setAttr', selector: '.ad' }, /attr/],
  ] as const) {
    await assert.rejects(create({ matches, rules: [rule] }), problem, JSON.stringify(rule));
  }
  await assert.rejects(create({ matches: ['htp://site.example/*'], code: 'let a;' }), /htp:/);
  assert.equal((await call('userscript_manager', { action: 'list' })).count, 0);
  assert.equal(registered.size, 0);
  // `return` is allowed: the code runs inside a function.
  const { script } = await create({ matches, code: 'if (!window) return; let a;', rules: [{ type: 'hide', selector: '.ad', persist: true }] });
  await assert.rejects(call('userscript_manager', { action: 'update', scriptId: script.id, code: 'let a = ;' }), /SyntaxError/);
  const { script: kept } = await call<{ script: { js: string } }>('userscript_manager', { action: 'get', scriptId: script.id });
  assert.match(kept.js, /return; let a;/);
});

test('a script Chrome does not take is not reported as created', async () => {
  const { call, create, fake, registered } = await browser();
  Object.assign((fake as unknown as { userScripts: object }).userScripts, {
    register: async ([script]: Registered[]) => {
      if (script.js?.some((j) => 'code' in j && j.code?.includes('refuse me'))) throw new Error('Script is too large');
      registered.set(script.id, script);
    },
  });
  await assert.rejects(create({ matches: [`${SITE}*`], code: '"refuse me"' }), /too large/);
  assert.equal((await call('userscript_manager', { action: 'list' })).count, 0);
  const { script } = await create({ matches: [`${SITE}*`], code: '"fine"' });
  await assert.rejects(call('userscript_manager', { action: 'update', scriptId: script.id, code: '"refuse me"' }), /too large/);
  assert.match((registered.get(script.id)?.js as { code: string }[])[0].code, /"fine"/);
});

test('a test run that fails is an error', async () => {
  const { call, create, tabId } = await browser();
  const run = (scriptId: string) => call<{ jsExecuted: boolean; rulesApplied: number }>('userscript_manager', { action: 'run_now', scriptId, tabId });
  const matches = [`${SITE}*`];
  const broken = await create({ name: 'broken', matches, code: 'throw new Error("no cart")' });
  await assert.rejects(run(broken.script.id), /no cart/);
  const badRule = await create({ name: 'bad rule', matches, rules: [{ type: 'hide', selector: 'p[' }, { type: 'hide', selector: '.ad' }] });
  await assert.rejects(run(badRule.script.id), /p\[/);
  const good = await create({ name: 'good', matches, code: 'let a = 1;', rules: [{ type: 'hide', selector: '.ad' }] });
  const { jsExecuted, rulesApplied } = await run(good.script.id);
  assert.deepEqual([jsExecuted, rulesApplied], [true, 1]);
});

test('a blocked site keeps userscripts off it in every form it can be typed, and off no other site', async () => {
  const { create, registered, permissions, userscripts } = await browser();
  const { script } = await create({ js: '1', matches: ['*://*/*'] });
  /** base/strings/pattern.h: ? is one character or none, \ takes the meaning from the next one. */
  const matchesGlob = (url: string, glob: string) =>
    new RegExp(`^${glob.replace(/\\(.)|[.+^${}()|[\]]|[*?]/g, (c, plain?: string) => (plain ? `\\${plain}` : c === '*' ? '.*' : c === '?' ? '.?' : `\\${c}`))}$`).test(url);
  const runsOn = (url: string) => {
    const { excludeMatches = [], excludeGlobs = [] } = registered.get(script.id) ?? assert.fail('Chrome has not taken the script');
    return !excludeMatches.some((p) => urlMatchesPattern(url, p)) && !excludeGlobs.some((g) => matchesGlob(url, g));
  };
  const cases: [string, string[], string[]][] = [
    ['*bank*', ['https://mybank.example/', 'http://www.bank.example:8080/pay?a=1'], ['https://shop.example/']],
    ['*bank.example/pay', ['https://mybank.example/pay', 'https://mybank.example/pay?a=1', 'https://mybank.example:8443/pay/now'], ['https://mybank.example/payment', 'https://mybank.example/']],
    ['192.168.1.1', ['http://192.168.1.1/admin'], ['http://192.168.1.2/']],
    ['[::1]', ['http://[::1]:3000/'], ['https://shop.example/']],
    ['my bank', [], ['https://shop.example/']],
    ['*', ['https://shop.example/'], []],
    ['*.shop.example', ['https://shop.example/', 'https://a.shop.example/'], ['https://myshop.example/']],
  ];
  for (const [rule, off, on] of cases) {
    await permissions.saveSettings({ blockedDomains: [rule] });
    await userscripts.syncRegisteredUserScripts();
    for (const url of off) assert.deepEqual([rule, url, Boolean(permissions.blockedBy(url)), runsOn(url)], [rule, url, true, false]);
    for (const url of on) assert.deepEqual([rule, url, Boolean(permissions.blockedBy(url)), runsOn(url)], [rule, url, false, true]);
  }
});
