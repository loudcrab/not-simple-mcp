// The real extension pages in jsdom, with a service worker that answers from `state`.
import fs from 'node:fs';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import type { Health } from '../extension-src/background/bridge.ts';
import { DEFAULT_LIFECYCLE_SETTINGS } from '../extension-src/background/tab-group-manager.ts';
import { DEFAULT_SECURITY_SETTINGS } from '../extension-src/background/security/policy.ts';
import type { UiState } from '../extension-src/shared/ui-client.ts';

const SRC = path.join(import.meta.dirname, '../extension-src');
export const PAGES = ['popup', 'sidepanel', 'options', 'welcome'] as const;
export const code = '0123456789abcdef0123456789abcdef';
export const pairing = { code, expiresAt: new Date(2026, 11, 23, 14, 35).getTime() };

export const bridge = {
  health: 'no-hub' as Health, detail: 'Nothing answers at 127.0.0.1:18991.', url: 'ws://127.0.0.1:18991/extension', hubVersion: '',
  browserId: 'brw_7f3a21', browserLabel: 'Chrome', protocolVersion: 2, paired: false, pairing: null as typeof pairing | null,
};
/** Rows of a list, with only the fields a test needs. */
type Rows<K extends 'pendingApprovals' | 'sessions' | 'workflows' | 'userscripts' | 'auditLog'> = Partial<UiState[K][number]>[];

const stateOf = (change: Partial<typeof bridge>) => ({
  version: '9.8.7', uiLang: 'en', bridge: { ...bridge, ...change }, securitySettings: DEFAULT_SECURITY_SETTINGS, soundSettings: { enabled: true, volume: 0.65, tone: 'chime' },
  permissionMode: 'smart_guard', lifecycleSettings: DEFAULT_LIFECYCLE_SETTINGS, pendingApprovals: [] as Rows<'pendingApprovals'>, sessions: [] as Rows<'sessions'>, workflows: [] as Rows<'workflows'>, activeRecordings: [],
  schedules: [], userscripts: [] as Rows<'userscripts'>, userScriptsApiAvailable: true, managementPermissionGranted: false, tracePillEnabled: false, auditLog: [] as Rows<'auditLog'>,
});

export async function openPage(name: (typeof PAGES)[number], first: Partial<typeof bridge> = {}, lang = 'en') {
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
          page.sent.push(structuredClone(message));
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
      await this.tick();
    },
    async tick() {
      for (const tick of page.ticks) await tick();
      await settle();
    },
  };
}
