import assert from 'node:assert/strict';
import test from 'node:test';
import { closedScheme, fullAddress, hostOf, navigationTarget } from '../extension-src/background/security/address.ts';
import { blockedBy, DEFAULT_SECURITY_SETTINGS } from '../extension-src/background/security/policy.ts';

test('an address is written out the way Chrome reads it', () => {
  const written: [string, string][] = [
    ['example.com', 'https://example.com/'],
    [' Example.com/A ', 'https://example.com/A'],
    ['//example.com/x', 'https://example.com/x'],
    ['https:/example.com', 'https://example.com/'],
    ['example.com:8443/x', 'https://example.com:8443/x'],
    ['localhost:3000', 'http://localhost:3000/'],
    ['localhost', 'http://localhost/'],
    ['127.0.0.1:8080/a?b#c', 'http://127.0.0.1:8080/a?b#c'],
    ['[::1]:3000', 'http://[::1]:3000/'],
    ['localhost.example.com', 'https://localhost.example.com/'],
    ['about:blank', 'about:blank'],
    ['file:/C:/x', 'file:///C:/x'],
  ];
  for (const [typed, full] of written) assert.equal(fullAddress(typed), full, typed);
  for (const typed of ['not a url', 'https://', 'http://a b', 'java\nscript:alert(1)', '']) assert.throws(() => fullAddress(typed), { code: 'INVALID_ARGS' }, typed);
});

test('navigate takes an address, a step in the history or a reload', () => {
  assert.equal(navigationTarget({ url: ' Back ' }), 'back');
  assert.equal(navigationTarget({ url: 'forward' }), 'forward');
  assert.equal(navigationTarget({ reload: true }), 'reload');
  assert.equal(navigationTarget({ url: 'backup.test' }), 'https://backup.test/');
  assert.throws(() => navigationTarget({}), { code: 'INVALID_ARGS' });
});

test('only the web, blank pages and allowed files are open to tools', () => {
  for (const url of ['https://a.test/', 'http://a.test/', 'about:blank', 'about:blank#x', '']) assert.equal(closedScheme(url, false), null, url);
  const closed = ['file:///C:/x', 'chrome:settings', 'CHROME://settings', 'brave://x', 'edge://x', 'javascript:1', 'data:text/html,x', 'blob:https://a.test/1', 'filesystem:https://a.test/x', 'ms-settings:x', 'about:srcdoc', 'view-source:https://a.test/', 'mail.google.com'];
  for (const url of closed) assert.ok(closedScheme(url, false), url);
  assert.equal(closedScheme('file:///C:/x', true), null);
});

test('a site rule covers every way to write the site', () => {
  const settings = { ...DEFAULT_SECURITY_SETTINGS, blockedDomains: ['bad.test', 'пример.рф', '*.корп.рф'] };
  for (const typed of ['bad.test', 'https://bad.test./', 'https://user@BAD.test:8443/', 'пример.рф', 'https://a.корп.рф/x', 'mail.google.com', 'https://mail.google.com./u/0']) {
    assert.match(String(blockedBy(settings, fullAddress(typed))), /is blocked/, typed);
  }
  for (const typed of ['good.test', 'notbad.test', 'https://good.test/?next=https://bad.test/']) assert.equal(blockedBy(settings, fullAddress(typed)), null, typed);
  assert.equal(hostOf('https://bad.test./'), 'bad.test');
});
