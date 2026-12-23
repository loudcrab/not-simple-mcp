import path from 'node:path';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';

const SRC = path.join(import.meta.dirname, '../extension-src');
const built = (entry: string) =>
  buildSync({ entryPoints: [path.join(SRC, entry)], bundle: true, write: false, format: 'iife', logLevel: 'silent' }).outputFiles[0].text;

type Message = { type: string; [field: string]: unknown };

/** A page of the extension with its real html and scripts; `reply` is what the service worker answers. */
export async function openExtensionPage(name: string, { reply, lang = 'en', search = '', executeScript }: { reply: (message: Message) => unknown; lang?: string; search?: string; executeScript?: (injection: never) => Promise<unknown> }) {
  const html = readFileSync(path.join(SRC, `${name}.html`), 'utf8');
  const { window } = new JSDOM(html, { url: `https://self.example/${name}.html${search}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const sent: Message[] = [];
  const listeners: ((message: Message) => void)[] = [];
  const intervals: (() => void)[] = [];
  let closed = false;
  const event = { addListener() {}, removeListener() {} };
  Object.assign(window, {
    close: () => void (closed = true),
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
      storage: { local: { get: async () => ({ nsmUiLang: lang }), set: async () => {} }, onChanged: event },
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  for (const { src } of [...window.document.scripts]) window.eval(built(new URL(src).pathname.slice(1).replace(/js$/, 'ts')));
  await settle();
  return {
    window,
    document: window.document,
    sent,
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
