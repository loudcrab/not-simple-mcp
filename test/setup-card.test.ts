// The setup card in the real popup, side panel, settings and welcome page.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mock, test } from 'node:test';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import type { Health } from '../extension-src/background/bridge.ts';
import { DEFAULT_LIFECYCLE_SETTINGS } from '../extension-src/background/tab-group-manager.ts';
import { DEFAULT_SECURITY_SETTINGS } from '../extension-src/background/security/policy.ts';

const SRC = path.join(import.meta.dirname, '../extension-src');
const PAGES = ['popup', 'sidepanel', 'options', 'welcome'] as const;
const code = '0123456789abcdef0123456789abcdef';
const pairing = { code, expiresAt: new Date(2026, 11, 23, 14, 35).getTime() };

const bridge = {
  health: 'no-hub' as Health, detail: 'Nothing answers at 127.0.0.1:18991.', url: 'ws://127.0.0.1:18991/extension', hubVersion: '',
  browserId: 'brw_7f3a21', browserLabel: 'Chrome', protocolVersion: 2, paired: false, pairing: null as typeof pairing | null,
};
const stateOf = (change: Partial<typeof bridge>) => ({
  version: '9.8.7', uiLang: 'en', bridge: { ...bridge, ...change }, securitySettings: DEFAULT_SECURITY_SETTINGS, soundSettings: { enabled: true, volume: 0.65, tone: 'chime' },
  permissionMode: 'smart_guard', lifecycleSettings: DEFAULT_LIFECYCLE_SETTINGS, pendingApprovals: [], sessions: [], workflows: [], activeRecordings: [],
  schedules: [], userscripts: [], userScriptsApiAvailable: true, managementPermissionGranted: false, tracePillEnabled: false, auditLog: [],
});

async function openPage(name: (typeof PAGES)[number], first: Partial<typeof bridge> = {}, lang = 'en') {
  const html = fs.readFileSync(path.join(SRC, `${name}.html`), 'utf8').replace(/<script[^>]*><\/script>/g, '');
  const { window } = new JSDOM(html, { runScripts: 'outside-only', url: `https://extension.test/${name}.html`, pretendToBeVisual: true });
  const page = { state: stateOf(first), sent: [] as { type: string }[], copied: [] as string[], ticks: [] as (() => unknown)[] };
  const event = { addListener() {} };
  const clipboard = { writeText: async (text: string) => void page.copied.push(text) };
  Object.assign(window, {
    chrome: {
      runtime: {
        getURL: (file: string) => `https://extension.test/${file}`, openOptionsPage() {}, onMessage: event,
        sendMessage: async (message: { type: string }) => {
          page.sent.push(message);
          return message.type === 'UI_GET_STATE' ? structuredClone(page.state) : { ok: true, auditLog: [] };
        },
      },
      storage: { local: { get: async () => ({ nsmUiLang: lang }), set: async () => {} }, onChanged: event },
      tabs: { query() {} }, windows: { getCurrent() {} },
    },
    setInterval: (tick: () => unknown) => page.ticks.push(tick),
  });
  Object.defineProperty(window.navigator, 'clipboard', { value: clipboard });
  for (const file of ['shared/i18n.ts', 'shared/ui-parts.ts', `${name}.ts`]) {
    window.eval(buildSync({ entryPoints: [path.join(SRC, file)], bundle: true, write: false, format: 'iife' }).outputFiles[0].text);
  }
  const settle = () => new Promise((r) => setTimeout(r, 5));
  await settle();
  const card = window.document.getElementById('setup-card')!;
  const button = (text: string) => [...card.querySelectorAll('button')].find((b) => b.textContent === text)!;
  return {
    ...page, window, card, button, clipboard, settle,
    prompt: () => card.querySelector('textarea')!,
    title: () => card.querySelector('h2')!.textContent,
    /** The next look at the state. */
    async become(change: Partial<typeof bridge>) {
      Object.assign(page.state, stateOf(change));
      for (const tick of page.ticks) await tick();
      await settle();
    },
  };
}

