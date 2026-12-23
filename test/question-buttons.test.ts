// The same question is shown on the page, in a window of its own, in the popup and in the side panel.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PageMessage } from '../extension-src/shared/messages.ts';
import { openCards } from './cards.ts';
import '../extension-src/shared/i18n.ts';
import { languagePack, openExtensionPage, stateOf } from './extension-page.ts';

const who = { agentName: 'agent', accentColor: '#1d9bf0' };
const permission = (requestId: string) => ({ type: 'SHOW_PERMISSION_PROMPT', requestId, agentName: 'agent', toolName: 'computer' }) as PageMessage;
const tabAsk = (requestId: string) => ({ type: 'SHOW_TAB_ASK', requestId, ...who, hint: '', position: 'top' }) as PageMessage;
const choice = { id: 'size', type: 'buttons', label: 'Size', placeholder: '', defaultValue: '', required: true, options: [{ value: 's', label: 'Small' }] };
const cardAsk = (requestId: string) => ({ type: 'TAB_UI_SHOW_ASK', requestId, ...who, title: 'Size', description: '', fields: [choice], submitLabel: '', cancelLabel: '', position: 'center' }) as PageMessage;
const handoff = (requestId: string) => ({ type: 'TAB_UI_SHOW_HANDOFF', requestId, ...who, title: 'Sign in', instructions: '', continueLabel: '', cancelLabel: '' }) as PageMessage;
const mocks = (requestId: string) => ({ type: 'TAB_UI_SHOW_MOCK_SWITCHER', requestId, blocking: true, ...who, title: '', activePresetId: 'a', autoReload: false, activeRoutesCount: 0, presets: [] }) as PageMessage;

/** The clock of the page stands still until the test moves it. */
async function openPageWithClock() {
  const cards = await openCards({ trusted: true });
  let now = 10_000;
  cards.window.performance.now = () => now;
  const answers = () => cards.sent.flatMap((m) => (/PROMPT_DENY|ASK_RESPONSE|UI_RESPONSE/.test(m.type) ? [(m as { requestId: string }).requestId] : []));
  return { ...cards, answers, pass: (ms: number) => void (now += ms) };
}

for (const [name, question, label] of [
  ['permission, refused', permission, 'Deny'],
  ['request for a tab', tabAsk, 'Share tab'],
  ['request for a tab, refused', tabAsk, 'Decline'],
  ['choice of the agent', cardAsk, 'Small'],
  ['choice of the agent, refused', cardAsk, 'Cancel'],
  ['step for the person', handoff, 'Continue'],
  ['step for the person, refused', handoff, 'Cancel'],
  ['set of answers of the network', mocks, 'Continue with this preset'],
] as const) {
  test(`page, ${name}: a double click answers one question, not the next one in its place`, async () => {
    const page = await openPageWithClock();
    await page.show(question('first'));
    page.pass(600);
    page.button(label).click();
    await page.show(question('second'));
    page.pass(150);
    page.button(label).click();
    assert.deepEqual(page.answers(), ['first']);
    page.pass(600);
    page.button(label).click();
    assert.deepEqual(page.answers(), ['first', 'second']);
  });
}

test('page: the second click does not answer the question that was behind the first one', async () => {
  const page = await openPageWithClock();
  await page.show(tabAsk('behind'));
  await page.show(permission('front'));
  page.pass(600);
  page.button('Deny').click();
  page.pass(150);
  page.button('Share tab').click();
  assert.deepEqual(page.answers(), ['front']);
});

test('the panel in the page says that a question waits in its own window; it has no button that allows', async () => {
  const page = await openPageWithClock();
  await page.show(permission('p'));
  const panel = page.find('#nsm-permission-banner');
  assert.deepEqual([...panel.querySelectorAll('button')].map((b) => b.textContent), ['Show the question', 'Deny']);
  assert.match(panel.textContent ?? '', /agent · computer.*in the window of the extension/s);
  page.pass(600);
  page.button('Show the question').click();
  assert.deepEqual(page.sent.at(-1), { type: 'PERMISSION_PROMPT_SHOW' });
  assert.ok(panel.classList.contains('visible'), 'the question is still open');
});

const ask = (requestId: string) => ({ requestId, agentName: 'agent', toolName: 'computer', domain: 'shop.example', riskTier: 'sensitive', summary: `Question ${requestId}` });

for (const name of ['approval', 'popup', 'sidepanel'])
  test(`${name}: a double click answers one question, not the next one that has just moved up`, async () => {
    let pendingApprovals = [ask('r1'), ask('r2')];
    const page = await openExtensionPage(name, {
      reply: ({ type, requestId }) => {
        if (type === 'UI_GET_STATE') return { ...stateOf({ health: 'connected', paired: true }), pendingApprovals };
        if (type === 'UI_RESOLVE_APPROVAL') pendingApprovals = pendingApprovals.filter((q) => q.requestId !== requestId);
        return { ok: true };
      },
    });
    const { performance } = page.window;
    const start = performance.now();
    const at = (ms: number) => void (performance.now = () => start + ms);
    const press = async () => {
      [...page.document.querySelectorAll('button')].find((b) => b.textContent === 'Allow once')!.click();
      await page.settle();
    };
    const answered = () => page.sent.filter((m) => m.type === 'UI_RESOLVE_APPROVAL').map((m) => m.requestId);
    at(1000);
    await press();
    at(1150);
    await press();
    assert.deepEqual(answered(), ['r1']);
    at(2000);
    await press();
    assert.deepEqual(answered(), ['r1', 'r2']);
  });

test('the answers stand in one order with the refusal at the end, and both places say when the time is over', async () => {
  const page = await openPageWithClock();
  await page.show(permission('r1'));
  const window = await openExtensionPage('approval', { reply: () => ({ ...stateOf({}), pendingApprovals: [{ requestId: 'r1', agentName: 'agent', toolName: 'computer', domain: 'shop.example', riskTier: 'sensitive' }] }) });
  const texts = (buttons: Iterable<Element>) => [...buttons].map((b) => b.textContent);
  const inWindow = texts(window.document.querySelectorAll('.nsm-approval-btns button'));
  assert.deepEqual(texts(page.all('.nsm-perm-actions button')), ['Show the question', 'Deny']);
  assert.deepEqual(inWindow, ['Allow once', 'Allow for 1 hour', 'Allow for this session', 'Always allow on this site', 'Deny']);
  for (const place of [window.document.querySelector('.nsm-approval-card'), page.all('.nsm-perm-actions')[0].parentElement]) assert.match(place!.textContent!, /refused after 90 seconds/);
});

test('every answer that allows says so in every language', () => {
  const verbs = {
    en: 'allow', ru: 'разреш', de: 'erlaub', es: 'permitir', 'es-419': 'permitir', fr: 'autoriser', hi: 'अनुमति', id: 'izinkan', it: 'consenti', ja: '許可', ko: '허용', 'pt-BR': 'permitir',
  };
  for (const [lang, verb] of Object.entries(verbs)) {
    const pack = languagePack(lang) ?? (globalThis.NsmI18n.DICT as Record<string, Record<string, string>>)[lang];
    for (const key of ['allow_once', 'allow_hour', 'allow_session', 'allow_domain']) assert.ok(pack[key].toLowerCase().includes(verb), `${lang} ${key}: ${pack[key]}`);
    assert.equal(new Set(['allow_once', 'allow_hour', 'allow_session', 'allow_domain'].map((key) => pack[key])).size, 4, lang);
    assert.ok(!pack.deny_btn.toLowerCase().includes(verb), `${lang}: ${pack.deny_btn}`);
  }
});
