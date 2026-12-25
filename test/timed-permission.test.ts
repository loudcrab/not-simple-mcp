import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { SecurityManager } from '../extension-src/background/security-manager.ts';
import type { Answer } from '../extension-src/background/security/approvals.ts';
import { Grants } from '../extension-src/background/security/grants.ts';
import { installFakeChrome } from './fake-chrome.ts';

const HOUR = 60 * 60_000;
const SITE = 'https://a.test/';

/** Runs a call; when it asks, answers with `decision`. Returns whether it asked. */
async function call(mgr: SecurityManager, tool: string, decision: Answer = 'deny', url = SITE, sessionId = 's') {
  const pending = mgr.checkToolPermission(sessionId, null, tool, url, { url });
  await new Promise((r) => setImmediate(r));
  const [asked] = mgr.listPendingApprovals();
  if (asked) mgr.handlePromptResponse(asked.requestId, decision);
  return { asked: Boolean(asked), allowed: (await pending).allowed };
}

function setup(t: TestContext) {
  const { areas } = installFakeChrome();
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  return { areas, mgr: new SecurityManager() };
}

test('a permission for an hour covers that tool on that site and ends on time', async (t) => {
  const { mgr } = setup(t);
  assert.deepEqual(await call(mgr, 'navigate', 'allow_hour'), { asked: true, allowed: true });
  assert.deepEqual(await call(mgr, 'navigate'), { asked: false, allowed: true });
  assert.equal((await call(mgr, 'navigate', 'deny', 'https://b.test/')).asked, true);
  assert.equal((await call(mgr, 'navigate', 'deny', SITE, 'another agent')).asked, true);
  t.mock.timers.tick(HOUR - 1);
  assert.equal((await call(mgr, 'navigate')).asked, false);
  t.mock.timers.tick(1);
  assert.deepEqual(await call(mgr, 'navigate'), { asked: true, allowed: false });
  assert.equal((await call(mgr, 'computer')).asked, true, 'the site itself is not remembered either');
});

test('an hour for one tool that always asks is not an hour for another', async (t) => {
  const { mgr } = setup(t);
  assert.equal((await call(mgr, 'javascript_tool', 'allow_hour')).asked, true);
  assert.equal((await call(mgr, 'javascript_tool')).asked, false);
  assert.equal((await call(mgr, 'read_network_body')).asked, true);
});

test('a restarted service worker keeps the permission and its end', async (t) => {
  const { mgr } = setup(t);
  await call(mgr, 'navigate', 'allow_hour');
  t.mock.timers.tick(HOUR - 1);
  assert.equal((await call(new SecurityManager(), 'navigate')).asked, false);
  t.mock.timers.tick(1);
  assert.equal((await call(new SecurityManager(), 'navigate')).asked, true);
});

test('a blocked site stays blocked, and stopping all agents ends the permission', async (t) => {
  const { areas, mgr } = setup(t);
  await call(mgr, 'navigate', 'allow_hour');
  await mgr.saveSettings({ blockedDomains: ['a.test'] });
  assert.deepEqual(await call(mgr, 'navigate'), { asked: false, allowed: false });
  await mgr.saveSettings({ blockedDomains: [] });
  await mgr.endGrants();
  assert.equal((await call(mgr, 'navigate')).asked, true);
  assert.equal(areas.session.nsmGrants, undefined);
});

test('a permission for the session outlives a later one for an hour', async (t) => {
  setup(t);
  const grants = new Grants();
  const tool = { sessionId: 's', subject: 'computer' };
  const hour = Date.now() + HOUR;
  await grants.add({ ...tool, expiresAt: null }, ['a.test']);
  await grants.add({ ...tool, expiresAt: hour }, ['a.test']);
  await grants.add({ sessionId: 's', subject: 'one question', expiresAt: hour }, ['a.test']);
  t.mock.timers.tick(HOUR + 1);
  assert.equal(grants.has('s', 'computer', 'a.test'), true, 'the one for the session ended with the hour');
  assert.equal(grants.has('s', 'one question', 'a.test'), false, 'the one for an hour has ended');
});
