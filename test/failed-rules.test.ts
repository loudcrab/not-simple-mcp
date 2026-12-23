// Chrome sometimes cannot read the storage, as when its files are locked. Without the rules nobody knows what an agent may do: nothing runs, nothing is
// saved over what is there, and the next call reads again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openPage } from './extension-page.ts';
import { settle, startWorker } from './worker.ts';

const SHOP = 'https://shop.example/';
/** What Chrome cannot read now: a key, or everything an administrator has set. */
const refused = new Set<string>();
const registered: { excludeMatches?: string[] }[] = [];
const { fake, areas, ask, call, fire, restart, tabs } = await startWorker(({ fake, areas }) => {
  Object.assign(areas.local, {
    nsmSecuritySettings: { preset: 'strict_ask', blockedDomains: ['payroll.example'], allowedDomains: ['shop.example'] },
    nsmAuditLog: [{ id: 'old', ts: 1, tool: 'navigate', agentName: 'Old', summary: 'navigate', status: 'ok' }],
    nsmUserscripts: [{ id: 'us_1', name: 'Mine', enabled: true, js: '1', matches: ['*://*/*'] }],
  });
  areas.session.nsmGrants = [{ sessionId: 's', subject: 'navigate', domain: 'shop.example', expiresAt: null }];
  areas.managed.blockedDomains = ['intern.example'];
  for (const name of ['local', 'session', 'managed'] as const) {
    const { get } = fake.storage[name];
    fake.storage[name].get = async (keys) => {
      if (refused.has(name) || [keys].flat().some((key) => refused.has(String(key)))) throw new Error('IO error: LOCK');
      return get(keys);
    };
  }
  Object.assign(fake, {
    userScripts: {
      getScripts: async () => registered.map((_, i) => ({ id: `us_${i}` })), configureWorld: async () => {}, unregister: async () => void registered.splice(0),
      register: async (list: object[]) => void registered.push(...list),
    },
  });
});

const errorOf = (work: Promise<object>) => work.then((reply) => ('error' in reply ? String(reply.error) : ''), (err: Error) => err.message);
const open = (url: string) => errorOf(call('s', 'tabs_create_mcp', { url }));
const LOCKED = /Chrome could not read what the extension has saved: IO error: LOCK/;
const stored = () => structuredClone({ settings: areas.local.nsmSecuritySettings, log: areas.local.nsmAuditLog, grants: areas.session.nsmGrants });
/** Long enough for the log to be written. */
const later = () => new Promise((r) => setTimeout(r, 700));

for (const key of ['nsmSecuritySettings', 'nsmGrants', 'managed']) {
  test(`${key} that cannot be read: no call runs, nothing is saved, and the next call reads again`, async () => {
    const before = stored();
    refused.add(key);
    await restart();
    await settle();
    const count = tabs.size;
    for (const url of [SHOP, 'https://payroll.example/', 'https://intern.example/']) assert.match(await open(url), LOCKED);
    assert.match(await errorOf(call('s', 'request_user_tab', { reason: 'x' })), LOCKED);
    assert.equal(tabs.size, count);
    for (const message of [{ type: 'UI_GET_STATE' }, { type: 'UI_UPDATE_SECURITY', settings: { confirmAdoptTab: false } }, { type: 'POPUP_SET_PERMISSION_MODE', mode: 'autopilot' }]) {
      assert.match(await errorOf(ask(message)), LOCKED, message.type);
    }
    await later();
    assert.deepEqual(stored(), before);

    refused.clear();
    const state = await ask({ type: 'UI_GET_STATE' });
    const { preset, blockedDomains } = state.securitySettings as { preset: string; blockedDomains: string[] };
    assert.deepEqual([preset, blockedDomains], ['strict_ask', ['payroll.example', 'intern.example']]);
    assert.match(await open('https://payroll.example/'), /SecurityBlockedError/);
    assert.match(await open('https://intern.example/'), /SecurityBlockedError/);
    assert.equal(await open(SHOP), '', 'what the person has allowed for this session still holds');
    await later();
    const log = areas.local.nsmAuditLog as { id: string; summary: string }[];
    assert.equal(log[0].id, 'old');
    assert.ok(log.some(({ summary }) => LOCKED.test(summary)), 'the calls that did not run are in the history');
    areas.local.nsmAuditLog = log.slice(0, 1);
  });
}

