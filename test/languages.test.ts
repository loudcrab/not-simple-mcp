import assert from 'node:assert/strict';
import { globSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { languagePack, openExtensionPage } from './extension-page.ts';
import { openPage } from './page.ts';
import { settle, startWorker } from './worker.ts';

const menus: string[] = [];
const { ask, call, answer, areas, fire } = await startWorker(({ fake, areas: stored }) => {
  Object.assign(stored.local, { nsmUiLang: 'de', nsmUiPack: languagePack('de') });
  Object.assign(fake.contextMenus, { create: ({ title }: { title: string }) => void menus.push(title), removeAll: (done: () => void) => (menus.splice(0), done()) });
});
const { DICT, LANGUAGES, t } = globalThis.NsmI18n;
const loaded = readdirSync('extension-src/shared/locales').map((file) => file.replace('.json', ''));
const i18nSource = buildSync({ entryPoints: ['extension-src/shared/i18n.ts'], bundle: true, write: false, format: 'iife' }).outputFiles[0].text;
const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

test('every language is offered and has every text with its placeholders', () => {
  assert.deepEqual([...Object.keys(DICT), ...loaded].sort(), Object.keys(LANGUAGES).sort());
  for (const [lang, texts] of [['ru', DICT.ru], ...loaded.map((l) => [l, languagePack(l)])] as [string, Record<string, string>][]) {
    assert.deepEqual(Object.keys(texts).sort(), Object.keys(DICT.en).sort(), lang);
    for (const [key, text] of Object.entries(texts)) {
      assert.ok(text.trim(), `${lang} ${key} is empty`);
      assert.deepEqual(placeholders(text), placeholders(DICT.en[key]), `${lang} ${key}`);
      // The name of a tool, a setting of Chrome or a key is the same everywhere, and so is a number.
      for (const name of DICT.en[key].match(/\w+_\w+|chrome:\/\/\w*|Ctrl\+Shift\+\w|2FA|\d{2,}/g) ?? []) assert.ok(text.includes(name), `${lang} ${key}: ${name}`);
    }
    // The settings put a full stop after it.
    assert.doesNotMatch(texts.sched_every + texts.sched_daily, /[.。]/, lang);
    const untranslated = Object.keys(texts).filter((key) => texts[key] === DICT.en[key]);
    assert.ok(untranslated.length < 15, `${lang} repeats English in ${untranslated.join(', ')}`);
  }
});

test('every text the code asks for exists', () => {
  const files = globSync('extension-src/**/*.{ts,html}').filter((file) => !file.endsWith('i18n.ts'));
  const used = files.flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/(?:data-i18n(?:-\w+)?="|\bt\(')([a-z]\w*_\w+)['"]/g)].map((m) => m[1]));
  assert.ok(used.length > 200);
  assert.deepEqual([...new Set(used)].filter((key) => !DICT.en[key]), []);
});

test('a chosen language is loaded, shown at once and kept for the pages of tabs', async () => {
  const popup = await openExtensionPage('popup', { reply: (message) => ask(message) });
  const select = popup.document.querySelector('#lang') as HTMLSelectElement;
  assert.equal(select.value, 'en');
  assert.deepEqual([...select.options].map((o) => o.text), Object.values(LANGUAGES));
  select.value = 'ja';
  select.dispatchEvent(new popup.window.Event('change'));
  await popup.settle();
  const at = (selector: string) => popup.document.querySelector(selector) as HTMLElement;
  assert.deepEqual([at('#btn-reconnect').textContent, at('#btn-options').title, popup.document.documentElement.lang], ['再接続', '設定', 'ja']);
  assert.deepEqual(popup.saved, { nsmUiLang: 'ja', nsmUiPack: languagePack('ja') });
  for (const name of ['popup', 'sidepanel', 'options']) {
    const { document } = await openExtensionPage(name, { lang: 'ko', reply: (message) => ask(message) });
    assert.equal((document.querySelector('#lang') as HTMLSelectElement).value, 'ko', name);
  }
});

test('questions and the context menu speak the chosen language, also after it changes', async () => {
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { preset: 'smart_guard' } });
  const { createdTabId: tabId } = await call('me', 'tabs_create_mcp');
  const question = async () => {
    const asked = assert.rejects(call('me', 'javascript_tool', { tabId, text: '1' }), /denied/);
    const { summary } = await answer('deny');
    await asked;
    return summary;
  };
  assert.equal(await question(), 'JavaScript ausführen auf dieser Seite. Ein Skript kann dort alles, was Sie können, und eine längere Erlaubnis gilt für jedes Skript.');
  assert.ok(menus.includes('Diesen Tab mit dem Agenten teilen'));

  const nsmUiPack = languagePack('fr');
  Object.assign(areas.local, { nsmUiLang: 'fr', nsmUiPack });
  await fire('storage.onChanged', { nsmUiLang: { oldValue: 'de', newValue: 'fr' }, nsmUiPack: { newValue: nsmUiPack } }, 'local');
  assert.equal(await question(), 'Exécuter du JavaScript sur cette page. Un script peut y faire tout ce que vous pouvez faire, et une autorisation plus longue vaut pour tous les scripts.');

  assert.ok(menus.includes('Partager cet onglet avec l’agent'));
  assert.equal(menus.length, 6);
});

