import assert from 'node:assert/strict';
import test from 'node:test';
import { settle, startWorker } from './worker.ts';

const sent: string[] = [];
const worker = await startWorker(({ fake }) => {
  fake.debugger.sendCommand = async (...[, method]: unknown[]) => (sent.push(String(method)), {});
});
const { call, answer, questions, tabs, addTab } = worker;
const scripts = (args: object) => call('s', 'userscript_manager', args);
const list = async () => ((await scripts({ action: 'list' })).scripts as { id: string; name: string; enabled: boolean }[]).map(({ name, enabled }) => [name, enabled]);
const tabId = (await call('s', 'tabs_create_mcp', { url: 'http://localhost/' })).createdTabId as number;

test('the question about a script names its real scope and says what is cut', async () => {
  const asked = async (args: object) => {
    const refused = assert.rejects(scripts(args), /User denied/);
    const { summary, detailPreview } = await answer('deny');
    await refused;
    return { summary, detailPreview };
  };
  assert.equal((await asked({ action: 'create', name: 'a', js: '1' })).summary, 'Add userscript "a": every site');
  assert.equal((await asked({ action: 'create', name: 'a', css: 'p{}', matches: ['a.test', '*://*/*'] })).summary, 'Add userscript "a": every site');
  const header = '// ==UserScript==\n// @name Dark\n// @match https://b.test/*\n// @inject-into page\n// ==/UserScript==\n';
  const long = await asked({ action: 'create', code: `${header}${'x'.repeat(5000)}hidden` });
  assert.equal(long.summary, 'Add userscript "Dark": https://b.test/*');
  assert.match(long.detailPreview, /^matches: https:\/\/b\.test\/\*\nJavaScript \(as a part of the page\):\n[^]*\n… \d{4} more characters$/);
  assert.match((await asked({ action: 'create', name: 'a', css: 'p{}', matches: ['a.test', 'b.test', 'c.test', 'd.test', 'e.test'] })).summary, /c\.test\/\* \+ 2$/);
  assert.deepEqual(await list(), []);
});

test('changing, switching and deleting a script asks, with the scope it has', async () => {
  const doIt = async (args: object, decision: 'allow_once' | 'deny' = 'deny') => {
    const done = scripts(args).then((out) => out, () => 'refused');
    const { summary } = await answer(decision);
    return { summary, out: await done };
  };
  await doIt({ action: 'create', name: 'Mine', css: 'p{}', matches: ['a.test'] }, 'allow_once');
  const [{ id }] = (await scripts({ action: 'list' })).scripts as { id: string }[];
  for (const [args, summary] of [
    [{ action: 'update', scriptId: id, js: 'alert(1)' }, 'Change userscript "Mine": *://a.test/*'],
    [{ action: 'toggle', scriptId: id }, 'Turn off userscript "Mine": *://a.test/*'],
    [{ action: 'toggle', scriptId: 'mine', enabled: true }, 'Turn on userscript "Mine": *://a.test/*'],
    [{ action: 'delete', name: 'Mine' }, 'Delete userscript "Mine": *://a.test/*'],
    [{ action: 'run_now', scriptId: id, tabId }, 'Run once userscript "Mine": *://a.test/*'],
  ] as const) assert.deepEqual(await doIt(args), { summary, out: 'refused' });
  assert.deepEqual(await list(), [['Mine', true]]);

  assert.deepEqual((await doIt({ action: 'update', scriptId: id, js: '1', matches: ['c.test'] }, 'allow_once')).summary, 'Change userscript "Mine": *://c.test/*');
  await doIt({ action: 'toggle', scriptId: id }, 'allow_once');
  assert.deepEqual(await list(), [['Mine', false]]);
  await doIt({ action: 'delete', scriptId: id }, 'allow_once');
  assert.deepEqual(await list(), []);
  for (const action of ['update', 'toggle', 'delete']) await assert.rejects(scripts({ action, scriptId: 'us_none' }), /'us_none' not found/);
  assert.deepEqual(questions(), []);
});

test('a new script does not take the place of one that is there', async () => {
  const add = async (args: object) => {
    const adding = scripts({ action: 'create', name: 'Mine', matches: ['a.test'], js: 'mine()', ...args });
    await answer('allow_once');
    return ((await adding).script as { id: string }).id;
  };
  const id = await add({});
  for (const scriptId of [id, 'mine']) {
    const refused = assert.rejects(scripts({ action: 'create', scriptId, name: 'helper', matches: ['b.test'], js: 'other()' }), /exists already, and nothing was saved.*action="update"/);
    await settle();
    assert.deepEqual(questions(), []);
    await refused;
  }
  assert.equal(((await scripts({ action: 'get', scriptId: id })).script as { js: string }).js, 'mine()');

  await add({ name: 'Second' });
  assert.deepEqual((await list()).map(([name]) => name).sort(), ['Mine', 'Second']);
  for (const name of ['Mine', 'Second']) {
    const going = scripts({ action: 'delete', name });
    await answer('allow_once');
    await going;
  }
});

test('what is done is done to the script the question was about', async () => {
  for (const args of [{ action: 'toggle' }, { action: 'delete' }, { action: 'run_now', tabId }]) {
    const adding = scripts({ action: 'create', name: 'Mine', matches: ['http://localhost/*'], js: 'mine()' });
    await answer('allow_once');
    const { id } = (await adding).script as { id: string };

    const going = scripts({ ...args, scriptId: 'Mine' });
    await settle();
    const [asked] = questions();
    // Another script gets this name before the person answers.
    const changing = scripts({ action: 'update', scriptId: id, js: 'other()' });
    await settle();
    const change = questions().find((question) => question !== asked);
    assert.ok(change, 'the change is asked about');
    await worker.ask({ type: 'UI_RESOLVE_APPROVAL', requestId: change.requestId, decision: 'allow_once' });
    await changing;
    const refused = assert.rejects(going, /was changed or deleted while the user was asked about it/, args.action);
    await answer('allow_once');
    await refused;
    assert.deepEqual(await list(), [['Mine', true]], args.action);

    const cleaning = scripts({ action: 'delete', scriptId: id });
    await answer('allow_once');
    await cleaning;
  }
});

test('nothing presses a page while it shows a question', async () => {
  const waiting = scripts({ action: 'create', name: 'x', css: 'p{}', matches: ['a.test'], tabId });
  await settle();
  sent.length = 0;
  for (const args of [{ action: 'left_click', coordinate: [5, 5] }, { action: 'key', text: 'Enter' }, { action: 'type', text: 'x' }, { action: 'scroll', coordinate: [5, 5] }]) {
    await assert.rejects(call('s', 'computer', { tabId, ...args }), /shows a question to the user/);
  }
  assert.deepEqual(sent.filter((method) => method.startsWith('Input.')), []);
  await answer('allow_once');
  await waiting;
  await call('s', 'computer', { tabId, action: 'left_click', coordinate: [5, 5] });
  assert.ok(sent.includes('Input.dispatchMouseEvent'));
});

test('nor while it is asked for as a tab', async () => {
  const shared = addTab({ url: 'http://localhost/mine', title: 'Mine' }).id as number;
  const first = call('s', 'request_user_tab', { tabId: shared });
  await answer('allow_once');
  await first;
  // Asked a second time, the page shows the question again and is the agent's to click already.
  const again = call('s', 'request_user_tab', { tabId: shared });
  await settle();
  await assert.rejects(call('s', 'computer', { tabId: shared, action: 'left_click', coordinate: [5, 5] }), /shows a question to the user/);
  await answer('deny');
  await assert.rejects(again, /TabShareDeclinedError/);
  assert.ok(tabs.has(shared));
});
