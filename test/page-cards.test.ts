import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildSync } from 'esbuild';
import type { AskPayload, ContentMessage, PageMessage } from '../extension-src/shared/messages.ts';
import { openPage } from './page.ts';

const SRC = path.join(import.meta.dirname, '../extension-src');
const scripts = ['shared/i18n.ts', 'content/cursor-motion.ts', 'content/agent-visual-indicator.ts'].map(
  (file) => buildSync({ entryPoints: [path.join(SRC, file)], bundle: true, write: false, format: 'iife' }).outputFiles[0].text
);

/** A page with our cards script in it. */
async function openCards({ html = '<input id="page">', lang = 'en' } = {}) {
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
  for (const script of scripts) window.eval(script);
  await new Promise((r) => setImmediate(r));

  return {
    window,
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

const ask = (rest: Partial<AskPayload>): AskPayload => ({
  type: 'TAB_UI_SHOW_ASK',
  requestId: 'r1',
  agentName: 'claude',
  accentColor: '#1d9bf0',
  title: 'Delivery',
  description: '',
  fields: [],
  submitLabel: '',
  cancelLabel: '',
  position: 'center',
  ...rest,
});
const field = (id: string, type: string, rest: object = {}) =>
  ({ id, type, label: `${id} label`, placeholder: '', defaultValue: '', required: false, options: [], ...rest }) as AskPayload['fields'][number];

test('a note that is being typed survives a screenshot', async () => {
  const cards = await openCards({ html: '<h1>Shop</h1>' });
  await cards.show({ type: 'NSM_START_STICKER_MODE', requestId: 'n1' } as PageMessage);
  cards.document.querySelector('h1')?.dispatchEvent(new cards.window.MouseEvent('click', { bubbles: true, composed: true, detail: 1, clientX: 5, clientY: 5 }));
  const input = cards.find<HTMLInputElement>('input[type=text]');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(cards.focused(), input);
  input.value = 'Wrong price';

  const host = cards.document.getElementById('nsm-agent-shadow-host') as HTMLElement;
  await cards.show({ type: 'HIDE_FOR_TOOL_USE' });
  const hidden = host.style.opacity === '0' || input.closest<HTMLElement>('#nsm-sticker-layer')?.style.visibility === 'hidden';
  assert.ok(hidden, 'the screenshot does not show the note');
  cards.dropHiddenFocus();
  await cards.show({ type: 'SHOW_AFTER_TOOL_USE' });
  assert.equal(host.style.opacity, '');

  cards.press(cards.focused() ?? cards.document.body, 'Enter');
  const added = cards.sent.find((m) => m.type === 'NSM_STICKER_ADDED');
  assert.equal(added?.sticker.note, 'Wrong price');
});

test('a card that asks can be read and filled from the keyboard', async () => {
  const cards = await openCards();
  const pageInput = cards.document.getElementById('page') as HTMLElement;
  pageInput.focus();
  await cards.show(ask({
    fields: [
      field('city', 'text'),
      field('note', 'textarea'),
      field('size', 'select', { options: [{ value: 's', label: 'S' }] }),
      field('speed', 'radio', { options: [{ value: 'fast', label: 'Fast' }] }),
      field('extras', 'checkbox', { options: [{ value: 'gift', label: 'Gift' }] }),
      field('pay', 'buttons', { options: [{ value: 'card', label: 'Card' }] }),
    ],
  }));
  const card = cards.find('#nsm-ui-ask');
  assert.deepEqual([card.getAttribute('role'), card.getAttribute('aria-label')], ['dialog', 'Delivery']);
  assert.equal(cards.focused(), card, 'the focus is in the card and on no button');
  const labelled = ['input[type=text]', 'textarea', 'select'].map((s) => cards.find<HTMLInputElement>(`#nsm-ui-ask ${s}`).labels?.[0]?.textContent);
  assert.deepEqual(labelled, ['city label', 'note label', 'size label']);
  const groups = cards.all('#nsm-ui-ask [role=group], #nsm-ui-ask [role=radiogroup]').map((g) => g.getAttribute('aria-label'));
  assert.deepEqual(groups, ['speed label', 'extras label', 'pay label']);

  // Shortcuts of the page do not see what is typed into a card.
  let seen = 0;
  cards.document.addEventListener('keydown', () => seen++);
  cards.press(cards.find('#nsm-ui-ask textarea'), 's');
  assert.equal(seen, 0);

  cards.button('Cancel').click();
  assert.equal(cards.document.activeElement, pageInput, 'the page gets its focus back');
});

test('a card with an empty required field is not sent', async () => {
  const cards = await openCards();
  await cards.show(ask({
    fields: [
      field('speed', 'radio', { required: true, options: [{ value: 'fast', label: 'Fast' }] }),
      field('city', 'text', { required: true }),
      field('extras', 'checkbox', { required: true, options: [{ value: 'gift', label: 'Gift' }] }),
      field('terms', 'checkbox', { required: true }),
      field('comment', 'text'),
    ],
  }));
  const answers = () => cards.sent.filter((m) => m.type === 'TAB_UI_RESPONSE');
  const [city] = cards.all('#nsm-ui-ask input[type=text]') as HTMLInputElement[];
  const [gift, terms] = cards.all('#nsm-ui-ask input[type=checkbox]') as HTMLInputElement[];
  const submit = () => cards.button('Send').click();
  const change = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new cards.window.Event('input', { bubbles: true }));
  };

  change(city, '  ');
  for (const expected of [city, gift, terms]) {
    submit();
    assert.equal(answers().length, 0);
    assert.equal(cards.focused(), expected);
    assert.equal(cards.all('#nsm-ui-ask [role=alert]').length, 1);
    if (expected === city) change(city, 'Oslo');
    else expected.click();
  }
  submit();
  assert.deepEqual(answers()[0]?.payload.values, { speed: 'fast', city: 'Oslo', extras: ['gift'], terms: true, comment: '' });
});

