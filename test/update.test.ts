import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionPage } from './extension-page.ts';
import { startWorker } from './worker.ts';

let reloads = 0;
const { ask, fire, areas } = await startWorker(({ fake }) => void (fake.runtime.reload = () => void reloads++));

const open = async (name: string, lang?: string) => {
  const page = await openExtensionPage(name, { lang, reply: (message) => ask(message) });
  const at = (selector: string) => page.document.querySelector(selector) as HTMLElement;
  return { ...page, text: () => at('#update-text').textContent, button: at('#btn-update') };
};

test('a new version is only shown, and a click installs it', async () => {
  const early = await open('popup');
  assert.deepEqual([early.text(), early.button.hidden], ['', true]);

  await fire('runtime.onUpdateAvailable', { version: '9.8.7' });
  await early.tick();
  assert.match(early.text() ?? '', /Version 9\.8\.7 is ready/);

  for (const name of ['popup', 'sidepanel', 'options']) {
    const page = await open(name, 'ru');
    assert.equal(page.text(), 'Готова версия 9.8.7. Обновление прервёт агентов, которые сейчас работают.', name);
    assert.deepEqual([page.button.hidden, page.button.textContent], [false, 'Обновить'], name);
    assert.equal(reloads, 0, 'nothing is installed before the click');
    page.button.click();
    await page.settle();
    assert.equal(reloads, 1, name);
    reloads = 0;
  }
});

test('the version is remembered for as long as the browser runs, not longer', () => {
  assert.equal(areas.session.nsmUpdateVersion, '9.8.7');
  assert.equal(areas.local.nsmUpdateVersion, undefined);
});
