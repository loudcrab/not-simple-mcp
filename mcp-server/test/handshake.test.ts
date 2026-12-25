import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { describe, mock, test } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { codeIdOf, extensionProof, hubProof, newNonce, newPairingCode, type Transcript } from '../../protocol/handshake.ts';
import { HANDSHAKE_TIMEOUT_MS, PAIRING_CODE_TTL_MS } from '../../protocol/messages.ts';
import { NotSimpleMcpCoordinator } from '../src/hub.ts';
import {
  EXTENSION_ID, browser, call, freePort, giveCode, hub, open, offerCode, pair, port, post, restartHub, shorten, sleep, soon, stateFile, until, useHub, type Json,
} from './hub-helpers.ts';

useHub();

/** A connection that sends exactly what the test tells it to. */
async function raw(at = '/extension?v=2') {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${at}`, { origin: `chrome-extension://${EXTENSION_ID}` });
  open.push(ws);
  const got: Json[] = [];
  let closed: number | null = null;
  ws.on('message', (data) => got.push(JSON.parse(String(data)) as Json));
  ws.on('close', (code) => (closed = code));
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
  return {
    got,
    closed: () => closed,
    send: (message: unknown) => ws.send(typeof message === 'string' ? message : JSON.stringify(message)),
    close: () => ws.close(),
  };
}
const helloOf = (change: Json = {}) => ({
  type: 'HELLO', protocolVersion: 2, extensionVersion: '3', browserId: 'brw_a', browserLabel: 'x', userAgent: '', nonce: newNonce(), mode: 'paired', ...change,
});
async function challenged(hello: Json) {
  const ws = await raw();
  ws.send(hello);
  await until('an answer', () => ws.got.length > 0);
  assert.equal(ws.got[0].type, 'HELLO_CHALLENGE', JSON.stringify(ws.got[0]));
  const { nonce, hubId, listenId, proof } = ws.got[0] as Record<string, string>;
  return { ws, proof, transcript: { port, hello, challenge: { nonce, hubId, listenId } } as unknown as Transcript };
}
describe('a proof counts only for its own connection', () => {
  // Everything else is right in each case, so what is refused is that one thing.
  const wrong: [string, (key: string, t: Transcript, hubProofSent: string) => Promise<string> | string][] = [
    ['the proof of the hub sent back', (_key, _t, sent) => sent],
    ['another key', (_key, t) => extensionProof('f'.repeat(64), t)],
    ['another port', (key, t) => extensionProof(key, { ...t, port: t.port + 1 })],
    ['another browser', (key, t) => extensionProof(key, { ...t, hello: { ...t.hello, browserId: 'brw_b' } })],
    ['another mode', (key, t) => extensionProof(key, { ...t, hello: { ...t.hello, mode: 'pairing' } })],
    ['another version', (key, t) => extensionProof(key, { ...t, hello: { ...t.hello, protocolVersion: 1 } })],
    ['another nonce of the extension', (key, t) => extensionProof(key, { ...t, hello: { ...t.hello, nonce: newNonce() } })],
    ['another nonce of the hub', (key, t) => extensionProof(key, { ...t, challenge: { ...t.challenge, nonce: newNonce() } })],
    ['another hub', (key, t) => extensionProof(key, { ...t, challenge: { ...t.challenge, hubId: 'x' } })],
    ['another listener', (key, t) => extensionProof(key, { ...t, challenge: { ...t.challenge, listenId: newNonce() } })],
    ['one character', async (key, t) => (await extensionProof(key, t)).replace(/^./, (c) => (c === '0' ? '1' : '0'))],
    ['a cut proof', async (key, t) => (await extensionProof(key, t)).slice(0, 63)],
    ['capital letters', async (key, t) => (await extensionProof(key, t)).replace(/^./, 'A')],
    ['no proof', () => ''],
  ];

  test('one wrong value is enough to be refused, and the real browser stays', async () => {
    const { key } = await pair();
    for (const [what, make] of wrong) {
      const { ws, transcript, proof } = await challenged(helloOf());
      ws.send({ type: 'HELLO_PROOF', proof: await make(key, transcript, proof), calls: [] });
      await until(`the end of: ${what}`, () => ws.closed() !== null);
      assert.deepEqual(ws.got.slice(1).map((m) => [m.type, m.reason]), [['HELLO_REJECTED', 'unauthorized']], what);
      assert.ok(!JSON.stringify(ws.got).includes(key));
    }
    assert.equal((await soon(call('tabs_context_mcp'))).from, 'brw_a');
    // The same steps with nothing wrong, or the cases above would prove nothing.
    const { ws, transcript, proof } = await challenged(helloOf());
    assert.equal(proof, await hubProof(key, transcript));
    ws.send({ type: 'HELLO_PROOF', proof: await extensionProof(key, transcript), calls: [] });
    await until('HELLO_OK', () => ws.got.some((m) => m.type === 'HELLO_OK'));
  });

  test('a hub names its listener with the same words to everybody, and with new ones after a restart', async () => {
    await pair();
    const listener = async () => (await challenged(helloOf())).transcript.challenge.listenId;
    const first = await listener();
    assert.match(first, /^[0-9a-f]{64}$/);
    assert.equal(await listener(), first);
    await restartHub();
    assert.notEqual(await listener(), first);
  });

  test('a recorded connection cannot be played again', async () => {
    const { key } = await pair();
    const hello = helloOf();
    const first = await challenged(hello);
    const recorded = { type: 'HELLO_PROOF', proof: await extensionProof(key, first.transcript), calls: [] };
    first.ws.send(recorded);
    await until('HELLO_OK', () => first.ws.got.some((m) => m.type === 'HELLO_OK'));
    const again = await challenged(hello);
    assert.notEqual(again.transcript.challenge.nonce, first.transcript.challenge.nonce);
    again.ws.send(recorded);
    await until('the end', () => again.ws.closed() !== null);
    assert.equal(again.ws.got[1].reason, 'unauthorized');
  });

  test('nothing but the next step of the handshake moves it on', async () => {
    await pair();
    for (const message of [{ type: 'PONG' }, helloOf(), { type: 'TOOL_RESULT', requestId: 'r', success: true }, 'garbage']) {
      const { ws } = await challenged(helloOf());
      ws.send(message);
      await until('the end', () => ws.closed() !== null);
      assert.ok(!ws.got.some((m) => m.type === 'HELLO_OK'));
    }
  });
});

