// The settings page over the real service worker: while something else changes the settings, or a person has not saved yet.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SENSITIVE_SITES } from '../extension-src/background/security/policy.ts';
import { openExtensionPage } from './extension-page.ts';
import { startWorker } from './worker.ts';

const excluded: string[][] = [];
const { ask, call, answer, alarms } = await startWorker(({ fake }) => {
  Object.assign(fake, {
    userScripts: {
      getScripts: async () => [], configureWorld: async () => {}, unregister: async () => {},
      register: async (list: { excludeMatches?: string[] }[]) => void excluded.push(...list.map((s) => s.excludeMatches ?? [])),
    },
  });
});
type State = { securitySettings: { preset: string; allowedDomains: string[]; blockedDomains: string[] }; soundSettings: { enabled: boolean; volume: number }; lifecycleSettings: { autoIdleTimeoutMinutes: number } };
const state = async () => (await ask({ type: 'UI_GET_STATE' })) as unknown as State;

async function openSettings(reply: (message: { type: string }) => unknown = ask) {
  const page = await openExtensionPage('options', { reply });
  const field = (id: string) => page.document.getElementById(id) as HTMLInputElement;
  /** What the person was asked before something is deleted, and the answer. */
  const confirms = { asked: [] as string[], answer: true };
  page.window.confirm = (text) => (confirms.asked.push(text ?? ''), confirms.answer);
  return {
    ...page,
    confirms,
    field,
    toast: () => field('saved-toast').textContent,
    save: async () => {
      field('btn-save-all').click();
      await page.settle();
    },
  };
}

test('saving the volume does not take back what was changed elsewhere meanwhile', async () => {
  const { field, save, document } = await openSettings();
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'strict_ask' });
  const opening = call('buyer', 'tabs_create_mcp', { url: 'https://shop.example/' });
  await answer('allow_domain');
  await opening;
  field('snd-volume').value = '20';
  await save();
  const { securitySettings, soundSettings } = await state();
  assert.equal(soundSettings.volume, 0.2);
  assert.equal(securitySettings.preset, 'strict_ask');
  assert.ok(securitySettings.allowedDomains.includes('shop.example'));
  // After saving the page shows what is in force.
  assert.ok(document.querySelector('[data-preset=strict_ask]')!.classList.contains('active'));
  assert.match(field('sec-allowlist').value, /shop\.example/);
});

test('a page that could not read the settings saves none of its empty fields over them', async () => {
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { blockedDomains: ['old.example'] } });
  let isRead = false;
  const { field, save, tick } = await openSettings((message) => (message.type === 'UI_GET_STATE' && !isRead ? { ok: false, error: 'IO error' } : ask(message)));
  field('sec-blocklist').value = 'new.example';
  await save();
  assert.deepEqual((await state()).securitySettings.blockedDomains, ['old.example']);
  isRead = true;
  await tick();
  assert.equal(field('sec-blocklist').value, 'old.example');
  field('sec-blocklist').value += '\nnew.example';
  await save();
  assert.deepEqual((await state()).securitySettings.blockedDomains, ['old.example', 'new.example']);
});

test('switching a userscript or clearing the history keeps what a person has typed and not saved yet', async () => {
  await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'create', name: 'Hide banners', js: 'void 0', matches: ['*://*/*'] } });
  const { field, save, settle, document } = await openSettings();
  field('sec-blocklist').value = 'bank.example';
  document.querySelector<HTMLElement>('[data-preset=autopilot]')!.click();
  document.querySelector<HTMLInputElement>('#us-list input[type=checkbox]')!.click();
  await settle();
  field('opt-clear-audit').click();
  await settle();
  assert.equal(field('sec-blocklist').value, 'bank.example');
  assert.ok(document.querySelector('[data-preset=autopilot]')!.classList.contains('active'));
  await save();
  const { securitySettings } = await state();
  assert.deepEqual([securitySettings.preset, securitySettings.blockedDomains], ['autopilot', ['bank.example']]);
});

