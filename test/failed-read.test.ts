// Chrome sometimes cannot read the storage. That is not an empty one: the call fails, nothing is written over what is there, and the next call reads again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Recording, Schedule, Workflow } from '../extension-src/background/workflow-manager.ts';
import { languagePack } from './extension-page.ts';
import { settle, startWorker } from './worker.ts';

const SITE = 'https://board.example/';
const step = { type: 'navigate', url: SITE };
/** What Chrome cannot read now. */
const refused = new Set<string>();
const registered = new Map<string, unknown>([['us_old', { id: 'us_old' }]]);
let pageId = 0;
let notesId = 0;

const { fake, areas, ask, call, fire, restart, listeners, alarms, documentOf } = await startWorker(({ fake, areas, addTab, documentOf, listeners }) => {
  pageId = addTab({ url: SITE }).id as number;
  notesId = addTab({ url: SITE }).id as number;
  void fake.tabs.group({ tabIds: [pageId], groupId: 50 });
  Object.assign(areas.local, {
    nsmSecuritySettings: { preset: 'autopilot' },
    nsmWorkflows: [{ id: 'wf_old', name: 'Order', steps: [step], stepCount: 1 }] as Partial<Workflow>[],
    nsmWorkflowSchedules: [{ id: 'sched_old', workflowId: 'wf_old', workflowName: 'Order', alarmName: 'nsm_wf_sched_old', intervalMinutes: 5 }] as Partial<Schedule>[],
    nsmUserscripts: [{ id: 'us_old', name: 'Old', enabled: true, js: '1', matches: [`${SITE}*`] }],
    nsmUserscriptValues: { us_old: { count: 7 } },
    nsmLifecycleSettings: { closeAutoGroupsOnDisconnect: true },
    nsmSoundSettings: { tone: 'bell', onError: false },
    nsmUiLang: 'de',
    nsmUiPack: languagePack('de'),
  });
  Object.assign(areas.session, {
    nsmSessions: { first: { sessionId: 'first', groupId: 50, windowId: 1, baseTitle: 'First', sharedTabIds: [], lastActivityAt: Date.now() } },
    nsmPageMarks: { secret: [{ tabId: pageId, documentId: documentOf(pageId), origin: new URL(SITE).origin }], code: [] },
    nsmStickers: [[notesId, [{ id: 'st_old', index: 1, status: 'open', comment: 'Old' }]]],
    nsmRecordings: [{ id: 'wf_rec', tabId: 999, name: 'Running', steps: [], sessionId: 'first' }] as Partial<Recording>[],
  });
  for (const area of [fake.storage.local, fake.storage.session]) {
    const { get } = area;
    area.get = async (keys) => {
      if ([keys].flat().some((key) => refused.has(String(key)))) throw new Error('IO error: LOCK');
      return get(keys);
    };
  }
  for (const key of ['nsmWorkflows', 'nsmUserscripts', 'nsmLifecycleSettings', 'nsmSoundSettings', 'nsmUiLang', 'nsmPageMarks', 'nsmStickers', 'nsmRecordings']) refused.add(key);
  Object.assign(fake, {
    userScripts: {
      getScripts: async () => [...registered.values()],
      register: async (list: { id: string }[]) => list.forEach((s) => registered.set(s.id, s)),
      update: async (list: { id: string }[]) => list.forEach((s) => registered.set(s.id, s)),
      unregister: async ({ ids }: { ids: string[] }) => ids.forEach((id) => registered.delete(id)),
      configureWorld: async () => {},
    },
  });
  Object.assign(fake.runtime, { onUserScriptMessage: { addListener: (fn: never) => void listeners.set('userscript', [fn]) } });
});

/** While Chrome cannot read `key` the call leaves everything as it is and says so, and it works at the next try. */
async function readsAgain(area: 'local' | 'session', key: string, act: () => Promise<Record<string, unknown>>) {
  const before = structuredClone(areas[area][key]);
  const { error } = await act();
  assert.deepEqual(areas[area][key], before);
  assert.ok(error);
  refused.delete(key);
  assert.equal((await act()).error, undefined);
}
const errorOf = (work: Promise<Record<string, unknown>>) => work.catch((err: Error) => ({ error: err.message }));

test('what could not be read stops neither the rest of the start nor what Chrome runs already', async () => {
  assert.ok(alarms.has('nsm-ws-watchdog'), 'the start came to its end');
  await ask({ type: 'UI_UPDATE_SECURITY', settings: { confirmFileUpload: false } });
  assert.deepEqual([...registered.keys()], ['us_old']);
});

test('settings of groups', async () => {
  await readsAgain('local', 'nsmLifecycleSettings', () => ask({ type: 'UI_UPDATE_LIFECYCLE', settings: { autoIdleTimeoutMinutes: 5 } }));
  const { closeAutoGroupsOnDisconnect, autoIdleTimeoutMinutes } = areas.local.nsmLifecycleSettings as Record<string, unknown>;
  assert.deepEqual([closeAutoGroupsOnDisconnect, autoIdleTimeoutMinutes], [true, 5]);
});

