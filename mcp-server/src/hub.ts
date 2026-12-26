// The hub: one process owns the port and the browsers, the others forward to it and take over when it ends.
import { randomBytes, webcrypto } from 'node:crypto';
import http from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { NsmError } from '../../protocol/errors.ts';
import { isPairingCode } from '../../protocol/handshake.ts';
import { ClientToPrimary, EXTENSION_PATH, MAX_MESSAGE_BYTES, MCP_CLIENT_PATH, parseMessage } from '../../protocol/messages.ts';
import { VERSION } from '../../protocol/version.ts';
import { AGENT_LEFT, BrowserLinks, type CallOptions, type PairedBrowser } from './browsers.ts';
import { markUntrusted } from './content.ts';
import { absolutePaths, resultError, type Args } from './files.ts';
import { isAllowedHttpOrigin, isValidLocalHost, readBody, sendJson } from './http.ts';
import { PrimaryLink, openHub } from './primary-link.ts';
import { MCP_VERSIONS, RpcServer, rpcError, type RpcResponse, type RpcServerOptions } from './rpc.ts';
import { toolsForMode } from './code-mode.ts';
import { isBearer, legacyToken, loadHubKey, loadPairings, secureDir, stateDir, statusProof, type Pairings } from './state.ts';

// Node 18 has WebCrypto but not the global.
globalThis.crypto ??= webcrypto as typeof globalThis.crypto;

export const HUB_VERSION = VERSION;
export const hubPort = () => Number(process.env.NSM_PORT || process.env.NOT_SIMPLE_MCP_PORT || 18991);
const HOST = '127.0.0.1';
const HTTP_SESSION_IDLE_MS = 24 * 60 * 60_000;
const IDLE_CHECK_MS = 60_000;
const PAIR_WAIT_MS = 60_000;
/** How long a call waits while a new primary hub is being chosen. */
const TAKEOVER_WAIT_MS = 5000;

const NO_KEY =
  `This hub needs the key from ${stateDir()}. An agent that was open before the update has to be restarted. ` +
  'An HTTP client sends the first line of the hub-key file from that folder as "Authorization: Bearer <key>".';

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
const statusOf = (err: unknown) => (err instanceof NsmError && err.code === 'TOO_LARGE' ? 413 : 400);
const isExtensionOrigin = (origin = '') => /^chrome-extension:\/\/[a-p]{32}$/.test(origin);

export type HubStatus = ReturnType<NotSimpleMcpCoordinator['fullStatus']>;

export class NotSimpleMcpCoordinator {
  public isPrimaryHub = false;
  private readonly identity = { sessionId: '', agentName: '' };
  private readonly link: PrimaryLink;
  private browsers: BrowserLinks | null = null;
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private readonly clients = new Map<WebSocket, string>();
  /** Session id → when it was last used. */
  private readonly httpSessions = new Map<string, number>();
  private readonly rpc: RpcServer;
  private readonly codeMode: boolean;
  private idleTimer: ReturnType<typeof setInterval> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retries = 0;
  private lastError: Error | null = null;
  private folderWarning = '';
  private closed = false;
  private running = 0;

  constructor(private readonly port = hubPort(), options: RpcServerOptions = {}) {
    this.link = new PrimaryLink(port, this.identity);
    this.codeMode = Boolean(options.codeMode);
    this.rpc = new RpcServer((sessionId, tool, args, callOptions) => this.dispatch(sessionId, tool, args, callOptions), options);
  }

  setClientIdentity(sessionId: string, agentName = '') {
    Object.assign(this.identity, { sessionId, agentName });
  }

  async start(): Promise<{ mode: 'primary-hub' | 'secondary-client'; port: number }> {
    loadHubKey();
    await this.elect(true);
    return { mode: this.isPrimaryHub ? 'primary-hub' : 'secondary-client', port: this.port };
  }

