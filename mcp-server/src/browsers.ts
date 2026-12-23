// The browsers connected to the primary hub: handshake, pairing, routing and the calls in flight.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket, type RawData } from 'ws';
import { NsmError } from '../../protocol/errors.ts';
import { codeIdOf, extensionProof, hubProof, newNonce, pairedKey, sameHex } from '../../protocol/handshake.ts';
import {
  AnyHello,
  ExtensionToHub,
  HANDSHAKE_TIMEOUT_MS,
  Hello,
  HelloProof,
  LegacyExtensionToHub,
  MAX_MESSAGE_BYTES,
  PAIRING_CODE_TTL_MS,
  PROTOCOL_VERSION,
  RECONNECT_GRACE_MS,
  parseMessage,
  type CancelCall,
  type HelloChallenge,
  type HubToExtension,
  type RejectReason,
  type ToolResult,
} from '../../protocol/messages.ts';
import { VERSION } from '../../protocol/version.ts';
import { HOW_TO_PAIR, finishCall, mapCalls, prepareCall, readUpload, toolDef, uploadPathsOf, type Args } from './files.ts';
import { hubIdOf, legacyToken, loadHubKey, loadPairings, saveLabel, savePairing, type Pairings } from './state.ts';

const PING_EVERY_MS = 15_000;
/** A browser that lost its hub needs a moment to find the new one. */
const CONNECT_WAIT_MS = 2000;
/** The same for a hub that has just started: a browser looks for it every 5 seconds, one with an extension of 2.4 every 6.4. */
const START_WAIT_MS = 8000;
const CALL_TIMEOUT_MS = 95_000;
const MAX_CALL_TIMEOUT_MS = 620_000;

interface Peer {
  browserId: string;
  label: string;
  version: string;
  userAgent: string;
  connectedAt: string;
  ws: WebSocket;
  /** Protocol 1, connected without pairing. */
  legacy: boolean;
  missedPongs: number;
}

interface PendingCall {
  browserId: string;
  ws: WebSocket;
  legacy: boolean;
  /** What file_upload named; the only files this call may ask for. */
  paths: Set<string>;
  resolve(result: unknown): void;
  reject(reason: Error): void;
  graceTimer?: ReturnType<typeof setTimeout>;
}

interface PairingCode {
  code: string;
  expiresAt: number;
  paired: Promise<PairedBrowser>;
  done(browser: PairedBrowser): void;
  failed(reason: unknown): void;
}

export interface PairedBrowser {
  browserId: string;
  label: string;
  extensionId?: string;
}

/** The reason of an abort when the agent is gone, and not just the call. */
export const AGENT_LEFT = 'agent-left';

export interface CallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

const CODE_USED = 'This pairing code was already used. Get a new one in the extension.';

const OLD_REFUSED = `An extension of version 2.4 or older asks to connect, and this hub takes only paired ones. ${HOW_TO_PAIR}`;
const OLD_RETRY_MS = 30_000;

const notSaved = (err: unknown) =>
  new Error(`The pairing was not saved, try the same command again. Browsers paired before stay paired. (${messageOf(err)})`);

const isOpen = (ws: WebSocket) => ws.readyState === WebSocket.OPEN;
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
type Named = Pick<PairedBrowser, 'browserId' | 'label'>;
const named = (p: Named) => `${p.browserId} (${p.label})`;

/** Minutes for calls that wait for a person, those inside a batch included. */
export function callTimeoutMs(tool: string, args: Args): number {
  let waiting = 0;
  mapCalls(tool, args, (name, own) => {
    if (toolDef(name)?.waitsForUser?.(own)) waiting += (Number(own.timeoutSec) || 300) + 15;
    return own;
  });
  const extra = tool === 'browser_batch' ? CALL_TIMEOUT_MS : 0;
  return Math.min(MAX_CALL_TIMEOUT_MS, Math.max(CALL_TIMEOUT_MS, waiting * 1000 + extra));
}

/** The next frame of a connection that has no listener yet. */
function nextFrame(ws: WebSocket): Promise<RawData> {
  return new Promise((resolve, reject) => {
    const done = (settle: () => void) => {
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('close', onClose);
      settle();
    };
    const onMessage = (raw: RawData) => done(() => resolve(raw));
    const onClose = () => done(() => reject(new Error('Closed during the handshake')));
    const timer = setTimeout(() => done(() => reject(new Error('Handshake timed out'))), HANDSHAKE_TIMEOUT_MS);
    ws.on('message', onMessage);
    ws.on('close', onClose);
  });
}

