// What the settings say against what a call is really asked. The real service worker, calls as from the hub.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import '../extension-src/shared/i18n.ts';
import type { Schedule } from '../extension-src/background/workflow-manager.ts';
import { SecurityManager } from '../extension-src/background/security-manager.ts';
import { languagePack, openExtensionPage } from './extension-page.ts';
import { settle, startWorker } from './worker.ts';

const { ask, call, answer, questions, addTab, fake, fire } = await startWorker(({ fake }) => {
  Object.assign(fake, {
    bookmarks: { get: async () => [{ id: '7', title: 'Bank', url: 'https://bank.example/' }], remove: async () => {}, create: async () => ({ id: '8' }), search: async () => [] },
    management: { get: async (id: string) => ({ id, name: 'My tool' }), getAll: async () => [] },
    history: { search: async () => [] },
  });
});
const set = (settings: object) => ask({ type: 'UI_UPDATE_SECURITY', settings });
beforeEach(() => set({ preset: 'smart_guard', allowedDomains: ['a.example'], confirmWorkspaceRead: true, confirmJsExecution: true, confirmStorageAccess: true }));

const { LANGUAGES, DICT } = globalThis.NsmI18n;
const inEveryLanguage = (key: string) => Object.keys(LANGUAGES).map((lang) => ({ lang, text: String((languagePack(lang) ?? (DICT as Record<string, Record<string, string>>)[lang])[key]) }));
const openTab = async () => {
  const { createdTabId } = await call('me', 'tabs_create_mcp');
  await fake.tabs.update(createdTabId as number, { url: 'https://a.example/' });
  return createdTabId as number;
};

/** 'asked', or how the call ended without a question. */
async function outcome(tool: string, args: object) {
  const done = call('me', tool, args).then(() => 'done', (err: Error) => err.message);
  for (let i = 0; i < 20 && questions().length === 0; i++) await settle(5);
  if (questions().length === 0) return done;
  await answer('deny');
  await done;
  return 'asked';
}

test('the switch for changes on the network asks about mocks, headers and blocking, and its words name all three', async () => {
  const tabId = await openTab();
  const outcomes = async () => {
    const all: string[] = [];
    for (const args of [{ action: 'add', urlPattern: '*/api/*', responseBody: '{}' }, { action: 'block', urlPattern: '*/ads/*' }, { action: 'set_extra_headers', headers: { 'X-Test': '1' } }]) all.push(await outcome('network_intercept', { tabId, ...args }));
    return all;
  };
  assert.deepEqual(await outcomes(), ['asked', 'asked', 'asked']);
  await set({ confirmNetworkMock: false });
  assert.deepEqual(await outcomes(), ['done', 'done', 'done']);
  await set({ confirmNetworkMock: true });

  const header = /header|заголовк|cabecera|encabezado|en-tête|intestazion|cabeçalho|ヘッダー|헤더|हेडर/i;
  const block = /block|блокир|bloque|bloqué|bloccat|diblokir|ブロック|차단|रोक/i;
  for (const { lang, text } of inEveryLanguage('opt_confirm_net_mock')) for (const word of [header, block]) assert.match(text, word, lang);
});

test('the switch for reading the browser turns off the question about reading, and none about a change', async () => {
  await set({ confirmWorkspaceRead: false });
  const outcomes: Record<string, string> = {};
  for (const args of [{ action: 'list_all_tabs' }, { action: 'search_history', query: 'x' }, { action: 'search_bookmarks', query: 'x' }, {}]) outcomes[args.action ?? 'no action'] = await outcome('chrome_context', args);
  assert.deepEqual(outcomes, { list_all_tabs: 'done', search_history: 'done', search_bookmarks: 'done', 'no action': 'done' });
  for (const args of [{ action: 'delete_bookmark', bookmarkId: '7' }, { action: 'add_bookmark', url: 'https://a.example/' }, { action: 'reload_extension', extensionId: 'abc' }]) assert.equal(await outcome('chrome_context', args), 'asked', args.action);
});

test('the switch for JavaScript names everything it turns the question off for', async () => {
  const tabId = await openTab();
  const { script } = (await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'create', name: 'mine', js: 'void 0', matches: ['*://*/*'] } })).result as { script: { id: string } };
  const calls: [string, object, string][] = [
    ['javascript_tool', { tabId, text: '1' }, 'javascript_tool'],
    ['navigate', { tabId, url: 'https://a.example/', initScript: 'void 0' }, 'initScript'],
    ['set_logpoints', { tabId, action: 'add', urlPattern: 'app.js', lineNumber: 1, expression: '1' }, 'set_logpoints'],
    ['execute_page_tool', { tabId, toolName: 'x' }, 'execute_page_tool'],
    ['userscript_manager', { action: 'create', name: 'x', matches: ['*://*/*'], js: 'void 0' }, 'userscript_manager'],
    ['userscript_manager', { action: 'delete', scriptId: script.id }, 'userscript_manager'],
  ];
  for (const [tool, args] of calls) assert.equal(await outcome(tool, args), 'asked', tool);
  await set({ confirmJsExecution: false });
  for (const [tool, args] of calls) assert.notEqual(await outcome(tool, args), 'asked', tool);
  for (const { lang, text } of inEveryLanguage('opt_confirm_js')) for (const [, , name] of calls) assert.ok(text.includes(name), `${lang}: ${name}`);
});

