import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { buildSync } from 'esbuild';
import type { PageMessage } from '../extension-src/shared/messages.ts';
import { openPage } from './page.ts';

const SCRIPT = path.join(import.meta.dirname, '../extension-src/content/agent-visual-indicator.ts');
const source = buildSync({ entryPoints: [SCRIPT], bundle: true, write: false, format: 'iife' }).outputFiles[0].text;

/** A page with the content script; `tell` resolves with its answer. */
function openTab() {
  const page = openPage('<p>page</p>');
  type Listener = (message: PageMessage, sender: object, reply: (answer: unknown) => void) => boolean;
  const listeners: Listener[] = [];
  Object.assign(page.window, {
    chrome: { runtime: { id: 'self', onMessage: { addListener: (l: Listener) => listeners.push(l) }, sendMessage: async () => {} } },
  });
  page.window.eval(source);
  const tell = (message: PageMessage) => new Promise((resolve) => listeners.forEach((l) => l(message, {}, resolve)));
  return { ...page, tell };
}

test('a hidden tab gets no animation frames and still answers before a picture is taken', { timeout: 2000 }, async () => {
  const { window, tell } = openTab();
  window.requestAnimationFrame = () => 0;
  Object.defineProperty(window.document, 'hidden', { get: () => true });
  assert.deepEqual({ ...((await tell({ type: 'HIDE_FOR_TOOL_USE' })) as object) }, { success: true });
});
