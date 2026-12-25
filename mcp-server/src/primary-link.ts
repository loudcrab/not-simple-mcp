// The way to the hub that has the port, for commands and for a second hub process.
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { WebSocket } from 'ws';
import { NsmError } from '../../protocol/errors.ts';
import { newNonce } from '../../protocol/handshake.ts';
import { ForwardToolResult, MAX_MESSAGE_BYTES, MCP_CLIENT_PATH, parseMessage, type ClientToPrimary } from '../../protocol/messages.ts';
import { isVersion } from '../../protocol/version.ts';
import { callTimeoutMs, type CallOptions } from './browsers.ts';
import { isObject, type Args } from './files.ts';
import { loadHubKey, statusProof } from './state.ts';

const HOST = '127.0.0.1';
const PROOF_MS = 3000;

interface Question {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

/** One request over a connection that is there already. */
export async function ask(socket: net.Socket, port: number, at: string, { method = 'GET', headers, body, signal }: Question = {}): Promise<Response> {
  const req = http.request({ createConnection: () => socket, host: HOST, port, path: at, method, headers: { ...headers, Connection: 'keep-alive' }, signal });
  // What breaks after the first line of the answer is an error of the answer too, and that one is awaited.
  req.on('error', () => {});
  req.end(body);
  const [answer] = (await once(req, 'response', { signal })) as [http.IncomingMessage];
  const parts: Buffer[] = [];
  for await (const part of answer) parts.push(part as Buffer);
  return new Response(parts.length ? Buffer.concat(parts) : null, { status: answer.statusCode, headers: answer.headers as Record<string, string> });
}

/** Connects and asks for the proof of the key. null when nobody listens, an error when it is somebody else, whatever he answers. */
async function dial(port: number): Promise<{ socket: net.Socket; listenId: string } | null> {
  const limit = new AbortController();
  const { signal } = limit;
  const timer = setTimeout(() => limit.abort(), PROOF_MS);
  const socket = net.connect(port, HOST).on('error', () => {});
  try {
    const answers = await once(socket, 'connect', { signal }).then(() => true, () => false);
    if (!answers) return socket.destroy(), null;
    const nonce = newNonce();
    const status: unknown = await ask(socket, port, '/api/status', { headers: { 'x-nsm-nonce': nonce }, signal }).then((answer) => answer.json()).catch(() => null);
    const { proof, ...known } = isObject(status) ? status : {};
    const listenId = String(known.listenId);
    if (proof === statusProof(loadHubKey(), port, listenId, nonce)) return { socket, listenId };
    socket.destroy();
    throw new NsmError('NOT_CONNECTED', signal.aborted ? `Something on port ${port} takes connections and does not answer. Try again, and if that does not help, end it or set NSM_PORT.` : strangerMessage(port, known));
  } finally {
    clearTimeout(timer);
  }
}

export const noHub = (port: number) => new NsmError('NOT_CONNECTED', `No hub answers on port ${port}`);

/**
 * A connection to the hub itself, null when nobody listens on the port. Only this one may carry the key and the calls.
 * A right proof alone is not enough: a program that had the port before the hub can pass it on over a connection it
 * still holds. So this one is opened after a proof, and the same listener proves the key on it again.
 */
export async function openHub(port: number): Promise<net.Socket | null> {
  for (let before = ''; ; ) {
    const met = await dial(port);
    if (!met || met.listenId === before) return met && met.socket;
    met.socket.destroy();
    before = met.listenId;
  }
}

/** An agent reads it, so of what the program says only a version and a process number get in. */
function strangerMessage(port: number, { name, version, hubPid }: Record<string, unknown>): string {
  if (name !== 'not-simple-mcp' || !isVersion(version) || !Number.isSafeInteger(hubPid) || Number(hubPid) <= 0) {
    return `Port ${port} is held by a program that is not the Not Simple MCP hub of this user. Close it or set NSM_PORT.`;
  }
  const end = `${process.platform === 'win32' ? 'taskkill /F /PID' : 'kill'} ${Number(hubPid)}`;
  return (
    `Port ${port} is held by Not Simple MCP ${version} (process ${Number(hubPid)}), which does not know this hub's key. ` +
    `Close the agents that were open before the update, and if that process still runs, end it: ${end}`
  );
}

interface Forward {
  resolve(result: unknown): void;
  reject(reason: Error): void;
}

export class PrimaryLink {
  private ws: WebSocket | null = null;
  private readonly forwards = new Map<string, Forward>();

  constructor(
    private readonly port: number,
    private readonly identity: { sessionId: string; agentName: string }
  ) {}

  /** Resolves once connected; `onClose` runs when that connection ends. */
  async connect(onClose: () => void): Promise<void> {
    const socket = await openHub(this.port);
    if (!socket) throw noHub(this.port);
    const ws = new WebSocket(`ws://${HOST}:${this.port}${MCP_CLIENT_PATH}`, {
      createConnection: () => socket,
      maxPayload: MAX_MESSAGE_BYTES * 2,
      handshakeTimeout: 5000,
      headers: { authorization: `Bearer ${loadHubKey()}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.on('error', (err) => reject(new NsmError('NOT_CONNECTED', `Hub on port ${this.port}: ${err.message}`)));
    });
    this.ws = ws;
    if (this.identity.sessionId) this.send({ type: 'HELLO_CLIENT', ...this.identity });
    ws.on('message', (raw) => {
      const msg = parseMessage(ForwardToolResult, raw);
      const forward = msg && this.forwards.get(msg.requestId);
      if (!forward) return;
      if (msg.success) forward.resolve(msg.result);
      else forward.reject(Object.assign(new Error(msg.error || 'Hub tool call failed'), msg.errorName ? { name: msg.errorName } : {}));
    });
    ws.on('close', () => {
      this.ws = null;
      const lost = new NsmError('CONNECTION_LOST', 'The main hub process closed during this call. The action may or may not have happened: check the page before you repeat it.');
      for (const forward of [...this.forwards.values()]) forward.reject(lost);
      onClose();
    });
  }

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private send(message: ClientToPrimary) {
    if (this.connected) this.ws?.send(JSON.stringify(message));
  }

  call(sessionId: string, tool: string, args: Args, { timeoutMs = callTimeoutMs(tool, args), signal }: CallOptions = {}): Promise<unknown> {
    const requestId = `fwd_${randomUUID()}`;
    const message: ClientToPrimary = { type: 'FORWARD_TOOL_CALL', requestId, sessionId, tool, arguments: args };
    if (Buffer.byteLength(JSON.stringify(message)) > MAX_MESSAGE_BYTES) {
      return Promise.reject(new NsmError('TOO_LARGE', `Tool '${tool}': the arguments are over ${MAX_MESSAGE_BYTES} bytes`));
    }
    return new Promise((resolve, reject) => {
      const settle = (act: () => void) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.forwards.delete(requestId);
        act();
      };
      const forward: Forward = {
        resolve: (result) => settle(() => resolve(result)),
        reject: (reason) => settle(() => reject(reason)),
      };
      const stop = (error: NsmError) => {
        this.send({ type: 'FORWARD_CANCEL', requestId });
        forward.reject(error);
      };
      // The primary hub has its own limit and a better message, so this one comes second.
      const timer = setTimeout(() => stop(new NsmError('TIMEOUT', `Forwarded tool '${tool}' timed out after ${timeoutMs}ms`)), timeoutMs + 5000);
      const onAbort = () => stop(new NsmError('CANCELLED', `Tool '${tool}' was cancelled`));
      this.forwards.set(requestId, forward);
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort);
      this.send(message);
    });
  }

  close() {
    this.ws?.terminate();
  }
}