test('every card has a role and a name, every button a name in words', async () => {
  const cards = await openCards({ lang: 'ru' });
  const who = { agentName: 'claude', accentColor: '#1d9bf0' };
  await cards.show(ask({ title: '' }));
  await cards.show({ type: 'TAB_UI_SHOW_HANDOFF', requestId: 'h', ...who, title: 'Sign in', instructions: '', continueLabel: '', cancelLabel: '' });
  await cards.show({
    type: 'TAB_UI_SHOW_MOCK_SWITCHER', requestId: null, blocking: false, ...who, title: '', activePresetId: 'b', autoReload: false, activeRoutesCount: 1,
    presets: [{ id: 'a', label: 'A', description: '', routeCount: 0 }, { id: 'b', label: 'B', description: '', routeCount: 1 }],
  });
  await cards.show({
    type: 'TAB_UI_SHOW_PROGRESS', ...who, title: 'Checkout', message: '', allowPause: true, allowSkip: true, allowCancel: true, paused: false,
    steps: [{ title: 'Cart', status: 'done' }, { title: 'Pay', status: 'error' }],
  });
  await cards.show({ type: 'SHOW_PERMISSION_PROMPT', requestId: 'p', agentName: 'claude', toolName: 'form_input', domain: 'a.example', riskTier: 'sensitive', summary: 'Fill' } as PageMessage);
  await cards.show({ type: 'SHOW_TAB_ASK', requestId: 't', agentName: 'claude' } as PageMessage);
  await cards.show({ type: 'NSM_START_STICKER_MODE', requestId: 'n' } as PageMessage);
  await cards.show({ type: 'UPDATE_TRACE_PILL', spanCount: 3 } as PageMessage);

  const panels = cards.all('.nsm-panel').map((p) => [p.id, p.getAttribute('role'), p.getAttribute('aria-label')]);
  assert.deepEqual(panels, [
    ['nsm-permission-banner', 'alertdialog', 'claude · form_input'],
    ['nsm-ui-ask', 'dialog', 'Нужен ваш ответ'],
    ['nsm-ui-handoff', 'alertdialog', 'Sign in'],
    ['nsm-ui-mock', 'region', 'Подмена ответов'],
    ['nsm-ui-progress', 'region', 'Checkout'],
    ['nsm-tab-ask-bar', 'alertdialog', 'claude просит доступ к этой вкладке'],
  ]);
  assert.notEqual(cards.focused()?.tagName, 'BUTTON', 'a stray Enter allows nothing');
  for (const button of cards.all('button')) {
    const name = button.getAttribute('aria-label') ?? button.textContent ?? '';
    assert.match(name, /\p{L}/u, button.outerHTML);
  }
  assert.deepEqual(cards.all('.nsm-mock-chip').map((c) => c.getAttribute('aria-pressed')), ['false', 'true']);
  assert.deepEqual(cards.all('.nsm-prog-dot').map((d) => d.getAttribute('aria-label')), ['готово', 'ошибка']);
});

test('notes speak the language of the extension and can be added from the keyboard', async () => {
  const cards = await openCards({ html: '<button id="buy">Buy</button>', lang: 'ru' });
  await cards.show({ type: 'NSM_START_STICKER_MODE', requestId: 'n' } as PageMessage);
  const buy = cards.document.getElementById('buy') as HTMLElement;
  buy.getBoundingClientRect = () => ({ left: 100, top: 200, right: 140, bottom: 220, width: 40, height: 20, x: 100, y: 200 }) as DOMRect;
  buy.focus();
  buy.click(); // what Enter on a focused button does: a click with detail 0 and no position
  const input = cards.find<HTMLInputElement>('#nsm-sticker-layer input');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(cards.focused(), input);
  input.value = 'Переименовать';
  cards.press(input, 'Enter');
  const added = cards.sent.find((m) => m.type === 'NSM_STICKER_ADDED');
  assert.deepEqual(added?.sticker.coordinate, [120, 210]);
  assert.equal(cards.document.activeElement, buy);

  const pin = cards.find('.nsm-sticker-pin');
  assert.deepEqual([pin.getAttribute('role'), pin.getAttribute('aria-label')], ['note', '#1 Переименовать']);
  buy.click();
  const words = cards.all('#nsm-sticker-layer button, #nsm-sticker-layer span').map((n) => n.textContent).join(' ');
  assert.doesNotMatch(`${words} ${cards.find<HTMLInputElement>('#nsm-sticker-layer input').placeholder}`.replace('Enter', ''), /[a-z]{3,}/i);
});