export class BrowserLinks {
  /** See HelloChallenge: there is one of these objects for each time a hub takes the port. */
  readonly listenId = newNonce();
  private readonly since = Date.now();
  private closed = false;
  private readonly peers = new Map<string, Peer>();
  private readonly pending = new Map<string, PendingCall>();
  private readonly codes = new Map<string, PairingCode>();
  /** The browser each session works in: chosen with browser_targets, or the one its first call went to. */
  private readonly sessionBrowser = new Map<string, string>();
  /** Browsers that left → sessions that ended since; they hear of them when they come back. */
  private readonly away = new Map<string, Set<string>>();
  /** When an extension of 2.4 was last turned away. It cannot show why, so agents and doctor say it. */
  private oldRefusedAt = 0;
  /** Set with browser_targets setDefault. */
  private chosenDefault = '';
  private readonly heartbeat = setInterval(() => this.ping(), PING_EVERY_MS).unref();

  constructor(
    private readonly port: number,
    private readonly log: (message: string) => void
  ) {}

  // ─── connecting ─────────────────────────────────────────────────────────────

  async accept(ws: WebSocket, extensionId?: string): Promise<void> {
    let codeId = '';
    let code: PairingCode | undefined;
    try {
      const first = await nextFrame(ws);
      const hello = parseMessage(Hello, first);
      if (hello?.protocolVersion !== PROTOCOL_VERSION) {
        const other = parseMessage(AnyHello, first);
        if (!other) return ws.close(1002, 'HELLO expected');
        return this.refuse(ws, 'version-mismatch', `The hub ${VERSION} speaks protocol ${PROTOCOL_VERSION}, the extension ${String(other.protocolVersion)}. Update the older one.`);
      }

      codeId = hello.mode === 'pairing' ? (hello.codeId ?? '') : '';
      code = this.findCode(codeId);
      const pairings = loadPairings();
      if (codeId && pairings && Object.hasOwn(pairings.usedCodes, codeId)) return this.refuse(ws, 'code-used', CODE_USED);
      const known = pairings && Object.hasOwn(pairings.browsers, hello.browserId) ? pairings.browsers[hello.browserId] : undefined;
      const secret = hello.mode === 'pairing' ? code?.code : known?.key;
      if (!secret) {
        const why = pairings ? 'This browser is not paired with the hub.' : 'The list of paired browsers is damaged.';
        return this.refuse(ws, 'unpaired', `${why} Pair it with: not-simple-mcp setup --pair <code from the extension>`);
      }

      const challenge: HelloChallenge = {
        type: 'HELLO_CHALLENGE',
        protocolVersion: PROTOCOL_VERSION,
        hubVersion: VERSION,
        hubId: hubIdOf(loadHubKey()),
        listenId: this.listenId,
        nonce: newNonce(),
        proof: '',
      };
      const transcript = { port: this.port, hello, challenge };
      challenge.proof = await hubProof(secret, transcript);
      const answer = nextFrame(ws);
      this.send(ws, challenge);
      const frame = await answer.catch(() => null);
      // It only asked who listens here, and connects again, see messages.ts.
      if (!frame) return ws.close();
      const proof = parseMessage(HelloProof, frame);
      if (!proof || !sameHex(proof.proof, await extensionProof(secret, transcript))) {
        return this.refuse(ws, 'unauthorized', 'The key of this browser does not match. Pair it again.');
      }

      if (code) {
        const key = await pairedKey(secret, transcript);
        // One use: a second connection with the same code finds it gone.
        if (this.codes.get(codeId) !== code) return this.refuse(ws, 'code-used', CODE_USED);
        this.codes.delete(codeId);
        savePairing(hello.browserId, { key, label: hello.browserLabel, pairedAt: new Date().toISOString(), extensionId }, codeId);
        for (const peer of this.peers.values()) if (peer.legacy) peer.ws.close(1008, 'Pairing required');
        code.done({ browserId: hello.browserId, label: hello.browserLabel, extensionId });
        this.log(`Paired with ${hello.browserId}`);
      }
      if (!isOpen(ws)) return;
      this.attach(
        { browserId: hello.browserId, label: hello.browserLabel, version: hello.extensionVersion, userAgent: hello.userAgent, ws, legacy: false },
        proof.calls
      );
    } catch (err) {
      this.log(`Browser connection refused: ${messageOf(err)}`);
      // The person hears of it now, and the same command brings the code again.
      if (code && this.codes.get(codeId) === code) this.codes.delete(codeId);
      code?.failed(notSaved(err));
      ws.close(1011);
    }
  }