test('a line for the history that comes before the storage can be read is added to the others', async () => {
  refused.add('nsmSecuritySettings');
  await restart();
  await settle();
  const page = { url: SHOP, tab: { id: [...tabs.keys()][0] } };
  await ask({ type: 'EXFILTRATION_BLOCKED_AUDIT', destination: 'https://other.example/' }, page);
  await later();
  assert.deepEqual((areas.local.nsmAuditLog as { id: string }[]).map((e) => e.id), ['old']);
  refused.clear();
  await ask({ type: 'EXFILTRATION_BLOCKED_AUDIT', destination: 'https://other.example/' }, page);
  await later();
  assert.deepEqual((areas.local.nsmAuditLog as { tool: string }[]).map((e) => e.tool), ['navigate', 'url_exfiltration_guard', 'url_exfiltration_guard']);
});

test('new rules of an administrator that cannot be read stop every call until they can', async () => {
  areas.managed = { blockedDomains: ['shop.example'] } as typeof areas.managed;
  refused.add('managed');
  await fire('storage.onChanged', {}, 'managed').catch(() => {});
  assert.match(await open(SHOP), LOCKED);
  refused.clear();
  assert.match(await open(SHOP), /SecurityBlockedError/);
  areas.managed = {} as typeof areas.managed;
  await fire('storage.onChanged', {}, 'managed');
  assert.equal(await open(SHOP), '');
});

test('a browser that has no storage for administrators has no rules of one', async () => {
  const { managed } = fake.storage;
  const without = [
    { ...managed, get: async () => Promise.reject(new Error('"managed" is not available in this instance of Chrome.')) },
    { ...managed, get: async () => ({}) },
    undefined,
  ];
  for (const area of without) {
    Object.assign(fake.storage, { managed: area });
    await restart();
    await settle();
    assert.equal(await open(SHOP), '');
    assert.equal((await ask({ type: 'UI_GET_STATE' })).permissionMode, 'strict_ask');
  }
  Object.assign(fake.storage, { managed });
});

test('userscripts wait for the rules, and stay off the blocked sites', async () => {
  registered.splice(0);
  refused.add('nsmSecuritySettings');
  await restart();
  await settle();
  assert.equal(registered.length, 0);
  refused.clear();
  await ask({ type: 'UI_GET_STATE' });
  await settle();
  assert.equal(registered.length, 1);
  assert.ok(registered[0].excludeMatches!.some((p) => p.includes('payroll.example')));
});

test('stop all says when the answers of the person could not be taken back', async () => {
  const { remove } = fake.storage.session;
  fake.storage.session.remove = async () => Promise.reject(new Error('IO error: LOCK'));
  const reply = await ask({ type: 'UI_EMERGENCY_STOP' });
  fake.storage.session.remove = remove;
  assert.deepEqual([reply.ok, /IO error: LOCK/.test(String(reply.error))], [false, true]);
  assert.equal((await ask({ type: 'UI_EMERGENCY_STOP' })).ok, true);
});

for (const name of ['popup', 'sidepanel', 'options'] as const) {
  test(`${name}: settings that could not be read are not shown as if they were the defaults`, async () => {
    const page = await openPage(name, {}, 'en', { ok: false, error: 'Chrome could not read what the extension has saved: IO error: LOCK.' });
    const { document } = page.window;
    const controls = {
      popup: '#perm-segmented button, #chk-popup-tab-ui, #chk-popup-sound, #btn-sound-mute',
      sidepanel: '#chk-sp-tab-ui, #chk-sp-sound',
      options: '#sec-preset-cards button, #chk-confirmJsExecution, #sec-blocklist, #snd-enabled, #life-timeout',
    }[name];
    const usable = () => [...document.querySelectorAll<HTMLInputElement>(controls)].filter((el) => !el.disabled && !el.closest('[hidden]')).length;
    const error = () => document.getElementById('page-error')!.textContent;
    assert.match(error()!, /^The settings could not be read, .*IO error: LOCK/);
    assert.equal(usable(), 0);
    assert.equal(document.querySelectorAll('#perm-segmented .active').length, 0);
    page.answers();
    await page.tick();
    assert.equal(error(), '');
    assert.equal(usable(), document.querySelectorAll(controls).length);
  });
}