  /** Takes the port, or connects to the hub that has it. Any failure is tried again with a growing pause. */
  private async elect(first = false): Promise<void> {
    try {
      await this.listen();
      this.isPrimaryHub = true;
      this.lastError = null;
      return;
    } catch (err) {
      if (!(await this.isTaken(err as NodeJS.ErrnoException))) {
        if (first) throw err;
        this.lastError = err as Error;
        return this.retry();
      }
    }
    try {
      await this.link.connect(() => this.retry());
      this.retries = 0;
      this.lastError = null;
    } catch (err) {
      this.lastError = err as Error;
      this.retry();
    }
    if (this.closed) this.link.close();
  }

  /** On Windows EACCES means that a program on 0.0.0.0 shares the port with nobody, or that Windows keeps it for itself. */
  private isTaken = async ({ code }: NodeJS.ErrnoException) =>
    code === 'EADDRINUSE' || (code === 'EACCES' && (await openHub(this.port).then((socket) => Boolean(socket?.destroy()), () => true)));

  private retry() {
    if (this.closed) return;
    const pause = Math.min(3000, 100 * 2 ** this.retries++) + Math.random() * 200;
    this.retryTimer = setTimeout(() => void this.elect(), pause);
  }

  private log = (message: string) => console.error(`[Not Simple MCP Hub] ${message}`);

