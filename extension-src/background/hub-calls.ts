// The calls the hub has sent. Each one gets one answer, which is kept until the hub says that it has it; past its deadline none.
import { NsmError } from '../../protocol/errors.ts';
import {
  type CancelCall,
  type ExtensionToHub,
  type HubToExtension,
  MAX_MESSAGE_BYTES,
  type PageFile,
  RESULT_TTL_MS,
  type ToolCall,
  type ToolResult,
} from '../../protocol/messages.ts';
import { RunningCall } from './running-call.ts';

interface HeldCall {
  running?: RunningCall;
  /** The answer, once there is one. */
  frame?: string;
  ttl?: ReturnType<typeof setTimeout>;
}

type Execute = (sessionId: string, tool: string, args: Record<string, unknown>, options: { call: RunningCall }) => Promise<unknown>;

const WHY_CANCELLED: Record<CancelCall['reason'], string> = {
  'client-cancelled': 'The agent took the call back.',
  'client-disconnected': 'The agent has left.',
  timeout: 'Nobody waits for this call any more.',
};

const connectionLost = () => new NsmError('CONNECTION_LOST', 'ConnectionLostError: The connection to the hub broke during the call.');

const failure = (requestId: string, err: unknown): ToolResult => ({
  type: 'TOOL_RESULT',
  requestId,
  success: false,
  error: err instanceof Error && err.message ? err.message : String(err),
  errorName: err instanceof Error && err.name ? err.name : 'Error',
});

function frameOf(message: ToolResult): string {
  try {
    const frame = JSON.stringify(message);
    // A character takes 3 bytes at most, so the exact size matters only near the limit.
    if (frame.length * 3 <= MAX_MESSAGE_BYTES || new Blob([frame]).size <= MAX_MESSAGE_BYTES) return frame;
    throw new NsmError('TOO_LARGE', `TooLargeError: The answer is over ${MAX_MESSAGE_BYTES / 1024 / 1024} MB. Ask for a smaller part of it.`);
  } catch (err) {
    return JSON.stringify(failure(message.requestId, err));
  }
}

export class HubCalls {
  private readonly held = new Map<string, HeldCall>();
  private readonly fileRequests = new Map<string, PromiseWithResolvers<PageFile[]>>();

  constructor(
    private readonly execute: Execute,
    /** False when there is no connection. */
    private readonly send: (frame: string) => boolean
  ) {}

  get ids() {
    return [...this.held.keys()];
  }

  start({ requestId, sessionId, tool, arguments: args, expiresAt }: ToolCall) {
    if (this.held.has(requestId)) return;
    const running = new RunningCall(sessionId, { expiresAt, readFiles: (paths) => this.readFiles(requestId, paths) });
    void this.answer(requestId, () => this.execute(sessionId, tool, args, { call: running }), running);
  }

  /** Runs `work` once for a request id, and sends what comes out of it. */
  async answer(requestId: string, work: () => Promise<unknown>, running?: RunningCall) {
    if (this.held.has(requestId)) return;
    const call: HeldCall = { running };
    this.held.set(requestId, call);
    const message = await work().then(
      (result): ToolResult => ({ type: 'TOOL_RESULT', requestId, success: true, result }),
      (err) => failure(requestId, err)
    );
    running?.finish();
    call.ttl = setTimeout(() => this.held.delete(requestId), RESULT_TTL_MS);
    // The hub counts the same time. It alone tells the agent, or the answer would depend on who is first.
    if (running?.expired) return;
    call.frame = frameOf(message);
    this.send(call.frame);
  }

  /** The hub may not have got what was sent before the connection broke. */
  resend() {
    for (const { frame } of this.held.values()) if (frame) this.send(frame);
  }

  acknowledged(requestId: string) {
    clearTimeout(this.held.get(requestId)?.ttl);
    this.held.delete(requestId);
  }

  cancel({ requestId, reason }: CancelCall) {
    this.held.get(requestId)?.running?.stop(new NsmError('CANCELLED', `CancelledError: ${WHY_CANCELLED[reason]}`));
  }

  /** The hub gives up on its calls some time after the connection broke, and then nobody waits for them. */
  stopAll() {
    for (const { running } of this.held.values()) running?.stop(connectionLost());
  }

  private readFiles(requestId: string, paths: string[]): Promise<PageFile[]> {
    const fileRequestId = crypto.randomUUID();
    const files = Promise.withResolvers<PageFile[]>();
    this.fileRequests.set(fileRequestId, files);
    const request: ExtensionToHub = { type: 'FILES_REQUEST', requestId, fileRequestId, paths };
    if (!this.send(JSON.stringify(request))) this.dropFileRequests();
    return files.promise;
  }

  onFiles({ fileRequestId, files, error }: Extract<HubToExtension, { type: 'FILES_RESPONSE' }>) {
    const request = this.fileRequests.get(fileRequestId);
    this.fileRequests.delete(fileRequestId);
    if (files) request?.resolve(files);
    else request?.reject(new NsmError('FILE_ACCESS', `FileAccessError: ${error || 'The hub sent no files.'}`));
  }

  /** A new connection does not bring the answers of the old one. */
  dropFileRequests() {
    for (const request of this.fileRequests.values()) request.reject(connectionLost());
    this.fileRequests.clear();
  }
}
