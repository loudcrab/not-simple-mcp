import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { SecuritySettings } from '../extension-src/shared/messages.ts';
import { openExtensionPage } from './extension-page.ts';
import { settle, startWorker } from './worker.ts';

const readJson = (file: string) => JSON.parse(readFileSync(`extension-src/${file}`, 'utf8'));
const schema = readJson(readJson('manifest.json').storage.managed_schema) as { type: string; properties: Record<string, { type: string; enum?: string[] }> };
const switches = Object.keys(schema.properties).filter((key) => schema.properties[key].type === 'boolean') as (keyof SecuritySettings)[];

const registered: chrome.userScripts.RegisteredUserScript[] = [];
/** The rules were there before the extension started, and the person had chosen the loosest mode. */
const { ask, call, answer, questions, areas, fire, tabs } = await startWorker(({ fake, areas: stored }) => {
  stored.managed.minimumPreset = 'strict_ask';
  stored.local.nsmSecuritySettings = { preset: 'autopilot', blockedDomains: ['own.example'] };
  Object.assign(fake, {
    userScripts: { getScripts: async () => [], configureWorld: async () => {}, unregister: async () => {}, register: async (list: typeof registered) => void registered.push(...list) },
  });
});

interface State {
  securitySettings: SecuritySettings;
  permissionMode: string;
  [field: string]: unknown;
}
const state = async () => (await ask({ type: 'UI_GET_STATE' })) as State;
const administratorSets = async (rules: object) => {
  areas.managed = rules as typeof areas.managed;
  await fire('storage.onChanged', {}, 'managed');
};
const personSets = (settings: Partial<SecuritySettings>) => ask({ type: 'UI_UPDATE_SECURITY', settings });

test('the rules count from the start', async () => {
  assert.equal((await state()).permissionMode, 'strict_ask');
  const call1 = call('early', 'tabs_create_mcp', { url: 'https://a.example/' });
  assert.equal((await answer('allow_once')).toolName, 'navigate');
  await call1;
});

test('every switch can be locked on its strict side and never on the loose one', async () => {
  assert.equal(switches.length, 13);
  for (const key of switches) {
    const strict = !['allowFileUrls', 'enableInteractiveTabUi'].includes(key);
    await administratorSets({ [key]: strict });
    await personSets({ [key]: !strict });
    assert.equal((await state()).securitySettings[key], strict, `${key} is locked`);
    await administratorSets({ [key]: !strict });
    await personSets({ [key]: strict });
    assert.equal((await state()).securitySettings[key], strict, `${key} is not loosened`);
    await personSets({ [key]: !strict });
    assert.equal((await state()).securitySettings[key], !strict, `${key} is the person's again`);
    await personSets({ [key]: strict });
  }
});

test('a mode that is too loose cannot be chosen, and a locked question is asked in every mode', async () => {
  await administratorSets({});
  await personSets({ preset: 'autopilot' });
  const { createdTabId: tabId } = await call('me', 'tabs_create_mcp');
  await call('me', 'javascript_tool', { tabId, text: '1' });

  await administratorSets({ confirmJsExecution: true });
  assert.equal((await state()).permissionMode, 'smart_guard');
  const run = call('me', 'javascript_tool', { tabId, text: '1' });
  assert.equal((await answer('deny')).toolName, 'javascript_tool');
  await assert.rejects(run, /User denied/);

  for (const message of [{ type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' }, { type: 'UI_UPDATE_SECURITY', settings: { preset: 'autopilot' } }]) {
    assert.match(String((await ask(message)).error), /administrator does not allow/);
  }
  assert.equal((await state()).permissionMode, 'smart_guard');
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'strict_ask' });
  await administratorSets({ minimumPreset: 'smart_guard' });
  assert.equal((await state()).permissionMode, 'strict_ask', 'a stricter choice stays');
  await administratorSets({ allowFileUrls: false });
  await personSets({ preset: 'autopilot' });
  assert.equal((await state()).permissionMode, 'autopilot', 'a rule that asks nothing leaves the modes alone');
});

