import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { buildSync } from 'esbuild';
import type { PageMessage } from '../extension-src/shared/messages.ts';
import { openCards } from './cards.ts';
import { openPage } from './page.ts';

const SCRIPT = path.join(import.meta.dirname, '../extension-src/content/agent-visual-indicator.ts');
const source = buildSync({ entryPoints: [SCRIPT], bundle: true, write: false, format: 'iife' }).outputFiles[0].text;

/** A page with the content script; `tell` resolves with its answer. */
function openTab() {
  const page = openPage('<p>page</p>');
  const sent: { type: string }[] = [];
  const layers: ShadowRoot[] = [];
  const attach = page.window.Element.prototype.attachShadow;
  page.window.Element.prototype.attachShadow = function (init) {
    const root = attach.call(this, init);
    layers.push(root);
    return root;
  };
  type Listener = (message: PageMessage, sender: object, reply: (answer: unknown) => void) => boolean;
  const listeners: Listener[] = [];
  Object.assign(page.window, {
    chrome: { runtime: { id: 'self', onMessage: { addListener: (l: Listener) => listeners.push(l) }, sendMessage: async (message: { type: string }) => void sent.push(message) } },
  });
  page.window.eval(source);
  const tell = (message: PageMessage) => new Promise((resolve) => listeners.forEach((l) => l(message, {}, resolve)));
  return { ...page, tell, sent, buttons: () => layers.flatMap((root) => [...root.querySelectorAll('button')]) };
}

test('a hidden tab gets no animation frames and still answers before a picture is taken', { timeout: 2000 }, async () => {
  const { window, tell } = openTab();
  window.requestAnimationFrame = () => 0;
  Object.defineProperty(window.document, 'hidden', { get: () => true });
  assert.deepEqual({ ...((await tell({ type: 'HIDE_FOR_TOOL_USE' })) as object) }, { success: true });
});

test('a script cannot press the buttons that give a permission', async () => {
  const { window, tell, sent, buttons } = openTab();
  const question = { requestId: 'r', agentName: 'Agent', toolName: 'computer', domain: 'a.example', riskTier: 'sensitive', summary: 'Pay', detailPreview: '' };
  await tell({ type: 'SHOW_PERMISSION_PROMPT', ...question });
  await tell({ type: 'SHOW_TAB_ASK', requestId: 'r', agentName: 'Agent', accentColor: '#000', hint: '', position: 'top' });
  assert.ok(buttons().length > 6);
  // A click right after a question has appeared would not count for anybody: a second goes by before each.
  let now = performance.now();
  window.performance.now = () => (now += 1000);
  for (const button of buttons()) button.click();
  assert.deepEqual(sent.map((m) => m.type).filter((type) => /PROMPT_RESPONSE|ASK_RESPONSE/.test(type)), ['TAB_ASK_RESPONSE']);
});

test('the trace pill speaks the chosen language', async () => {
  const cards = await openCards({ lang: 'ru' });
  await cards.show({ type: 'UPDATE_TRACE_PILL', visible: true, spanCount: 3, lastDurationMs: 12 } as PageMessage);
  assert.ok(cards.button('Вызовов: 3 · 12ms') ?? cards.all('*').find((el) => el.textContent === 'Вызовов: 3 · 12ms'));
});
