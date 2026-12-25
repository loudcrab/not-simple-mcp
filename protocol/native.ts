import * as z from 'zod';

/**
 * Native Messaging transport: chrome.runtime.connectNative(NATIVE_HOST_NAME) starts a host that relays to
 * the hub. It is only another pipe: the frames, the handshake and pairing of messages.ts stay the same,
 * and the first message through it is HELLO, sent once the host has said NATIVE_OPEN.
 *
 * Chrome drops a host message over 1 MB, so both sides cut a frame into NATIVE_CHUNKs with chunksOf and
 * join them with ChunkJoiner. Chunks of two frames never interleave.
 *
 * The host starts the hub when none runs. It exits when it cannot reach one or the connection closes, and
 * the extension sees onDisconnect. "Specified native messaging host not found" means it is not registered:
 * use the WebSocket.
 */
export const NATIVE_HOST_NAME = 'com.not_simple_mcp.hub';

/** Characters, not bytes: JSON inside JSON takes at most 3 bytes for each, which stays under 1 MB. */
const CHUNK_CHARS = 256 * 1024;

export const NativeMessage = z.discriminatedUnion('type', [
  /** host → extension: the hub is reachable, on this port. The proofs need it, see Transcript. */
  z.object({ type: z.literal('NATIVE_OPEN'), port: z.number() }),
  z.object({ type: z.literal('NATIVE_CHUNK'), data: z.string(), last: z.boolean() }),
]);
export type NativeMessage = z.infer<typeof NativeMessage>;
type Chunk = Extract<NativeMessage, { type: 'NATIVE_CHUNK' }>;

export function* chunksOf(frame: string): Generator<Chunk> {
  for (let at = 0; at === 0 || at < frame.length; at += CHUNK_CHARS) {
    yield { type: 'NATIVE_CHUNK', data: frame.slice(at, at + CHUNK_CHARS), last: at + CHUNK_CHARS >= frame.length };
  }
}

export class ChunkJoiner {
  private parts: string[] = [];
  private length = 0;
  private readonly maxChars: number;

  constructor(maxChars: number) {
    this.maxChars = maxChars;
  }

  /** The whole frame after its last chunk, null before it. Throws when the frame grows over the limit. */
  add(chunk: Chunk): string | null {
    this.length += chunk.data.length;
    if (this.length > this.maxChars) throw new Error(`Native message is over ${this.maxChars} characters`);
    this.parts.push(chunk.data);
    if (!chunk.last) return null;
    const frame = this.parts.join('');
    this.parts = [];
    this.length = 0;
    return frame;
  }
}