test('a blocked path keeps its case, and userscripts stay off that page', async () => {
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'smart_guard' });
  await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'create', name: 'Everywhere', js: 'void 0', matches: ['*://*/*'] } });
  const { field, save } = await openSettings();
  field('sec-blocklist').value = 'Example.com/Admin';
  excluded.length = 0;
  await save();
  assert.deepEqual((await state()).securitySettings.blockedDomains, ['example.com/Admin']);
  assert.ok(excluded.at(-1)?.some((pattern) => pattern.includes('example.com/Admin')), JSON.stringify(excluded.at(-1)));
});

type Schedule = { id: string; alarmName: string; paused?: boolean };
type Flows = { schedules: Schedule[]; workflows: { id: string; name: string }[] };
const flows = async () => (await ask({ type: 'UI_GET_STATE' })) as unknown as Flows;
async function schedule(name: string, when: object) {
  const { workflow } = await call('me', 'workflow_recorder', { action: 'save', name, steps: [{ type: 'navigate', url: 'https://shop.example/' }] });
  return (await allowed({ action: 'schedule', workflowId: (workflow as { id: string }).id, ...when })) as unknown as Schedule;
}
/** An agent asks before it changes a saved flow or a schedule. */
async function allowed(args: object) {
  const [result] = await Promise.all([call('me', 'workflow_recorder', args), answer('allow_once')]);
  return result;
}

test('a schedule is in the settings: when it runs, a switch and a button that deletes it', async () => {
  const hourly = await schedule('Check the cart', { intervalMinutes: 45 });
  await schedule('Morning report', { dailyAt: '08:05' });
  const { document, settle, confirms, tick } = await openSettings();
  document.querySelector<HTMLElement>('.rail-item[data-tab=workflows]')!.click();
  const rows = () => [...document.querySelectorAll('#opt-schedules .nsm-row')];
  assert.match(rows()[0].textContent!, /Check the cart.*45/s);
  assert.match(rows()[1].textContent!, /Morning report.*08:05/s);
  const box = rows()[0].querySelector<HTMLInputElement>('input[type=checkbox]')!;
  assert.deepEqual([box.checked, box.getAttribute('aria-label')], [true, 'Check the cart']);

  box.click();
  await settle();
  assert.equal((await flows()).schedules.find((sc) => sc.id === hourly.id)?.paused, true);
  assert.ok(!alarms.has(hourly.alarmName));
  box.click();
  await settle();
  assert.equal((await flows()).schedules.find((sc) => sc.id === hourly.id)?.paused, false);
  assert.ok(alarms.has(hourly.alarmName));

  // "Stop all" somewhere else is seen here without a reload, and takes no focus away.
  box.focus();
  await ask({ type: 'UI_EMERGENCY_STOP' });
  await tick();
  assert.deepEqual([box.checked, document.activeElement === box], [false, true]);

  const remove = [...rows()[0].querySelectorAll('button')].at(-1)!;
  confirms.answer = false;
  remove.click();
  await settle();
  assert.equal((await flows()).schedules.length, 2, 'the person has said no');
  confirms.answer = true;
  remove.click();
  await settle();
  assert.match(confirms.asked.at(-1)!, /Check the cart/);
  assert.deepEqual([(await flows()).schedules.length, rows().length], [1, 1]);
});

test('a recorded flow is in the settings, and deleting it says that its schedules go too', async () => {
  const { document, settle, confirms } = await openSettings();
  const row = (name: string) => [...document.querySelectorAll('#opt-workflows .nsm-row')].find((el) => el.textContent!.includes(name));
  const remove = async (name: string) => {
    [...row(name)!.querySelectorAll('button')].at(-1)!.click();
    await settle();
    return confirms.asked.at(-1)!;
  };
  assert.doesNotMatch(await remove('Check the cart'), /schedules/, 'it has none');
  assert.match(await remove('Morning report'), /Morning report.*schedules/s);
  const { schedules, workflows } = await flows();
  assert.deepEqual([schedules, workflows], [[], []]);
  assert.match(document.getElementById('opt-workflows')!.textContent!, /Nothing recorded/);
  assert.match(document.getElementById('opt-schedules')!.textContent!, /No schedules/);
});

