import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSecretName } from '../extension-src/shared/sensitive.ts';
import { openBrowser, type Options } from './sites.ts';

const SHOP = 'https://shop.example/';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLW9mLXRva2Vu';

interface Request {
  requestId: string;
  url: string;
  status: number | null;
  resourceType: string;
  requestHeaders: Record<string, string>;
  postData?: string;
}
interface Requests {
  requests: Request[];
  recordingSince: string;
  note?: string;
}
interface Messages {
  messages: { text: string; url: string }[];
  recordingSince: string;
  note?: string;
}

async function shop(debug?: Options['debug']) {
  const env = openBrowser({ sites: () => '<title>Shop</title>', debug });
  const tabId = await env.openTab(SHOP);
  const send = (requestId: string, request: object, extra: object = {}) =>
    env.emit(tabId, 'Network.requestWillBeSent', { requestId, type: 'Fetch', request: { method: 'GET', headers: {}, ...request }, ...extra });
  const respond = (requestId: string, response: object = {}) =>
    env.emit(tabId, 'Network.responseReceived', { requestId, response: { status: 200, headers: {}, mimeType: 'application/json', ...response } });
  const log = (...args: object[]) => env.emit(tabId, 'Runtime.consoleAPICalled', { type: 'log', args });
  return { ...env, tabId, send, respond, log };
}

test('passwords, tokens and Authorization do not reach a list, a body or a HAR file', async () => {
  const secrets = ['hunter2', 'ses-1a2b', 'opaque-77', 'csrf-55', 'key-99', 'q-tok-1', 'refresh-3', 'cut-off-4', 'nested-5', 'multi-6', 'frag-7', 'deep-8', 'js-9', 'u5er:pa55', JWT];
  const bodies: Record<string, string> = {
    json: `{"user":"ann","password":"hunter2","session":{"access_token":"opaque-77","tokens":["deep-8"]},"total_tokens":42,"id_token":"${JWT}","note":"kept"}`,
    html: `<p>kept</p><input name="csrf_token" value="csrf-55"><input value='csrf-55' type="password"><meta name="csrf-token" content="csrf-55"><script>var cfg={apiKey:'js-9',theme:"dark"}</script>`,
    text: `kept\nAuthorization: Bearer opaque-77\nsee https://u5er:pa55@files.example/`,
  };
  const { call, tabId, send, respond } = await shop((method, { requestId }) => (method === 'Network.getResponseBody' ? { body: bodies[requestId as string] } : {}));

  await call('read_network_requests', { tabId });
  const post = (requestId: string, postData: string) => send(requestId, { url: `${SHOP}${requestId}`, method: 'POST', postData });
  send('json', {
    url: `${SHOP}login?access_token=q-tok-1&lang=en&next=${encodeURIComponent(`${SHOP}?token=q-tok-1`)}#id_token=frag-7`,
    method: 'POST',
    headers: { Authorization: 'Bearer opaque-77', cookie: 'sid=ses-1a2b', 'X-Api-Key': 'key-99', Accept: 'text/html', Referer: `${SHOP}?token=q-tok-1` },
    postData: '{"user":"ann","password":"hunter2"}',
  });
  respond('json', { headers: { 'set-cookie': 'sid=ses-1a2b; path=/', 'content-type': 'application/json', location: `${SHOP}?token=q-tok-1` } });
  post('html', 'user=ann&user%5Bpassword%5D=hunter2&refresh_token=refresh-3');
  post('text', 'kept');
  post('cut', `{"pad":"${'x'.repeat(4070)}","pwd":"cut-off-4${'y'.repeat(9000)}"}`);
  post('graphql', JSON.stringify({ query: 'mutation', variables: JSON.stringify({ password: 'nested-5' }) }));
  post('form', ['--b', 'Content-Disposition: form-data; name="password"', '', 'multi-6', '--b', 'Content-Disposition: form-data; name="city"', '', 'Oslo', '--b--'].join('\r\n'));

  const list = await call<Requests>('read_network_requests', { tabId });
  const har = await call('read_network_requests', { tabId, format: 'har' });
  const read = await Promise.all(Object.keys(bodies).map((requestId) => call<{ body: string }>('read_network_body', { tabId, requestId })));
  for (const [name, shown] of Object.entries({ list, har, read })) {
    const text = JSON.stringify(shown);
    assert.deepEqual(secrets.filter((s) => text.includes(s)), [], name);
  }

  // What is not a secret stays readable.
  const [login, html] = list.requests;
  assert.equal(login.requestHeaders.Accept, 'text/html');
  assert.match(login.url, /login\?access_token=\[REDACTED\]&lang=en&next=/);
  assert.equal(login.postData, '{"user":"ann","password":"[REDACTED]"}');
  assert.match(html.postData as string, /^user=ann&/);
  assert.match(list.requests.at(-1)?.postData as string, /name="city"\r\n\r\nOslo\r\n--b--$/);
  assert.match(read[0].body, /"user":"ann".*"total_tokens":42.*"note":"kept"/);
  assert.match(read[1].body, /<p>kept<\/p>.*theme:"dark"/);
  assert.match(read[2].body, /^kept\n/);
});

