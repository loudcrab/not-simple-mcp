// One connection to the hub, up to the point where both sides have proved who they are. The contract: protocol/messages.ts.
import { codeIdOf, extensionProof, hubProof, newNonce, pairedKey, sameHex } from '../../protocol/handshake.ts';
import {
  EXTENSION_PATH,
  type ExtensionToHub,
  HANDSHAKE_TIMEOUT_MS,
  type Hello,
  HubToExtension,
  parseMessage,
  PROTOCOL_VERSION,
  type RejectReason,
} from '../../protocol/messages.ts';

export class LinkError extends Error {
  constructor(
    readonly problem: 'no-hub' | RejectReason,
    message: string,
    readonly hubVersion = ''
  ) {
    super(message);
  }
}

/** What the handshake and the calls need of a transport. */
export interface HubPipe {
  /** The hub's port as this side knows it by itself, see Transcript in handshake.ts. */
  readonly port: number;
  send(frame: string): void;
  /** The next frame, null after the end. */
  next(): Promise<string | null>;
  close(): void;
}

/** The hub takes connections from this computer only, so any other address is a mistake. */
export function hubAddress(text: string): URL {
  try {
    const url = new URL(text);
    if (url.protocol === 'ws:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return new URL(EXTENSION_PATH, url);
  } catch {}
  throw new LinkError('no-hub', `Not an address of a hub on this computer: ${text}. It looks like ws://127.0.0.1:18991/extension`);
}

/** A program that listens answers in milliseconds, and Windows needs two seconds to say that nobody does. */
const PROBE_MS = 500;
const answersHttp = (address: URL) =>
  fetch(`http://${address.host}/`, { cache: 'no-store', signal: AbortSignal.timeout(PROBE_MS) }).then(
    () => true,
    () => false
  );

/** A program that takes the port and stays silent is no hub of this version, whatever it is asked. */
async function inTime<T>(answer: Promise<T>, port: number): Promise<T> {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => late.reject(new LinkError('version-mismatch', `The program on port ${port} does not answer as a hub of protocol ${PROTOCOL_VERSION}.`)),
    HANDSHAKE_TIMEOUT_MS
  );
  try {
    return await Promise.race([answer, late.promise]);
  } finally {
    clearTimeout(timer);
  }
}

export async function openSocket(address: URL, signal: AbortSignal): Promise<HubPipe> {
  const port = Number(address.port) || 80;
  const ws = new WebSocket(`${address.href}?v=${PROTOCOL_VERSION}`);
  const opened = Promise.withResolvers<boolean>();
  let end = () => {};
  let closeCode = 0;
  const frames = new ReadableStream<string>({
    start(controller) {
      end = () => {
        if (!ws.onclose) return;
        ws.onmessage = ws.onclose = null;
        opened.resolve(false);
        controller.close();
      };
      ws.onopen = () => opened.resolve(true);
      ws.onmessage = ({ data }) => controller.enqueue(String(data));
      ws.onclose = ({ code }) => {
        closeCode = code;
        end();
      };
    },
  }).getReader();
  const close = () => {
    end();
    ws.close();
  };
  signal.addEventListener('abort', close, { once: true });

  const isOpen = await inTime(opened.promise, port).catch((err) => {
    close();
    throw err;
  });
  if (!isOpen) {
    signal.throwIfAborted();
    throw (await answersHttp(address))
      ? new LinkError('version-mismatch', `Another program or a hub of an older version answers at ${address.host}.`)
      : new LinkError('no-hub', `Nothing answers at ${address.host}.`);
  }
  return {
    port,
    send: (frame) => ws.send(frame),
    async next() {
      const { done, value } = await frames.read();
      if (!done) return value;
      if (closeCode === 1002) throw new LinkError('version-mismatch', 'The hub did not understand the extension.');
      return null;
    },
    close,
  };
}

async function answer<T extends 'HELLO_CHALLENGE' | 'HELLO_OK'>(pipe: HubPipe, type: T): Promise<Extract<HubToExtension, { type: T }>> {
  const raw = await inTime(pipe.next(), pipe.port);
  if (raw === null) throw new LinkError('no-hub', 'The hub closed the connection.');
  const message = parseMessage(HubToExtension, raw);
  if (message?.type === 'HELLO_REJECTED') throw new LinkError(message.reason, message.message, message.hubVersion);
  if (message?.type !== type) throw new LinkError('version-mismatch', `The program on port ${pipe.port} speaks another protocol than ${PROTOCOL_VERSION}.`);
  return message as Extract<HubToExtension, { type: T }>;
}

/**
 * Each side proves that it has the secret, and neither shows it: the stored key in mode 'paired', the code in
 * mode 'pairing'. Returns the key for the next time.
 */
export async function shakeHands(
  pipe: HubPipe,
  who: Pick<Hello, 'extensionVersion' | 'browserId' | 'browserLabel'>,
  { mode, secret }: { mode: Hello['mode']; secret: string },
  heldCalls: () => string[]
): Promise<{ key: string; hubVersion: string }> {
  const send = (message: ExtensionToHub) => pipe.send(JSON.stringify(message));
  const hello: Hello = {
    type: 'HELLO',
    protocolVersion: PROTOCOL_VERSION,
    ...who,
    userAgent: navigator.userAgent,
    nonce: newNonce(),
    mode,
    ...(mode === 'pairing' ? { codeId: await codeIdOf(secret) } : {}),
  };
  send(hello);
  const challenge = await answer(pipe, 'HELLO_CHALLENGE');
  const transcript = { port: pipe.port, hello, challenge };
  if (!sameHex(challenge.proof, await hubProof(secret, transcript))) {
    throw new LinkError('unauthorized', `The program on port ${pipe.port} did not prove that it is the hub this browser was paired with.`);
  }
  const key = mode === 'pairing' ? await pairedKey(secret, transcript) : secret;
  const proof = await extensionProof(secret, transcript);
  send({ type: 'HELLO_PROOF', proof, calls: heldCalls() });
  await answer(pipe, 'HELLO_OK');
  return { key, hubVersion: challenge.hubVersion };
}