test('a blocked site stays blocked whatever the person allowed, and the own list stays apart', async () => {
  await personSets({ preset: 'autopilot', blockedDomains: ['own.example'], allowedDomains: ['work.example'] });
  await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'create', name: 'everywhere', matches: ['*://*/*'], code: '1' } });
  registered.length = 0;
  const { createdTabId: tabId } = await call('me', 'tabs_create_mcp', { url: 'https://work.example/' });
  await administratorSets({ blockedDomains: [' Work.Example ', 'docs.example/Private'] });

  for (const url of ['https://work.example/', 'https://docs.example/Private/1', 'https://own.example/']) {
    await assert.rejects(call('me', 'navigate', { tabId, url }), /SecurityBlockedError/, url);
  }
  await assert.rejects(call('me', 'read_page', { tabId }), /SecurityBlockedError/, 'also in a tab that is open there');
  assert.ok(registered.at(-1)?.excludeMatches?.includes('*://work.example/*'), 'userscripts are kept off it at once');

  await personSets({ blockedDomains: ['own.example', 'other.example'] });
  await assert.rejects(call('me', 'navigate', { tabId, url: 'https://work.example/' }), /SecurityBlockedError/);
  assert.deepEqual((await state()).ownBlockedDomains, ['own.example', 'other.example']);
  assert.deepEqual((areas.local.nsmSecuritySettings as SecuritySettings).blockedDomains, ['own.example', 'other.example']);

  await administratorSets({});
  tabs.get(tabId as number)!.url = 'https://docs.example/';
  await call('me', 'read_console_messages', { tabId });
  assert.deepEqual((await state()).securitySettings.blockedDomains, ['own.example', 'other.example'], 'the rule leaves nothing behind');
});

test('a star in the allowed sites opens nothing that is locked, a site that is named stays open', async () => {
  const own = ['*', '*.com', 'mail.*', '*.binance.com', '*.known.example', 'named.example'];
  await administratorSets({});
  await personSets({ preset: 'smart_guard', allowedDomains: own });
  const visits = async (url: string) => {
    const going = call('me', 'tabs_create_mcp', { url }).then(() => 'open', (err: Error) => (/SecurityBlockedError/.test(err.message) ? 'closed' : 'refused'));
    await settle();
    if (questions().length) await answer('deny');
    return going;
  };
  const MAIL = 'https://mail.google.com/';
  const NEW = 'https://new.com/';
  assert.deepEqual([await visits(MAIL), await visits(NEW)], ['open', 'open'], 'without a lock the star counts');

  await administratorSets({ protectSensitiveSites: true });
  assert.deepEqual([await visits(MAIL), await visits('https://www.binance.com/'), await visits(NEW)], ['closed', 'open', 'open']);
  await administratorSets({ confirmNewDomains: true });
  assert.deepEqual([await visits(MAIL), await visits(NEW), await visits('https://sub.known.example/'), await visits('https://named.example/')], ['refused', 'refused', 'open', 'open']);

  // The list of the person stays as it is, also when a question adds to it.
  assert.deepEqual((await state()).ownAllowedDomains, own);
  const going = call('me', 'tabs_create_mcp', { url: NEW });
  await answer('allow_domain');
  await going;
  assert.deepEqual((areas.local.nsmSecuritySettings as SecuritySettings).allowedDomains, [...own, 'new.com']);
  await administratorSets({});
  await personSets({ preset: 'autopilot', allowedDomains: ['work.example'] });
});

test('a wildcard over a public country suffix does not open locked sites, while a named site under it stays open', async () => {
  const own = ['*.co.uk', '*.com.br', '*.org.uk', '*.bank.co.uk', '*.shop.com.br'];
  await administratorSets({ confirmNewDomains: true });
  await personSets({ preset: 'smart_guard', allowedDomains: own });
  const visits = async (url: string) => {
    const going = call('me', 'tabs_create_mcp', { url }).then(() => 'open', () => 'refused');
    await settle();
    if (questions().length) await answer('deny');
    return going;
  };
  assert.deepEqual(
    [
      await visits('https://evil.co.uk/'),
      await visits('https://evil.com.br/'),
      await visits('https://evil.org.uk/'),
      await visits('https://app.bank.co.uk/'),
      await visits('https://pay.shop.com.br/'),
    ],
    ['refused', 'refused', 'refused', 'open', 'open']
  );
  await administratorSets({});
  await personSets({ preset: 'autopilot', allowedDomains: ['work.example'] });
});

