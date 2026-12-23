// The setup card in the real popup, side panel, settings and welcome page.
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { bridge, code, openPage, PAGES, pairing } from './extension-page.ts';

for (const name of PAGES) {
  test(`${name}: every state but "connected" has its reason and a prompt`, async () => {
    const page = await openPage(name, { pairing });
    const cases: [Partial<typeof bridge>, RegExp, code: boolean][] = [
      [{ pairing }, /Connect your agent/, true],
      [{ health: 'unpaired', pairing }, /Connect your agent/, true],
      [{ paired: true }, /No agent is connected/, false],
      [{ health: 'unpaired', paired: true, pairing }, /Pair this browser again/, true],
      [{ health: 'unauthorized', paired: true, pairing }, /not your hub/, true],
      [{ health: 'version-mismatch', paired: true, detail: 'Update the older one.' }, /do not match/, false],
    ];
    for (const [change, title, withCode] of cases) {
      await page.become(change);
      const { health, detail } = { ...bridge, ...change };
      assert.equal(page.card.hidden, false, health);
      assert.match(page.title()!, title);
      assert.ok(page.card.querySelector('p')!.textContent);
      const text = page.prompt().value;
      assert.ok(text.includes(`npx -y not-simple-mcp@9.8.7 setup${withCode ? ` --pair ${code}` : ''}\n`), text);
      assert.ok(text.includes('npx -y not-simple-mcp@9.8.7 doctor\n'), text);
      assert.ok(text.includes(`State: ${health}. ${detail}\n`), text);
      assert.match(text, /Extension 9\.8\.7, protocol 2, .+, browser brw_7f3a21, hub address ws:\/\/127\.0\.0\.1:18991\/extension/);
      assert.equal(text.includes('until 14:35'), withCode);
      assert.ok(!text.includes('NSM_PORT'));
    }
    for (const health of ['connected', 'connecting'] as const) {
      await page.become({ health, paired: true });
      assert.equal(page.card.hidden, true, health);
    }
  });
}

test('the prompt stays in English on a Russian page, and names a port that is not the usual one', async () => {
  const page = await openPage('popup', { pairing, url: 'ws://127.0.0.1:19500/extension' }, 'ru');
  assert.equal(page.title(), 'Подключите агента');
  assert.match(page.prompt().value, /port 19500: set NSM_PORT=19500/);
  assert.ok(!/[а-я]/i.test(page.prompt().value));
});

test('the buttons: a new code, and Copy says what really happened', async () => {
  const page = await openPage('popup', { pairing });
  page.button('New code').click();
  assert.equal(page.sent.at(-1)!.type, 'UI_NEW_PAIRING_CODE');

  page.button('Copy').click();
  await page.settle();
  assert.deepEqual(page.copied, [page.prompt().value]);
  assert.ok(page.button('Copied'));

  mock.method(page.clipboard, 'writeText', () => Promise.reject(new Error('Document is not focused')));
  page.button('Copied').click();
  await page.settle();
  assert.ok(page.button('Press Ctrl+C'));
  const { selectionStart, selectionEnd, value } = page.prompt();
  assert.deepEqual([selectionStart, selectionEnd], [0, value.length]);
});

test('an update of the state leaves the card alone when nothing has changed in it', async () => {
  const page = await openPage('popup', { pairing });
  const copy = page.button('Copy');
  copy.focus();
  page.prompt().setSelectionRange(3, 9);
  await page.become({ pairing });
  assert.equal(page.window.document.activeElement, copy);
  assert.equal(page.button('Copy'), copy);
  assert.equal(page.prompt().selectionStart, 3);
});

test('the settings page says "saved" only when every part was saved', async () => {
  const page = await openPage('options', { health: 'connected', paired: true });
  const { document, chrome } = page.window as unknown as { document: Document; chrome: { runtime: { sendMessage(m: { type: string }): Promise<unknown> } } };
  const real = chrome.runtime.sendMessage;
  const save = async (failing = '') => {
    chrome.runtime.sendMessage = async (message) => (message.type === failing ? { ok: false, error: `No: ${failing}` } : real(message));
    (document.getElementById('opt-bridge-url') as HTMLInputElement).value = 'ws://127.0.0.1:19500/extension';
    document.getElementById('btn-save-all')!.click();
    await page.settle();
    return document.getElementById('saved-toast')!.textContent;
  };
  assert.equal(await save(), 'Settings saved');
  for (const part of ['UI_UPDATE_SECURITY', 'UI_UPDATE_SOUND', 'UI_UPDATE_LIFECYCLE', 'UI_SAVE_BRIDGE']) assert.equal(await save(part), `No: ${part}`);
});

test('the popup says "connected" when it is, and something else when it is not', async () => {
  const line = async (first: Partial<typeof bridge>) => (await openPage('popup', first)).window.document.getElementById('bridge-badge-text')!.textContent!;
  const connected = await line({ health: 'connected', paired: true });
  assert.match(connected, /connected/i);
  assert.notEqual(await line({ health: 'no-hub' }), connected);
});
