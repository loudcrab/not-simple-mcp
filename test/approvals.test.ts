import assert from 'node:assert/strict';
import test from 'node:test';
import { RunningCall, stoppedByUser } from '../extension-src/background/running-call.ts';
import { type ApprovalSurface, Approvals } from '../extension-src/background/security/approvals.ts';
import { SecurityManager } from '../extension-src/background/security-manager.ts';
import { installFakeChrome } from './fake-chrome.ts';

const question = {
  sessionId: 's', agentName: 'Agent', tabId: 1, toolName: 'computer', domain: 'a.test', riskTier: 'sensitive', summary: 'Pay', detailPreview: '',
};
const tick = () => new Promise((r) => setImmediate(r));

function surface(log: string[], name: string, { fails = false, hideMs = 0 } = {}): ApprovalSurface {
  const act = (what: string) => async () => {
    log.push(`${name} ${what}`);
    if (fails) throw new Error('This surface is broken');
    if (what === 'hide' && hideMs) await new Promise((r) => setTimeout(r, hideMs));
    log.push(`${name} ${what} done`);
  };
  return { show: act('show'), hide: act('hide') };
}

test('every surface shows the question, and all of them are cleared before the call goes on', async () => {
  const log: string[] = [];
  const approvals = new Approvals();
  approvals.addSurface(surface(log, 'broken', { fails: true }));
  approvals.addSurface(surface(log, 'window', { hideMs: 20 }));
  const asked = approvals.ask(question).then((answer) => log.push(answer));
  await tick();
  const [{ requestId, summary }] = approvals.list();
  assert.equal(summary, 'Pay');
  assert.equal(approvals.answer(requestId, 'allow_once'), true);
  await asked;
  assert.deepEqual(log, ['broken show', 'window show', 'window show done', 'broken hide', 'window hide', 'window hide done', 'allow_once']);
  assert.equal(approvals.answer(requestId, 'allow_domain'), false, 'a late answer changes nothing');
  assert.deepEqual(approvals.list(), []);
});

test('a stopped call takes its question down everywhere', async () => {
  const log: string[] = [];
  const approvals = new Approvals();
  approvals.addSurface(surface(log, 'window'));
  const call = new RunningCall('s');
  const asked = approvals.ask(question, call);
  await tick();
  call.stop(stoppedByUser());
  await assert.rejects(asked, { name: 'CancelledError' });
  assert.deepEqual(approvals.list(), []);
  assert.ok(log.includes('window hide done'));
});

test('a question of the policy is on the page, and an answer from any surface settles it', async () => {
  const { fake } = installFakeChrome();
  const sent: { type: string; requestId?: string }[] = [];
  fake.tabs.sendMessage = async (...[, message]: unknown[]) => void sent.push(message as (typeof sent)[number]);
  const security = new SecurityManager();
  const checked = security.checkToolPermission('s', 1, 'javascript_tool', 'https://a.test/', { text: '1' });
  for (let i = 0; i < 5; i++) await tick();
  const [{ requestId, domain, tabId }] = security.approvals.list();
  assert.deepEqual({ domain, tabId }, { domain: 'a.test', tabId: 1 });
  security.approvals.answer(requestId, 'allow_once');
  assert.equal((await checked).allowed, true);
  assert.deepEqual(sent.map((m) => [m.type, m.requestId]), [['SHOW_PERMISSION_PROMPT', requestId], ['HIDE_PERMISSION_PROMPT', requestId]]);
});

test('a question nobody answers is refused after 90 seconds, not allowed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answer = '';
  void new Approvals().ask(question).then((given) => (answer = given));
  t.mock.timers.tick(89_999);
  await tick();
  assert.equal(answer, '');
  t.mock.timers.tick(1);
  await tick();
  assert.equal(answer, 'deny_timeout');
});