test('a form an agent shows on a page goes away when the rules switch such forms off', async () => {
  await administratorSets({});
  await personSets({ preset: 'autopilot', enableInteractiveTabUi: true });
  const { createdTabId: tabId } = await call('me', 'tabs_create_mcp');
  const form = call('me', 'tab_ui_overlay', { tabId, action: 'ask', title: 'Which one?', fields: [{ id: 'a', type: 'text' }] });
  await settle();
  await administratorSets({ enableInteractiveTabUi: false });
  assert.equal((await form).status, 'disabled_by_user');
  await assert.rejects(call('me', 'tab_ui_overlay', { tabId, action: 'ask', title: 'Again?', fields: [{ id: 'a', type: 'text' }] }), /disabled|turned off|settings/i);
});

test('rules of an unknown shape are ignored', async () => {
  await personSets({ preset: 'autopilot' });
  await administratorSets({ minimumPreset: 'none', confirmJsExecution: 'yes', allowedDomains: ['*'], preset: 'autopilot' });
  assert.equal((await state()).permissionMode, 'autopilot');
  assert.deepEqual((await state()).lockedSettings, { switches: [], presets: [], blockedDomains: [] });
});

test('settings and popup show what is locked and why, and offer nothing that cannot be chosen', async () => {
  await personSets({ preset: 'smart_guard', blockedDomains: ['own.example'], confirmFileUpload: true });
  await administratorSets({ confirmFileUpload: true, enableInteractiveTabUi: false, blockedDomains: ['work.example', '*.mail.example'] });
  const open = (name: string) => openExtensionPage(name, { reply: (message) => ask(message) });

  const options = await open('options');
  await settle();
  const at = (selector: string) => options.document.querySelector(selector) as HTMLInputElement;
  const noteOf = (control: Element) => options.document.getElementById(control.getAttribute('aria-describedby') ?? '')?.textContent;
  for (const [selector, locked] of [['#chk-confirmFileUpload', true], ['#chk-enableInteractiveTabUi', true], ['#chk-confirmJsExecution', false], ['[data-preset=autopilot]', true], ['[data-preset=smart_guard]', false]] as const) {
    assert.equal(at(selector).disabled, locked, selector);
    assert.equal(noteOf(at(selector)), locked ? 'Set by your administrator' : undefined, selector);
  }
  assert.equal(at('#sec-blocklist').value, 'own.example');
  assert.equal(at('#sec-managed-blocklist').textContent?.trim(), 'Also blocked by your administrator: work.example, *.mail.example');
  assert.equal(at('#sec-managed-blocklist').hidden, false);

  const popup = await open('popup');
  const inPopup = (selector: string) => popup.document.querySelector(selector) as HTMLButtonElement;
  assert.deepEqual([inPopup('[data-preset=autopilot]').disabled, inPopup('[data-preset=strict_ask]').disabled, inPopup('#chk-popup-tab-ui').disabled], [true, false, true]);
  assert.equal(inPopup('[data-preset=autopilot]').title, 'Set by your administrator');

  await administratorSets({});
  await popup.tick();
  assert.equal(inPopup('[data-preset=autopilot]').disabled, false);
  assert.match(inPopup('[data-preset=autopilot]').title, /^Asks only before/, 'what the mode does, not who has set it');
  assert.equal(questions().length, 0);
});

test('Chrome accepts the schema', () => {
  // Chrome refuses to load an extension with a keyword it does not know here.
  const known = new Set(['type', 'title', 'description', 'properties', 'items', 'enum']);
  const look = (node: object, isNames = false) => {
    for (const [key, value] of Object.entries(node)) {
      assert.ok(isNames || known.has(key), key);
      if (value && typeof value === 'object' && !Array.isArray(value)) look(value, key === 'properties');
    }
  };
  look(schema);
  assert.equal(schema.type, 'object');
});