  /** An extension up to 2.4. The caller has checked that no browser was ever paired. */
  async acceptLegacy(ws: WebSocket): Promise<void> {
    const raw = await nextFrame(ws).catch(() => null);
    const hello = raw && parseMessage(LegacyExtensionToHub, raw);
    if (hello?.type !== 'HELLO_EXTENSION') return ws.close(1002, 'HELLO_EXTENSION expected');
    // A browser may have been paired while this connection was silent.
    if (legacyToken() === null) return ws.close(1008, 'Pairing required');
    const browserId = hello.browserId?.trim() || 'brw_default';
    const current = this.peers.get(browserId);
    if (current && isOpen(current.ws)) return ws.close(1008, 'This browser is already connected');
    this.attach(
      { browserId, label: hello.browserLabel || hello.name || browserId, version: hello.version ?? '', userAgent: hello.userAgent ?? '', ws, legacy: true },
      []
    );
    this.log(`Pairing is not done: ${browserId} is connected the old way. ${HOW_TO_PAIR}`);
  }

  refuseOld() {
    if (!this.oldRefusedAt) this.log(OLD_REFUSED);
    this.oldRefusedAt = Date.now();
  }

  /** It tries again every few seconds. */
  get oldExtensionRefused() {
    return Date.now() - this.oldRefusedAt < OLD_RETRY_MS;
  }

  private refuse(ws: WebSocket, reason: RejectReason, message: string) {
    this.send(ws, { type: 'HELLO_REJECTED', reason, message, protocolVersion: PROTOCOL_VERSION, hubVersion: VERSION });
    ws.close(1008, reason);
  }

  private attach(info: Omit<Peer, 'connectedAt' | 'missedPongs'>, heldCalls: string[]) {
    const { browserId, ws } = info;
    const peer: Peer = { ...info, connectedAt: new Date().toISOString(), missedPongs: 0 };
    const previous = this.peers.get(browserId);
    this.peers.set(browserId, peer);

    // Calls of this browser that were in flight: it still has them, or it restarted and lost them.
    const held = new Set(heldCalls);
    for (const [requestId, call] of this.pending) {
      if (call.browserId !== browserId) continue;
      if (!held.delete(requestId)) {
        call.reject(this.lost());
        continue;
      }
      clearTimeout(call.graceTimer);
      call.ws = ws;
    }
    if (previous && previous.ws !== ws) previous.ws.close(1000, 'Replaced by a new connection');

    ws.on('message', (raw) => this.onMessage(peer, raw));
    ws.on('close', () => this.onClose(peer));
    if (!peer.legacy) this.send(ws, { type: 'HELLO_OK' });
    for (const requestId of held) this.send(ws, { type: 'CANCEL_CALL', requestId, reason: 'timeout' });
    for (const sessionId of this.away.get(browserId) ?? []) this.send(ws, { type: 'SESSION_DISCONNECTED', sessionId });
    this.away.delete(browserId);
    this.keepLabel(peer);
  }

  /** Calls go by this name while the browser is away. */
  private keepLabel({ browserId, label }: Named) {
    try {
      saveLabel(browserId, label);
    } catch (err) {
      this.log(`The name of ${browserId} was not saved: ${messageOf(err)}`);
    }
  }

  private onMessage(peer: Peer, raw: RawData) {
    const msg = parseMessage(peer.legacy ? LegacyExtensionToHub : ExtensionToHub, raw);
    if (!msg) return;
    if (msg.type === 'PONG') peer.missedPongs = 0;
    else if (msg.type === 'TOOL_RESULT') this.onResult(peer, msg);
    else if (msg.type === 'FILES_REQUEST') {
      const call = this.pending.get(msg.requestId);
      const { fileRequestId } = msg;
      let frame: HubToExtension;
      try {
        if (call?.ws !== peer.ws || !msg.paths.every((p) => call.paths.has(p))) throw new Error('This call did not name these files');
        frame = { type: 'FILES_RESPONSE', fileRequestId, files: readUpload(msg.paths) };
      } catch (err) {
        frame = { type: 'FILES_RESPONSE', fileRequestId, error: messageOf(err) };
      }
      this.send(peer.ws, frame);
    }
  }

