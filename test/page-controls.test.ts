// Every control on every page of the extension has a name for a screen reader and works with the keyboard.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openExtensionPage, pairing, stateOf } from './extension-page.ts';

const SRC = path.join(import.meta.dirname, '../extension-src');
const hasOnlyScripts = (html: string) => /<body>\s*(<script[^>]*><\/script>\s*)*<\/body>/.test(html);
const pages = fs.readdirSync(SRC).filter((file) => file.endsWith('.html') && !hasOnlyScripts(fs.readFileSync(path.join(SRC, file), 'utf8')));

const state = {
  ...stateOf({ health: 'unpaired', pairing }),
  updateVersion: '9.9.9',
  pendingApprovals: [{ requestId: 'r1', agentName: 'agent', toolName: 'form_input', domain: 'site.test', riskTier: 'sensitive', summary: 'Send the form', detailPreview: '{}' }],
  sessions: [{ sessionId: 's1', groupTitle: 'Shop', groupColor: 'blue', tabCount: 1, status: 'waiting', lifecycle: 'keep', tabs: [{ title: 'Cart', url: 'https://site.test/' }] }],
  workflows: [{ id: 'w1', name: 'checkout', stepCount: 2 }],
  userscripts: [{ id: 'u1', name: 'Hide banners', enabled: true, matches: ['*://*/*'], runAt: 'document_idle', world: 'MAIN', matchesCurrentTab: true }],
};
const REPLIES: Record<string, unknown> = {
  UI_GET_STATE: state,
  UI_GET_AUDIT_LOG: { auditLog: [] },
  UI_GET_PROTECTED_INPUT: { form: { origin: 'http://shop.test', ref: 'ref_1', agentName: 'agent', label: 'Password' } },
  UI_TAKE_GIF: { ok: true, gif: { base64: 'R0lG', filename: 'steps.gif' } },
};
const open = (file: string) => openExtensionPage(path.basename(file, '.html'), { reply: ({ type }) => REPLIES[type] ?? { ok: true } });

const textOf = (el: Element | null) => (el?.textContent ?? '').trim();
/** What a screen reader calls it. A placeholder does not count: it is gone once something is typed. */
function nameOf(el: HTMLElement) {
  const by = (el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => textOf(id ? el.ownerDocument.getElementById(id) : null));
  const labels = [...((el as HTMLInputElement).labels ?? [])].map(textOf);
  const own = el.matches('button, a') ? [textOf(el), ...[...el.querySelectorAll('img')].map((img) => img.alt)] : [];
  return [...by, el.getAttribute('aria-label') ?? '', ...labels, ...own, el.title].map((s) => s.trim()).find(Boolean) ?? '';
}
const controlsOf = (document: Document) =>
  [...document.querySelectorAll<HTMLElement>('input:not([type="hidden"]), select, textarea, button, a[href], summary, [tabindex], [role="button"], [contenteditable]')];

for (const file of pages) {
  test(`${file}: every control has a name`, async () => {
    const { document } = await open(file);
    const controls = controlsOf(document);
    assert.ok(controls.length > 0);
    assert.deepEqual(controls.filter((el) => !nameOf(el)).map((el) => el.outerHTML.slice(0, 120)), []);
    assert.deepEqual(controls.filter((el) => el.style.display === 'none').map((el) => el.outerHTML), [], 'the keyboard cannot get there');
  });

  test(`${file}: the space key reaches every control and Chrome after it`, async () => {
    const { document, window } = await open(file);
    const reached: string[] = [];
    for (const type of ['keydown', 'keypress', 'keyup']) window.addEventListener(type, ({ type }) => reached.push(type));
    for (const control of controlsOf(document)) {
      reached.length = 0;
      for (const type of ['keydown', 'keypress', 'keyup']) {
        const isFree = control.dispatchEvent(new window.KeyboardEvent(type, { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
        assert.ok(isFree, `${type} was cancelled at ${control.outerHTML.slice(0, 120)}`);
      }
      assert.deepEqual(reached, ['keydown', 'keypress', 'keyup'], control.outerHTML.slice(0, 120));
    }
  });
}

test('"Show" in the window for a password shows what is typed, and hides it again', async () => {
  const { document } = await open('protected-input.html');
  const [show, field] = ['show', 'value'].map((id) => document.getElementById(id) as HTMLInputElement);
  // What Chrome does with a checkbox on the space key.
  show.click();
  assert.equal(field.type, 'text');
  show.click();
  assert.equal(field.type, 'password');
});
