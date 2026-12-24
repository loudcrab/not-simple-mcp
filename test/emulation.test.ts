import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser, type Options } from './sites.ts';
import { openPage } from './page.ts';

async function browser(debug?: Options['debug']) {
  const env = openBrowser({ sites: () => '<title>Shop</title>', debug });
  const tabId = await env.openTab('https://shop.example/');
  const emulate = (args: object) => env.call<{ applied: string[] }>('emulate_environment', { tabId, ...args });
  const sent = (method: string) => env.commands.filter((c) => c.method === method).map((c) => c.params);
  return { ...env, tabId, emulate, sent };
}

/** A page whose clock and language follow the overrides, or do not. */
function clock({ obeys = true } = {}): NonNullable<Options['debug']> {
  let timeZone = 'UTC';
  let locale = 'en-US';
  return (method, params) => {
    if (method === 'Emulation.setTimezoneOverride' && obeys) timeZone = (params.timezoneId as string) || 'UTC';
    if (method === 'Emulation.setLocaleOverride' && obeys) locale = (params.locale as string) || 'en-US';
    if (method !== 'Runtime.evaluate') return {};
    const intl = { DateTimeFormat: () => new Intl.DateTimeFormat(locale, { timeZone }) };
    class PageDate extends Date {
      override toLocaleString(as?: string) {
        return super.toLocaleString(as ?? locale, { timeZone });
      }
    }
    return { result: { value: new Function('Intl', 'Date', `return ${params.expression}`)(intl, PageDate) } };
  };
}

test('a time zone and a language that Chrome refused or the page did not take are errors', async () => {
  const refusing = await browser((method) => {
    if (method === 'Emulation.setTimezoneOverride') throw new Error('Timezone override is already in effect');
    if (method === 'Emulation.setLocaleOverride') throw new Error('Another locale override is already in effect');
    return {};
  });
  await assert.rejects(refusing.emulate({ timezone: 'Asia/Tokyo' }), /already in effect/);
  await assert.rejects(refusing.emulate({ locale: 'de-DE' }), /already in effect/);

  const deaf = await browser(clock({ obeys: false }));
  await assert.rejects(deaf.emulate({ timezone: 'Asia/Tokyo' }), /Asia\/Tokyo/);
  await assert.rejects(deaf.emulate({ locale: 'de-DE' }), /de-DE/);
  for (const wrong of [{ timezone: 'Mars/Base' }, { locale: 'no such' }, { locale: 'qq-QQ' }]) {
    deaf.commands.length = 0;
    await assert.rejects(deaf.emulate(wrong), (err: Error) => err.name === 'InvalidArgsError', JSON.stringify(wrong));
    assert.equal(deaf.sent('Emulation.setTimezoneOverride').length + deaf.sent('Emulation.setLocaleOverride').length, 0);
  }

  const good = await browser(clock());
  const { applied } = await good.emulate({ timezone: 'Asia/Tokyo', locale: 'de_DE', userAgent: 'Bot/1' });
  assert.deepEqual(applied.map((a) => a.split(/[= ]/)[0]), ['tz', 'locale', 'userAgent']);
  // The language of the page and of its requests comes with the user agent.
  assert.deepEqual(good.sent('Emulation.setUserAgentOverride'), [{ userAgent: 'Bot/1', acceptLanguage: 'de-DE' }]);
});

test('a setting that is not applied is named instead of being skipped', async () => {
  const { emulate, sent } = await browser();
  await assert.rejects(emulate({ network: '5g' }), /5g|network/);
  await assert.rejects(emulate({ preset: 'watch' }), /watch|preset/);
  await assert.rejects(emulate({ cpuThrottlingRate: 0.5 }), /cpuThrottlingRate/);
  await assert.rejects(emulate({ geolocation: { latitude: 1 } }), /longitude/);
  await assert.rejects(emulate({}), /nothing to emulate/i);

  assert.deepEqual((await emulate({ cpuThrottlingRate: '4', mobile: null, reducedMotion: null, locale: null })).applied, ['cpu=4x']);
  assert.deepEqual(sent('Emulation.setCPUThrottlingRate'), [{ rate: 4 }]);
  await emulate({ width: 390 });
  assert.deepEqual(sent('Emulation.setDeviceMetricsOverride'), [{ width: 390, height: 0, deviceScaleFactor: 1, mobile: false }]);
  await emulate({ reducedMotion: false });
  assert.deepEqual(sent('Emulation.setEmulatedMedia'), [{ features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }]);
});