test('own extra headers are listed without their secrets', async () => {
  const { call, tabId, commands } = await shop();
  const headers = { Authorization: 'Bearer opaque-77', 'X-Mode': 'test' };
  const set = await call('network_intercept', { tabId, action: 'set_extra_headers', headers });
  const list = await call('network_intercept', { tabId, action: 'list' });
  assert.ok(!JSON.stringify([set, list]).includes('opaque-77'));
  assert.equal((list.extraHeaders as typeof headers)['X-Mode'], 'test');
  assert.deepEqual(commands.find((c) => c.method === 'Network.setExtraHTTPHeaders')?.params, { headers });
});

test('reading the log of a tab starts its recording and says that it only starts', async () => {
  const { call, tabId, send, log, cdp } = await shop();
  for (const tool of ['read_console_messages', 'read_network_requests']) {
    await cdp.detach(tabId);
    const first = await call<Requests>(tool, { tabId });
    assert.ok(cdp.attachedTabs.has(tabId), tool);
    assert.match(first.note as string, /recording started with this call/i);
    assert.ok(Date.parse(first.recordingSince) > 0);
  }
  send('1', { url: SHOP });
  log({ type: 'string', value: 'hello' });
  const { messages, note } = await call<Messages>('read_console_messages', { tabId });
  assert.deepEqual([messages[0].text, note], ['hello', undefined]);
  assert.equal((await call<Requests>('read_network_requests', { tabId })).requests.length, 1);
});

test('waiting for a quiet network listens to the network and waits for the page', async () => {
  const { call, tabId, send, emit, tabs, cdp } = await shop();
  await cdp.detach(tabId);
  const tab = tabs.get(tabId) as { status: string };
  tab.status = 'loading';
  const wait = (timeoutMs: number) => call('wait_for', { tabId, networkIdle: true, idleMs: 200, timeoutMs });
  await assert.rejects(wait(700), /timed out/);
  assert.ok(cdp.attachedTabs.has(tabId));
  tab.status = 'complete';
  send('1', { url: SHOP });
  await assert.rejects(wait(700), /timed out/);
  emit(tabId, 'Network.loadingFinished', { requestId: '1' });
  assert.equal((await wait(2000)).matched, true);
});

test('a redirect is written down with its status, and the final answer after it', async () => {
  const { call, tabId, send, respond } = await shop();
  await call('read_network_requests', { tabId });
  send('1', { url: `${SHOP}old` });
  send('1', { url: `${SHOP}new` }, { redirectResponse: { status: 302, statusText: 'Found', headers: { location: `${SHOP}new` } } });
  respond('1');
  const { requests } = await call<Requests>('read_network_requests', { tabId });
  assert.deepEqual(requests.map((r) => [r.url, r.status]), [[`${SHOP}old`, 302], [`${SHOP}new`, 200]]);
  const { har } = await call<{ har: { log: { entries: { response: { redirectURL: string } }[] } } }>('read_network_requests', { tabId, format: 'har' });
  assert.deepEqual(har.log.entries.map((e) => e.response.redirectURL), [`${SHOP}new`, '']);

  // The log keeps 1000 requests: dropping the redirect must not lose the answer to the request that followed it.
  for (let i = 2; i < 1001; i++) send(String(i), { url: `${SHOP}${i}` });
  respond('1', { status: 500 });
  const [oldest] = (await call<Requests>('read_network_requests', { tabId, limit: 1000 })).requests;
  assert.deepEqual([oldest.url, oldest.status], [`${SHOP}new`, 500]);
});

