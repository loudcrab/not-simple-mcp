// What was allowed for a site holds on that site only, and a page the agent is led to needs the same answer as one it opens.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import type { ApprovalDecision } from '../extension-src/shared/messages.ts';
import { openBrowser, type Site } from './sites.ts';

const A = 'https://a.example/';
const B = 'https://b.example/';
const PAGE = '<title>Inbox of ann@mail.example</title><p>text of the page</p><a id="mail" href="https://mail.google.com/mail/">Mail</a>';
/** Addresses that lead somewhere else. */
const lands: Record<string, string> = {
  [`${A}to-new`]: 'https://new.example/',
  [`${A}to-mail`]: 'https://mail.google.com/mail/',
  'https://shop.example/': 'https://www.shop.example/',
};

async function browser(answer: ApprovalDecision = 'allow_once', allowedDomains = ['a.example', 'b.example']) {
  const env = openBrowser({
    answer: () => answer,
    sites: (url): Site | undefined => (url.startsWith('http') ? { html: PAGE, url: lands[url] ?? url } : undefined),
    debug: (method, params, tabId) => {
      if (method === 'Page.navigate') void env.fake.tabs.update(tabId, { url: String(params.url) });
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'i1' };
      if (method === 'Debugger.setBreakpointByUrl') return { breakpointId: 'b1', locations: [{}] };
      if (method === 'Page.captureScreenshot') return { data: 'UE5H' };
      return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
    },
  });
  await env.permissions.saveSettings({ allowedDomains });
  const tabId = await env.openTab(A);
  env.questions.length = 0;
  const go = (url: string) => env.call('navigate', { tabId, url });
  /** What Chrome is told to do with a request of the tab. */
  const answerTo = async (url: string, { headers = {}, resourceType = 'Script' }: { headers?: Record<string, string>; resourceType?: string } = {}) => {
    env.commands.length = 0;
    env.emit(tabId, 'Fetch.requestPaused', { requestId: 'r', resourceType, request: { url, method: 'GET', headers } });
    await new Promise((r) => setImmediate(r));
    const { method, params } = env.commands[0];
    return { did: method.replace('Fetch.', ''), headers: params.headers && Object.fromEntries((params.headers as { name: string; value: string }[]).map(({ name, value }) => [name, value])) };
  };
  return { ...env, tabId, go, answerTo };
}

type Send = (target: object, method: string, params?: Record<string, unknown>) => Promise<unknown>;
/** Commands that need another answer than the ones above. */
function chromeAnswers(answer: (method: string, params?: Record<string, unknown>) => unknown) {
  const debug = chrome.debugger as unknown as { sendCommand: Send };
  const { sendCommand } = debug;
  debug.sendCommand = async (target, method, params) => (await answer(method, params)) ?? sendCommand(target, method, params);
}

test('a mock answers for the site it was allowed on, and for no other page of the tab', async () => {
  const { call, tabId, go, answerTo } = await browser();
  await call('network_intercept', { tabId, action: 'add', urlPattern: '*', body: 'mine' });
  assert.equal((await answerTo('https://cdn.example/app.js')).did, 'fulfillRequest', 'a page also loads from elsewhere');
  assert.equal((await answerTo(A, { resourceType: 'Document' })).did, 'fulfillRequest');
  assert.equal((await answerTo(B, { resourceType: 'Document' })).did, 'continueRequest', 'the next page itself');
  await go(B);
  assert.equal((await answerTo(`${B}app.js`)).did, 'continueRequest');
  assert.equal((await answerTo('https://cdn.example/app.js')).did, 'continueRequest');
  await go(`${A}again`);
  assert.equal((await answerTo(`${A}app.js`)).did, 'fulfillRequest');
});

test('extra headers go out from the pages of the site they were allowed on', async () => {
  const { call, tabId, go, answerTo, commands } = await browser();
  await call('network_intercept', { tabId, action: 'set_extra_headers', headers: { Authorization: 'Bearer x', 'X-Mode': 'test' } });
  const own = { Accept: '*/*' };
  assert.deepEqual(await answerTo(`${A}api`, { headers: own }), { did: 'continueRequest', headers: { ...own, Authorization: 'Bearer x', 'X-Mode': 'test' } });
  // Chrome does not take them over to the address a server sends the request to.
  assert.deepEqual(await answerTo(B, { resourceType: 'Document', headers: own }), { did: 'continueRequest', headers: undefined });
  await go(B);
  assert.deepEqual(await answerTo(`${B}api`, { headers: own }), { did: 'continueRequest', headers: undefined });
  assert.ok(!commands.some((c) => c.method === 'Network.setExtraHTTPHeaders'));

  const { extraHeaders, extraHeadersSite } = await call('network_intercept', { tabId, action: 'list' });
  assert.deepEqual([extraHeaders, extraHeadersSite], [{ Authorization: '[REDACTED]', 'X-Mode': 'test' }, 'a.example']);
});

