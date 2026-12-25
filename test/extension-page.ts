// The real extension pages in jsdom, with a service worker that answers from `state`.
import fs from 'node:fs';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import type { Health } from '../extension-src/background/bridge.ts';
import { DEFAULT_LIFECYCLE_SETTINGS } from '../extension-src/background/tab-group-manager.ts';
import { lockedBy } from '../extension-src/background/security/managed.ts';
import { DEFAULT_SECURITY_SETTINGS } from '../extension-src/background/security/policy.ts';
import type { UiState } from '../extension-src/shared/ui-client.ts';

const SRC = path.join(import.meta.dirname, '../extension-src');
const built = (entry: string) =>
  buildSync({ entryPoints: [path.join(SRC, entry)], bundle: true, write: false, format: 'iife', logLevel: 'silent' }).outputFiles[0].text;
export const PAGES = ['popup', 'sidepanel', 'options', 'welcome'] as const;
export const code = '0123456789abcdef0123456789abcdef';
export const pairing = { code, expiresAt: new Date(2026, 11, 23, 14, 35).getTime() };

export const bridge = {
  health: 'no-hub' as Health, detail: 'Nothing answers at 127.0.0.1:18991.', url: 'ws://127.0.0.1:18991/extension', hubVersion: '',
  browserId: 'brw_7f3a21', browserLabel: 'Chrome', protocolVersion: 2, paired: false, pairing: null as typeof pairing | null,
  nativeHost: { used: false, problem: '' },
};
/** Rows of a list, with only the fields a test needs. */
type Rows<K extends 'schedules' | 'pendingApprovals' | 'sessions' | 'workflows' | 'userscripts' | 'auditLog'> = Partial<UiState[K][number]>[];

export const stateOf = (change: Partial<typeof bridge>) => ({
  version: '9.8.7', bridge: { ...bridge, ...change }, securitySettings: DEFAULT_SECURITY_SETTINGS, ownAllowedDomains: DEFAULT_SECURITY_SETTINGS.allowedDomains, ownBlockedDomains: [], lockedSettings: lockedBy({}),
  soundSettings: { enabled: true, volume: 0.65, tone: 'chime' },
  permissionMode: 'smart_guard', lifecycleSettings: DEFAULT_LIFECYCLE_SETTINGS, pendingApprovals: [] as Rows<'pendingApprovals'>, sessions: [] as Rows<'sessions'>, workflows: [] as Rows<'workflows'>, activeRecordings: [],
  schedules: [] as Rows<'schedules'>, userscripts: [] as Rows<'userscripts'>, userScriptsApiAvailable: true, managementPermissionGranted: false, tracePillEnabled: false, auditLog: [] as Rows<'auditLog'>,
});

/** `unread` is what the service worker answers instead of the state, until `answers` is called. */
export async function openPage(name: (typeof PAGES)[number], first: Partial<typeof bridge> = {}, lang = 'en', unread?: { ok: false; error: string }) {
  const html = fs.readFileSync(path.join(SRC, `${name}.html`), 'utf8');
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
          return message.type === 'UI_GET_STATE' ? structuredClone(unread ?? page.state) : { ok: true, auditLog: [] };
        },
      },
      storage: { local: { get: async () => ({ nsmUiLang: lang }), set: async () => {} }, onChanged: event },
      tabs: { query() {} }, windows: { getCurrent() {} },
    },
    setInterval: (tick: () => unknown) => page.ticks.push(tick),
  });
  Object.defineProperty(window.navigator, 'clipboard', { value: clipboard });
  for (const { src } of window.document.scripts) window.eval(built(new URL(src).pathname.slice(1).replace(/js$/, 'ts')));
  const settle = () => new Promise((r) => setTimeout(r, 5));
  await settle();
  const card = window.document.getElementById('setup-card')!;
  const button = (text: string) => [...card.querySelectorAll('button')].find((b) => b.textContent === text)!;
  return {
    ...page, window, card, button, clipboard, settle,
    answers: () => (unread = undefined),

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

type Message = { type: string; [field: string]: unknown };

const builtIn = ['en', 'ru'];
/** What the service worker keeps next to a chosen language. */
export const languagePack = (lang: string) => (builtIn.includes(lang) ? null : JSON.parse(fs.readFileSync(path.join(SRC, `shared/locales/${lang}.json`), 'utf8')));

/** A page of the extension with its real html and scripts; `reply` is what the service worker answers. */
export async function openExtensionPage(name: string, { reply, lang = 'en', search = '', executeScript, permissions }: { reply: (message: Message) => unknown; lang?: string; search?: string; executeScript?: (injection: never) => Promise<unknown>; permissions?: object }) {
  const html = fs.readFileSync(path.join(SRC, `${name}.html`), 'utf8');
  const { window } = new JSDOM(html, { url: `https://self.example/${name}.html${search}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const sent: Message[] = [];
  const listeners: ((message: Message) => void)[] = [];
  const intervals: (() => void)[] = [];
  /** What the page wrote to the storage. */
  const saved: Record<string, unknown> = {};
  let closed = false;
  const event = { addListener() {}, removeListener() {} };
  Object.assign(window, {
    close: () => void (closed = true),
    fetch: async (url: string) => ({ json: async () => JSON.parse(fs.readFileSync(path.join(SRC, new URL(url).pathname), 'utf8')) }),
    // The test decides when the page asks again.
    setInterval: (tick: () => void) => intervals.push(tick),
    chrome: {
      runtime: {
        id: 'self',
        getURL: (file: string) => `https://self.example/${file}`,
        sendMessage: async (message: Message) => {
          sent.push(message);
          return structuredClone(await reply(message));
        },
        onMessage: { addListener: (listen: (typeof listeners)[number]) => listeners.push(listen) },
      },
      windows: { getCurrent: (done: (window: object) => void) => done({ id: 1 }) },
      tabs: { query: async () => [] },
      scripting: { executeScript },
      permissions,
      storage: { local: { get: async () => ({ nsmUiLang: lang, nsmUiPack: languagePack(lang) }), set: async (values: object) => void Object.assign(saved, values) }, onChanged: event },
    },
  });
  // jsdom has no address for a file made in the page.
  Object.assign(window.URL, { createObjectURL: () => 'blob:https://self.example/1' });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  for (const { src } of [...window.document.scripts]) window.eval(built(new URL(src).pathname.slice(1).replace(/js$/, 'ts')));
  await settle();
  return {
    window,
    document: window.document,
    sent,
    saved,
    settle,
    isClosed: () => closed,
    /** The page asks for the state again, as it does every second or two. */
    tick: async () => {
      for (const fn of intervals) fn();
      await settle();
    },
    receive: async (message: Message) => {
      for (const listen of listeners) listen(message);
      await settle();
    },
  };
}