  private listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.onRequest(req, res).catch((err) => sendJson(res, statusOf(err), { ok: false, error: messageOf(err) }));
      });
      server.once('error', reject);
      server.listen(this.port, HOST, () => {
        server.off('error', reject);
        server.on('error', (err) => this.log(err.message));
        if (this.closed) return void server.close(() => resolve());
        try {
          // Only the hub that has the port: one that runs is left alone, and an agent that joins it needs no check.
          this.folderWarning = secureDir();
          if (this.folderWarning) this.log(this.folderWarning);
        } catch (err) {
          server.close(() => reject(err));
          return server.closeAllConnections?.();
        }
        this.httpServer = server;
        this.browsers = new BrowserLinks(this.port, this.log);
        this.acceptSockets(server, this.browsers);
        this.idleTimer = setInterval(() => this.dropIdleSessions(), IDLE_CHECK_MS).unref();
        resolve();
      });
    });
  }

  // ─── WebSocket ──────────────────────────────────────────────────────────────

  private acceptSockets(server: http.Server, browsers: BrowserLinks) {
    /** null when it is no address. An exception in one of these listeners would end the process. */
    const addressOf = (req: http.IncomingMessage) => {
      try {
        return new URL(req.url || '/', `http://${HOST}`);
      } catch {
        return null;
      }
    };
    this.wss = new WebSocketServer({
      server,
      maxPayload: MAX_MESSAGE_BYTES,
      verifyClient: ({ req }: { req: http.IncomingMessage }, done: (ok: boolean, code?: number, message?: string) => void) => {
        const address = addressOf(req);
        if (!address) return done(false, 400, 'Bad address');
        const { pathname, searchParams } = address;
        const { origin, host } = req.headers;
        if (!isValidLocalHost(host, this.port)) return done(false, 403, 'Forbidden host');
        if (origin && !(pathname === EXTENSION_PATH && origin.startsWith('chrome-extension://'))) return done(false, 403, 'Forbidden origin');
        // A client without the key gets in only to be told how to fix that, see serveClient.
        if (pathname === MCP_CLIENT_PATH) return done(true);
        if (pathname !== EXTENSION_PATH) return done(false, 404, 'Not found');
        if (searchParams.has('v')) return done(true);
        const token = legacyToken();
        const given = searchParams.get('token');
        if (token === null) {
          if (isExtensionOrigin(origin)) browsers.refuseOld();
          return done(false, 401, 'Pairing required');
        }
        if (given === null ? process.env.NSM_REQUIRE_TOKEN === '1' : given !== token) return done(false, 401, 'Invalid bridge token');
        done(true);
      },
    });
    // It repeats the errors of the server, which listen() writes down. Without a listener each one would end the process.
    this.wss.on('error', () => {});
    this.wss.on('connection', (ws, req) => {
      ws.on('error', (err) => this.log(`Connection error: ${err.message}`));
      const { pathname, searchParams } = addressOf(req) as URL;
      if (pathname === MCP_CLIENT_PATH) return this.serveClient(ws, isBearer(req.headers.authorization, loadHubKey()));
      if (!searchParams.has('v')) return void browsers.acceptLegacy(ws);
      const { origin } = req.headers;
      void browsers.accept(ws, isExtensionOrigin(origin) ? new URL(origin ?? '').hostname : undefined);
    });
  }

  private serveClient(ws: WebSocket, authorized: boolean) {
    const running = new Map<string, AbortController>();
    ws.on('message', async (raw) => {
      const msg = parseMessage(ClientToPrimary, raw);
      if (!msg) return;
      if (msg.type === 'HELLO_CLIENT') {
        if (authorized) this.clients.set(ws, msg.sessionId);
        return;
      }
      if (msg.type === 'FORWARD_CANCEL') return running.get(msg.requestId)?.abort();
      const { requestId, tool } = msg;
      const reply = (outcome: object) => ws.send(JSON.stringify({ type: 'FORWARD_TOOL_RESULT', requestId, ...outcome }), () => {});
      if (!authorized) return reply({ success: false, error: NO_KEY });
      const controller = new AbortController();
      running.set(requestId, controller);
      try {
        const result = await this.dispatch(this.clients.get(ws) ?? msg.sessionId, tool, msg.arguments, { signal: controller.signal });
        reply({ success: true, result });
      } catch (err) {
        reply({ success: false, error: messageOf(err), errorName: err instanceof Error ? err.name : undefined });
      } finally {
        running.delete(requestId);
      }
    });
    ws.on('close', () => {
      for (const controller of running.values()) controller.abort(AGENT_LEFT);
      const sessionId = this.clients.get(ws);
      this.clients.delete(ws);
      if (sessionId) this.browsers?.sessionDisconnected(sessionId);
    });
  }

  // ─── HTTP ───────────────────────────────────────────────────────────────────

  private async onRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const { origin, host } = req.headers;
    const { pathname } = new URL(req.url || '/', `http://${HOST}`);
    if (!isValidLocalHost(host, this.port)) return sendJson(res, 403, { ok: false, error: 'Forbidden host header' });
    if (!isAllowedHttpOrigin(origin, pathname)) return sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
    if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();

    const authorized = isBearer(req.headers.authorization, loadHubKey());
    const route = `${req.method} ${pathname}`;
    if (route === 'GET /api/status') return sendJson(res, 200, authorized ? this.fullStatus() : this.status(req.headers['x-nsm-nonce']));
    if (!['/mcp', '/api/tool', '/api/pair'].includes(pathname)) return sendJson(res, 404, { error: 'Not found' });
    if (!authorized) {
      req.resume();
      return sendJson(res, 401, pathname === '/mcp' ? rpcError(null, -32001, NO_KEY) : { ok: false, error: NO_KEY });
    }
    if (pathname === '/mcp') return this.onMcp(req, res);
    if (route === 'POST /api/tool') return this.onToolRequest(req, res);
    if (route === 'POST /api/pair') return this.onPair(req, res);
    sendJson(res, 405, { error: 'Method not allowed' });
  }

  private status(nonce?: unknown) {
    const browsers = this.browsers?.list() ?? [];
    const listenId = this.browsers?.listenId;
    return {
      ok: true,
      name: 'not-simple-mcp',
      version: HUB_VERSION,
      mode: 'primary-hub',
      hubPid: process.pid,
      port: this.port,
      mcpHttpEndpoint: `http://${HOST}:${this.port}/mcp`,
      toolCount: toolsForMode(this.codeMode).length,
      extensionConnected: browsers.length > 0,
      connectedBrowsersCount: browsers.length,
      ...(typeof nonce === 'string' && listenId ? { listenId, proof: statusProof(loadHubKey(), this.port, listenId, nonce) } : {}),
    };
  }

  /** With what only a holder of the key may know. */
  fullStatus() {
    let pairings: Pairings | null = null;
    let unreadable = '';
    try {
      pairings = loadPairings();
    } catch (err) {
      unreadable = messageOf(err);
    }
    return {
      ...this.status(),
      browsers: this.browsers?.list() ?? [],
      activeClientsCount: this.clients.size,
      httpMcpSessionsCount: this.httpSessions.size,
      /** null when the file cannot be read now. */
      pairedBrowsers: unreadable ? null : Object.entries(pairings?.browsers ?? {}).map(([browserId, { label, pairedAt }]) => ({ browserId, label, pairedAt })),
      pairingFileUnreadable: unreadable,
      pairingFileDamaged: pairings === null && !unreadable,
      folderWarning: this.folderWarning,
      oldExtensionsAllowed: legacyToken() !== null,
      oldExtensionRefused: this.browsers?.oldExtensionRefused ?? false,
    };
  }

  private async onToolRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const controller = new AbortController();
    try {
      const body = JSON.parse((await readBody(req)) || '{}') as { sessionId?: unknown; tool?: unknown; arguments?: Args };
      res.on('close', () => !res.writableFinished && controller.abort(AGENT_LEFT));
      const result = await this.dispatch(String(body.sessionId || 'http-session'), String(body.tool), body.arguments ?? {}, {
        signal: controller.signal,
      });
      const error = resultError(result);
      sendJson(res, 200, error === null ? { ok: true, result } : { ok: false, error, result });
    } catch (err) {
      sendJson(res, statusOf(err), { ok: false, error: messageOf(err), errorName: err instanceof Error ? err.name : undefined });
    }
  }

  /** Answers when a browser has used the code, or `paired: false` after a minute; the code stays valid. */
  private async onPair(req: http.IncomingMessage, res: http.ServerResponse) {
    const { code } = JSON.parse((await readBody(req)) || '{}') as { code?: unknown };
    if (typeof code !== 'string' || !isPairingCode(code)) return sendJson(res, 400, { ok: false, error: 'The pairing code is 32 characters 0-9 a-f' });
    const usedBy = await this.browsers?.usedBy(code);
    if (usedBy) return sendJson(res, 200, { ok: true, paired: true, alreadyUsed: true, browser: usedBy });
    const browser = await new Promise<PairedBrowser | null>((resolve, reject) => {
      const timer = setTimeout(() => resolve(null), PAIR_WAIT_MS);
      // Fires after every answer, and when setup stops waiting.
      res.on('close', () => (clearTimeout(timer), resolve(null)));
      this.browsers?.addCode(code).then(resolve, reject);
    });
    sendJson(res, 200, browser ? { ok: true, paired: true, browser } : { ok: true, paired: false });
  }

  private async onMcp(req: http.IncomingMessage, res: http.ServerResponse) {
    const version = req.headers['mcp-protocol-version'];
    if (version && !MCP_VERSIONS.includes(String(version))) {
      req.resume();
      return sendJson(res, 400, rpcError(null, -32000, `Unsupported MCP-Protocol-Version. This hub knows ${MCP_VERSIONS.join(', ')}`));
    }
    const sent = String(req.headers['mcp-session-id'] || '').trim();
    if (sent && !this.httpSessions.has(sent)) {
      // The answer the MCP specification gives a client so that it initializes again.
      req.resume();
      return sendJson(res, 404, rpcError(null, -32001, 'Unknown or expired Mcp-Session-Id, initialize again'));
    }
    if (sent) this.httpSessions.set(sent, Date.now());
    const newId = () => `mcp_http_${randomBytes(16).toString('hex')}`;

    if (req.method === 'DELETE') {
      if (sent) this.endHttpSession(sent);
      return sendJson(res, 200, { ok: true, terminatedSessionId: sent || null });
    }
    if (req.method === 'GET') {
      if (!String(req.headers.accept || '').includes('text/event-stream')) {
        return sendJson(res, 200, {
          ok: true,
          name: 'not-simple-mcp',
          version: HUB_VERSION,
          transport: 'streamable-http',
          protocolVersion: MCP_VERSIONS[0],
          endpoint: `http://${HOST}:${this.port}/mcp`,
          toolCount: toolsForMode(this.codeMode).length,
        });
      }
      const sessionId = sent || newId();
      this.httpSessions.set(sessionId, Date.now());
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Mcp-Session-Id': sessionId,
      });
      res.write(`: not-simple-mcp v${HUB_VERSION} streamable-http ready\n\n`);
      const keepalive = setInterval(() => {
        if (!this.httpSessions.has(sessionId)) return void res.end();
        this.httpSessions.set(sessionId, Date.now());
        res.write(': keepalive\n\n');
      }, 20_000).unref();
      req.on('close', () => clearInterval(keepalive));
      return;
    }
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });

    let parsed: unknown;
    try {
      parsed = JSON.parse((await readBody(req)) || '{}');
    } catch (err) {
      const status = statusOf(err);
      return sendJson(res, status, rpcError(null, status === 413 ? -32600 : -32700, `${status === 413 ? 'Payload too large' : 'Parse error'}: ${messageOf(err)}`));
    }
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    const opens = messages.some((m) => (m as { method?: unknown } | null)?.method === 'initialize');
    const sessionId = sent || newId();
    if (opens) this.httpSessions.set(sessionId, Date.now());

    const responses: RpcResponse[] = [];
    for (const message of messages) {
      const response = await this.rpc.handle(message, sessionId);
      if (response) responses.push(response);
    }
    if (!this.httpSessions.has(sessionId)) this.browsers?.forgetSession(sessionId);
    const headers: Record<string, string> = sent || opens ? { 'Mcp-Session-Id': sessionId } : {};
    if (responses.length === 0) return void res.writeHead(202, headers).end();
    sendJson(res, 200, Array.isArray(parsed) ? responses : responses[0], headers);
  }

  private endHttpSession(sessionId: string) {
    this.httpSessions.delete(sessionId);
    this.rpc.endSession(sessionId);
    this.browsers?.sessionDisconnected(sessionId);
  }

  private dropIdleSessions() {
    const oldest = Date.now() - HTTP_SESSION_IDLE_MS;
    for (const [sessionId, usedAt] of this.httpSessions) if (usedAt < oldest) this.endHttpSession(sessionId);
  }

  // ─── calls ──────────────────────────────────────────────────────────────────

  /** A call from the agent this process belongs to: relative paths mean its own working folder. */
  callExtensionTool = (sessionId: string, tool: string, args: Args = {}, options: CallOptions = {}): Promise<unknown> =>
    this.dispatch(sessionId, tool, absolutePaths(tool, args, process.cwd()), options);

  /** Whether a call of anybody is under way. */
  get busy() {
    return this.running > 0;
  }

  private async dispatch(sessionId: string, tool: string, args: Args, options: CallOptions): Promise<unknown> {
    this.running++;
    try {
      return await this.route(sessionId, tool, args, options);
    } finally {
      this.running--;
    }
  }

  private async route(sessionId: string, tool: string, { sessionId: _claimed, ...args }: Args, options: CallOptions): Promise<unknown> {
    const deadline = Date.now() + TAKEOVER_WAIT_MS;
    while (!this.isPrimaryHub && !this.link.connected && !this.closed && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (this.browsers) {
      const result = tool === 'browser_targets' ? await this.browsers.targets(sessionId, args, options) : await this.browsers.call(sessionId, tool, args, options);
      return markUntrusted(tool, result);
    }
    if (!this.link.connected) throw this.lastError ?? new NsmError('NOT_CONNECTED', `Not connected to the hub on port ${this.port}`);
    return this.link.call(sessionId, tool, args, options);
  }

  /** The agent of this process has left. */
  async end(sessionId: string): Promise<void> {
    this.browsers?.sessionDisconnected(sessionId);
    await this.close();
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.idleTimer);
    this.link.close();
    this.browsers?.close();
    for (const client of this.wss?.clients ?? []) client.terminate();
    this.wss?.close();
    const server = this.httpServer;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }
}
