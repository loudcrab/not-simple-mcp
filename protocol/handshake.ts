import type { Hello, HelloChallenge } from './messages.ts';

/** Shared by the hub and the service worker: WebCrypto only, every value is lowercase hex. */

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (bytes: number) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

export async function hmacHex(secret: string, ...parts: (string | number)[]): Promise<string> {
  const utf8 = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', utf8.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8.encode(JSON.stringify(parts)))));
}

export const newNonce = () => randomHex(32);

/** 128 bits, because whoever listens on the port could try short codes offline against a proof. */
export const newPairingCode = () => randomHex(16);
export const isPairingCode = (code: string) => /^[0-9a-f]{32}$/.test(code);

/** Names the code to the hub without giving it away. */
export const codeIdOf = async (code: string) => (await hmacHex(code, 'nsm-code-id')).slice(0, 16);

export interface Transcript {
  /**
   * The hub's port as each side knows it by itself, never as told by the other: the one it listens on, the
   * one in the extension's bridge address, or NATIVE_OPEN.port. A program on another port that passes the
   * messages on to the real hub fails both proofs this way.
   */
  port: number;
  hello: Pick<Hello, 'protocolVersion' | 'mode' | 'browserId' | 'nonce'>;
  challenge: Pick<HelloChallenge, 'hubId' | 'listenId' | 'nonce'>;
}

const bound = ({ port, hello, challenge }: Transcript) =>
  [port, hello.protocolVersion, hello.mode, hello.browserId, hello.nonce, challenge.hubId, challenge.listenId, challenge.nonce] as const;

/** `secret` is the stored key in mode 'paired' and the code in mode 'pairing'. */
export const hubProof = (secret: string, t: Transcript) => hmacHex(secret, 'nsm-hub-proof', ...bound(t));
export const extensionProof = (secret: string, t: Transcript) => hmacHex(secret, 'nsm-extension-proof', ...bound(t));

/** The long-lived key both sides store after pairing. */
export const pairedKey = (code: string, t: Transcript) => hmacHex(code, 'nsm-paired-key', ...bound(t));

export function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