test('reset takes everything back, and says when it could not', async () => {
  const { emulate, sent } = await browser();
  await emulate({ preset: 'reset' });
  assert.deepEqual(sent('Emulation.setTimezoneOverride'), [{ timezoneId: '' }]);
  assert.deepEqual(sent('Emulation.setLocaleOverride'), [{ locale: '' }]);
  assert.deepEqual(sent('Emulation.setUserAgentOverride'), [{ userAgent: '' }]);
  const broken = await browser((method) => {
    if (method === 'Emulation.setCPUThrottlingRate') throw new Error('no such agent');
    return {};
  });
  await assert.rejects(broken.emulate({ preset: 'reset' }), /setCPUThrottlingRate.*no such agent/);
  assert.equal(broken.sent('Emulation.setLocaleOverride').length, 1);
});

/** Chrome does not give the heap profiler and the memory domain to extensions. */
function memory(objects: unknown[] = []): NonNullable<Options['debug']> {
  return (method, params) => {
    if (/^(HeapProfiler|Memory)\./.test(method)) throw new Error(`{"code":-32601,"message":"'${method}' wasn't found"}`);
    if (method === 'Performance.getMetrics') return { metrics: [{ name: 'JSHeapUsedSize', value: 2 ** 21 }, { name: 'Nodes', value: 7 }] };
    if (method === 'Runtime.evaluate') return { result: { objectId: 'prototype' } };
    if (method === 'Runtime.queryObjects') return { objects: { objectId: 'found' } };
    if (method !== 'Runtime.callFunctionOn') return {};
    const args = (params.arguments as { objectId?: string; value?: unknown }[] | undefined)?.map((a) => (a.objectId ? objects : a.value)) ?? [];
    return { result: { value: new Function('self', 'args', `return (${params.functionDeclaration}).apply(self, args)`)(objects, args) } };
  };
}

test('garbage is collected and memory is counted without the heap profiler', async () => {
  const env = await browser(memory([{ a: 1 }, { a: 2 }]));
  const { tabId, call, sent } = env;
  const gc = await call<{ current: { usedHeapMB: number; nodes: number } }>('memory_diagnostics', { tabId, action: 'gc' });
  assert.deepEqual([gc.current.usedHeapMB, gc.current.nodes], [2, 7]);
  assert.equal(sent('Runtime.queryObjects').length, 1);
  assert.equal(sent('Runtime.releaseObjectGroup').length, 1);
  const { liveInstances } = await call('memory_diagnostics', { tabId, action: 'count_instances', className: 'Cart' });
  assert.equal(liveInstances, 2);
  await assert.rejects(call('memory_diagnostics', { tabId, action: 'heap_retainers' }), /detached_dom/);
});

test('elements that left the page and are still held are found', async () => {
  const { document } = openPage('<main id="app"><p>on the page</p></main><template><b>stencil</b></template>');
  Object.assign(globalThis, { document });
  const menu = document.createElement('ul');
  menu.id = 'menu';
  menu.className = 'open wide';
  menu.innerHTML = '<li>one</li><li>two</li>';
  const parsed = new (document.defaultView as unknown as { DOMParser: typeof DOMParser }).DOMParser().parseFromString('<i></i>', 'text/html');
  const nodes = [
    document.querySelector('main'),
    menu,
    menu.querySelector('li'),
    document.createElement('span'),
    document.querySelector('template')?.content.firstChild,
    parsed.querySelector('i'),
    // A page may put anything on the way of the list.
    Object.create(Object.getPrototypeOf(menu), { isConnected: { value: false }, ownerDocument: { value: document }, getRootNode: { value: () => ({}) } }),
    Object.defineProperties(document.createElement('form'), { id: { value: document.createElement('input') }, classList: { value: document.createElement('input') } }),
    Object.getPrototypeOf(menu),
  ];
  const { tabId, call } = await browser(memory(nodes));
  // tsx keeps function names through a helper that does not exist inside a page.
  Object.assign(globalThis, { document, __name: (f: unknown) => f });
  const found = await call<{ detachedDomCount: number; trees: object[] }>('memory_diagnostics', { tabId, action: 'detached_dom' });
  assert.deepEqual(found.trees, [
    { element: 'ul#menu.open.wide', nodes: 5, heldByScripts: 2 },
    { element: 'span', nodes: 1, heldByScripts: 1 },
    { element: 'form', nodes: 1, heldByScripts: 1 },
  ]);
  assert.equal(found.detachedDomCount, 7);
  const only = await call<{ trees: object[] }>('memory_diagnostics', { tabId, action: 'detached_dom', targetFilter: 'MENU' });
  assert.equal(only.trees.length, 1);
});