test('settings of sounds', async () => {
  await readsAgain('local', 'nsmSoundSettings', () => ask({ type: 'UI_UPDATE_SOUND', settings: { volume: 0.3 } }));
  const { tone, onError, volume } = areas.local.nsmSoundSettings as Record<string, unknown>;
  assert.deepEqual([tone, onError, volume], ['bell', false, 0.3]);
});

test('which page holds a value that a person typed', async () => {
  await readsAgain('session', 'nsmPageMarks', () =>
    errorOf(call('first', 'javascript_tool', { tabId: pageId, text: '1' })).then(({ error }) => (/holds a value/.test(String(error)) ? {} : { error: error ?? 'it ran' }))
  );
  assert.equal((areas.session.nsmPageMarks as { secret: { documentId: string }[] }).secret[0].documentId, documentOf(pageId));
});

test('notes of the person', async () => {
  const page = { url: SITE, tab: { id: notesId } };
  await readsAgain('session', 'nsmStickers', () => ask({ type: 'NSM_STICKER_ADDED', sticker: { id: 'st_new', index: 2, status: 'open' } }, page));
  const [[, notes]] = areas.session.nsmStickers as [number, { id: string }[]][];
  assert.deepEqual(notes.map((s) => s.id), ['st_old', 'st_new']);
});

test('recorded flows, their schedules and running recordings', async () => {
  const save = () => ask({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'save', name: 'New', steps: [step] } });
  refused.delete('nsmRecordings');
  await readsAgain('local', 'nsmWorkflows', save);
  assert.deepEqual((areas.local.nsmWorkflows as Workflow[]).map((w) => w.name), ['Order', 'New']);
  assert.equal((areas.local.nsmWorkflowSchedules as Schedule[]).length, 1);
  assert.ok(alarms.has('nsm_wf_sched_old'));
});

test('userscripts and what they have saved', async () => {
  const setValue = () => new Promise<Record<string, unknown>>((resolve) => (listeners.get('userscript')![0] as (...args: unknown[]) => void)({ __nsmGmRpc: true, scriptId: 'us_old', op: 'setValue', key: 'name', value: 'x' }, { id: 'self', url: SITE }, resolve));
  assert.equal((await setValue()).error, 'Chrome could not read what the extension has saved: IO error: LOCK. Nothing was changed, try again.');
  await readsAgain('local', 'nsmUserscripts', () => ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'create', name: 'New', js: '1', matches: [`${SITE}*`] } }));
  assert.deepEqual((areas.local.nsmUserscripts as { name: string }[]).map((s) => s.name), ['Old', 'New']);
  assert.equal((await setValue()).ok, true);
  assert.deepEqual((areas.local.nsmUserscriptValues as Record<string, unknown>).us_old, { count: 7, name: 'x' });
  assert.equal(registered.size, 2);
});

test('the chosen language, when a new version brings new texts', async () => {
  globalThis.fetch = (async (url: string) => ({ json: async () => languagePack(/(\S+)\.json/.exec(url.split('/').at(-1)!)![1]) })) as never;
  const { get } = fake.storage.local;
  // Only the first read of the start fails.
  fake.storage.local.get = (keys) => get(keys).finally(() => [keys].flat().includes('nsmUiLang') && refused.delete('nsmUiLang'));
  await fire('runtime.onInstalled', { reason: 'update', previousVersion: '3.0.0' });
  await settle();
  assert.deepEqual([areas.local.nsmUiLang, areas.local.nsmUiPack], ['de', languagePack('de')]);
});

test('sessions of other agents', async () => {
  refused.add('nsmSessions');
  await restart();
  await settle();
  await readsAgain('session', 'nsmSessions', () => errorOf(call('second', 'tabs_context_mcp', { createIfEmpty: true })));
  assert.deepEqual(Object.keys(areas.session.nsmSessions as object), ['first', 'second']);
});

test('a session of which Chrome could not list the tabs is neither empty nor closed', async () => {
  const { query } = fake.tabs;
  const group = () => (areas.session.nsmSessions as Record<string, { groupId: number }>).first?.groupId;
  for (const [tool, args] of [['tabs_context_mcp', { createIfEmpty: true }], ['tabs_manage_mcp', { action: 'close_group' }]] as const) {
    fake.tabs.query = async () => Promise.reject(new Error('Chrome is busy'));
    const { error } = await errorOf(call('first', tool, args));
    fake.tabs.query = query;
    assert.deepEqual([group(), error], [50, 'Chrome is busy'], tool);
  }
});

test('a sound setting that is changed while the others are still being read', async () => {
  const { loadSoundSettings, saveSoundSettings } = (await import(`../extension-src/background/sound.ts?${pageId}`)) as typeof import('../extension-src/background/sound.ts');
  await Promise.all([loadSoundSettings(), saveSoundSettings({ volume: 0.9 })]);
  const { tone, volume } = areas.local.nsmSoundSettings as Record<string, unknown>;
  assert.deepEqual([tone, volume], ['bell', 0.9]);
});