test('requests are held only while there is a mock or a header', async () => {
  const { call, tabId, commands } = await browser();
  const { routeId } = await call('network_intercept', { tabId, action: 'block', urlPattern: 'ads' });
  await call('network_intercept', { tabId, action: 'set_extra_headers', headers: { 'X-Mode': 'test' } });
  const holds = () => commands.findLast((c) => /^Fetch\.(?:en|dis)able$/.test(c.method))?.method;
  await call('network_intercept', { tabId, action: 'remove', routeId });
  assert.equal(holds(), 'Fetch.enable');
  await call('network_intercept', { tabId, action: 'clear_extra_headers' });
  assert.equal(holds(), 'Fetch.disable');
  await call('network_intercept', { tabId, action: 'block', urlPattern: 'ads' });
  await call('network_intercept', { tabId, action: 'set_extra_headers', headers: {} });
  assert.equal(holds(), 'Fetch.enable');
});

test('a mock or a header needs a page first: a blank one has no site to allow it for', async () => {
  const { call, questions } = await browser();
  const { createdTabId: tabId } = await call('tabs_create_mcp');
  for (const args of [{ action: 'add', urlPattern: '*' }, { action: 'block', urlPattern: '*' }, { action: 'set_extra_headers', headers: { a: 'b' } }]) {
    await assert.rejects(call('network_intercept', { tabId, ...args }), /Open the page first/);
  }
  assert.equal(questions.length, 0);
});

/** Whether code that was handed to Chrome does its work in a page at this address, or in a frame of a page there. */
function runsAt(source: string, address: string, { top, origin = new URL(address).origin }: { top?: string; origin?: string } = {}) {
  const seen: unknown[] = [];
  const page = { location: { href: address, hostname: new URL(address).hostname, ancestorOrigins: top ? { 0: top, length: 1, [Symbol.iterator]: Array.prototype[Symbol.iterator] } : [] }, origin, URL, seen, console: { log: (...a: unknown[]) => seen.push(a) } };
  vm.runInNewContext(source, page);
  return seen.length > 0;
}

