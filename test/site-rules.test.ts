import assert from 'node:assert/strict';
import test from 'node:test';
import { blockedMatchPatterns, DEFAULT_SECURITY_SETTINGS } from '../extension-src/background/security/policy.ts';
import { SecurityManager } from '../extension-src/background/security-manager.ts';
import { installFakeChrome } from './fake-chrome.ts';

async function manager(blockedDomains: string[]) {
  installFakeChrome();
  const mgr = new SecurityManager();
  await mgr.saveSettings({ blockedDomains, allowedDomains: ['example.com', '*.shop.test'] });
  return mgr;
}

test('a rule with a path blocks that page and what is below it, not the site', async () => {
  const mgr = await manager(['example.com/admin', 'https://*.shop.test/*/billing/', 'app.test/#/users']);
  const blocked = [
    'https://example.com/admin',
    'https://example.com/admin/',
    'https://example.com:8443/admin/users?id=1',
    'https://example.com/ADMIN?x=1',
    'https://example.com/%61dmin',
    'https://example.com//admin',
    'https://example.com/a/../admin',
    'https://eu.shop.test/me/billing/cards',
    'https://app.test/#/users/7',
  ];
  const open = [
    'https://example.com/',
    'https://example.com/administrator',
    'https://example.com/public/admin',
    'https://eu.shop.test/me',
    'https://app.test/#/home',
    'https://other.test/admin',
  ];
  for (const url of blocked) {
    assert.ok(mgr.isUrlBlocked(url), url);
    assert.equal(mgr.classifyAction('read_page', {}, { url }).tier, 'blocked', url);
  }
  for (const url of open) assert.equal(mgr.isUrlBlocked(url), false, url);
});

test('a rule copied from the address bar blocks that page, whatever is encoded in it', async () => {
  const page = 'https://ru.wiki.test/wiki/%D0%97%D0%B0%D0%BC%D0%BE%D0%BA';
  for (const rule of [page, 'ru.wiki.test/wiki/Замок', 'RU.WIKI.TEST//wiki/замок/']) {
    const mgr = await manager([rule]);
    assert.ok(mgr.isUrlBlocked(page), rule);
    assert.ok(mgr.isUrlBlocked(`${page};v=2`), rule);
    assert.equal(mgr.isUrlBlocked('https://ru.wiki.test/wiki/%D0%97%D0%B0%D0%BC%D0%BE%D0%BA%D0%B8'), false, rule);
  }
  const patterns = (await manager([page, 'Example.com/Admin/'])).getProtectedExcludeMatchPatterns();
  assert.ok(patterns.includes('*://ru.wiki.test/wiki/%D0%97%D0%B0%D0%BC%D0%BE%D0%BA/*'));
  assert.ok(patterns.includes('*://example.com/Admin'), 'as typed: Chrome minds the case of a path');
});

test('a site rule still blocks the whole site, however it was typed', async () => {
  const mgr = await manager(['https://bad.test/', '*.worse.test']);
  assert.ok(mgr.isUrlBlocked('https://bad.test/any'));
  assert.ok(mgr.isDomainBlocked('bad.test'));
  assert.ok(mgr.isUrlBlocked('https://a.worse.test/'));
});

test('a click that lands on a blocked page of the same site stops the agent', async () => {
  const mgr = await manager(['example.com/admin']);
  const move = (to: string) => mgr.checkUnexpectedDomainTransition('s', 1, 'https://example.com/', to);
  assert.equal((await move('https://example.com/admin')).ok, false);
  assert.equal((await move('https://example.com/docs')).ok, true);
});

test('userscripts are kept off blocked pages', async () => {
  const mgr = await manager(['example.com/admin', '*.worse.test']);
  const patterns = mgr.getProtectedExcludeMatchPatterns();
  for (const p of ['*://example.com/admin', '*://example.com/admin/*', '*://example.com/admin?*', '*://worse.test/*', '*://*.worse.test/*']) {
    assert.ok(patterns.includes(p), p);
  }
  assert.ok(!patterns.includes('*://example.com/*'));
});

test('userscripts are kept off the protected sites, unless the person allowed one or runs on autopilot', () => {
  const patterns = (change: object) => blockedMatchPatterns({ ...DEFAULT_SECURITY_SETTINGS, ...change });
  for (const site of ['*://*.chase.com/*', '*://chase.com/*', '*://accounts.google.com/*', '*://web.telegram.org/*']) assert.ok(patterns({}).includes(site), site);
  assert.ok(!patterns({ allowedDomains: ['chase.com'] }).includes('*://chase.com/*'));
  assert.deepEqual(patterns({ preset: 'autopilot' }), []);
  assert.deepEqual(patterns({ protectSensitiveSites: false }), []);
});