for (const name of PAGES) {
  test(`${name}: every state but "connected" has its reason and a prompt`, async () => {
    const page = await openPage(name, { pairing });
    const cases: [Partial<typeof bridge>, RegExp, code: boolean][] = [
      [{ pairing }, /Connect your agent/, true],
      [{ health: 'unpaired', pairing }, /Connect your agent/, true],
      [{ paired: true }, /No agent is connected/, false],
      [{ health: 'unpaired', paired: true, pairing }, /Pair this browser again/, true],
      [{ health: 'unauthorized', paired: true, pairing }, /not your hub/, true],
      [{ health: 'version-mismatch', paired: true, detail: 'Update the older one.' }, /do not match/, false],
    ];
    for (const [change, title, withCode] of cases) {
      await page.become(change);
      const { health, detail } = { ...bridge, ...change };
      assert.equal(page.card.hidden, false, health);
      assert.match(page.title()!, title);
      assert.ok(page.card.querySelector('p')!.textContent);
      const text = page.prompt().value;
      assert.ok(text.includes(`npx -y not-simple-mcp@9.8.7 setup${withCode ? ` --pair ${code}` : ''}\n`), text);
      assert.ok(text.includes('npx -y not-simple-mcp@9.8.7 doctor\n'), text);
      assert.ok(text.includes(`State: ${health}. ${detail}\n`), text);
      assert.match(text, /Extension 9\.8\.7, protocol 2, .+, browser brw_7f3a21, hub address ws:\/\/127\.0\.0\.1:18991\/extension/);
      assert.equal(text.includes('until 14:35'), withCode);
      assert.ok(!text.includes('NSM_PORT'));
    }
    for (const health of ['connected', 'connecting'] as const) {
      await page.become({ health, paired: true });
      assert.equal(page.card.hidden, true, health);
    }
  });
}

test('the prompt stays in English on a Russian page, and names a port that is not the usual one', async () => {
  const page = await openPage('popup', { pairing, url: 'ws://127.0.0.1:19500/extension' }, 'ru');
  assert.equal(page.title(), 'Подключите агента');
  assert.match(page.prompt().value, /port 19500: set NSM_PORT=19500/);
  assert.ok(!/[а-я]/i.test(page.prompt().value));
});

test('the buttons: a new code, and Copy says what really happened', async () => {
  const page = await openPage('popup', { pairing });
  page.button('New code').click();
  assert.equal(page.sent.at(-1)!.type, 'UI_NEW_PAIRING_CODE');

  page.button('Copy').click();
  await page.settle();
  assert.deepEqual(page.copied, [page.prompt().value]);
  assert.ok(page.button('Copied'));

  mock.method(page.clipboard, 'writeText', () => Promise.reject(new Error('Document is not focused')));
  page.button('Copied').click();
  await page.settle();
  assert.ok(page.button('Press Ctrl+C'));
  const { selectionStart, selectionEnd, value } = page.prompt();
  assert.deepEqual([selectionStart, selectionEnd], [0, value.length]);
});

test('an update of the state leaves the card alone when nothing has changed in it', async () => {
  const page = await openPage('popup', { pairing });
  const copy = page.button('Copy');
  copy.focus();
  page.prompt().setSelectionRange(3, 9);
  await page.become({ pairing });
  assert.equal(page.window.document.activeElement, copy);
  assert.equal(page.button('Copy'), copy);
  assert.equal(page.prompt().selectionStart, 3);
});

test('the settings page says "saved" only when every part was saved', async () => {
  const page = await openPage('options', { health: 'connected', paired: true });
  const { document, chrome } = page.window as unknown as { document: Document; chrome: { runtime: { sendMessage(m: { type: string }): Promise<unknown> } } };
  const real = chrome.runtime.sendMessage;
  const save = async (failing = '') => {
    chrome.runtime.sendMessage = async (message) => (message.type === failing ? { ok: false, error: `No: ${failing}` } : real(message));
    document.getElementById('btn-save-all')!.click();
    await page.settle();
    return document.getElementById('saved-toast')!.textContent;
  };
  assert.equal(await save(), 'Settings saved');
  for (const part of ['UI_UPDATE_SECURITY', 'UI_UPDATE_SOUND', 'UI_UPDATE_LIFECYCLE', 'UI_SAVE_BRIDGE']) assert.equal(await save(part), `No: ${part}`);
});
