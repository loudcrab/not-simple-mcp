// Which browser a call means by its name, while some of the paired ones are away. It never reaches another one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { beforeEach, describe, test } from 'node:test';
import { browser, call, type FakeExtension, hub, type Json, pair, restartHub, sleep, soon, stateFile, useHub } from './hub-helpers.ts';

useHub();
const calls = (ext: { seen: Json[] }) => ext.seen.filter((m) => m.type === 'TOOL_CALL');
const failure = (work: Promise<unknown>) => work.then((result) => `it worked: ${JSON.stringify(result)}`, (err: Error) => err.message);
/** The extension keeps the name it is given and says it in every HELLO from then on, see bridge.ts. */
const takesNames = (ext: FakeExtension) =>
  ext.ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw)) as Json;
    if (msg.type === 'RENAME_BROWSER') ext.send({ type: 'TOOL_RESULT', requestId: msg.requestId, success: true, result: { browserId: 'x', label: msg.label } });
  });
const rename = (browserId: string, label: string) => soon(call('browser_targets', { action: 'rename', browserId, label }));
const read = (browserId?: string, timeoutMs?: number) => soon(hub.callExtensionTool('s1', 'read_page', { tabId: 1, browserId }, { timeoutMs }) as Promise<Json>, 12_000);
/** What a call says that finds no browser. */
const refusal = (browserId?: string) => failure(read(browserId, 500));
const saved = () => JSON.parse(fs.readFileSync(stateFile('pairings.json'), 'utf8')) as { browsers: Record<string, Json>; usedCodes: Json };
const closed = async (ext: FakeExtension) => (ext.close(), await sleep(100));
/** The list of paired browsers cannot be read until the returned function is called. */
function listAside() {
  fs.renameSync(stateFile('pairings.json'), stateFile('aside'));
  fs.mkdirSync(stateFile('pairings.json'));
  return () => (fs.rmdirSync(stateFile('pairings.json')), fs.renameSync(stateFile('aside'), stateFile('pairings.json')));
}

let a: FakeExtension;
let b: FakeExtension;

describe('a browser that got its name after it was paired', () => {
  // As people have it: paired under the name the extension makes up, and named later.
  beforeEach(async () => {
    a = await pair({ id: 'brw_a', label: 'Google Chrome (aaaa)' });
    b = await pair({ id: 'brw_b', label: 'Google Chrome (bbbb)' });
    for (const ext of [a, b]) takesNames(ext);
    await rename('brw_a', 'Work');
    await rename('brw_b', 'Work laptop');
  });

  test('its calls do not go to the other one when it is closed', async () => {
    await closed(a);
    const said = await refusal('Work');
    assert.equal(calls(b).length, 0, said);
  });

  test('nor when the hub has just started and the other one is back first', async () => {
    const keys = [a.key, b.key];
    await restartHub();
    const other = await browser({ id: 'brw_b', label: 'Work laptop', secret: keys[1] });
    const work = failure(read('Work'));
    await sleep(300);
    const own = await browser({ id: 'brw_a', label: 'Work', secret: keys[0] });
    const said = await work;
    assert.deepEqual([calls(own).length, calls(other).length], [1, 0], said);
  });

  test('nor does the other one become the browser of the session', async () => {
    await closed(a);
    assert.match(await failure(hub.callExtensionTool('s1', 'browser_targets', { action: 'select', label: 'Work' }, { timeoutMs: 500 })), /No connected browser matches 'Work'/);
  });

  test('its new name is the only thing that changes in the list', async () => {
    const before = saved();
    await rename('brw_a', 'Home');
    before.browsers.brw_a.label = 'Home';
    assert.deepEqual(saved(), before);
  });
});

test('a name that a browser says when it connects counts from then on', async () => {
  a = await pair({ id: 'brw_a', label: 'Google Chrome (aaaa)' });
  b = await pair({ id: 'brw_b', label: 'Work laptop' });
  await closed(a);
  await closed(await browser({ id: 'brw_a', label: 'Work', secret: a.key }));
  const said = await refusal('Work');
  assert.equal(calls(b).length, 0, said);
});

