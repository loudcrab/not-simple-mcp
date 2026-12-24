// A page decides what is in its addresses, bodies, names and texts, and nothing else runs while they are searched for secrets.
import assert from 'node:assert/strict';
import test from 'node:test';
import { hideMembers } from '../extension-src/shared/sensitive.ts';
import { openPage } from './page.ts';
import { openBrowser } from './sites.ts';

const SITE = 'https://shop.example/';
const CHARS = 500_000;
/** About 0.3 seconds each here. Where the time grows with the square of the length it is a minute, so a slow computer has room. */
const LIMIT_MS = 6000;

const of = (part: string, chars = CHARS) => part.repeat(Math.ceil(chars / part.length));
const spaces = of(' ');
/** The worst text for every expression in cdp/secrets.ts: many places to begin at, and no end. */
const TEXTS: Record<string, string> = {
  'usual JSON': JSON.stringify(Array.from({ length: CHARS / 50 }, (_, i) => ({ id: i, name: `item ${i}`, value: 'text' }))),
  'tokens without a dot': of('eyJ-'),
  'long tokens without a dot': of('eyJaaaaaaaaaa-'),
  'keys that are too short': of('ghp_-sk_live_-'),
  'words of a scheme': of('basic '),
  'a scheme and spaces': `basic${spaces}`,
  'a scheme and signs': `basic ${of(';')}`,
  'names before a host': of('//a:'),
  'a name before a host without an end': `//${of('a:')}`,
  'tags': of('<input name=a value="x">'),
  'tags with open quotes': of(`<input "'`),
  'one tag of names': `<input ${of('name=a ')}`,
  'one tag of spaces': `<input value${spaces}`,
  'names in one line of a part': `content-disposition: ${of('name=a;')}`,
  'lines of a part': of('content-disposition: name=a\n'),
  'parts': of('content-disposition: name=password\n\nx\n--'),
  'elements without an end': of('<a>x'),
  'an element of spaces': `<a>${spaces}`,
  'open elements': of('<a b c d e f g'),
  'open CDATA': of('<a><![CDATA[x'),
  'backslashes': of('\\'),
  'backslashes and quotes': of('\\\\\\"'),
  'members in a text': of('a:\\"'),
  'names and spaces': of('a         :         '),
  'members with a bracket behind a sign': of('"value":-['),
  'members with a number': `{${of('"value":1,')}`,
  'members with a text': `{${of('"value":"a",')}`,
  'members in members': of('{"value":1,"a":'),
  'closed members beside a value': of('{"name":"a","b":{{{{{{}}}}}},"value":1}'),
  'secret members without an end': `{${of('"password":["')}`,
  'a member and spaces': `"a"${spaces}`,
  'literals': of(`a='b="`),
  'a name and spaces': `a${spaces}`,
  'lines': of('ab: c\n'),
  'spaces before a line': `${spaces}ab`,
  'pairs': of('a=b&'),
  'pairs in %XX': of('a=b%3Dc&'),
  'pairs in a pair': of('a=%'),
  '%25 in %25': `${of('a=', CHARS / 2)}%${of('25', CHARS / 2)}`,
  'broken %XX': `a=${of('%FF%4')}`,
  'halves of letters': of('a=\ud800&'),
};
/** The same for names and labels: accents in the wrong order, and the beginnings of long words. */
const NAMES: Record<string, string> = {
  'accents': `a${of('\u0301\u0323')}`,
  'signs of other alphabets': `a${of('\u05c4\u0591\uff9e')}`,
  'capitals': of('aB'),
  'words': of('max token '),
  'long words': of('sessionbestellkarten'),
  'russian': of('кодов номер ключ '),
};

/** What `act` gives, when it is soon enough. */
async function soon<T>(what: string, act: () => T | Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await act();
  const ms = Math.round(performance.now() - start);
  assert.ok(ms < LIMIT_MS, `${what}: ${ms} ms`);
  return result;
}

