import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { codeIdOf, extensionProof, hubProof, isPairingCode, newNonce, newPairingCode, pairedKey, sameHex } from '../protocol/handshake.ts';
import { ExtensionToHub, HubToExtension, PROTOCOL_VERSION, parseMessage } from '../protocol/messages.ts';

const transcript = {
  port: 18991,
  hello: { protocolVersion: PROTOCOL_VERSION, mode: 'pairing' as const, browserId: 'brw_a', nonce: 'a'.repeat(64) },
  challenge: { hubId: 'hub_1', listenId: 'd'.repeat(64), nonce: 'b'.repeat(64) },
};
const code = '00112233445566778899aabbccddeeff';

test('proofs are HMAC-SHA256 over the JSON list of the bound values', async () => {
  const expected = createHmac('sha256', code)
    .update(JSON.stringify(['nsm-hub-proof', 18991, 2, 'pairing', 'brw_a', 'a'.repeat(64), 'hub_1', 'd'.repeat(64), 'b'.repeat(64)]))
    .digest('hex');
  assert.equal(await hubProof(code, transcript), expected);
});

test('all values of one pairing and the connection after it, computed with Python', async () => {
  const key = '615be952e298c547f11ba23dd5c3a2f7270c60b59f2218045c9c8550e72a658e';
  assert.equal(await codeIdOf(code), 'fbcfd1d33032cd50');
  assert.equal(await hubProof(code, transcript), '0fbe4b403bd47a3e04d0b6e69a50fa582bdd1f7d20699a12a25a4cb1c658fccf');
  assert.equal(await extensionProof(code, transcript), 'fb5653368af656a98aeda37b1a4b88320477d0009e8b73af9f1e541358e91ce0');
  assert.equal(await pairedKey(code, transcript), key);
  const later = { ...transcript, hello: { ...transcript.hello, mode: 'paired' as const } };
  assert.equal(await hubProof(key, later), '3f0da4fc8f1325b1b203a73b709abeda16aa11848ab4fd84c861f94751bae4ea');
  assert.equal(await extensionProof(key, later), '7c8aea5062919117f1039708d1fd28f64867a81d10baac2b8ca3173f0063ba87');
});

test('every bound value changes the proof', async () => {
  const { hello, challenge } = transcript;
  const changed = [
    { ...transcript, port: 18992 },
    { ...transcript, hello: { ...hello, protocolVersion: 3 } },
    { ...transcript, hello: { ...hello, mode: 'paired' as const } },
    { ...transcript, hello: { ...hello, browserId: 'brw_b' } },
    { ...transcript, hello: { ...hello, nonce: 'c'.repeat(64) } },
    { ...transcript, challenge: { ...challenge, hubId: 'hub_2' } },
    { ...transcript, challenge: { ...challenge, listenId: 'c'.repeat(64) } },
    { ...transcript, challenge: { ...challenge, nonce: 'c'.repeat(64) } },
  ];
  for (const prove of [hubProof, extensionProof, pairedKey]) {
    const all = await Promise.all([transcript, ...changed].map((t) => prove(code, t)));
    assert.equal(new Set(all).size, all.length);
  }
});

test('each side, each secret and each connection has its own proof', async () => {
  const other = { ...transcript, challenge: { ...transcript.challenge, nonce: newNonce() } };
  const all = await Promise.all([
    hubProof(code, transcript),
    extensionProof(code, transcript),
    pairedKey(code, transcript),
    hubProof(newPairingCode(), transcript),
    hubProof(code, other),
  ]);
  assert.equal(new Set(all).size, all.length);
  assert.ok(sameHex(all[0], await hubProof(code, transcript)));
  assert.ok(!sameHex(all[0], all[1]));
});

test('a pairing code is 32 hex characters and its id does not contain it', async () => {
  const fresh = newPairingCode();
  assert.ok(isPairingCode(fresh));
  assert.ok(!isPairingCode(fresh.slice(1)));
  assert.ok(!fresh.includes(await codeIdOf(fresh)));
});

test('a message of the wrong direction, shape or syntax is null', () => {
  const ack = JSON.stringify({ type: 'RESULT_ACK', requestId: 'r1' });
  assert.deepEqual(parseMessage(HubToExtension, ack), { type: 'RESULT_ACK', requestId: 'r1' });
  assert.equal(parseMessage(ExtensionToHub, ack), null);
  assert.equal(parseMessage(HubToExtension, '{"type":"TOOL_CALL","requestId":"r1"}'), null);
  assert.equal(parseMessage(HubToExtension, 'not json'), null);
});

test('tool results keep any JSON value', () => {
  const message = { type: 'TOOL_RESULT', requestId: 'r1', success: true, result: { a: [1, null, 'x'] } };
  assert.deepEqual(parseMessage(ExtensionToHub, JSON.stringify(message)), message);
  const empty = { type: 'TOOL_RESULT', requestId: 'r1', success: true };
  assert.deepEqual(parseMessage(ExtensionToHub, JSON.stringify(empty)), empty);
});