test('a name that a browser had when it was paired and has given away does not count any more', async () => {
  a = await pair({ id: 'brw_a', label: 'Work' });
  b = await pair({ id: 'brw_b', label: 'Work laptop' });
  takesNames(a);
  await rename('brw_a', 'Home');
  await closed(a);
  assert.equal((await read('Work')).from, 'brw_b');
});

test('the name of a browser that is not paired is not kept, whatever its id is', async () => {
  await browser({ id: '__proto__', label: 'Work' });
  assert.equal(({} as Json).label, undefined);
  assert.equal(fs.existsSync(stateFile('pairings.json')), false);
});

describe('two paired browsers with similar names', () => {
  beforeEach(async () => {
    a = await pair({ id: 'brw_a', label: 'Work' });
    b = await pair({ id: 'brw_b', label: 'Work laptop' });
    await closed(a);
  });

  test('while the list of paired ones cannot be read, or is damaged, a part of a name does not decide, and a whole one does', async () => {
    const back = listAside();
    const said = await refusal('Work');
    assert.equal(calls(b).length, 0, said);
    assert.match(said, /No connected browser matches 'Work'\. .* cannot be read now, so only an id or a whole name counts/);
    assert.equal((await read('work LAPTOP')).from, 'brw_b');
    back();
    fs.writeFileSync(stateFile('pairings.json'), '{');
    assert.match(await refusal('lap'), /only an id or a whole name counts/);
    assert.equal((await read('brw_b')).from, 'brw_b');
  });

  test('a call for the one that is away waits for it also while the list cannot be read', async () => {
    const back = listAside();
    const work = read('brw_a');
    work.catch(() => {});
    await sleep(300);
    back();
    await browser({ id: 'brw_a', label: 'Work', secret: a.key });
    assert.equal((await work).from, 'brw_a');
  });

  test('a part of a name that fits both goes to the one that is connected', async () => {
    const began = performance.now();
    assert.equal((await read('wor')).from, 'brw_b');
    assert.ok(performance.now() - began < 1500);
  });

  test('a refusal says that the one it means is away, and does not offer another one in its place', async () => {
    const away = /brw_a \(Work\) is paired but not connected now, and another one has other tabs and sign-ins\. Ask the user to open it\.$/;
    const said = await refusal('Work');
    assert.match(said, /^No connected browser matches 'Work'\. Connected: brw_b \(Work laptop\)\. /);
    assert.match(said, away);
    // The same for the browser that a session has worked in.
    const back = await browser({ id: 'brw_a', label: 'Work', secret: a.key });
    await soon(call('browser_targets', { action: 'select', browserId: 'brw_a' }));
    await closed(back);
    const own = await refusal();
    assert.match(own, /^The browser of this session, brw_a, is not connected\. /);
    assert.match(own, away);
    // Nobody knows this one, so there is only the choice.
    assert.match(await refusal('nobody'), /Choose one with browser_targets action="select"\.$/);
  });

  test('only a call that needs a browser waits for it: a list and a rename do not', async () => {
    takesNames(b);
    const began = performance.now();
    const { connectedCount } = await soon(call('browser_targets', { action: 'list', browserId: 'Work' }));
    await call('browser_targets', { action: 'rename', label: 'Work' }, 's2');
    assert.equal(connectedCount, 1);
    assert.ok(performance.now() - began < 1500, `${performance.now() - began} ms`);
  });
});

test('a call that names its browser waits for it also when no browser is there yet', async () => {
  const { key } = await pair({ id: 'brw_a', label: 'Work' });
  await restartHub();
  const work = read('Work');
  work.catch(() => {});
  await sleep(300);
  await browser({ id: 'brw_a', label: 'Work', secret: key });
  assert.equal((await work).from, 'brw_a');
});