  private onResult(peer: Peer, msg: ToolResult) {
    const call = this.pending.get(msg.requestId);
    // Only the browser the call went to may answer it.
    if (call?.ws === peer.ws) {
      if (msg.success) call.resolve(msg.result);
      else call.reject(Object.assign(new Error(msg.error || 'Extension tool error'), msg.errorName ? { name: msg.errorName } : {}));
    }
    if (!peer.legacy) this.send(peer.ws, { type: 'RESULT_ACK', requestId: msg.requestId });
  }

  private onClose(peer: Peer) {
    if (this.peers.get(peer.browserId) === peer) {
      this.peers.delete(peer.browserId);
      this.away.set(peer.browserId, new Set());
    }
    for (const call of this.pending.values()) {
      if (call.ws !== peer.ws) continue;
      if (peer.legacy) call.reject(this.lost());
      else call.graceTimer = setTimeout(() => call.reject(this.lost()), RECONNECT_GRACE_MS);
    }
  }

  private lost = () =>
    new NsmError('CONNECTION_LOST', 'The browser connection broke during this call. The action may or may not have happened: check the page before you repeat it.');

  private ping() {
    for (const peer of this.peers.values()) {
      if (++peer.missedPongs > 2) peer.ws.terminate();
      else this.send(peer.ws, { type: 'PING' });
    }
    for (const [id, { expiresAt }] of this.codes) if (expiresAt < Date.now()) this.codes.delete(id);
  }

  private send(ws: WebSocket, message: HubToExtension) {
    if (isOpen(ws)) ws.send(JSON.stringify(message));
  }

  // ─── pairing ────────────────────────────────────────────────────────────────

  /** The browser a code has paired, null for a code that was not used yet. */
  async usedBy(code: string): Promise<PairedBrowser | null> {
    const codeId = await codeIdOf(code);
    let pairings: Pairings | null;
    try {
      pairings = loadPairings();
    } catch (err) {
      throw notSaved(err);
    }
    const browserId = pairings?.usedCodes[codeId] ?? '';
    const browser = pairings?.browsers[browserId];
    return browser ? { browserId, label: browser.label, extensionId: browser.extensionId } : null;
  }

  /** Resolves when a browser has paired with the code. */
  async addCode(code: string): Promise<PairedBrowser> {
    const codeId = await codeIdOf(code);
    const existing = this.findCode(codeId);
    if (existing) return existing.paired;
    let done: PairingCode['done'] = () => {};
    let failed: PairingCode['failed'] = () => {};
    const paired = new Promise<PairedBrowser>((resolve, reject) => ([done, failed] = [resolve, reject]));
    // Whoever asked may have stopped waiting.
    paired.catch(() => {});
    this.codes.set(codeId, { code, expiresAt: Date.now() + PAIRING_CODE_TTL_MS, paired, done, failed });
    return paired;
  }

  private findCode(codeId = ''): PairingCode | undefined {
    const found = this.codes.get(codeId);
    return found && found.expiresAt >= Date.now() ? found : undefined;
  }

  // ─── routing ────────────────────────────────────────────────────────────────

  private connected = () => [...this.peers.values()].filter((p) => isOpen(p.ws));
  private defaultPeer = () => (this.chosenDefault ? this.peers.get(this.chosenDefault) : this.connected()[0]);

  list(sessionId = '') {
    const defaultId = this.defaultPeer()?.browserId;
    const selected = this.sessionBrowser.get(sessionId) || defaultId;
    return this.connected().map((p) => ({
      browserId: p.browserId,
      label: p.label,
      version: p.version,
      userAgent: p.userAgent,
      connectedAt: p.connectedAt,
      selected: p.browserId === selected,
      isDefault: p.browserId === defaultId,
      paired: !p.legacy,
    }));
  }

  /** `away` are the paired browsers that were meant. */
  private notFound(what: string, away: Named[] = [], next = 'Choose one with browser_targets action="select".') {
    const available = this.connected().map(named).join(', ') || 'none';
    const instead = away.length ? `${away.map(named).join(' or ')} is paired but not connected now, and another one has other tabs and sign-ins. Ask the user to open it.` : next;
    return new NsmError('BROWSER_NOT_FOUND', `${what} Connected: ${available}. ${instead}`);
  }

  /** Paired browsers that are not connected, under the names they had last. null when the list cannot be read now or is damaged. */
  private absent(): Named[] | null {
    const here = new Set(this.connected().map((p) => p.browserId));
    try {
      const paired = loadPairings()?.browsers;
      return paired
        ? Object.entries(paired)
            .filter(([browserId]) => !here.has(browserId))
            .map(([browserId, { label }]) => ({ browserId, label }))
        : null;
    } catch {
      return null;
    }
  }

