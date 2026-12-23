import * as z from 'zod';

/**
 * Wire contract between the hub and the extension (protocol 2). Each message is one JSON text frame.
 *
 * Connecting: the extension opens EXTENSION_PATH?v=PROTOCOL_VERSION and
 *   ext → HELLO            who I am, a nonce, and whether I hold a key ('paired') or a one-time code ('pairing')
 *   hub → HELLO_CHALLENGE  the hub's nonce and its proof         | HELLO_REJECTED + close
 *                          A HELLO of another version or shape is a 'version-mismatch', anything else closes with 1002.
 *   ext checks the proof (close on a mismatch, never answer it)
 *   ext → HELLO_PROOF      the extension's proof and the calls it still holds
 *   hub → HELLO_OK                                               | HELLO_REJECTED + close
 * The first connection over a WebSocket ends after the challenge, and the extension opens a second one, where the same
 * listener (HELLO_CHALLENGE.listenId) has to prove itself again. Only that one goes on to HELLO_PROOF. A program that
 * had the port before the hub may still hold a connection from then and pass everything on, with proofs that are
 * right. A connection opened between two proofs of one listener goes to that listener. The native host does the same
 * with GET /api/status before it says NATIVE_OPEN, so one connection is enough there.
 * Before HELLO_OK neither side acts on any other message. A hub that sends something else first, or
 * nothing for HANDSHAKE_TIMEOUT_MS, is a 'version-mismatch'. Proofs and keys: handshake.ts.
 *
 * Pairing: the extension shows a code (newPairingCode), `not-simple-mcp setup --pair <code>` gives it to the
 * hub, and the extension keeps retrying HELLO in mode 'pairing' until the hub knows the code or it expires.
 * The code never crosses the socket. Both sides derive the same key from it; the extension stores the
 * key on HELLO_OK and forgets the code. 'unpaired' in reply to mode 'paired' must not erase a stored key.
 * A code works once: after 'code-used' the extension makes a new one. That is also the way out when the
 * connection breaks between the hub's saving of the key and HELLO_OK: a second use of the code would let
 * whoever has seen it take the place of the browser.
 *
 * Calls: every TOOL_CALL gets exactly one TOOL_RESULT, a cancelled one included. Only a call that ran past
 * expiresAt gets none: the hub counts the same time and has told the agent. The extension keeps a result until
 * RESULT_ACK (at most RESULT_TTL_MS) and after a reconnect sends the kept ones again right after HELLO_OK. The hub fails the calls that HELLO_PROOF.calls does not mention, because the service
 * worker has restarted, and gives a lost connection RECONNECT_GRACE_MS to come back. For every call in that
 * list it no longer waits for, itself restarted for example, it sends CANCEL_CALL 'timeout' after HELLO_OK;
 * for a finished call that changes nothing. RENAME_BROWSER counts as a call in all of this.
 */
export const PROTOCOL_VERSION = 2;

export const EXTENSION_PATH = '/extension';
export const MCP_CLIENT_PATH = '/mcp-client';

export const HANDSHAKE_TIMEOUT_MS = 10_000;
export const PAIRING_CODE_TTL_MS = 15 * 60_000;
export const RECONNECT_GRACE_MS = 15_000;
export const RESULT_TTL_MS = 10 * 60_000;
/** A larger frame closes the connection, so a sender checks first and sends a TOO_LARGE error instead. */
export const MAX_MESSAGE_BYTES = 50 * 1024 * 1024;

const nonce = z.string().regex(/^[0-9a-f]{64}$/);
const proof = z.string().regex(/^[0-9a-f]{64}$/);
const requestId = z.string().min(1).max(200);
const toolArguments = z.record(z.string(), z.unknown());

export const PageFile = z.object({ name: z.string(), mimeType: z.string(), base64: z.string() });

// ─── extension → hub ────────────────────────────────────────────────────────

export const Hello = z.object({
  type: z.literal('HELLO'),
  protocolVersion: z.number(),
  extensionVersion: z.string(),
  browserId: z.string().min(1).max(100),
  browserLabel: z.string().max(100),
  userAgent: z.string(),
  nonce,
  mode: z.enum(['paired', 'pairing']),
  /** codeIdOf(code), only in mode 'pairing'. */
  codeId: z.string().optional(),
});

/** What HELLO keeps in every later version, so that two versions can still tell each other apart. */
export const AnyHello = z.object({ type: z.literal('HELLO'), protocolVersion: z.unknown().optional() });

export const HelloProof = z.object({
  type: z.literal('HELLO_PROOF'),
  proof,
  /** Calls still running or finished without RESULT_ACK. */
  calls: z.array(requestId),
});

export const ToolResult = z.discriminatedUnion('success', [
  z.object({ type: z.literal('TOOL_RESULT'), requestId, success: z.literal(true), /** JSON drops undefined. */ result: z.unknown().optional() }),
  z.object({
    type: z.literal('TOOL_RESULT'),
    requestId,
    success: z.literal(false),
    error: z.string(),
    /** NsmError.name, see errors.ts. */
    errorName: z.string().optional(),
  }),
]);

/**
 * file_upload arrives with `paths` only. Once the user has allowed the call, the extension asks for the
 * contents; the hub serves only paths named in that same TOOL_CALL, batch steps included.
 */
export const FilesRequest = z.object({
  type: z.literal('FILES_REQUEST'),
  requestId,
  fileRequestId: z.string().min(1).max(200),
  paths: z.array(z.string()).min(1),
});