test('a new version brings its own texts in the chosen language', async () => {
  areas.local.nsmUiPack = { deny_btn: 'Vieux' };
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => (asked.push(url), { json: async () => languagePack('fr') })) as never;
  await fire('runtime.onInstalled', { reason: 'update' });
  await settle();
  assert.deepEqual(asked, ['chrome-extension://self/shared/locales/fr.json']);
  assert.deepEqual([areas.local.nsmUiLang, areas.local.nsmUiPack], ['fr', languagePack('fr')]);
});

test('a value is shown as it is, also when it looks like a placeholder or a pattern', () => {
  assert.equal(t('ask_risky', { place: '{what}', what: '$& {place}' }), 'Action risquée sur {what} : « $& {place} »');
});

test('a site keeps its own texts and language, also when it uses data-i18n itself', async () => {
  const { window } = openPage('<p data-i18n="app_name">Bonjour</p><input data-i18n-placeholder="app_name" placeholder="Nom">');
  const { document } = window;
  document.documentElement.lang = 'fr';
  Object.assign(window, {
    chrome: { runtime: { id: 'self', getURL: (file: string) => `chrome-extension://self/${file}` }, storage: { local: { get: async () => ({ nsmUiLang: 'ru' }) }, onChanged: { addListener() {} } } },
  });
  window.eval(i18nSource);
  const { NsmI18n } = window as unknown as { NsmI18n: typeof globalThis.NsmI18n };
  await NsmI18n.init();
  assert.equal(NsmI18n.t('app_name'), DICT.ru.app_name);
  assert.deepEqual([document.documentElement.lang, document.querySelector('p')!.textContent, document.querySelector('input')!.placeholder], ['fr', 'Bonjour', 'Nom']);
});

test('on a Mac the hints name the keys that work there', async () => {
  const title = async (platform: string, lang: string) => {
    const { window } = openPage('<p>page</p>');
    Object.defineProperty(window.navigator, 'platform', { value: platform });
    Object.assign(window, { chrome: { storage: { local: { get: async () => ({ nsmUiLang: lang }) } } } });
    window.eval(i18nSource);
    const { NsmI18n } = window as unknown as { NsmI18n: typeof globalThis.NsmI18n };
    await NsmI18n.init();
    return NsmI18n.t('emergency_stop_title');
  };
  assert.match(await title('MacIntel', 'en'), /\(Cmd\+Shift\+X\)/);
  assert.match(await title('MacIntel', 'ru'), /\(Cmd\+Shift\+X\)/);
  assert.match(await title('Win32', 'en'), /\(Ctrl\+Shift\+X\)/);
});

test('the first start speaks the language of the browser, an update keeps the chosen one', async () => {
  globalThis.fetch = (async (url: string) => ({ json: async () => languagePack(/(\S+)\.json/.exec(url.split('/').at(-1)!)![1]) })) as never;
  const start = async (browser: string, reason = 'install') => {
    chrome.i18n.getUILanguage = () => browser;
    await fire('runtime.onInstalled', { reason, previousVersion: '3.0.0' });
    await settle();
    return areas.local.nsmUiLang;
  };
  assert.equal(await start('ru'), 'ru');
  assert.equal(await start('de', 'update'), 'ru');
  assert.equal(await start('de'), 'de');
  assert.deepEqual(areas.local.nsmUiPack, languagePack('de'));
  assert.equal(await start('es-419'), 'es-419');
  assert.equal(await start('pt-PT'), 'pt-BR', 'the nearest one');
  assert.equal(await start('en-GB'), 'en');
  assert.equal(await start('nb'), 'en');
});

test('all twelve languages name both the action and its scope in button and field questions', () => {
  const allPacks: [string, Record<string, string>][] = [
    ['en', DICT.en],
    ['ru', DICT.ru],
    ...loaded.map((l): [string, Record<string, string>] => [l, languagePack(l)]),
  ];
  assert.equal(allPacks.length, 12);
  for (const [lang, texts] of allPacks) {
    assert.ok(texts.ask_press.includes('{place}') && texts.ask_press.includes('{what}'), `${lang} ask_press`);
    assert.ok(texts.ask_typing.includes('{place}') && texts.ask_typing.includes('{field}'), `${lang} ask_typing`);
    assert.equal((texts.ask_press.match(/\{what\}/g) || []).length, 2, `${lang} ask_press {what} count`);
    assert.equal((texts.ask_typing.match(/\{field\}/g) || []).length, 2, `${lang} ask_typing {field} count`);
  }
});
