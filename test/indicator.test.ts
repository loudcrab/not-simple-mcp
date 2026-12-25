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

test('a script cannot press the buttons of a question', async () => {
  const { window, tell, sent, buttons } = openTab();
  await tell({ type: 'SHOW_PERMISSION_PROMPT', requestId: 'r', agentName: 'Agent', toolName: 'computer' });
  assert.ok(buttons().length >= 2);
  // A click right after a question has appeared would not count for anybody: a second goes by before each.
  let now = performance.now();
  window.performance.now = () => (now += 1000);
  for (const button of buttons()) button.click();
  assert.deepEqual(sent.map((m) => m.type).filter((type) => /PERMISSION_PROMPT/.test(type)), []);
});

test('the trace pill speaks the chosen language', async () => {
  const cards = await openCards({ lang: 'ru' });
  await cards.show({ type: 'UPDATE_TRACE_PILL', visible: true, spanCount: 3, lastDurationMs: 12 } as PageMessage);
  assert.ok(cards.button('Вызовов: 3 · 12ms') ?? cards.all('*').find((el) => el.textContent === 'Вызовов: 3 · 12ms'));
});

test('the Stop pill steps aside before a click in its place, while the person can still press Stop', async () => {
  const { window, tell, sent, buttons } = openTab();
  await tell({ type: 'SHOW_AGENT_INDICATORS', label: 'Agent', accentColor: '#1d9bf0' });
  const stopBtn = buttons().find((b) => b.id === 'nsm-stop-btn')!;
  const moveBtn = buttons().find((b) => b.id === 'nsm-stop-move-btn')!;
  const pill = stopBtn.parentElement!;
  let rectFor = (top: boolean) => ({ left: 400, right: 700, top: top ? 16 : 740, bottom: top ? 60 : 784, width: 300, height: 44, x: 400, y: top ? 16 : 740, toJSON() {} });
  pill.getBoundingClientRect = () => rectFor(pill.classList.contains('dock-top')) as DOMRect;

  // Click at bottom center moves the pill to the top; RESTORE_STOP_PILL brings it right back to the bottom.
  await tell({ type: 'CURSOR_ACTION', action: 'left_click', x: 550, y: 760 });
  assert.equal(pill.classList.contains('dock-top'), true);
  assert.equal(pill.classList.contains('nsm-passthrough'), false);
  await tell({ type: 'RESTORE_STOP_PILL' });
  assert.equal(pill.classList.contains('dock-top'), false);

  // User moves pill to top manually; click at top center dodges to bottom and returns to top on RESTORE_STOP_PILL.
  moveBtn.click();
  assert.equal(pill.classList.contains('dock-top'), true);
  await tell({ type: 'CURSOR_ACTION', action: 'left_click', x: 550, y: 38 });
  assert.equal(pill.classList.contains('dock-top'), false);
  await tell({ type: 'RESTORE_STOP_PILL' });
  assert.equal(pill.classList.contains('dock-top'), true);
  moveBtn.click();
  assert.equal(pill.classList.contains('dock-top'), false);

  // Clicking elsewhere leaves the pill where it is.
  await tell({ type: 'CURSOR_ACTION', action: 'left_click', x: 100, y: 100 });
  assert.equal(pill.classList.contains('dock-top'), false);

  // The person can still press Stop.
  stopBtn.click();
  assert.ok(sent.some((m) => m.type === 'STOP_AGENT_FROM_PAGE'));

  // Re-show indicators, then test a tiny viewport where both edges overlap the click: the pill lets the click through until mouseup.
  await tell({ type: 'SHOW_AGENT_INDICATORS', label: 'Agent', accentColor: '#1d9bf0' });
  rectFor = () => ({ left: 0, right: 300, top: 0, bottom: 60, width: 300, height: 60, x: 0, y: 0, toJSON() {} });
  await tell({ type: 'CURSOR_ACTION', action: 'left_click', x: 150, y: 30 });
  assert.equal(pill.classList.contains('nsm-passthrough'), true);
  window.dispatchEvent(new window.MouseEvent('mouseup'));
  assert.equal(pill.classList.contains('nsm-passthrough'), false);
});

test('the Stop pill moves only for a real click, returns right after, and stays clickable at every other moment', async () => {
  const { window, tell, buttons } = openTab();
  await tell({ type: 'SHOW_AGENT_INDICATORS', label: 'Agent', accentColor: '#1d9bf0' });
  const stopBtn = buttons().find((b) => b.id === 'nsm-stop-btn')!;
  const pill = stopBtn.parentElement!;
  let rectFor = (top: boolean) => ({ left: 400, right: 700, top: top ? 16 : 740, bottom: top ? 60 : 784, width: 300, height: 44, x: 400, y: top ? 16 : 740, toJSON() {} });
  pill.getBoundingClientRect = () => rectFor(pill.classList.contains('dock-top')) as DOMRect;

  // Hover over the pill does NOT move it.
  await tell({ type: 'CURSOR_ACTION', action: 'hover', x: 550, y: 760 });
  assert.equal(pill.classList.contains('dock-top'), false, 'hover must not move Stop pill');

  // Real click moves it aside, and mouseup / RESTORE_STOP_PILL brings it right back.
  await tell({ type: 'CURSOR_ACTION', action: 'left_click', x: 550, y: 760 });
  assert.equal(pill.classList.contains('dock-top'), true, 'real click dodges to top');
  window.dispatchEvent(new window.MouseEvent('mouseup'));
  assert.equal(pill.classList.contains('dock-top'), false, 'pill returns right after mouseup');

  // P8-1: HIDE_AGENT_INDICATORS + SHOW_AGENT_INDICATORS also restores user dock position.
  await tell({ type: 'CURSOR_ACTION', action: 'left_click', x: 550, y: 760 });
  assert.equal(pill.classList.contains('dock-top'), true);
  await tell({ type: 'HIDE_AGENT_INDICATORS' });
  await tell({ type: 'SHOW_AGENT_INDICATORS', label: 'Agent', accentColor: '#1d9bf0' });
  assert.equal(pill.classList.contains('dock-top'), false, 'P8-1: pill must return after HIDE + SHOW');

  // P8-2: read-only __nsmClearStopPill in a tiny viewport never makes the pill unclickable.
  rectFor = () => ({ left: 0, right: 300, top: 0, bottom: 60, width: 300, height: 60, x: 0, y: 0, toJSON() {} });
  (window as unknown as { __nsmClearStopPill?: (x: number, y: number) => void }).__nsmClearStopPill?.(150, 30);
  assert.equal(pill.classList.contains('nsm-passthrough'), false, 'P8-2: read-only call must not set nsm-passthrough');
});