test('a long body, a long address and a long name are searched for secrets soon, whatever the page writes into them', async () => {
  let body = '';
  const { call, emit, openTab } = openBrowser({
    sites: () => '<title>Shop</title>',
    debug: (method) => (method === 'Network.getResponseBody' ? { body } : method === 'Runtime.evaluate' ? { result: { type: 'object', value: { [body]: 1 } } } : {}),
  });
  const tabId = await openTab(SITE);
  await call('read_network_requests', { tabId });
  const send = (requestId: string, url: string) => emit(tabId, 'Network.requestWillBeSent', { requestId, type: 'Fetch', request: { method: 'GET', headers: {}, url } });
  for (const [what, text] of Object.entries(TEXTS)) {
    await soon(`address, ${what}`, () => send(what, `${SITE}?q=${encodeURIComponent(text.toWellFormed())}`));
    body = text;
    await soon(`body, ${what}`, () => call('read_network_body', { tabId, requestId: what }));
  }
  const { requests } = await call<{ requests: object[] }>('read_network_requests', { tabId, limit: 1000 });
  assert.equal(requests.length, Object.keys(TEXTS).length);
  for (const [what, text] of Object.entries(NAMES)) await soon(`name, ${what}`, () => hideMembers({ [text]: 'x', name: text, value: 'y' }));
});

test('the text of a page is searched soon for what a person has typed', async () => {
  const { document, run } = openPage('<input id="a" value="made-up-1">', SITE);
  run((field) => void (window.__nsmProtectedFields = [field]), document.querySelector('input')!);
  for (const [what, text] of Object.entries(NAMES)) {
    const seen = await soon(what, () => run((all) => window.__nsmHideProtected?.(all), `${text} MADE-UP-1`));
    assert.ok(seen?.endsWith(' [REDACTED]'), what);
  }
  for (const [what, text] of Object.entries({ 'percent signs': `${SITE}?q=${of('%20a%FF%4')}+MADE%2DUP%2D1`, 'query plus': `${SITE}?q=${of('a+')}+made-up-1` })) {
    const seen = await soon(what, () => run((all) => window.__nsmHideProtected?.(all), text));
    assert.ok(seen?.endsWith('+[REDACTED]'), what);
  }
});

test('an address that holds itself many times is still noted, and a secret deep in it stays hidden', async () => {
  const { call, emit, openTab } = openBrowser({ sites: () => '<title>Shop</title>' });
  const tabId = await openTab(SITE);
  await call('read_network_requests', { tabId });
  const nested = (times: number) => Array.from({ length: times }).reduce<string>((url) => `${SITE}?next=${encodeURIComponent(url)}`, `${SITE}?password=made-up-1&city=Riga`);
  const urls = [nested(4), nested(14), `${SITE}?${'a=%'.repeat(5000)}password=made-up-1`];
  for (const [i, url] of urls.entries()) emit(tabId, 'Network.requestWillBeSent', { requestId: `${i}`, type: 'Fetch', request: { method: 'GET', headers: {}, url } });
  const { requests } = await call<{ requests: { url: string }[] }>('read_network_requests', { tabId });
  assert.equal(requests.length, urls.length);
  assert.doesNotMatch(JSON.stringify(requests), /made-up/);
  assert.match(requests[0].url, /city(?:%25)*%3DRiga|city%\w+Riga/, 'four addresses in each other are still read');
});

test('a script with a picture of 12 MB in it is read', async () => {
  const body = `const password = 'made-up-1'; const picture = '${'A'.repeat(12_000_000)}'; const tag = '<input ${'b'.repeat(12_000_000)}>';`;
  const { call, emit, openTab } = openBrowser({ sites: () => '<title>Shop</title>', debug: (method) => (method === 'Network.getResponseBody' ? { body } : {}) });
  const tabId = await openTab(SITE);
  await call('read_network_requests', { tabId });
  emit(tabId, 'Network.requestWillBeSent', { requestId: '1', type: 'Script', request: { method: 'GET', headers: {}, url: SITE } });
  const answer = await call<{ body: string }>('read_network_body', { tabId, requestId: '1', maxChars: 100 });
  assert.match(answer.body, /^const password = '\[REDACTED\]'; const picture = 'AAA/);
});