test('what an earlier call has set stays when a later one sets something else', async () => {
  const agentFirst = await browser(clock());
  await agentFirst.emulate({ userAgent: 'Bot/1' });
  await agentFirst.emulate({ locale: 'de-DE' });
  assert.deepEqual(agentFirst.sent('Emulation.setUserAgentOverride').at(-1), { userAgent: 'Bot/1', acceptLanguage: 'de-DE' });

  const languageFirst = await browser(clock());
  await languageFirst.emulate({ locale: 'de-DE' });
  await languageFirst.emulate({ userAgent: 'Bot/1' });
  await languageFirst.emulate({ userAgent: 'Bot/2' });
  assert.deepEqual(languageFirst.sent('Emulation.setUserAgentOverride').at(-1), { userAgent: 'Bot/2', acceptLanguage: 'de-DE' });

  const media = await browser();
  await media.emulate({ colorScheme: 'dark' });
  await media.emulate({ reducedMotion: true });
  await media.emulate({ colorScheme: 'light' });
  assert.deepEqual(media.sent('Emulation.setEmulatedMedia').at(-1), {
    features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }],
  });
});

test('nothing of before comes back after a reset, a reset that Chrome refused in part, or the end of the debugger', async () => {
  let refusing = false;
  const answers = clock();
  const ends: [string, (env: Awaited<ReturnType<typeof browser>>) => Promise<unknown>][] = [
    ['reset', ({ emulate }) => emulate({ preset: 'reset' })],
    ['refused reset', async ({ emulate }) => {
      refusing = true;
      await assert.rejects(emulate({ preset: 'reset' }), /setCPUThrottlingRate/);
      refusing = false;
    }],
    ['debugger gone', async (env) => {
      await env.fire('debugger.onDetach', { tabId: env.tabId }, 'canceled_by_user');
      env.attached.delete(env.tabId);
    }],
  ];
  for (const [name, end] of ends) {
    const env = await browser((method, params, tabId) => {
      if (refusing && method === 'Emulation.setCPUThrottlingRate') throw new Error('refused');
      return answers(method, params, tabId);
    });
    await env.emulate({ userAgent: 'Bot/1', colorScheme: 'dark' });
    await end(env);
    await env.emulate({ locale: 'de-DE', reducedMotion: true });
    assert.deepEqual(env.sent('Emulation.setUserAgentOverride').at(-1), { userAgent: '', acceptLanguage: 'de-DE' }, name);
    assert.deepEqual(env.sent('Emulation.setEmulatedMedia').at(-1), { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, name);
  }
});

test('an error of a call that has set something says what', async () => {
  const wrong: [object, RegExp][] = [
    [{ timezone: 'Berlin' }, /'Berlin' is not known/],
    [{ cpuThrottlingRate: 0.5 }, /cpuThrottlingRate/],
    [{ geolocation: { latitude: 5 } }, /longitude/],
    [{ locale: 'zz_' }, /'zz-' is not known/],
    [{ userAgent: 'Bot/1' }, /refused by Chrome/],
  ];
  for (const [setting, reason] of wrong) {
    const { emulate } = await browser((method) => {
      if (method === 'Emulation.setUserAgentOverride') throw new Error('refused by Chrome');
      return method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { zoom: 1 } } : {};
    });
    const error: Error = await emulate({ preset: 'mobile', network: 'slow_3g', ...setting }).then(() => assert.fail(JSON.stringify(setting)), (e) => e);
    assert.match(error.message, reason);
    assert.match(error.message, /Already set: viewport=390x844@3x, network=slow_3g\./, JSON.stringify(setting));
  }
  // The screen is there as soon as Chrome has taken it, also when the zoom could not be read.
  const blind = await browser((method) => {
    if (method === 'Page.getLayoutMetrics') throw new Error('no metrics');
    return {};
  });
  await assert.rejects(blind.emulate({ preset: 'mobile' }), /no metrics.*Already set: viewport=390x844@3x/);
  const nothing: Error = await blind.emulate({ timezone: 'Berlin' }).then(() => assert.fail(), (e) => e);
  assert.doesNotMatch(nothing.message, /Already set/);
});