test('a schedule that could not be saved keeps its switch and says why', async () => {
  const sc = await schedule('Check the cart', { intervalMinutes: 45 });
  const { document, settle, toast } = await openSettings();
  await allowed({ action: 'unschedule', scheduleId: sc.id });

  document.querySelector<HTMLInputElement>('#opt-schedules input[type=checkbox]')!.click();
  await settle();
  assert.match(toast()!, /not found/);
});

test('the history says what was done and how it ended', async () => {
  await assert.rejects(call('me', 'workflow_recorder', { action: 'delete', workflowId: 'nope' }));
  const { document } = await openSettings();
  assert.match(document.getElementById('opt-audit-rows')!.textContent!, /workflow_recorder\.delete: Workflow 'nope' not found/);
});

test('a userscript and the history are deleted only after a question', async () => {
  await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'create', name: 'Dark shop', js: 'void 0', matches: ['*://*/*'] } });
  const { document, field, settle, confirms } = await openSettings();
  const scripts = async () => ((await ask({ type: 'UI_GET_STATE' })).userscripts as { name: string }[]).map((s) => s.name);
  const history = async () => ((await ask({ type: 'UI_GET_AUDIT_LOG' })).auditLog as unknown[]).length;
  const remove = () => [...[...document.querySelectorAll('#us-list .nsm-row')].find((el) => el.textContent!.includes('Dark shop'))!.querySelectorAll('button')].at(-1)!.click();
  await call('me', 'tabs_create_mcp');
  assert.ok((await history()) > 0);
  confirms.answer = false;
  remove();
  field('opt-clear-audit').click();
  await settle();
  assert.equal(confirms.asked.length, 2);
  assert.match(confirms.asked[0], /Dark shop/);
  assert.ok((await scripts()).includes('Dark shop'));
  assert.ok((await history()) > 0);
  confirms.answer = true;
  remove();
  field('opt-clear-audit').click();
  await settle();
  assert.ok(!(await scripts()).includes('Dark shop'));
  assert.equal(await history(), 0);
});

test('the settings name the protected sites, what an answer counts for and what Autopilot opens, in the chosen language', async () => {
  const { field, document, settle } = await openSettings();
  const note = () => field('sec-sensitive-note').textContent!;
  for (const site of SENSITIVE_SITES) assert.ok(note().includes(site), site);
  assert.match(note(), /unless you allow one yourself or choose "Autopilot"/);
  assert.match(field('sec-allowlist-note').textContent!, /"Always allow on this site".*every agent.*"Allow for this session".*Chrome closes.*"Stop all"/);
  assert.match(document.querySelector('[data-preset=autopilot]')!.textContent!, /banks are open/);
  field('lang').value = 'de';
  field('lang').dispatchEvent(new (document.defaultView as unknown as { Event: typeof Event }).Event('change'));
  await settle();
  assert.match(note(), /Agenten und Skripte.*\*\.chase\.com/);
});

test('a screen reader hears which part, mode and sound of the settings is chosen', async () => {
  const { document } = await openSettings();
  const chosen = (group: string) => [...document.querySelectorAll<HTMLElement>(group)].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.tab ?? b.dataset.preset ?? b.dataset.tone);
  assert.deepEqual([chosen('.rail-item'), chosen('.preset-card'), chosen('.tone-card')], [['security'], ['smart_guard'], ['chime']]);
  document.querySelector<HTMLElement>('[data-tab=audit]')!.click();
  document.querySelector<HTMLElement>('[data-preset=strict_ask]')!.click();
  document.querySelector<HTMLElement>('[data-tone=bell]')!.click();
  assert.deepEqual([chosen('.rail-item'), chosen('.preset-card'), chosen('.tone-card')], [['audit'], ['strict_ask'], ['bell']]);
});