test('a WebSocket is in the list with its status and the number of frames', async () => {
  const { call, tabId, emit, cdp } = await shop();
  await call('read_network_requests', { tabId });
  emit(tabId, 'Network.webSocketCreated', { requestId: 'ws', url: 'wss://shop.example/live?token=q-tok-1' });
  emit(tabId, 'Network.webSocketHandshakeResponseReceived', { requestId: 'ws', response: { status: 101, statusText: 'Switching Protocols', headers: {} } });
  for (const kind of ['Sent', 'Received', 'Received']) emit(tabId, `Network.webSocketFrame${kind}`, { requestId: 'ws', response: { payloadData: 'opaque-77' } });
  assert.equal(cdp.getInFlightCount(tabId), 0);
  const read = async () => structuredClone(await call<Requests>('read_network_requests', { tabId }));
  const open = await read();
  emit(tabId, 'Network.webSocketClosed', { requestId: 'ws' });
  const closed = await read();
  const { url, status, resourceType } = open.requests[0];
  assert.deepEqual([url, status, resourceType], ['wss://shop.example/live?token=[REDACTED]', 101, 'WebSocket']);
  const socket = (list: Requests) => (list.requests[0] as unknown as { webSocket: object }).webSocket;
  assert.deepEqual([socket(open), socket(closed)], [{ open: true, sent: 1, received: 2 }, { open: false, sent: 1, received: 2 }]);
});

test('a pattern without an asterisk works, an unknown or missing route id is an error', async () => {
  const { call, tabId, emit, commands } = await shop();
  const answerTo = async (url: string) => {
    commands.length = 0;
    emit(tabId, 'Fetch.requestPaused', { requestId: 'p', request: { url, method: 'GET' } });
    await new Promise((r) => setImmediate(r));
    return commands[0].method.replace('Fetch.', '');
  };
  const { routeId } = await call('network_intercept', { tabId, action: 'block', urlPattern: 'api/users' });
  assert.equal(await answerTo(`${SHOP}api/users?page=2`), 'failRequest');
  assert.equal(await answerTo(`${SHOP}api/orders`), 'continueRequest');
  await assert.rejects(call('network_intercept', { tabId, action: 'remove', routeId: 'route_404' }), /route_404/);
  await assert.rejects(call('network_intercept', { tabId, action: 'remove' }), /routeId/);
  assert.equal(await answerTo(`${SHOP}api/users`), 'failRequest');
  await call('network_intercept', { tabId, action: 'remove', routeId });

  // A full address names one address.
  await call('network_intercept', { tabId, action: 'block', urlPattern: 'https://shop.example/api' });
  assert.deepEqual([await answerTo(`${SHOP}api`), await answerTo(`${SHOP}api/2`)], ['failRequest', 'continueRequest']);
});

/** Rules for a page, and what Chrome is told about a request that it holds. */
async function mocked(refuse: (method: string, params: Record<string, any>) => string | undefined = () => undefined) {
  const env = await shop((method, params) => {
    const why = refuse(method, params);
    if (why) throw new Error(why);
    return {};
  });
  const rule = (args: object) => env.call<{ routeId: string }>('network_intercept', { tabId: env.tabId, action: 'add', ...args });
  const list = async () => (await env.call<{ routes: { hitCount: number; refused?: string }[] }>('network_intercept', { tabId: env.tabId, action: 'list' })).routes;
  const ask = async (url: string, headers: object = {}) => {
    env.commands.length = 0;
    env.emit(env.tabId, 'Fetch.requestPaused', { requestId: 'p', request: { url: SHOP + url, method: 'GET', headers } });
    await new Promise((r) => setImmediate(r));
    return env.commands.map((c) => ({ method: c.method.replace('Fetch.', ''), params: c.params as Record<string, any> }));
  };
  const body = ({ params }: { params: Record<string, any> }) => Buffer.from(params.body, 'base64').toString();
  return { ...env, rule, list, ask, body };
}