  /**
   * The browsers that fit best: by the exact id, then by the exact label, then by a part of either.
   * With only absent ones among them the call must not go to another browser.
   */
  private fitting(query: string, absent: Named[] | null): { here: Peer[]; away: Named[] } {
    const wanted = query.trim().toLowerCase();
    const tests: ((p: Named) => boolean)[] = [
      (p) => p.browserId.toLowerCase() === wanted,
      (p) => p.label.toLowerCase() === wanted,
      (p) => wanted !== '' && (p.browserId.toLowerCase().includes(wanted) || p.label.toLowerCase().includes(wanted)),
    ];
    // A part of a name may belong to a browser of the list that nobody can read.
    for (const test of absent ? tests : tests.slice(0, 2)) {
      const [here, away] = [this.connected().filter(test), absent?.filter(test) ?? []];
      if (here.length > 0 || away.length > 0) return { here, away };
    }
    return { here: [], away: [] };
  }

  private find(query: string): Peer {
    const absent = this.absent();
    const { here, away } = this.fitting(query, absent);
    if (here.length > 1) throw this.notFound(`'${query}' fits several browsers.`);
    if (here.length === 1) return here[0];
    throw this.notFound(`No connected browser matches '${query}'.`, away, absent ? undefined : 'The list of paired browsers cannot be read now, so only an id or a whole name counts.');
  }

  private target(sessionId: string, requested: unknown): Peer {
    if (typeof requested === 'string' && requested) return this.find(requested);
    const own = this.sessionBrowser.get(sessionId);
    const peer = own ? this.peers.get(own) : this.defaultPeer();
    if (peer && isOpen(peer.ws)) {
      // Tab ids mean nothing in another browser, so the session stays where it began.
      this.sessionBrowser.set(sessionId, peer.browserId);
      return peer;
    }
    const missing = own || this.chosenDefault;
    if (missing && this.connected().length > 0) {
      throw this.notFound(`The browser of this session, ${missing}, is not connected.`, this.absent()?.filter((p) => p.browserId === missing));
    }
    if (this.oldExtensionRefused) throw new NsmError('NOT_CONNECTED', OLD_REFUSED);
    throw new NsmError('NOT_CONNECTED', 'No browser is connected to the hub. Check that the Not Simple MCP extension is enabled in Chrome, or run: not-simple-mcp doctor');
  }

  // ─── calls ──────────────────────────────────────────────────────────────────

  /** Whether a browser is paired or one with an extension of 2.4 may connect. A list that cannot be read now does not say no. */
  private oneMayCome(): boolean {
    try {
      return legacyToken() !== null || Object.keys(loadPairings()?.browsers ?? {}).length > 0;
    } catch {
      return true;
    }
  }

  /** Whether a call has to wait: for any browser, or for the one that it names. An absent one may have got that name after it was paired. */
  private isMissing(query: string): boolean {
    if (this.connected().length === 0) return true;
    if (!query) return false;
    const absent = this.absent();
    return absent?.length !== 0 && this.fitting(query, absent).here.length === 0;
  }

  /** Waits for the browser of a call, but not longer than somebody waits for the call. */
  private async browserFor(named: unknown, { timeoutMs = Infinity, signal }: CallOptions = {}) {
    const query = typeof named === 'string' ? named : '';
    if (!this.isMissing(query)) return;
    const now = Date.now();
    const end = Math.min(now + timeoutMs, Math.max(now + CONNECT_WAIT_MS, this.oneMayCome() ? this.since + START_WAIT_MS : 0));
    while (this.isMissing(query) && Date.now() < end) {
      if (this.closed) throw this.shuttingDown();
      if (signal?.aborted) throw new NsmError('CANCELLED', 'The call was cancelled');
      await sleep(50);
    }
  }

  async call(sessionId: string, tool: string, args: Args, { timeoutMs = callTimeoutMs(tool, args), signal }: CallOptions = {}): Promise<unknown> {
    for (const ended of this.away.values()) ended.delete(sessionId);
    await this.browserFor(args.browserId, { timeoutMs, signal });
    const peer = this.target(sessionId, args.browserId);
    const prepared = prepareCall(tool, args, { legacy: peer.legacy });
    const paths = new Set<string>();
    mapCalls(tool, args, (name, own) => {
      for (const p of uploadPathsOf(name, own)) paths.add(p);
      return own;
    });
    const raw = await this.request(
      peer,
      (requestId) => ({ type: 'TOOL_CALL', requestId, sessionId, tool, arguments: prepared, expiresAt: Date.now() + timeoutMs }),
      { what: `Tool '${tool}'`, timeoutMs, signal, paths }
    );
    return finishCall(tool, args, raw);
  }

