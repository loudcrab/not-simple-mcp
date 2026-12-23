import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser } from './sites.ts';

const SHOP = 'https://shop.example/';

async function shop() {
  const env = openBrowser({ sites: () => '<title>Shop</title>' });
  await env.permissions.saveSettings({ enableInteractiveTabUi: true });
  const tabId = await env.openTab(SHOP);
  const answerTo = async (path: string) => {
    env.commands.length = 0;
    env.emit(tabId, 'Fetch.requestPaused', { requestId: 'p', request: { url: SHOP + path, method: 'GET' } });
    await new Promise((r) => setImmediate(r));
    return env.commands[0].method.replace('Fetch.', '');
  };
  const routes = async () => ((await env.call('network_intercept', { tabId, action: 'list' })).routes as { id: string }[]).map((r) => r.id);
  return { ...env, tabId, answerTo, routes };
}

test('the answers of a mock switcher end when it is dismissed', async () => {
  for (const close of ['tool', 'switched off'] as const) {
    const { call, tabId, tabUi, answerTo, routes } = await shop();
    const own = await call('network_intercept', { tabId, action: 'block', urlPattern: 'ads' });
    await call('tab_ui_overlay', { tabId, action: 'mock_switcher', applyPresetId: 'server_500' });
    assert.equal(await answerTo('api/cart'), 'fulfillRequest');

    await call('tab_ui_overlay', { tabId, action: 'dismiss', target: 'progress' });
    assert.equal(await answerTo('api/cart'), 'fulfillRequest', 'closing another overlay keeps the mock');

    if (close === 'tool') await call('tab_ui_overlay', { tabId, action: 'dismiss' });
    else await tabUi.cancelAll('disabled_by_user');
    assert.equal(await answerTo('api/cart'), 'continueRequest', close);
    assert.deepEqual(await routes(), [own.routeId], 'the routes of the agent stay');

    // A new switcher starts without a mock.
    const shown = await call('tab_ui_overlay', { tabId, action: 'mock_switcher' });
    assert.equal(shown.activePresetId, '__live__');
  }
});

test('a switcher dismissed while the agent waits reports that nothing is mocked', async () => {
  const { call, tabId, tabUi, answerTo } = await shop();
  const waiting = call('tab_ui_overlay', { tabId, action: 'mock_switcher', applyPresetId: 'server_500', blocking: true, focusTab: false });
  while (!tabUi.handleGetState(tabId).mockSwitcher?.activeRoutes.length) await new Promise((r) => setImmediate(r));
  await tabUi.dismiss(tabId, 'mock_switcher');
  const { status, activePresetId, activeRoutes } = await waiting;
  assert.deepEqual({ status, activePresetId, activeRoutes }, { status: 'dismissed', activePresetId: '__live__', activeRoutes: [] });
  assert.equal(await answerTo('api/cart'), 'continueRequest');
});

test('answers that an agent puts into a switcher are asked about like any other mock', async () => {
  const env = openBrowser({ sites: () => '<title>Shop</title>', answer: () => 'deny' });
  await env.permissions.saveSettings({ enableInteractiveTabUi: true, allowedDomains: ['shop.example', 'chase.com'] });
  const tabId = await env.openTab(SHOP);
  const show = (args: object) => env.call('tab_ui_overlay', { tabId, action: 'mock_switcher', ...args });
  const presets = [{ id: 'p', label: 'P', routes: [{ urlPattern: '*cart*', routeAction: 'fulfill', body: '<b>free</b>' }] }];

  await assert.rejects(show({ presets, applyPresetId: 'p' }), /PermissionDenied/);
  await assert.rejects(show({ presets }), /PermissionDenied/, 'the person who presses it sees its label only');
  await assert.rejects(show({ applyPresetId: 'server_500' }), /PermissionDenied/);
  assert.deepEqual(env.questions.map((q) => [q.toolName, q.summary]), [
    ['tab_ui_overlay', 'Intercept/mock network (fulfill: *cart*)'],
    ['tab_ui_overlay', 'Intercept/mock network (fulfill: *cart*)'],
    ['tab_ui_overlay', 'Intercept/mock network (fulfill: *api*)'],
  ]);
  assert.match(env.questions[0].detailPreview, /<b>free<\/b>/);
  assert.equal(env.commands.some((c) => c.method === 'Fetch.enable'), false);

  // The ready-made ones wait for the person's click and say what they do.
  assert.equal((await show({})).status, 'shown');
  assert.equal(env.questions.length, 3);
});