test('a request that Chrome does not let a rule answer ends as failed, and the list says why', async () => {
  const { rule, list, ask } = await mocked((method, params) => {
    if (method === 'Fetch.fulfillRequest' && params.responseCode === 520) return 'Invalid http status code or phrase';
    if (method === 'Fetch.continueRequest' && params.headers?.some((h: { name: string }) => h.name === 'Connection')) return 'Unsafe header: Connection';
    return undefined;
  });
  await rule({ urlPattern: '*status*', status: 520, body: 'down' });
  await rule({ urlPattern: '*header*', routeAction: 'modify_headers', headers: { Connection: 'close' } });
  await rule({ urlPattern: '*fine*', body: 'x' });
  for (const [url, first] of [['status', 'fulfillRequest'], ['header', 'continueRequest']]) {
    const sent = await ask(url);
    assert.deepEqual(sent.map((c) => c.method), [first, 'failRequest'], url);
    assert.deepEqual(sent[1].params, { requestId: 'p', errorReason: 'Failed' });
  }
  assert.deepEqual((await ask('fine')).map((c) => c.method), ['fulfillRequest']);
  assert.deepEqual((await list()).map((r) => [r.hitCount, r.refused]), [
    [1, 'Invalid http status code or phrase'], [1, 'Unsafe header: Connection'], [1, undefined],
  ]);
});

test('of several rules for one address the last one answers', async () => {
  const { rule, ask, body, call, tabId } = await mocked();
  await rule({ urlPattern: '*', body: 'any' });
  await rule({ urlPattern: '*api/user*', body: 'old' });
  const { routeId } = await rule({ urlPattern: '*api/user*', body: 'new' });
  await rule({ urlPattern: '*api/user*', method: 'POST', body: 'post' });
  assert.equal(body((await ask('api/user'))[0]), 'new');
  assert.equal(body((await ask('api/cart'))[0]), 'any');
  await call('network_intercept', { tabId, action: 'remove', routeId });
  assert.equal(body((await ask('api/user'))[0]), 'old');
});

test('a header of a rule replaces the one that is there, in whatever case its name is written', async () => {
  const { rule, ask } = await mocked();
  const names = (headers: { name: string; value: string }[]) => headers.map(({ name, value }) => `${name}: ${value}`).sort();
  await rule({ urlPattern: '*mock*', body: { a: 1 }, headers: { 'content-type': 'application/vnd.api+json', 'access-control-allow-origin': 'https://shop.example', 'X-Tries': 2 } });
  assert.deepEqual(names((await ask('mock'))[0].params.responseHeaders), ['X-Tries: 2', 'access-control-allow-origin: https://shop.example', 'content-type: application/vnd.api+json']);
  await rule({ urlPattern: '*plain*', body: { a: 1 } });
  assert.deepEqual(names((await ask('plain'))[0].params.responseHeaders), ['Access-Control-Allow-Origin: *', 'Content-Type: application/json']);
  await rule({ urlPattern: '*change*', routeAction: 'modify_headers', headers: { accept: 'text/csv' } });
  assert.deepEqual(names((await ask('change', { Accept: '*/*', 'User-Agent': 'U' }))[0].params.headers), ['User-Agent: U', 'accept: text/csv']);
});

test('the console shows what is inside an object', async () => {
  const { call, tabId, log, emit } = await shop();
  await call('read_console_messages', { tabId });
  const property = (name: string, type: string, value?: string) => ({ name, type, value });
  log(
    { type: 'string', value: 'cart' },
    {
      type: 'object',
      className: 'Object',
      description: 'Object',
      preview: { type: 'object', description: 'Object', overflow: true, properties: [property('total', 'number', '12'), property('name', 'string', 'Ann'), property('items', 'object', 'Array(2)'), property('password', 'string', 'hunter2')] },
    },
    { type: 'object', subtype: 'array', className: 'Array', description: 'Array(2)', preview: { type: 'object', subtype: 'array', description: 'Array(2)', overflow: false, properties: [property('0', 'number', '1'), property('1', 'string', 'b')] } },
    {
      type: 'object',
      subtype: 'map',
      className: 'Map',
      description: 'Map(1)',
      preview: { type: 'object', subtype: 'map', description: 'Map(1)', overflow: false, properties: [], entries: [{ key: { type: 'string', description: 'a', overflow: false, properties: [] }, value: { type: 'number', description: '1', overflow: false, properties: [] } }] },
    },
    { type: 'object', subtype: 'error', className: 'Error', description: 'Error: broken\n    at a.js:1', preview: { type: 'object', subtype: 'error', description: 'Error: broken', overflow: false, properties: [] } }
  );
  emit(tabId, 'Runtime.exceptionThrown', { exceptionDetails: { text: 'Uncaught', exception: { type: 'string', value: 'stop' } } });
  const { messages } = await call<Messages>('read_console_messages', { tabId });
  assert.equal(messages[0].text, 'cart {total: 12, name: "Ann", items: Array(2), password: "[REDACTED]", …} [1, "b"] Map(1) {"a" => 1} Error: broken\n    at a.js:1');
  assert.equal(messages[1].text, 'Uncaught stop');
});

