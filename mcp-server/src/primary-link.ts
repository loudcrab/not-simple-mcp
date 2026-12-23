// The way from a second hub process to the primary one.
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { NsmError } from '../../protocol/errors.ts';
import { newNonce } from '../../protocol/handshake.ts';
import { ForwardToolResult, MAX_MESSAGE_BYTES, MCP_CLIENT_PATH, parseMessage, type ClientToPrimary } from '../../protocol/messages.ts';
import { callTimeoutMs, type CallOptions } from './browsers.ts';
import type { Args } from './files.ts';
import { loadHubKey, statusProof } from './state.ts';

/** Asks whoever listens on the port to prove the key, before anything secret is sent there. */
export async function probeHub(port: number): Promise<{ running: boolean; genuine: boolean; status: Record<string, unknown> }> {
  const nonce = newNonce();
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/status`, {
      headers: { 'x-nsm-nonce': nonce },
      signal: AbortSignal.timeout(3000),
    });
    const status = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    return { running: true, genuine: status.proof === statusProof(loadHubKey(), port, nonce), status };
  } catch {
    return { running: false, genuine: false, status: {} };
  }
}

export function strangerMessage(port: number, { name, version, hubPid }: Record<string, unknown>): string {
  if (name !== 'not-simple-mcp' || !version) return `Port ${port} is held by a program that is not the Not Simple MCP hub of this user. Close it or set NSM_PORT.`;
  const end = `${process.platform === 'win32' ? 'taskkill /F /PID' : 'kill'} ${String(hubPid)}`;
  return (
    `Port ${port} is held by Not Simple MCP ${String(version)} (process ${String(hubPid)}), which does not know this hub's key. ` +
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
    const { running, genuine, status } = await probeHub(this.port);
    if (!running) throw new NsmError('NOT_CONNECTED', `No hub answers on port ${this.port}`);
    if (!genuine) throw new NsmError('NOT_CONNECTED', strangerMessage(this.port, status));

    const ws = new WebSocket(`ws://127.0.0.1:${this.port}${MCP_CLIENT_PATH}`, {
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