export const Pong = z.object({ type: z.literal('PONG') });

// ─── hub → extension ────────────────────────────────────────────────────────

export const HelloChallenge = z.object({
  type: z.literal('HELLO_CHALLENGE'),
  protocolVersion: z.number(),
  hubVersion: z.string(),
  hubId: z.string(),
  /** New each time a hub takes the port. A hub that gives the port up closes its connections and proves nothing more. */
  listenId: nonce,
  nonce,
  proof,
});

/** The extension shows the reason as its health state; 'code-used' is 'unpaired' with a new code. */
export const RejectReason = z.enum(['unpaired', 'code-used', 'unauthorized', 'version-mismatch']);

export const HelloRejected = z.object({
  type: z.literal('HELLO_REJECTED'),
  reason: RejectReason,
  /** For whoever looks at the frames. The extension shows its own words: any program can take the port and send this. */
  message: z.string(),
  protocolVersion: z.number(),
  hubVersion: z.string(),
});

export const HelloOk = z.object({ type: z.literal('HELLO_OK') });

export const ToolCall = z.object({
  type: z.literal('TOOL_CALL'),
  requestId,
  sessionId: z.string(),
  tool: z.string(),
  /** `savePath` stays in the arguments so that a permission question can name it; the hub does the writing. */
  arguments: toolArguments,
  /** Epoch ms, same machine clock. Nothing of the call may start after it: not a step, not a late "Allow". */
  expiresAt: z.number(),
});

/** Stop before the next step or CDP command, take down any open question, answer with CancelledError. */
export const CancelCall = z.object({
  type: z.literal('CANCEL_CALL'),
  requestId,
  /** The agent took the call back, the agent or its hub process is gone, or nobody waits any more. */
  reason: z.enum(['client-cancelled', 'client-disconnected', 'timeout']),
});

export const ResultAck = z.object({ type: z.literal('RESULT_ACK'), requestId });

export const FilesResponse = z.object({
  type: z.literal('FILES_RESPONSE'),
  fileRequestId: z.string(),
  files: z.array(PageFile).optional(),
  /** Set instead of files. */
  error: z.string().optional(),
});

/** Answered with a TOOL_RESULT whose result is { browserId, label }, and otherwise treated like a TOOL_CALL. */
export const RenameBrowser = z.object({ type: z.literal('RENAME_BROWSER'), requestId, label: z.string() });

/**
 * The agent has left. A browser that was away hears of it right after HELLO_OK, unless the hub process ended
 * in between, so the extension keeps its own limit for idle sessions.
 */
export const SessionDisconnected = z.object({ type: z.literal('SESSION_DISCONNECTED'), sessionId: z.string() });

export const Ping = z.object({ type: z.literal('PING') });

// ─── second hub process ↔ primary hub, on MCP_CLIENT_PATH ───────────────────

export const HelloClient = z.object({
  type: z.literal('HELLO_CLIENT'),
  sessionId: z.string().min(1),
  agentName: z.string().optional(),
});

export const ForwardToolCall = z.object({
  type: z.literal('FORWARD_TOOL_CALL'),
  requestId,
  sessionId: z.string(),
  tool: z.string(),
  arguments: toolArguments,
});

export const ForwardCancel = z.object({ type: z.literal('FORWARD_CANCEL'), requestId });

export const ForwardToolResult = z.object({
  type: z.literal('FORWARD_TOOL_RESULT'),
  requestId,
  success: z.boolean(),
  result: z.unknown().optional(),
  error: z.string().optional(),
  errorName: z.string().optional(),
});

// ─── protocol 1, extensions up to 2.4: accepted until the first pairing ─────

export const LegacyHello = z.object({
  type: z.literal('HELLO_EXTENSION'),
  name: z.string().optional(),
  browserId: z.string().optional(),
  browserLabel: z.string().optional(),
  version: z.string().optional(),
  userAgent: z.string().optional(),
});

// ─── by direction ───────────────────────────────────────────────────────────

export const ExtensionToHub = z.union([Hello, HelloProof, ToolResult, FilesRequest, Pong]);
export const LegacyExtensionToHub = z.union([LegacyHello, ToolResult, Pong]);
export const HubToExtension = z.discriminatedUnion('type', [
  HelloChallenge,
  HelloRejected,
  HelloOk,
  ToolCall,
  CancelCall,
  ResultAck,
  FilesResponse,
  RenameBrowser,
  SessionDisconnected,
  Ping,
]);
export const ClientToPrimary = z.discriminatedUnion('type', [HelloClient, ForwardToolCall, ForwardCancel]);

export type ExtensionToHub = z.infer<typeof ExtensionToHub>;
export type HubToExtension = z.infer<typeof HubToExtension>;
export type ClientToPrimary = z.infer<typeof ClientToPrimary>;
export type Hello = z.infer<typeof Hello>;
export type HelloChallenge = z.infer<typeof HelloChallenge>;
export type RejectReason = z.infer<typeof RejectReason>;
export type ToolCall = z.infer<typeof ToolCall>;
export type ToolResult = z.infer<typeof ToolResult>;
export type CancelCall = z.infer<typeof CancelCall>;
export type PageFile = z.infer<typeof PageFile>;

/** null for anything that is not a message of this direction: ignore it, never throw on it. */
export function parseMessage<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> | null {
  try {
    const parsed = schema.safeParse(JSON.parse(String(raw)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