describe('the first message', () => {
  test('a HELLO of another version or shape learns that versions differ, garbage does not', async () => {
    const ok = helloOf();
    const later: Json[] = [
      { type: 'HELLO', protocolVersion: 3 },
      { type: 'HELLO', protocolVersion: '2.1', who: {} },
      { type: 'HELLO' },
      { ...ok, nonce: 'short' },
      { ...ok, protocolVersion: 1 },
    ];
    for (const message of later) {
      const ws = await raw();
      ws.send(message);
      await until('the end', () => ws.closed() !== null);
      assert.deepEqual(ws.got.map((m) => [m.type, m.reason, m.protocolVersion]), [['HELLO_REJECTED', 'version-mismatch', 2]], JSON.stringify(message));
    }
    for (const message of ['garbage', '[]', '{}', { type: 'PONG' }, { type: 'HELLO_EXTENSION', browserId: 'brw_a' }]) {
      const ws = await raw();
      ws.send(message);
      await until('the end', () => ws.closed() !== null);
      assert.deepEqual([ws.got, ws.closed()], [[], 1002], JSON.stringify(message));
    }
  });

  test('silence ends the connection, before HELLO and after the challenge', async () => {
    const { key } = await pair();
    const short = shorten('setTimeout', HANDSHAKE_TIMEOUT_MS, 150);
    try {
      const silent = await raw();
      const { ws, transcript } = await challenged(helloOf());
      await until('both are closed', () => silent.closed() !== null && ws.closed() !== null, 2000);
      ws.close();
      assert.ok(!ws.got.some((m) => m.type === 'HELLO_OK'));
      assert.ok(await extensionProof(key, transcript));
    } finally {
      short.mock.restore();
    }
  });
});