test('one message or address cannot fill the memory', async () => {
  const { call, tabId, log, send } = await shop();
  await call('read_console_messages', { tabId });
  log({ type: 'string', value: 'x'.repeat(1_000_000) });
  send('1', { url: `data:image/png;base64,${'A'.repeat(1_000_000)}` });
  const { messages } = await call<Messages>('read_console_messages', { tabId });
  assert.ok(messages[0].text.length < 11_000);
  assert.match(messages[0].text, /\[990000 more characters\]$/);
  assert.ok((await call<Requests>('read_network_requests', { tabId })).requests[0].url.length < 300);
});

test('a logpoint that cannot work is refused', async () => {
  const locations = [{ scriptId: '1', lineNumber: 4 }];
  const { call, tabId, commands } = await shop((method, params) => {
    if (method === 'Runtime.compileScript') {
      try {
        new Function(`return (${params.expression})`);
        return {};
      } catch (err) {
        return { exceptionDetails: { text: 'Uncaught', exception: { description: String(err) } } };
      }
    }
    if (method === 'Debugger.setBreakpointByUrl') return { breakpointId: 'b1', locations: new RegExp(params.urlRegex as string).test('https://shop.example/app.js') ? locations : [] };
    return {};
  });
  const add = (urlPattern: string, expression: string) => call('set_logpoints', { tabId, action: 'add', urlPattern, lineNumber: 5, expression });
  await assert.rejects(add('app.js', '{ a: '), /SyntaxError/);
  assert.ok(!commands.some((c) => c.method === 'Debugger.setBreakpointByUrl'));
  await assert.rejects(add('no-such-file.js', 'a'), /no-such-file\.js/);
  assert.ok(commands.some((c) => c.method === 'Debugger.removeBreakpoint' && c.params.breakpointId === 'b1'));
  const { logpoints } = await call<{ logpoints: object[] }>('set_logpoints', { tabId, action: 'list' });
  assert.equal(logpoints.length, 0);
  await add('app.js', '{ a: 1 }');
});

test('names of secrets are told from names about them', () => {
  const secret = ['password', 'newPassword2', 'user[password]', 'access_token', 'accessToken', 'csrfmiddlewaretoken', 'XSRF-TOKEN', 'X-Api-Key', 'apikey', 'Set-Cookie', 'PHPSESSID', 'sessionId', 'sid', 'X-Amz-Signature', 'client_secret', 'tokens', 'jwt', 'otp'];
  const plain = ['author', 'token_type', 'passwordRequired', 'passwordPolicy', 'tokenCount', 'user', 'key', 'Accept', 'compass', 'side', 'signature', 'max_token_count', 'cookieConsent', 'description'];
  assert.deepEqual(secret.filter((n) => !isSecretName(n)), []);
  assert.deepEqual(plain.filter(isSecretName), []);
});

test('a text answer that Chrome gives in base64 is read in its own charset', async () => {
  const answers: Record<string, [headers: Record<string, string>, mimeType: string, bytes: Buffer]> = {
    utf8: [{}, 'application/json', Buffer.from('{"город":"Осло 🙂"}')],
    named: [{ 'Content-Type': 'text/plain; charset="windows-1251"' }, 'text/plain', Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])],
    unknown: [{ 'content-type': 'text/plain; charset=no-such-charset' }, 'text/plain', Buffer.from('Grüße')],
  };
  const { call, tabId, send, respond } = await shop((method, { requestId }) =>
    method === 'Network.getResponseBody' ? { body: answers[requestId as string][2].toString('base64'), base64Encoded: true } : {}
  );
  await call('read_network_requests', { tabId });
  const bodies: string[] = [];
  for (const [requestId, [headers, mimeType]] of Object.entries(answers)) {
    send(requestId, { url: SHOP + requestId });
    respond(requestId, { headers, mimeType });
    bodies.push((await call<{ body: string }>('read_network_body', { tabId, requestId })).body);
  }
  assert.deepEqual(bodies, ['{"город":"Осло 🙂"}', 'Привет', 'Grüße']);
});