test('a mode that is shown as chosen, but was changed in the popup, is really chosen by a click and "Save"', async () => {
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'smart_guard' });
  const { document, save, toast } = await openSettings();
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' });
  document.querySelector<HTMLElement>('[data-preset=smart_guard]')!.click();
  await save();
  assert.deepEqual([(await state()).securitySettings.preset, toast()], ['smart_guard', 'Settings saved']);
});

test('sites that an answer has added while the settings were open stay after "Save", and a line that is taken out goes', async () => {
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { allowedDomains: ['a.example', 'old.example'], blockedDomains: ['b.example'] } });
  const { field, save } = await openSettings();
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { allowedDomains: ['a.example', 'old.example', 'answered.example'], blockedDomains: ['b.example', 'elsewhere.example'] } });
  field('sec-allowlist').value = 'a.example\ntyped.example';
  field('sec-blocklist').value = 'typed.b.example';
  await save();
  const { allowedDomains, blockedDomains } = (await state()).securitySettings;
  assert.deepEqual([allowedDomains, blockedDomains], [['a.example', 'answered.example', 'typed.example'], ['elsewhere.example', 'typed.b.example']]);
});

test('"Save" does not turn the sound on again that was muted in the popup meanwhile', async () => {
  const { field, save } = await openSettings();
  await ask({ type: 'UI_UPDATE_SOUND', settings: { enabled: false } });
  field('snd-volume').value = '35';
  await save();
  assert.equal((await state()).soundSettings.enabled, false);
});

test('"Save" does not take back the rules of tab groups that another settings page has saved', async () => {
  const { field, save } = await openSettings();
  await ask({ type: 'UI_UPDATE_LIFECYCLE', settings: { autoIdleTimeoutMinutes: 25 } });
  field('life-close-disconnect').checked = !field('life-close-disconnect').checked;
  await save();
  assert.equal((await state()).lifecycleSettings.autoIdleTimeoutMinutes, 25);
});

test('another language keeps what a person has typed and not saved yet', async () => {
  const { field, window, settle } = await openSettings();
  field('sec-blocklist').value = 'bank.example';
  field('lang').value = 'de';
  field('lang').dispatchEvent(new window.Event('change'));
  await settle();
  assert.equal(field('sec-blocklist').value, 'bank.example');
});

test('choosing a security mode in settings takes effect at once, follows popup changes, and reverts on error', async () => {
  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' });
  const { document, field, settle, tick, toast } = await openSettings();
  field('sec-blocklist').value = 'draft.example';
  document.querySelector<HTMLElement>('[data-preset=smart_guard]')!.click();
  await settle();
  assert.equal((await state()).securitySettings.preset, 'smart_guard');
  assert.equal(toast(), 'Settings saved');
  assert.equal(field('sec-blocklist').value, 'draft.example');
  assert.ok(!(await state()).securitySettings.blockedDomains.includes('draft.example'));

  await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode: 'strict_ask' });
  await tick();
  assert.equal(document.querySelector('[data-preset=strict_ask]')!.getAttribute('aria-pressed'), 'true');

  const failing = await openSettings((message) => (message.type === 'POPUP_SET_PERMISSION_MODE' ? { ok: false, error: 'Storage full' } : ask(message)));
  failing.document.querySelector<HTMLElement>('[data-preset=autopilot]')!.click();
  await failing.settle();
  assert.match(failing.toast()!, /Storage full/);
  assert.equal(failing.document.querySelector('[data-preset=strict_ask]')!.getAttribute('aria-pressed'), 'true');
  assert.equal(failing.document.querySelector('[data-preset=autopilot]')!.getAttribute('aria-pressed'), 'false');
});

test('the blocked-sites field states that ports are ignored for the host', async () => {
  const { document, field, window, settle } = await openSettings();
  assert.equal(field('sec-blocklist').getAttribute('aria-describedby'), 'sec-blocklist-note');
  const note = () => document.getElementById('sec-blocklist-note')!.textContent!;
  assert.match(note(), /localhost:19402.*every port/i);
  field('lang').value = 'ru';
  field('lang').dispatchEvent(new window.Event('change'));
  await settle();
  assert.match(note(), /localhost:19402.*все порты/i);
});