describe('a pairing code', () => {
  const pairing = async (code: string, id = 'brw_a') => helloOf({ mode: 'pairing', browserId: id, codeId: await codeIdOf(code) });
  const answerTo = async (hello: Json) => {
    const ws = await raw();
    ws.send(hello);
    await until('an answer', () => ws.got.length > 0);
    return ws.got[0];
  };

  test('is never on the wire and has to be known, its id is not enough', async () => {
    const code = newPairingCode();
    void giveCode(code).catch(() => {});
    await sleep(50);
    const { ws, transcript } = await challenged(await pairing(code));
    ws.send({ type: 'HELLO_PROOF', proof: await extensionProof(await codeIdOf(code), transcript), calls: [] });
    await until('the end', () => ws.closed() !== null);
    assert.equal(ws.got[1].reason, 'unauthorized');
    assert.ok(!JSON.stringify(ws.got).includes(code));
    // A wrong guess does not burn it for the real browser.
    await browser({ secret: code, mode: 'pairing' });
  });

  test('works once, whoever asks and however often setup is run', async () => {
    const code = newPairingCode();
    const asked = giveCode(code);
    await sleep(50);
    const one = await challenged(await pairing(code, 'brw_a'));
    const two = await challenged(await pairing(code, 'brw_b'));
    for (const { ws, transcript } of [one, two]) ws.send({ type: 'HELLO_PROOF', proof: await extensionProof(code, transcript), calls: [] });
    await until('two answers', () => one.ws.got.length > 1 && two.ws.got.length > 1);
    assert.deepEqual([one, two].map(({ ws }) => ws.got[1].reason ?? ws.got[1].type).sort(), ['HELLO_OK', 'code-used']);
    const { browser: first } = (await asked) as { browser: Json };

    for (const restart of [false, true]) {
      if (restart) await restartHub();
      const again = await soon(giveCode(code));
      assert.deepEqual([again.paired, again.alreadyUsed, (again.browser as Json).browserId], [true, true, first.browserId]);
      for (const id of ['brw_a', 'brw_b']) assert.equal((await answerTo(await pairing(code, id))).reason, 'code-used');
    }
    const saved = JSON.parse(fs.readFileSync(stateFile('pairings.json'), 'utf8')) as { browsers: Json };
    assert.deepEqual(Object.keys(saved.browsers), [first.browserId]);
    assert.ok(!fs.readFileSync(stateFile('pairings.json'), 'utf8').includes(code));
  });

  test('ends after its time', async () => {
    const code = newPairingCode();
    void giveCode(code).catch(() => {});
    await sleep(50);
    const now = Date.now;
    const clock = mock.method(Date, 'now', () => now() + PAIRING_CODE_TTL_MS + 1000);
    try {
      assert.equal((await answerTo(await pairing(code))).reason, 'unpaired');
    } finally {
      clock.mock.restore();
    }
  });

  test('a damaged pairing file shuts everyone out until the next pairing, which keeps it under another name', async () => {
    const { key } = await pair();
    await restartHub(() => fs.writeFileSync(stateFile('pairings.json'), '{ "browsers": {'));
    await assert.rejects(browser({ secret: key }), /rejected: unpaired/);
    await browser({ secret: (await pair()).key });
    const kept = fs.readdirSync(stateFile('.')).filter((name) => name.startsWith('pairings.damaged-'));
    assert.deepEqual(kept.map((name) => fs.readFileSync(stateFile(name), 'utf8')), ['{ "browsers": {']);
  });

  test('a key that cannot be saved is an error for setup and no pairing, and the same code works later', async () => {
    const { key: before } = await pair();
    const files = fs.readdirSync(stateFile('.'));
    const code = newPairingCode();
    const asked = post('/api/pair', { code });
    await sleep(50);
    const { ws, transcript } = await challenged(await pairing(code));
    const disk = mock.method(fs, 'renameSync', () => { throw new Error('disk full'); });
    try {
      ws.send({ type: 'HELLO_PROOF', proof: await extensionProof(code, transcript), calls: [] });
      const answer = (await (await soon(asked)).json()) as Json;
      assert.equal(answer.ok, false);
      assert.match(String(answer.error), /not saved, try the same command again.*\(disk full\)/);
      await until('the end', () => ws.closed() !== null);
      assert.ok(!ws.got.some((m) => m.type === 'HELLO_OK'));
    } finally {
      disk.mock.restore();
    }
    assert.deepEqual(fs.readdirSync(stateFile('.')), files);
    await browser({ secret: before });
    const { answer } = await offerCode(code);
    const { key } = await browser({ secret: code, mode: 'pairing' });
    assert.equal((await answer).paired, true);
    await browser({ secret: key });
  });
});