test('Autopilot asks before it takes or closes a tab of the person, and says so', async () => {
  await set({ preset: 'autopilot' });
  const mail = addTab({ url: 'https://mail.example/', title: 'Mail' }).id as number;
  assert.equal(await outcome('tabs_manage_mcp', { action: 'adopt_tab', tabId: mail }), 'asked');
  const adopting = call('me', 'tabs_manage_mcp', { action: 'adopt_tab', tabId: mail });
  await answer('allow_once');
  await adopting;
  assert.equal(await outcome('tabs_manage_mcp', { action: 'close_tabs', tabId: mail, forceCloseShared: true }), 'asked');
  assert.match(DICT.en.opt_preset_auto_desc, /^Asks only before an agent takes or closes one of your tabs/);
});

test('"Strict ask" asks before every step, and before a read of secret data only when its switch is on, as it says', async () => {
  const tabId = await openTab();
  await set({ preset: 'strict_ask' });
  const read = ['chrome_context', { action: 'search_history', query: 'x' }] as const;
  assert.equal(await outcome(...read), 'asked');
  await set({ confirmWorkspaceRead: false, confirmStorageAccess: false, confirmJsExecution: false });
  assert.equal(await outcome(...read), 'done');
  for (const [tool, args] of [['javascript_tool', { text: '1' }], ['storage_manager', { action: 'get_cookies' }]] as const) assert.equal(await outcome(tool, { tabId, ...args }), 'asked', tool);
  assert.match(DICT.en.opt_preset_strict_desc, /sensitive reads that are switched on below/);
});

test('"Allow for this session" holds for one run of a schedule, as the settings say', async () => {
  const { workflow } = (await ask({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'save', name: 'Report', steps: [{ type: 'navigate', url: 'https://new.example/' }] } })).result as { workflow: { id: string } };
  const { result } = await ask({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'schedule', workflowId: workflow.id, intervalMinutes: 30 } });
  for (const run of ['first', 'second']) {
    await fire('alarms.onAlarm', { name: (result as unknown as Schedule).alarmName });
    assert.equal((await answer('allow_session')).domain, 'new.example', run);
    await settle();
  }
  assert.match(DICT.en.opt_allowlist_note, /in a schedule with its run/);
});

test('the Russian texts name what the English ones do', () => {
  assert.match(DICT.ru.opt_confirm_dangerous, /Оплатить, Удалить, Перевести, Отправить/);
  assert.match(DICT.ru.opt_confirm_workspace, /всех вкладок/);
});

test('switching from Autopilot to Smart Guard in the popup asks for javascript_tool on an existing localhost session without overwriting switches', async () => {
  await set({ preset: 'autopilot', allowedDomains: ['localhost', '127.0.0.1'], confirmJsExecution: true });
  const { createdTabId } = await call('nsm-E', 'tabs_create_mcp', { url: 'http://localhost:19401/' });
  const tabId = createdTabId as number;
  await fake.tabs.update(tabId, { url: 'http://localhost:19401/' });
  assert.deepEqual(questions(), []);

  const popup = await openExtensionPage('popup', { reply: (message) => ask(message) });
  popup.document.querySelector<HTMLButtonElement>('#perm-segmented [data-preset=smart_guard]')!.click();
  await popup.settle();

  const state = (await ask({ type: 'UI_GET_STATE' })) as { securitySettings: { preset: string; confirmJsExecution: boolean } };
  assert.deepEqual([state.securitySettings.preset, state.securitySettings.confirmJsExecution], ['smart_guard', true]);

  const running = call('nsm-E', 'javascript_tool', { tabId, text: 'document.title' });
  const asked = await answer('deny');
  await assert.rejects(running, /User denied/);
  assert.deepEqual([asked.toolName, asked.domain], ['javascript_tool', 'localhost']);
});

test('an empty domain list in checkToolPermission never vacuously matches grants', async () => {
  const sec = new SecurityManager();
  await sec.saveSettings({ preset: 'smart_guard', confirmJsExecution: true });
  const asking = sec.checkToolPermission('nsm-E', null, 'javascript_tool', [], { text: 'document.title' });
  for (let i = 0; i < 20 && sec.listPendingApprovals().length === 0; i++) await settle(5);
  assert.equal(sec.listPendingApprovals().length, 1, 'empty domains must ask, not auto-allow via [].every()');
  sec.handlePromptResponse(sec.listPendingApprovals()[0].requestId, 'deny');
  const perm = await asking;
  assert.equal(perm.allowed, false);
});