test('what Chrome has dropped in the middle of a call does not come back, and the answer names only what is set', async () => {
  let isLost = false;
  const answers = clock();
  const { emulate, sent } = await browser((method, params, tabId) => {
    if (method === 'Emulation.setLocaleOverride' && isLost) {
      isLost = false;
      throw new Error('Debugger is not attached to the tab with id: 1.');
    }
    return answers(method, params, tabId);
  });
  await emulate({ userAgent: 'Bot/1', colorScheme: 'dark' });
  isLost = true;
  const out = await emulate({ network: 'slow_3g', locale: 'de-DE' });
  assert.match(JSON.stringify(out), /No longer set.*emulation/);
  assert.deepEqual(out.applied.map((a) => a.split('=')[0]), ['locale', 'navigator.language and Accept-Language']);
  assert.deepEqual(sent('Emulation.setUserAgentOverride').at(-1), { userAgent: '', acceptLanguage: 'de-DE' });
  await emulate({ reducedMotion: true });
  assert.deepEqual(sent('Emulation.setEmulatedMedia').at(-1), { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
});

test('an error names only what is really set', async () => {
  const answers = clock();
  const refusing = await browser((method, params, tabId) => {
    if (method === 'Emulation.setUserAgentOverride') throw new Error('refused by Chrome');
    return answers(method, params, tabId);
  });
  for (const args of [{ locale: 'de-DE' }, { locale: 'de-DE', userAgent: 'Bot/1' }]) await assert.rejects(refusing.emulate(args), /refused by Chrome\. Already set: locale=de-DE\.$/);

  // The debugger leaves and cannot come back: with it everything of this call is gone.
  const gone = await browser((method) => {
    if (method === 'Emulation.setCPUThrottlingRate') throw new Error('Debugger is not attached to the tab with id: 1.');
    return {};
  });
  const error: Error = await gone.emulate({ network: 'slow_3g', cpuThrottlingRate: 4 }).then(() => assert.fail(), (e) => e);
  assert.doesNotMatch(error.message, /Already set/);
});

test('a reset together with other settings sets them afterwards', async () => {
  const { emulate, commands } = await browser(clock());
  await emulate({ colorScheme: 'dark', network: 'slow_3g' });
  commands.length = 0;
  const { applied, ...out } = await emulate({ preset: 'reset', timezone: 'Asia/Tokyo', colorScheme: 'light' });
  assert.equal((out as { reset?: boolean }).reset, true);
  assert.deepEqual(applied.map((a) => a.split('=')[0]), ['media', 'tz']);
  const last = (method: string) => commands.findLast((c) => c.method === method)?.params;
  assert.deepEqual(last('Emulation.setTimezoneOverride'), { timezoneId: 'Asia/Tokyo' });
  assert.deepEqual(last('Emulation.setEmulatedMedia'), { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  assert.equal((last('Network.emulateNetworkConditions') as { latency: number }).latency, 0);
  assert.equal((await emulate({ preset: 'reset' })).applied, undefined);
  await assert.rejects(emulate({ preset: 'reset', timezone: 'Mars/Base' }), /Mars\/Base.*was reset/);
});

test('reset succeeds when Chrome restricts timezone and locale overrides to trusted clients, and explicit calls explain it plainly', async () => {
  let failCpu = false;
  const { emulate, sent } = await browser((method) => {
    if (method === 'Emulation.setTimezoneOverride') {
      throw new Error('{"code":-32000,"message":"Timezone override is only available to trusted clients"}');
    }
    if (method === 'Emulation.setLocaleOverride') {
      throw new Error('{"code":-32000,"message":"Locale override is only available to trusted clients"}');
    }
    if (failCpu && method === 'Emulation.setCPUThrottlingRate') {
      throw new Error('no such agent');
    }
    return {};
  });

  await emulate({ colorScheme: 'dark', userAgent: 'Bot/1' });
  const resetRes = (await emulate({ preset: 'reset' })) as { reset?: boolean; applied?: string[] };
  assert.equal(resetRes.reset, true);
  assert.equal(resetRes.applied, undefined);
  assert.deepEqual(sent('Emulation.setUserAgentOverride').at(-1), { userAgent: '' });
  assert.deepEqual(sent('Emulation.setEmulatedMedia').at(-1), { features: [] });

  // Prior settings must not come back after the reset.
  await emulate({ reducedMotion: true });
  assert.deepEqual(sent('Emulation.setEmulatedMedia').at(-1), {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });

  // Combining reset with another supported setting succeeds.
  const combo = (await emulate({ preset: 'reset', colorScheme: 'light' })) as { reset?: boolean; applied?: string[] };
  assert.equal(combo.reset, true);
  assert.deepEqual(combo.applied?.map((a) => a.split('=')[0]), ['media']);

  // Explicit timezone and locale fail with a clear explanation that this Chrome refuses them to extensions.
  await assert.rejects(emulate({ timezone: 'Asia/Tokyo' }), /Chrome does not allow extensions.*timezone/i);
  const uaBeforeLocale = sent('Emulation.setUserAgentOverride').length;
  await assert.rejects(emulate({ locale: 'de-DE' }), /Chrome does not allow extensions.*locale/i);
  assert.equal(sent('Emulation.setUserAgentOverride').length, uaBeforeLocale);

  // Another reset failure still rejects and only reports the real failure.
  failCpu = true;
  const err: Error = await emulate({ preset: 'reset' }).then(() => assert.fail(), (e) => e);
  assert.match(err.message, /setCPUThrottlingRate.*no such agent/);
  assert.doesNotMatch(err.message, /setTimezoneOverride|setLocaleOverride/);
});