describe('in between', () => {
  test('a program that passes everything on to the real hub gets neither the key nor a browser', async () => {
    const { key } = await pair();
    const relay = await freePort();
    const secrets: string[] = [];
    const server = http.createServer(async (req, res) => {
      secrets.push(String(req.headers.authorization ?? ''));
      const answer = await fetch(`http://127.0.0.1:${port}${req.url}`, { headers: { 'x-nsm-nonce': String(req.headers['x-nsm-nonce'] ?? '') } });
      res.end(await answer.text());
    });
    const sockets = new WebSocketServer({ server });
    const passed: string[] = [];
    sockets.on('connection', (down, req) => {
      secrets.push(String(req.headers.authorization ?? ''));
      const up = new WebSocket(`ws://127.0.0.1:${port}${req.url}`, { origin: req.headers.origin });
      const ready = new Promise((resolve) => up.once('open', resolve));
      down.on('message', (data) => void ready.then(() => up.send(String(data))));
      up.on('message', (data) => (passed.push(String(data)), down.send(String(data))));
      down.on('close', () => up.close());
      up.on('close', () => down.close());
    });
    await new Promise<void>((resolve) => server.listen(relay, '127.0.0.1', resolve));
    open.push({ close: () => { sockets.close(); server.closeAllConnections(); server.close(); } });

    const second = new NotSimpleMcpCoordinator(relay);
    open.push(second);
    await second.start();
    assert.deepEqual(secrets.filter(Boolean), []);

    // The extension dials the relay: the hub's proof is for another port, so the extension stops there.
    const ws = new WebSocket(`ws://127.0.0.1:${relay}/extension?v=2`, { origin: `chrome-extension://${EXTENSION_ID}` });
    open.push(ws);
    await new Promise((resolve) => ws.once('open', resolve));
    const hello = helloOf();
    ws.send(JSON.stringify(hello));
    await until('the challenge', () => passed.length > 0);
    const challenge = JSON.parse(passed[0]) as { proof: string; nonce: string; hubId: string };
    assert.notEqual(challenge.proof, await hubProof(key, { port: relay, hello, challenge } as unknown as Transcript));
    // And if it did not, the hub would refuse the extension's proof as well.
    ws.send(JSON.stringify({ type: 'HELLO_PROOF', proof: await extensionProof(key, { port: relay, hello, challenge } as unknown as Transcript), calls: [] }));
    await until('the refusal', () => passed.length > 1);
    assert.equal((JSON.parse(passed[1]) as Json).reason, 'unauthorized');
  });

  test('an old connection that waited in silence does not get in after a pairing', async () => {
    const early = await raw('/extension');
    await pair({ id: 'brw_new' });
    early.send({ type: 'HELLO_EXTENSION', name: 'not-simple-mcp', browserId: 'brw_old' });
    await until('the end', () => early.closed() !== null);
    assert.equal(early.closed(), 1008);
    assert.equal((await soon(call('tabs_context_mcp'))).from, 'brw_new');
    assert.ok(hub.isPrimaryHub);
  });
});
