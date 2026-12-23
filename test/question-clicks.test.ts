// What comes under the pointer or under the key of a person who answers a question.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PageMessage } from '../extension-src/shared/messages.ts';
import { openCards } from './cards.ts';
import { openExtensionPage, stateOf } from './extension-page.ts';

const ask = (requestId: string) => ({ requestId, agentName: 'agent', toolName: 'computer', domain: 'shop.example', riskTier: 'sensitive', summary: `Question ${requestId}` });

async function openQueue(name: string, first: string[], extra: object = {}) {
  let pendingApprovals = first.map(ask);
  const page = await openExtensionPage(name, {
    reply: ({ type, requestId }) => {
      if (type === 'UI_GET_STATE') return { ...stateOf({ health: 'connected', paired: true }), pendingApprovals, ...extra };
      if (type === 'UI_RESOLVE_APPROVAL') pendingApprovals = pendingApprovals.filter((q) => q.requestId !== requestId);
      return { ok: true };
    },
  });
  const start = page.window.performance.now();
  return {
    ...page,
    at: (ms: number) => void (page.window.performance.now = () => start + ms),
    button: (text: string, nth = 0) => [...page.document.querySelectorAll('button')].filter((b) => b.textContent === text)[nth],
    answered: () => page.sent.filter((m) => m.type === 'UI_RESOLVE_APPROVAL').map((m) => `${m.requestId} ${m.decision}`),
    /** Answered in another place, or a new one has come. */
    now: async (ids: string[]) => {
      pendingApprovals = ids.map(ask);
      await page.tick();
    },
  };
}

for (const name of ['approval', 'popup', 'sidepanel']) {
  test(`${name}: the first question is answered elsewhere, and the click meant for it does not answer the second`, async () => {
    const page = await openQueue(name, ['r1', 'r2']);
    page.at(5000);
    await page.now(['r2']);
    page.at(5200);
    page.button('Allow once').click();
    assert.deepEqual(page.answered(), []);
    page.at(5700);
    page.button('Allow once').click();
    assert.deepEqual(page.answered(), ['r2 allow_once']);
  });

  test(`${name}: a question that has just come is not answered by the click under it, and the one above it only later`, async () => {
    const page = await openQueue(name, ['r1']);
    page.at(5000);
    await page.now(['r1', 'r2']);
    page.at(5200);
    page.button('Allow once', 1).click();
    page.button('Allow once', 0).click();
    assert.deepEqual(page.answered(), []);
  });

  test(`${name}: Enter that is held down on an answer reaches no other question`, async () => {
    const page = await openQueue(name, ['r1', 'r2']);
    page.at(5000);
    page.button('Allow once').focus();
    // Chrome presses the focused button again for every repeat of the key.
    for (let ms = 5000; ms < 8000; ms += 250) {
      page.at(ms);
      const { activeElement } = page.document;
      if (activeElement?.tagName === 'BUTTON') (activeElement as HTMLElement).click();
      await page.settle();
    }
    assert.deepEqual(page.answered(), ['r1 allow_once']);
    assert.notEqual(page.document.activeElement?.tagName, 'BUTTON');
  });

  test(`${name}: a question that comes takes no focus from where the person is`, async () => {
    const page = await openQueue(name, ['r1']);
    page.button('Deny').focus();
    const before = page.document.activeElement;
    await page.now(['r1', 'r2']);
    assert.equal(page.document.activeElement, before);
  });
}

test('the second click on "Show the question" does not answer it: its window has just come to the front under the pointer', async () => {
  const page = await openQueue('approval', ['r1']);
  // The question has been open behind the browser for a while.
  page.at(20_000);
  await page.receive({ type: 'APPROVAL_WINDOW_RAISED' });
  page.window.dispatchEvent(new page.window.Event('focus'));
  page.at(20_150);
  page.button('Allow once').click();
  assert.deepEqual(page.answered(), []);
  page.at(20_600);
  page.button('Allow once').click();
  assert.deepEqual(page.answered(), ['r1 allow_once']);
});

test('a person comes from another program: the click that gives the window its focus answers at once', async () => {
  const page = await openQueue('approval', ['r1']);
  page.at(20_000);
  page.window.dispatchEvent(new page.window.Event('focus'));
  page.button('Allow once').click();
  assert.deepEqual(page.answered(), ['r1 allow_once']);
});

test('the panel in the page: a held Enter on Deny refuses one question', async () => {
  const cards = await openCards({ trusted: true });
  let now = 10_000;
  cards.window.performance.now = () => now;
  const show = (requestId: string) => cards.show({ type: 'SHOW_PERMISSION_PROMPT', requestId, agentName: 'agent', toolName: 'computer' } as PageMessage);
  await show('r1');
  now += 1000;
  cards.button('Deny').focus();
  (cards.focused() as HTMLElement).click();
  await show('r2');
  for (let i = 0; i < 8; i++) {
    now += 250;
    cards.dropHiddenFocus();
    if (cards.focused()?.tagName === 'BUTTON') cards.focused()!.click();
  }
  assert.deepEqual(cards.sent.filter((m) => m.type === 'PERMISSION_PROMPT_DENY').map((m) => (m as { requestId: string }).requestId), ['r1']);
});

const who = { agentName: 'agent', accentColor: '#1d9bf0' };
const choice = { id: 'size', type: 'buttons', label: 'Size', placeholder: '', defaultValue: '', required: true, options: [{ value: 's', label: 'Small' }] };
for (const [what, message, label] of [
  ['permission', { type: 'SHOW_PERMISSION_PROMPT', requestId: 'r', agentName: 'agent', toolName: 'computer' }, 'Deny'],
  ['choice of the agent', { type: 'TAB_UI_SHOW_ASK', requestId: 'r', ...who, title: 'Size', description: '', fields: [choice], submitLabel: '', cancelLabel: '', position: 'center' }, 'Small'],
  ['step for the person', { type: 'TAB_UI_SHOW_HANDOFF', requestId: 'r', ...who, title: 'Sign in', instructions: '', continueLabel: '', cancelLabel: '' }, 'Continue'],
] as const) {
  test(`page, ${what}: a question that comes under the pointer is not answered by a click that was meant for the page`, async () => {
    const cards = await openCards({ trusted: true });
    let now = 10_000;
    cards.window.performance.now = () => now;
    await cards.show(message as unknown as PageMessage);
    const sent = () => cards.sent.filter((m) => /PROMPT_DENY|ASK_RESPONSE|UI_RESPONSE/.test(m.type)).length;
    now += 150;
    cards.button(label).click();
    assert.equal(sent(), 0);
    now += 600;
    cards.button(label).click();
    assert.equal(sent(), 1);
  });
}

for (const name of ['popup', 'sidepanel']) {
  test(`${name}: the second half of a double click on the last question closes no group of tabs that has moved up under it`, async () => {
    const sessions = [{ sessionId: 's1', groupTitle: 'Checkout QA', groupColor: 'orange', tabCount: 3, lifecycle: 'auto', status: 'idle', tabs: [] }];
    const page = await openQueue(name, ['r1'], { sessions });
    const close = () => page.document.querySelector<HTMLElement>('[title="Close group"]')!;
    page.at(5000);
    page.button('Always allow on this site').click();
    await page.settle();
    assert.deepEqual(page.answered(), ['r1 allow_domain']);
    page.at(5150);
    close().click();
    assert.deepEqual(page.sent.filter((m) => m.type === 'UI_CLOSE_SESSION_GROUP'), []);
    page.at(5800);
    close().click();
    assert.equal(page.sent.filter((m) => m.type === 'UI_CLOSE_SESSION_GROUP').length, 1);
  });
}