test('an initScript runs on the site it was allowed for, whoever opens the next page', async () => {
  const { call, tabId, commands } = await browser();
  const { initScript } = await call('navigate', { tabId, url: `${A}x`, initScript: '"use strict"; seen.push(1) // done' });
  assert.equal((initScript as { site: string }).site, 'a.example');
  const source = String(commands.find((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument')?.params.source);
  assert.deepEqual(
    [A, 'https://www.a.example/', B, 'https://a.example.evil.example/', 'https://sub.a.example/'].map((url) => runsAt(source, url)),
    [true, true, false, false, false]
  );
  // A frame belongs to the page it is in.
  assert.equal(runsAt(source, 'about:blank', { top: 'https://a.example', origin: 'https://a.example' }), true);
  assert.equal(runsAt(source, 'https://widget.example/', { top: 'https://a.example' }), true);
  assert.equal(runsAt(source, A, { top: 'https://b.example' }), false);
});

test('an initScript cannot end the check it stands in', async () => {
  const { call, tabId, commands } = await browser();
  const errorOf = (source: string) => { try { new vm.Script(source); return undefined; } catch (err) { return { exceptionDetails: { exception: { description: String(err) } } }; } };
  chromeAnswers((method, params) => (method === 'Runtime.compileScript' ? (errorOf(String(params?.expression)) ?? {}) : undefined));
  await assert.rejects(call('navigate', { tabId, url: `${A}x`, initScript: '} seen.push(1); {' }), /initScript cannot run: SyntaxError/);
  assert.ok(!commands.some((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument'));
});

test('a logpoint logs on the site it was allowed for', async () => {
  const { call, tabId, commands } = await browser();
  for (const condition of [undefined, 'true']) {
    commands.length = 0;
    const { logpoint } = await call('set_logpoints', { tabId, action: 'add', urlPattern: 'app.js', lineNumber: 1, expression: 'location', condition });
    assert.equal((logpoint as { site: string }).site, 'a.example');
    const code = String(commands.find((c) => c.method === 'Debugger.setBreakpointByUrl')?.params.condition);
    assert.deepEqual([A, B].map((url) => runsAt(code, url)), [true, false]);
  }
});

test('an address that leads to a new site asks once, like that site itself', async () => {
  const { go, questions, call } = await browser('deny');
  await assert.rejects(go(`${A}to-new`), /DomainTransitionPausedError.*'new\.example'/);
  assert.deepEqual(questions.map((q) => q.summary), ['Domain transition: a.example → new.example']);
  await assert.rejects(call('tabs_create_mcp', { url: `${A}to-new` }), /DomainTransitionPausedError/);
  assert.equal(questions.length, 2);

  const plain = await browser('allow_once');
  await plain.go('https://new.example/');
  await plain.go('https://shop.example/');
  assert.equal(plain.questions.length, 2, 'one question for each address, and www is the same site');
});

test('going back to a site nobody has allowed asks as well', async () => {
  const { call, tabId, questions, fake } = await browser('deny');
  chromeAnswers((method) => {
    if (method === 'Page.getNavigationHistory') return { currentIndex: 1, entries: [{ id: 1, url: 'https://person.example/' }, { id: 2, url: A }] };
    if (method === 'Page.navigateToHistoryEntry') return fake.tabs.update(tabId, { url: 'https://person.example/' });
    return undefined;
  });
  await assert.rejects(call('navigate', { tabId, url: 'back' }), /DomainTransitionPausedError/);
  assert.equal(questions.length, 1);
});

test('www is the same site for every rule', async () => {
  const { go, questions, permissions } = await browser('deny', ['a.example', 'www.b.example']);
  await go('https://www.a.example/');
  await go(B);
  assert.equal(questions.length, 0);
  await permissions.saveSettings({ blockedDomains: ['a.example', 'www.b.example/admin'] });
  await assert.rejects(go('https://www.a.example/'), /is blocked/);
  await assert.rejects(go(`${B}admin/x`), /is blocked/);
  assert.ok(permissions.getProtectedExcludeMatchPatterns().includes('*://www.a.example/*'));
  assert.ok(permissions.getProtectedExcludeMatchPatterns().includes('*://b.example/admin'));
});

test('a closed site tells neither its title nor its address, whatever led there', async () => {
  const { call, go, tabId } = await browser();
  const secret = /ann@mail|google\.com\/mail/;
  await assert.rejects(go(`${A}to-mail`), (err: Error) => /DomainTransitionBlockedError/.test(err.message) && !secret.test(err.message));
  await assert.rejects(call('tabs_create_mcp', { url: `${A}to-mail` }), (err: Error) => /DomainTransitionBlockedError/.test(err.message) && !secret.test(err.message));
  const context = await call<{ tabs: { tabId: number; closedSite?: boolean }[] }>('tabs_context_mcp');
  assert.doesNotMatch(JSON.stringify(context), secret);
  assert.equal(context.tabs.find((tab) => tab.tabId === tabId)?.closedSite, true);
  for (const args of [{ action: 'rename', name: 'x' }, { action: 'list' }]) {
    assert.doesNotMatch(JSON.stringify(await call('tabs_manage_mcp', args).catch((err: Error) => err.message)), secret);
  }
});

test('no picture of a closed site: neither after a failed step nor in a GIF', async () => {
  Object.assign(globalThis, { createImageBitmap: async () => ({ width: 1, height: 1, close() {} }) });
  const { call, tabId, commands } = await browser();
  await call('gif_creator', { tabId, action: 'start_recording' });
  commands.length = 0;
  const out = await call('browser_batch', { tabId, steps: [{ tool: 'navigate', arguments: { url: `${A}to-mail` } }] });
  assert.deepEqual(commands.filter((c) => c.method === 'Page.captureScreenshot'), []);
  assert.equal(out.failureScreenshot, undefined);
  assert.doesNotMatch(JSON.stringify(out), /ann@mail|google\.com\/mail/);
});
