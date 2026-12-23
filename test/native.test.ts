import assert from 'node:assert/strict';
import test from 'node:test';
import { ChunkJoiner, chunksOf } from '../protocol/native.ts';

test('a frame survives cutting and joining, and no chunk reaches the 1 MB limit of Chrome', () => {
  for (const frame of ['', '{}', '"\\'.repeat(400_000), '\u20ac'.repeat(700_001), 'a\ud83d\ude00'.repeat(300_000)]) {
    const joiner = new ChunkJoiner(10_000_000);
    const joined: string[] = [];
    for (const chunk of chunksOf(frame)) {
      const wire = JSON.stringify(chunk);
      assert.ok(Buffer.byteLength(wire) < 1024 * 1024);
      const whole = joiner.add(JSON.parse(wire));
      if (whole !== null) joined.push(whole);
    }
    assert.deepEqual(joined.map((f) => f === frame), [true]);
  }
});

test('a frame over the limit is refused before it is whole', () => {
  const joiner = new ChunkJoiner(5);
  joiner.add({ type: 'NATIVE_CHUNK', data: 'abc', last: false });
  assert.throws(() => joiner.add({ type: 'NATIVE_CHUNK', data: 'def', last: false }), /over 5 characters/);
});
