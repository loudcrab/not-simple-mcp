import { createHash } from 'node:crypto';

/** Node makes a digest on another thread. Here it is ready at once, or a test that lets a few turns pass would miss a question. */
crypto.subtle.digest = async (_algorithm, data) => {
  const { buffer, byteOffset, byteLength } = createHash('sha256').update(new Uint8Array(data as ArrayBuffer)).digest();
  return buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer;
};