  private request(
    peer: Peer,
    message: (requestId: string) => HubToExtension,
    { what, timeoutMs, signal, paths = new Set() }: { what: string; timeoutMs: number; signal?: AbortSignal; paths?: Set<string> }
  ): Promise<unknown> {
    const requestId = `req_${randomUUID()}`;
    const frame = JSON.stringify(message(requestId));
    if (Buffer.byteLength(frame) > MAX_MESSAGE_BYTES) throw new NsmError('TOO_LARGE', `${what}: the arguments are over ${MAX_MESSAGE_BYTES} bytes`);
    return new Promise((resolve, reject) => {
      const settle = (act: () => void) => {
        clearTimeout(timer);
        clearTimeout(call.graceTimer);
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(requestId);
        act();
      };
      const call: PendingCall = {
        browserId: peer.browserId,
        ws: peer.ws,
        legacy: peer.legacy,
        paths,
        resolve: (result) => settle(() => resolve(result)),
        reject: (reason) => settle(() => reject(reason)),
      };
      const stop = (reason: CancelCall['reason'], error: NsmError) => {
        if (!call.legacy) this.send(call.ws, { type: 'CANCEL_CALL', requestId, reason });
        call.reject(error);
      };
      const timer = setTimeout(() => stop('timeout', new NsmError('TIMEOUT', `${what} timed out after ${timeoutMs}ms`)), timeoutMs);
      const onAbort = () => stop(signal?.reason === AGENT_LEFT ? 'client-disconnected' : 'client-cancelled', new NsmError('CANCELLED', `${what} was cancelled`));
      this.pending.set(requestId, call);
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort);
      peer.ws.send(frame);
    });
  }

  /** The browser_targets tool. */
  async targets(sessionId: string, args: Args, options?: CallOptions): Promise<unknown> {
    const action = args.action || 'list';
    const label = String(args.label || '').trim();
    await this.browserFor(action === 'select' ? args.browserId || label : action === 'rename' && args.browserId, options);
    if (action === 'list') {
      const browsers = this.list(sessionId);
      return { connectedCount: browsers.length, selectedBrowserId: browsers.find((b) => b.selected)?.browserId ?? null, browsers };
    }
    if (action === 'select') {
      const query = String(args.browserId || label).trim();
      if (!query) throw new NsmError('INVALID_ARGS', 'browserId or label is required for browser_targets.select');
      const peer = this.find(query);
      this.sessionBrowser.set(sessionId, peer.browserId);
      if (args.setDefault) this.chosenDefault = peer.browserId;
      return { status: 'selected', sessionId, browserId: peer.browserId, label: peer.label, browsers: this.list(sessionId) };
    }
    if (action === 'rename') {
      if (!label) throw new NsmError('INVALID_ARGS', 'label is required for browser_targets.rename');
      const peer = this.target(sessionId, args.browserId);
      const answer = (await this.request(peer, (requestId) => ({ type: 'RENAME_BROWSER', requestId, label }), {
        what: 'Browser rename',
        timeoutMs: 5000,
      })) as { label?: string } | null;
      const renamed = answer?.label || label;
      // It may have connected again before it answered.
      (this.peers.get(peer.browserId) ?? peer).label = renamed;
      this.keepLabel({ browserId: peer.browserId, label: renamed });
      return { status: 'renamed', browserId: peer.browserId, label: renamed };
    }
    throw new NsmError('INVALID_ARGS', `Unknown browser_targets action: ${String(action)}`);
  }

  sessionDisconnected(sessionId: string) {
    this.sessionBrowser.delete(sessionId);
    for (const ended of this.away.values()) ended.add(sessionId);
    for (const peer of this.connected()) this.send(peer.ws, { type: 'SESSION_DISCONNECTED', sessionId });
  }

  forgetSession(sessionId: string) {
    this.sessionBrowser.delete(sessionId);
  }

  private shuttingDown = () => new NsmError('CONNECTION_LOST', 'The hub is shutting down');

  close() {
    this.closed = true;
    clearInterval(this.heartbeat);
    for (const [requestId, call] of [...this.pending]) {
      if (!call.legacy) this.send(call.ws, { type: 'CANCEL_CALL', requestId, reason: 'client-disconnected' });
      call.reject(this.shuttingDown());
    }
  }
}
