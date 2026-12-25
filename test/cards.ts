// A page with the script that draws our cards.
import path from 'node:path';
import { buildSync } from 'esbuild';
import type { ContentMessage, PageMessage } from '../extension-src/shared/messages.ts';
import { openPage } from './page.ts';

const SRC = path.join(import.meta.dirname, '../extension-src');
const scripts = ['shared/i18n.ts', 'content/cursor-motion.ts', 'content/agent-visual-indicator.ts'].map(
  (file) => buildSync({ entryPoints: [path.join(SRC, file)], bundle: true, write: false, format: 'iife' }).outputFiles[0].text
);

/** `trusted`: every click counts as one of a person. jsdom has none, so the check for them is taken out of the script. */
export async function openCards({ html = '<input id="page">', lang = 'en', trusted = false } = {}) {
  const page = openPage(html);
  const { window, document } = page;
  const sent: ContentMessage[] = [];
  let receive = (_message: PageMessage, _sender: unknown, _reply: (answer: unknown) => void) => {};
  Object.assign(window, {
    chrome: {
      runtime: {
        sendMessage: async (message: ContentMessage) => void sent.push(structuredClone(message)),
        onMessage: { addListener: (listener: typeof receive) => (receive = listener) },
      },
      storage: { local: { get: async () => ({ nsmUiLang: lang }) }, onChanged: { addListener() {} } },
    },
  });
  let shadow!: ShadowRoot;
  const { attachShadow } = window.Element.prototype;
  window.Element.prototype.attachShadow = function (init) {
    return (shadow = attachShadow.call(this, init));
  };
  for (const script of scripts) window.eval(trusted ? script.replaceAll('!e.isTrusted', 'false') : script);
  await new Promise((r) => setImmediate(r));

  /** Half a second goes by: a click right after a question has appeared does not count. */
  const waitForQuestion = () => void (window.performance.now = () => Infinity);
  return {
    window,
    waitForQuestion,
    document,
    sent,
    show: (message: PageMessage) => new Promise((resolve) => receive(message, {}, resolve)),
    find: <T extends HTMLElement = HTMLElement>(selector: string) => shadow.querySelector(selector) as T,
    all: (selector: string) => [...shadow.querySelectorAll<HTMLElement>(selector)],
    focused: () => shadow.activeElement as HTMLElement | null,
    button: (text: string) => [...shadow.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement,
    press: (target: Element, key: string) =>
      target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true })),
    /** Chrome takes the focus away from what is hidden; jsdom does not. */
    dropHiddenFocus: () => {
      const focused = shadow.activeElement as HTMLElement | null;
      for (let node: Node | null = focused; node; node = node.parentNode ?? (node as ShadowRoot).host) {
        const { visibility, display } = (node as HTMLElement).style ?? {};
        if (visibility === 'hidden' || display === 'none') focused?.blur();
      }
    },
  };
}
