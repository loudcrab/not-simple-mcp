import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionPage, stateOf } from './extension-page.ts';
import { startWorker } from './worker.ts';

let reloads = 0;
const { ask, fire, areas, tabs } = await startWorker(({ fake }) => void (fake.runtime.reload = () => void reloads++));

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

test('an update from a version that knew no pairing opens the welcome page once, any other update opens nothing', async () => {
  const opened = async (details: object) => {
    const before = new Set(tabs.keys());
    await fire('runtime.onInstalled', details);
    return [...tabs.values()].filter((tab) => !before.has(tab.id as number)).map((tab) => tab.url);
  };
  assert.deepEqual(await opened({ reason: 'update', previousVersion: '2.4.0' }), ['chrome-extension://self/welcome.html?updated']);
  assert.deepEqual(await opened({ reason: 'update', previousVersion: '3.0.0' }), []);
  assert.deepEqual(await opened({ reason: 'update', previousVersion: '10.2.0' }), []);
  assert.deepEqual(await opened({ reason: 'chrome_update' }), []);
  assert.deepEqual(await opened({ reason: 'install' }), ['chrome-extension://self/welcome.html']);
});

test('after such an update the welcome page says that the browser has to be paired and how, until it is', async () => {
  let state = stateOf({ health: 'no-hub' });
  const note = async (search: string) => {
    const page = await openExtensionPage('welcome', { search, reply: () => state });
    return { page, el: page.document.getElementById('w-updated')! };
  };
  assert.equal((await note('')).el.hidden, true, 'a first installation is no update');
  const { page, el } = await note('?updated');
  assert.equal(el.hidden, false);
  assert.match(el.textContent!, /version 3.*paired.*settings.*stay.*Copy the text below/is);
  assert.ok(page.document.querySelector('#setup-card textarea'), 'the text to copy');
  state = stateOf({ health: 'connecting', paired: true });
  await page.tick();
  assert.equal(el.hidden, true, 'its words point to a text that is not there now');
  state = stateOf({ health: 'connected', paired: true });
  await page.tick();
  assert.equal(el.hidden, true);
});

test('after such an update the welcome page says how many schedules are on and leads to their list', async () => {
  const on = { paused: false };
  let state = { ...stateOf({ health: 'no-hub' }), schedules: [on, { paused: true }, on] };
  const note = async (search: string) => {
    const page = await openExtensionPage('welcome', { search, reply: () => state });
    return { page, el: page.document.getElementById('w-schedules')! };
  };
  assert.equal((await note('')).el.hidden, true, 'a first installation has nothing from before');
  const { page, el } = await note('?updated');
  assert.equal(el.hidden, false);
  assert.match(el.textContent!, /Schedules that are on: 2/);
  const link = el.querySelector('a')!;
  assert.equal(link.getAttribute('href'), 'options.html#workflows');
  const settings = await openExtensionPage('options', { reply: () => state, search: '#workflows' });
  assert.deepEqual([...settings.document.querySelectorAll('.panel.active')].map((p) => p.id), ['tab-workflows']);
  assert.ok(settings.document.querySelector('#tab-workflows #opt-schedules'));

  state = { ...stateOf({ health: 'connected', paired: true }), schedules: [on] };
  await page.tick();
  assert.equal(el.hidden, false, 'also once the browser is connected');
  assert.match(el.textContent!, /Schedules that are on: 1/);
  state = { ...state, schedules: [{ paused: true }] as never };
  await page.tick();
  assert.equal(el.hidden, true);
});
