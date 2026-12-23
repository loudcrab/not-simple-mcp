import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { codeIdOf, extensionProof, hubProof, isPairingCode, newNonce, newPairingCode, pairedKey, sameHex } from '../protocol/handshake.ts';
import { ExtensionToHub, HubToExtension, PROTOCOL_VERSION, parseMessage } from '../protocol/messages.ts';

const transcript = {
  hello: { protocolVersion: PROTOCOL_VERSION, mode: 'pairing' as const, browserId: 'brw_a', nonce: 'a'.repeat(64) },
  challenge: { hubId: 'hub_1', nonce: 'b'.repeat(64) },
};
const code = '00112233445566778899aabbccddeeff';

test('proofs are HMAC-SHA256 over the JSON list of the bound values', async () => {
  const expected = createHmac('sha256', code)
    .update(JSON.stringify(['nsm-hub-proof', 2, 'pairing', 'brw_a', 'a'.repeat(64), 'hub_1', 'b'.repeat(64)]))
    .digest('hex');
  assert.equal(await hubProof(code, transcript), expected);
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
