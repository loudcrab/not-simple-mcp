// One connection to the hub, up to the point where both sides have proved who they are. The contract: protocol/messages.ts.
import { codeIdOf, extensionProof, hubProof, newNonce, pairedKey, sameHex } from '../../protocol/handshake.ts';
import {
  EXTENSION_PATH,
  type ExtensionToHub,
  HANDSHAKE_TIMEOUT_MS,
  type Hello,
  HubToExtension,
  MAX_MESSAGE_BYTES,
  parseMessage,
  PROTOCOL_VERSION,
  type RejectReason,
} from '../../protocol/messages.ts';
import { ChunkJoiner, chunksOf, NATIVE_HOST_NAME, NativeMessage } from '../../protocol/native.ts';
import { isVersion } from '../../protocol/version.ts';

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
  /** It goes through the native host. */
  readonly native?: true;
  send(frame: string): void;
  /** The next frame, null after the end. */
  next(): Promise<string | null>;
  close(): void;
}

/** The hub listens on 127.0.0.1 only. Another computer is a mistake, and on ::1 the port may belong to anybody. */
export function hubAddress(text: string): URL {
  try {
    const url = new URL(text);
    if (url.protocol === 'ws:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return new URL(`ws://127.0.0.1:${url.port || 80}${EXTENSION_PATH}`);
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

/** The permission is the switch: the settings page asks for it and gives it back. */
export const nativeAllowed = () => chrome.permissions.contains({ permissions: ['nativeMessaging'] }).catch(() => false);

/** Through the host that `setup --native-host` registers. It starts the hub when none runs. */
export async function openNative(signal: AbortSignal): Promise<HubPipe> {
  if (!chrome.runtime.connectNative) throw new Error('A running extension does not get this permission. Restart Chrome once.');
  const host = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  const opened = Promise.withResolvers<number>();
  const joiner = new ChunkJoiner(MAX_MESSAGE_BYTES * 2);
  let ended = false;
  let end = (_reason: string) => {};
  const frames = new ReadableStream<string>({
    start(controller) {
      end = (reason) => {
        if (ended) return;
        ended = true;
        opened.reject(new Error(reason));
        host.disconnect();
        controller.close();
      };
      host.onMessage.addListener((raw: unknown) => {
        if (ended) return;
        try {
          const message = NativeMessage.parse(raw);
          if (message.type === 'NATIVE_OPEN') return opened.resolve(message.port);
          const frame = joiner.add(message);
          if (frame !== null) controller.enqueue(frame);
        } catch {
          end('The native host sent something else than the hub does.');
        }
      });
      host.onDisconnect.addListener(() => end(chrome.runtime.lastError?.message ?? 'The native host has ended.'));
    },
  }).getReader();
  signal.addEventListener('abort', () => end('Stopped.'), { once: true });
  const timer = setTimeout(() => end('The native host does not answer.'), HANDSHAKE_TIMEOUT_MS);
  const port = await opened.promise.finally(() => clearTimeout(timer));
  return {
    port,
    native: true,
    send(frame) {
      // Unlike a WebSocket, a port that is closed throws.
      if (!ended) for (const chunk of chunksOf(frame)) host.postMessage(chunk);
    },
    next: async () => (await frames.read()).value ?? null,
    close: () => end('Closed.'),
  };
}

/** Our words and not those of the hub, because every program can take the port, and the prompt for the agent repeats the reason. */
const REFUSED: Record<RejectReason, (protocol: number, version: string) => string> = {
  unpaired: () => 'The hub does not know this browser, or its list of paired browsers is damaged. Pair it with: not-simple-mcp setup --pair <code from the extension>',
  'code-used': () => 'This pairing code was already used. The extension has a new one.',
  unauthorized: () => 'The hub did not accept the key of this browser. Pair it again.',
  'version-mismatch': (protocol, version) => `The hub${version} speaks protocol ${protocol}, the extension ${PROTOCOL_VERSION}. Update the older one.`,
};

async function answer<T extends 'HELLO_CHALLENGE' | 'HELLO_OK'>(pipe: HubPipe, type: T): Promise<Extract<HubToExtension, { type: T }>> {
  const raw = await inTime(pipe.next(), pipe.port);
  if (raw === null) throw new LinkError('no-hub', 'The hub closed the connection.');
  const message = parseMessage(HubToExtension, raw);
  if (message?.type === 'HELLO_REJECTED') {
    const version = isVersion(message.hubVersion) ? message.hubVersion : '';
    throw new LinkError(message.reason, REFUSED[message.reason](message.protocolVersion, version && ` ${version}`), version);
  }
  if (message?.type !== type) throw new LinkError('version-mismatch', `The program on port ${pipe.port} speaks another protocol than ${PROTOCOL_VERSION}.`);
  return message as Extract<HubToExtension, { type: T }>;
}

type Who = Pick<Hello, 'extensionVersion' | 'browserId' | 'browserLabel'>;
/** The stored key in mode 'paired', the code in mode 'pairing'. */
type Secret = { mode: Hello['mode']; secret: string };
const send = (pipe: HubPipe, message: ExtensionToHub) => pipe.send(JSON.stringify(message));

/** HELLO, and the challenge of a hub that has proved the secret. */
export async function meet(pipe: HubPipe, who: Who, { mode, secret }: Secret) {
  const hello: Hello = {
    type: 'HELLO',
    protocolVersion: PROTOCOL_VERSION,
    ...who,
    userAgent: navigator.userAgent,
    nonce: newNonce(),
    mode,
    ...(mode === 'pairing' ? { codeId: await codeIdOf(secret) } : {}),
  };
  send(pipe, hello);
  const challenge = await answer(pipe, 'HELLO_CHALLENGE');
  const transcript = { port: pipe.port, hello, challenge };
  if (!sameHex(challenge.proof, await hubProof(secret, transcript))) {
    throw new LinkError('unauthorized', `The program on port ${pipe.port} did not prove that it is the hub this browser was paired with.`);
  }
  return { transcript, challenge };
}

/**
 * Each side proves that it has the secret, and neither shows it. Returns the key for the next time. `listenId` is the
 * listener that has proved itself on a connection before this one, see messages.ts.
 */
export async function shakeHands(pipe: HubPipe, who: Who, how: Secret, listenId: string | null, heldCalls: () => string[]): Promise<{ key: string; hubVersion: string }> {
  const { mode, secret } = how;
  const { transcript, challenge } = await meet(pipe, who, how);
  if (listenId !== null && challenge.listenId !== listenId) throw new LinkError('no-hub', 'Another hub has taken the port at this moment.');
  const key = mode === 'pairing' ? await pairedKey(secret, transcript) : secret;
  const proof = await extensionProof(secret, transcript);
  send(pipe, { type: 'HELLO_PROOF', proof, calls: heldCalls() });
  await answer(pipe, 'HELLO_OK');
  return { key, hubVersion: challenge.hubVersion };
}
