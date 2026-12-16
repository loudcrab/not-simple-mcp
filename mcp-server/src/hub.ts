// Not Simple MCP — Hardened Multi-Session WebSocket & HTTP Hub with Auto-Failover Leader Election
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { runSemanticFindWithGemini } from './llm-fallback.js';
import { MCP_TOOLS } from './tool-schemas.js';

export const HUB_VERSION = '2.3.0';
export const MCP_PROTOCOL_VERSION = '2024-11-05';

export const DEFAULT_HUB_PORT = Number(
  process.env.NSM_PORT || process.env.NOT_SIMPLE_MCP_PORT || 18991
);
export const DEFAULT_HUB_HOST = '127.0.0.1';

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.webm': 'video/webm',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.ts': 'text/typescript',
  '.js': 'text/javascript',
  '.zip': 'application/zip',
};

export function loadOrCreateBridgeToken(): string {
  if (process.env.NSM_BRIDGE_TOKEN) return process.env.NSM_BRIDGE_TOKEN;
  try {
    const dir = path.join(os.homedir(), '.not-simple-mcp');
    const tokenFile = path.join(dir, 'bridge-token');
    if (fs.existsSync(tokenFile)) {
      const existing = fs.readFileSync(tokenFile, 'utf-8').trim();
      if (existing.length >= 16) return existing;
    }
    fs.mkdirSync(dir, { recursive: true });
    const created = crypto.randomBytes(16).toString('hex');
    fs.writeFileSync(tokenFile, created, { mode: 0o600 });
    return created;
  } catch {
    return crypto.randomBytes(16).toString('hex');
  }
}

export function isValidLocalHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return true;
  const h = hostHeader.toLowerCase().trim();
  const allowed = new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    '127.0.0.1',
    'localhost',
    `[::1]:${port}`,
    '[::1]',
  ]);
  return allowed.has(h);
}

export function isAllowedHttpOrigin(origin: string | undefined, urlPath = ''): boolean {
  if (!origin) return true; // Local CLI / Node requests without Origin
  // Tool execution & MCP RPC endpoints must NEVER accept browser or extension Origins
  if (urlPath.startsWith('/api/tool') || urlPath === '/mcp' || urlPath.startsWith('/mcp?')) {
    return false;
  }
  return origin.startsWith('chrome-extension://');
}

const MAX_HTTP_BODY_BYTES = 25 * 1024 * 1024;

function readHttpBody(req: http.IncomingMessage, maxBytes = MAX_HTTP_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        reject(Object.assign(new Error(`Request body exceeds ${maxBytes} bytes`), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!aborted) resolve(Buffer.concat(chunks).toString('utf-8'));
    });
    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

export function preprocessToolArguments(toolName: string, args: Record<string, any>): Record<string, any> {
  let nextArgs = args;
  if (typeof nextArgs.savePath === 'string') {
    const { savePath: _omitSave, includeBase64, ...rest } = nextArgs;
    if (typeof nextArgs.jsonl === 'string' || typeof nextArgs.base64 === 'string') {
      // passthrough
    }
    nextArgs =
      toolName === 'gif_creator' || toolName === 'session_trace'
        ? { ...rest, includeBase64: true }
        : rest;
    void includeBase64;
  }
  if (toolName === 'file_upload' && Array.isArray(nextArgs.paths) && !nextArgs.files) {
    const files = nextArgs.paths.map((filePath: string) => {
      const resolved = path.resolve(String(filePath));
      if (!fs.existsSync(resolved)) {
        throw new Error(`Local file not found: ${resolved}`);
      }
      const buf = fs.readFileSync(resolved);
      const ext = path.extname(resolved).toLowerCase();
      return {
        name: path.basename(resolved),
        mimeType: MIME_MAP[ext] || 'application/octet-stream',
        base64: buf.toString('base64'),
      };
    });
    return { ...nextArgs, files };
  }
  return nextArgs;
}

export function postprocessToolResult(
  _toolName: string,
  rawArgs: Record<string, any> = {},
  result: any
): any {
  if (
    rawArgs &&
    typeof rawArgs.savePath === 'string' &&
    rawArgs.savePath.trim() &&
    result &&
    typeof result === 'object' &&
    (typeof result.base64 === 'string' ||
      typeof result.jsonl === 'string' ||
      typeof result.textContent === 'string')
  ) {
    const resolvedPath = path.resolve(rawArgs.savePath.trim());
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    let buf: Buffer;
    if (typeof result.textContent === 'string' && typeof result.base64 !== 'string') {
      buf = Buffer.from(result.textContent, 'utf-8');
    } else if (typeof result.jsonl === 'string' && typeof result.base64 !== 'string') {
      buf = Buffer.from(result.jsonl, 'utf-8');
    } else {
      buf = Buffer.from(result.base64, 'base64');
    }
    fs.writeFileSync(resolvedPath, buf);
    const out: Record<string, any> = {
      ...result,
      savedTo: resolvedPath,
      byteLength: buf.length,
    };
    if (rawArgs.includeBase64 !== true) {
      delete out.base64;
      if (typeof out.jsonl === 'string' && out.jsonl.length > 4000) {
        out.jsonlPreview = out.jsonl.slice(0, 1500) + '\n...[saved to disk]';
        delete out.jsonl;
      }
      if (typeof out.textContent === 'string' && out.textContent.length > 4000) {
        out.textPreview = out.textContent.slice(0, 1500) + '\n...[saved to disk]';
        delete out.textContent;
      }
    }
    return out;
  }
  return result;
}

export function formatMcpToolCallContent(_toolName: string, result: any): Array<Record<string, any>> {
  const content: Array<Record<string, any>> = [];
  if (
    result &&
    typeof result === 'object' &&
    typeof result.base64 === 'string' &&
    typeof result.mimeType === 'string' &&
    result.mimeType.startsWith('image/')
  ) {
    content.push({
      type: 'image',
      data: result.base64,
      mimeType: result.mimeType,
    });
    const { base64: _omitted, ...rest } = result;
    content.push({
      type: 'text',
      text: JSON.stringify(rest, null, 2),
    });
    return content;
  }

  content.push({
    type: 'text',
    text: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
  });
  return content;
}

interface PendingCall {
  resolve: (value: any) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface SecondaryClientMeta {
  sessionId: string;
  agentName: string;
  connectedAt: string;
}

interface ExtensionPeer {
  browserId: string;
  ws: WebSocket;
  meta: Record<string, any>;
  missedPongs: number;
}

export class NotSimpleMcpCoordinator {
  private port: number;
  private bridgeToken: string;
  public isPrimaryHub = false;
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private extensionSocket: WebSocket | null = null;
  private extensionMeta: Record<string, any> = {};
  private extensionPeers = new Map<string, ExtensionPeer>();
  private sessionBrowserSelection = new Map<string, string>();
  private defaultBrowserId = '';
  private missedPongs = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private secondaryClientSocket: WebSocket | null = null;
  private secondaryReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private secondaryClients = new Map<WebSocket, SecondaryClientMeta>();
  private clientSessionId = '';
  private clientAgentName = '';
  private closed = false;
  private pendingCalls = new Map<string, PendingCall>();
  private httpMcpSessions = new Set<string>();
  private reqCounter = 0;

  constructor(port = DEFAULT_HUB_PORT) {
    this.port = port;
    this.bridgeToken = loadOrCreateBridgeToken();
  }

  setClientIdentity(sessionId: string, agentName = '') {
    this.clientSessionId = sessionId;
    this.clientAgentName = agentName;
  }

  getBridgeToken(): string {
    return this.bridgeToken;
  }

  async start(): Promise<{ mode: 'primary-hub' | 'secondary-client'; port: number }> {
    try {
      await this.tryStartPrimaryHub();
      this.isPrimaryHub = true;
      return { mode: 'primary-hub', port: this.port };
    } catch (err: any) {
      if (err && err.code === 'EADDRINUSE') {
        await this.connectAsSecondaryClient();
        this.isPrimaryHub = false;
        return { mode: 'secondary-client', port: this.port };
      }
      throw err;
    }
  }

  private tryStartPrimaryHub(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer(async (req, res) => {
        const origin = req.headers.origin;
        const host = req.headers.host;

        // 1. Strict DNS Rebinding & CSWSH protection
        if (!isValidLocalHost(host, this.port)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Forbidden host header' }));
          return;
        }
        if (origin && !isAllowedHttpOrigin(origin, req.url || '')) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Forbidden origin' }));
          return;
        }
        if (origin && origin.startsWith('chrome-extension://')) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        }

        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }

        if (req.method === 'GET' && req.url === '/api/pair-info') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              name: 'not-simple-mcp',
              version: HUB_VERSION,
              port: this.port,
              token: this.bridgeToken,
            })
          );
          return;
        }

        if (req.method === 'GET' && req.url === '/api/status') {
          const clients = Array.from(this.secondaryClients.values());
          const browsers = this.listConnectedBrowsers();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              name: 'not-simple-mcp',
              version: HUB_VERSION,
              mode: 'primary-hub',
              hubPid: process.pid,
              port: this.port,
              mcpHttpEndpoint: `http://127.0.0.1:${this.port}/mcp`,
              toolCount: MCP_TOOLS.length,
              extensionConnected: browsers.length > 0,
              extensionMeta: this.extensionMeta,
              connectedBrowsersCount: browsers.length,
              browsers,
              activeClientsCount: clients.length,
              httpMcpSessionsCount: this.httpMcpSessions.size,
              clients,
            })
          );
          return;
        }

        if (req.url === '/mcp' || req.url?.startsWith('/mcp?')) {
          await this.handleStreamableHttpMcp(req, res);
          return;
        }

        if (req.method === 'POST' && req.url === '/api/tool') {
          try {
            const body = await readHttpBody(req);
            const parsed = JSON.parse(body || '{}');
            const sessionId = parsed.sessionId || 'http-session';
            const tool = parsed.tool;
            const toolArgs = parsed.arguments || {};
            const result = await this.callExtensionTool(sessionId, tool, toolArgs);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, result }));
          } catch (e: any) {
            if (!res.headersSent) {
              const code = e?.statusCode === 413 ? 413 : 400;
              res.writeHead(code, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  ok: false,
                  error: e && e.message ? e.message : String(e),
                })
              );
            }
          }
          return;
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
      });

      const onError = (err: Error) => {
        server.removeListener('listening', onListening);
        reject(err);
      };

      const onListening = () => {
        server.removeListener('error', onError);
        this.httpServer = server;
        this.setupWebSocketServer(server);
        this.startHeartbeat();
        resolve();
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(this.port, DEFAULT_HUB_HOST);
    });
  }

  private syncPrimaryExtensionAlias() {
    for (const [id, peer] of this.extensionPeers.entries()) {
      if (peer.ws.readyState !== WebSocket.OPEN) {
        this.extensionPeers.delete(id);
      }
    }
    if (this.defaultBrowserId && !this.extensionPeers.has(this.defaultBrowserId)) {
      this.defaultBrowserId = '';
    }
    const first = this.extensionPeers.values().next().value as ExtensionPeer | undefined;
    const active = (this.defaultBrowserId && this.extensionPeers.get(this.defaultBrowserId)) || first || null;
    this.extensionSocket = active ? active.ws : null;
    this.extensionMeta = active ? active.meta : {};
    if (active && !this.defaultBrowserId) {
      this.defaultBrowserId = active.browserId;
    }
  }

  public listConnectedBrowsers(sessionId = '') {
    this.syncPrimaryExtensionAlias();
    const selectedId =
      (sessionId && this.sessionBrowserSelection.get(sessionId)) || this.defaultBrowserId;
    return Array.from(this.extensionPeers.values()).map((p) => ({
      browserId: p.browserId,
      label: p.meta.browserLabel || p.meta.name || p.browserId,
      version: p.meta.version || '',
      userAgent: p.meta.userAgent || '',
      connectedAt: p.meta.connectedAt || '',
      selected: p.browserId === selectedId,
      isDefault: p.browserId === this.defaultBrowserId,
    }));
  }

  private resolveTargetPeer(sessionId: string, requestedBrowserId?: string): ExtensionPeer | null {
    this.syncPrimaryExtensionAlias();
    const query = requestedBrowserId || this.sessionBrowserSelection.get(sessionId) || this.defaultBrowserId;
    if (query) {
      const exact = this.extensionPeers.get(query);
      if (exact && exact.ws.readyState === WebSocket.OPEN) return exact;
      const low = String(query).toLowerCase();
      for (const peer of this.extensionPeers.values()) {
        if (peer.ws.readyState !== WebSocket.OPEN) continue;
        const lbl = String(peer.meta.browserLabel || '').toLowerCase();
        if (peer.browserId.toLowerCase().includes(low) || lbl.includes(low)) return peer;
      }
    }
    for (const peer of this.extensionPeers.values()) {
      if (peer.ws.readyState === WebSocket.OPEN) return peer;
    }
    return null;
  }

  private startHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      for (const [id, peer] of Array.from(this.extensionPeers.entries())) {
        if (peer.ws.readyState !== WebSocket.OPEN) {
          this.extensionPeers.delete(id);
          continue;
        }
        peer.missedPongs++;
        if (peer.missedPongs > 2) {
          try {
            peer.ws.terminate();
          } catch {}
          this.extensionPeers.delete(id);
          continue;
        }
        try {
          peer.ws.send(JSON.stringify({ type: 'PING', ts: Date.now() }));
        } catch {}
      }
      this.syncPrimaryExtensionAlias();
    }, 15000);
    if (typeof this.heartbeatTimer.unref === 'function') {
      this.heartbeatTimer.unref();
    }
  }

  private setupWebSocketServer(server: http.Server) {
    const wss = new WebSocketServer({
      server,
      maxPayload: 50 * 1024 * 1024,
      verifyClient: ({ req }: { req: http.IncomingMessage }, cb: (ok: boolean, code?: number, msg?: string) => void) => {
        const origin = req.headers.origin;
        const host = req.headers.host;

        if (!isValidLocalHost(host, this.port)) {
          cb(false, 403, 'Forbidden host');
          return;
        }
        const reqUrl = req.url || '/extension';
        // /mcp-client is strictly for local Node secondary MCP processes (no browser/extension Origin)
        if (reqUrl.startsWith('/mcp-client') && origin) {
          cb(false, 403, 'Forbidden origin for mcp-client');
          return;
        }
        // Defeat Cross-Site WebSocket Hijacking (CSWSH): reject any web http:// or https:// Origin
        if (origin && !origin.startsWith('chrome-extension://')) {
          cb(false, 403, 'Forbidden origin');
          return;
        }

        if (reqUrl.startsWith('/extension')) {
          try {
            const parsed = new URL(reqUrl, `http://127.0.0.1:${this.port}`);
            const suppliedToken = parsed.searchParams.get('token');
            const requireToken = process.env.NSM_REQUIRE_TOKEN === '1';
            if ((requireToken || suppliedToken !== null) && suppliedToken !== this.bridgeToken) {
              cb(false, 401, 'Invalid bridge token');
              return;
            }
          } catch {
            cb(false, 401, 'Unauthorized');
            return;
          }
        }

        cb(true);
      },
    });
    this.wss = wss;

    wss.on('connection', (ws, req) => {
      const urlPath = req.url || '/extension';

      if (urlPath.startsWith('/mcp-client')) {
        ws.on('message', async (raw) => {
          try {
            const msg = JSON.parse(String(raw));
            if (msg.type === 'HELLO_CLIENT') {
              this.secondaryClients.set(ws, {
                sessionId: msg.sessionId || `client_${Date.now()}`,
                agentName: msg.agentName || '',
                connectedAt: new Date().toISOString(),
              });
              return;
            }

            if (msg.type === 'FORWARD_TOOL_CALL') {
              try {
                const result = await this.callExtensionTool(
                  msg.sessionId,
                  msg.tool,
                  msg.arguments || {}
                );
                ws.send(
                  JSON.stringify({
                    type: 'FORWARD_TOOL_RESULT',
                    requestId: msg.requestId,
                    success: true,
                    result,
                  })
                );
              } catch (err: any) {
                ws.send(
                  JSON.stringify({
                    type: 'FORWARD_TOOL_RESULT',
                    requestId: msg.requestId,
                    success: false,
                    error: err && err.message ? err.message : String(err),
                  })
                );
              }
            }
          } catch {}
        });

        ws.on('close', () => {
          const meta = this.secondaryClients.get(ws);
          this.secondaryClients.delete(ws);
          if (meta?.sessionId && this.extensionSocket?.readyState === WebSocket.OPEN) {
            this.extensionSocket.send(
              JSON.stringify({
                type: 'SESSION_DISCONNECTED',
                sessionId: meta.sessionId,
              })
            );
          }
        });
        return;
      }

      // Chrome Extension connection (/extension) — supports multiple concurrent browser profiles
      let peerBrowserId = `brw_conn_${++this.reqCounter}`;
      const peerRecord: ExtensionPeer = {
        browserId: peerBrowserId,
        ws,
        meta: { connectedAt: new Date().toISOString() },
        missedPongs: 0,
      };
      this.extensionPeers.set(peerBrowserId, peerRecord);
      this.syncPrimaryExtensionAlias();

      ws.on('message', async (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg.type === 'PONG') {
            peerRecord.missedPongs = 0;
            this.missedPongs = 0;
            return;
          }

          if (msg.type === 'HELLO_EXTENSION') {
            const incomingId = String(msg.browserId || peerBrowserId).trim();
            if (incomingId !== peerBrowserId) {
              this.extensionPeers.delete(peerBrowserId);
              const prev = this.extensionPeers.get(incomingId);
              if (prev && prev.ws !== ws) {
                try {
                  prev.ws.close();
                } catch {}
              }
              peerBrowserId = incomingId;
              peerRecord.browserId = incomingId;
              this.extensionPeers.set(incomingId, peerRecord);
            }
            peerRecord.meta = {
              browserId: peerBrowserId,
              browserLabel: msg.browserLabel || msg.name || peerBrowserId,
              name: msg.name || 'not-simple-mcp',
              version: msg.version,
              userAgent: msg.userAgent,
              connectedAt: peerRecord.meta.connectedAt || new Date().toISOString(),
            };
            this.syncPrimaryExtensionAlias();
            return;
          }

          if (msg.type === 'LLM_FIND_REQUEST') {
            const matches = await runSemanticFindWithGemini({
              query: msg.query,
              pageContent: msg.pageContent,
              url: msg.url,
              title: msg.title,
            });
            ws.send(
              JSON.stringify({
                type: 'LLM_FIND_RESPONSE',
                requestId: msg.requestId,
                matches,
              })
            );
            return;
          }

          if (msg.type === 'TOOL_RESULT') {
            const pending = this.pendingCalls.get(msg.requestId);
            if (pending) {
              clearTimeout(pending.timer);
              this.pendingCalls.delete(msg.requestId);
              if (msg.success) {
                pending.resolve(msg.result);
              } else {
                pending.reject(new Error(msg.error || 'Extension tool error'));
              }
            }
          }
        } catch {}
      });

      ws.on('close', () => {
        const cur = this.extensionPeers.get(peerBrowserId);
        if (cur && cur.ws === ws) {
          this.extensionPeers.delete(peerBrowserId);
        }
        this.syncPrimaryExtensionAlias();
      });
    });
  }

  private connectAsSecondaryClient(): Promise<void> {
    return new Promise((resolve) => {
      let resolvedOnce = false;
      const done = () => {
        if (!resolvedOnce) {
          resolvedOnce = true;
          resolve();
        }
      };

      const connect = () => {
        if (this.closed) {
          done();
          return;
        }
        const ws = new WebSocket(`ws://${DEFAULT_HUB_HOST}:${this.port}/mcp-client`, {
          maxPayload: 50 * 1024 * 1024,
        });
        this.secondaryClientSocket = ws;

        ws.on('open', () => {
          if (this.clientSessionId) {
            ws.send(
              JSON.stringify({
                type: 'HELLO_CLIENT',
                sessionId: this.clientSessionId,
                agentName: this.clientAgentName,
              })
            );
          }
          done();
        });

        ws.on('message', (raw) => {
          try {
            const msg = JSON.parse(String(raw));
            if (msg.type === 'FORWARD_TOOL_RESULT') {
              const pending = this.pendingCalls.get(msg.requestId);
              if (pending) {
                clearTimeout(pending.timer);
                this.pendingCalls.delete(msg.requestId);
                if (msg.success) pending.resolve(msg.result);
                else pending.reject(new Error(msg.error || 'Hub tool call failed'));
              }
            }
          } catch {}
        });

        ws.on('close', () => {
          this.secondaryClientSocket = null;
          if (this.closed) return;

          // Leader Election Failover: attempt to promote self to Primary Hub after random jitter
          const jitter = Math.round(120 + Math.random() * 280);
          this.secondaryReconnectTimer = setTimeout(async () => {
            this.secondaryReconnectTimer = null;
            if (this.closed) return;
            try {
              await this.tryStartPrimaryHub();
              this.isPrimaryHub = true;
            } catch (err: any) {
              if (err && err.code === 'EADDRINUSE') {
                connect();
              }
            }
          }, jitter);
        });

        ws.on('error', () => {
          done();
        });
      };
      connect();
    });
  }

  notifySessionDisconnected(sessionId: string) {
    this.sessionBrowserSelection.delete(sessionId);
    if (this.isPrimaryHub) {
      for (const peer of this.extensionPeers.values()) {
        if (peer.ws.readyState === WebSocket.OPEN) {
          peer.ws.send(JSON.stringify({ type: 'SESSION_DISCONNECTED', sessionId }));
        }
      }
    }
  }

  isExtensionConnected(): boolean {
    if (this.isPrimaryHub) {
      this.syncPrimaryExtensionAlias();
      return this.extensionPeers.size > 0;
    }
    return Boolean(
      this.secondaryClientSocket && this.secondaryClientSocket.readyState === WebSocket.OPEN
    );
  }

  private async handleHubBrowserTargetsTool(
    sessionId: string,
    rawArgs: Record<string, any> = {}
  ): Promise<any> {
    const action = rawArgs.action || 'list';
    if (action === 'list') {
      const browsers = this.listConnectedBrowsers(sessionId);
      return {
        connectedCount: browsers.length,
        selectedBrowserId:
          this.sessionBrowserSelection.get(sessionId) || this.defaultBrowserId || null,
        browsers,
      };
    }
    if (action === 'select') {
      const query = String(rawArgs.browserId || rawArgs.label || '').trim();
      if (!query) throw new Error('browserId or label is required for browser_targets.select');
      const peer = this.resolveTargetPeer(sessionId, query);
      if (!peer) {
        throw new Error(
          `No connected browser matching '${query}'. Available: ${this.listConnectedBrowsers(sessionId)
            .map((b) => `${b.browserId} (${b.label})`)
            .join(', ')}`
        );
      }
      this.sessionBrowserSelection.set(sessionId, peer.browserId);
      if (rawArgs.setDefault) {
        this.defaultBrowserId = peer.browserId;
        this.syncPrimaryExtensionAlias();
      }
      return {
        status: 'selected',
        sessionId,
        browserId: peer.browserId,
        label: peer.meta.browserLabel || peer.browserId,
        browsers: this.listConnectedBrowsers(sessionId),
      };
    }
    if (action === 'rename') {
      const newLabel = String(rawArgs.label || '').trim();
      if (!newLabel) throw new Error('label is required for browser_targets.rename');
      const peer = this.resolveTargetPeer(sessionId, rawArgs.browserId);
      if (!peer) throw new Error('No connected browser extension to rename');
      const requestId = `req_rename_${++this.reqCounter}_${Date.now()}`;
      const res = await new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingCalls.delete(requestId);
          reject(new Error('Browser rename timed out'));
        }, 5000);
        this.pendingCalls.set(requestId, { resolve, reject, timer });
        peer.ws.send(JSON.stringify({ type: 'RENAME_BROWSER', requestId, label: newLabel }));
      });
      peer.meta.browserLabel = res?.label || newLabel;
      return {
        status: 'renamed',
        browserId: peer.browserId,
        label: peer.meta.browserLabel,
      };
    }
    throw new Error(`Unknown browser_targets action: ${action}`);
  }

  private async evaluateMcpJsonRpcMessage(
    msg: any,
    defaultSessionId: string
  ): Promise<{ response: Record<string, any> | null; assignedSessionId?: string }> {
    if (!msg || typeof msg !== 'object') {
      return {
        response: {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request' },
        },
      };
    }

    const { id, method, params } = msg;
    if (id === undefined || id === null) {
      return { response: null };
    }

    try {
      if (method === 'initialize') {
        const sid = defaultSessionId || `mcp_http_${crypto.randomBytes(8).toString('hex')}`;
        this.httpMcpSessions.add(sid);
        return {
          assignedSessionId: sid,
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: params?.protocolVersion || MCP_PROTOCOL_VERSION,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
              },
              serverInfo: {
                name: 'not-simple-mcp',
                version: HUB_VERSION,
              },
            },
          },
        };
      }

      if (method === 'ping') {
        return { response: { jsonrpc: '2.0', id, result: {} } };
      }

      if (method === 'tools/list') {
        return { response: { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } } };
      }

      if (method === 'resources/list') {
        return { response: { jsonrpc: '2.0', id, result: { resources: [] } } };
      }

      if (method === 'prompts/list') {
        return { response: { jsonrpc: '2.0', id, result: { prompts: [] } } };
      }

      if (method === 'tools/call') {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        const activeSessionId = toolArgs.sessionId || defaultSessionId || 'mcp-http';
        try {
          const result = await this.callExtensionTool(activeSessionId, toolName, toolArgs);
          return {
            response: {
              jsonrpc: '2.0',
              id,
              result: {
                content: formatMcpToolCallContent(toolName, result),
                isError: false,
              },
            },
          };
        } catch (toolErr: any) {
          return {
            response: {
              jsonrpc: '2.0',
              id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: `Error executing ${toolName}: ${toolErr?.message || String(toolErr)}`,
                  },
                ],
                isError: true,
              },
            },
          };
        }
      }

      return {
        response: {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        },
      };
    } catch (err: any) {
      return {
        response: {
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: err?.message || 'Internal error' },
        },
      };
    }
  }

  private async handleStreamableHttpMcp(req: http.IncomingMessage, res: http.ServerResponse) {
    const headerSid = String(req.headers['mcp-session-id'] || '').trim();

    if (req.method === 'DELETE') {
      if (headerSid) {
        this.httpMcpSessions.delete(headerSid);
        this.notifySessionDisconnected(headerSid);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, terminatedSessionId: headerSid || null }));
      return;
    }

    if (req.method === 'GET') {
      const accept = String(req.headers.accept || '');
      if (accept.includes('text/event-stream')) {
        const sid = headerSid || `mcp_sse_${crypto.randomBytes(6).toString('hex')}`;
        this.httpMcpSessions.add(sid);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Mcp-Session-Id': sid,
        });
        res.write(`: not-simple-mcp v${HUB_VERSION} streamable-http ready\n\n`);
        const pingTimer = setInterval(() => {
          try {
            res.write(': keepalive\n\n');
          } catch {}
        }, 20000);
        if (typeof pingTimer.unref === 'function') pingTimer.unref();
        req.on('close', () => clearInterval(pingTimer));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          name: 'not-simple-mcp',
          version: HUB_VERSION,
          transport: 'streamable-http',
          protocolVersion: MCP_PROTOCOL_VERSION,
          endpoint: `http://127.0.0.1:${this.port}/mcp`,
          toolCount: MCP_TOOLS.length,
        })
      );
      return;
    }

    if (req.method === 'POST') {
      try {
        const body = await readHttpBody(req);
        const parsed = JSON.parse(body || '{}');
        const baseSessionId = headerSid || `mcp_http_${crypto.randomBytes(8).toString('hex')}`;

        if (Array.isArray(parsed)) {
          const responses: Record<string, any>[] = [];
          let assignedSid = headerSid;
          for (const item of parsed) {
            const out = await this.evaluateMcpJsonRpcMessage(item, assignedSid || baseSessionId);
            if (out.assignedSessionId) assignedSid = out.assignedSessionId;
            if (out.response) responses.push(out.response);
          }
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (assignedSid) headers['Mcp-Session-Id'] = assignedSid;
          if (responses.length === 0) {
            res.writeHead(202, headers);
            res.end();
            return;
          }
          res.writeHead(200, headers);
          res.end(JSON.stringify(responses));
          return;
        }

        const out = await this.evaluateMcpJsonRpcMessage(parsed, baseSessionId);
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (out.assignedSessionId || headerSid) {
          headers['Mcp-Session-Id'] = out.assignedSessionId || headerSid;
        }
        if (!out.response) {
          res.writeHead(202, headers);
          res.end();
          return;
        }
        res.writeHead(200, headers);
        res.end(JSON.stringify(out.response));
      } catch (err: any) {
        if (!res.headersSent) {
          const code = err?.statusCode === 413 ? 413 : 400;
          res.writeHead(code, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: null,
              error: {
                code: code === 413 ? -32600 : -32700,
                message: `${code === 413 ? 'Payload too large' : 'Parse error'}: ${err?.message || String(err)}`,
              },
            })
          );
        }
      }
      return;
    }

    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
  }

  async callExtensionTool(
    sessionId: string,
    toolName: string,
    rawArgs: Record<string, any> = {},
    timeoutMs?: number
  ): Promise<any> {
    const isInteractiveHumanTool =
      toolName === 'tab_ui_overlay' ||
      toolName === 'pick_from_page' ||
      toolName === 'request_user_tab' ||
      (toolName === 'page_annotate' && rawArgs.action === 'start_stickers' && rawArgs.waitForDone !== false);
    const effectiveTimeoutMs =
      typeof timeoutMs === 'number'
        ? timeoutMs
        : isInteractiveHumanTool
          ? Math.min(620000, Math.max(95000, (Number(rawArgs.timeoutSec || 300) + 15) * 1000))
          : 95000;
    const processedArgs = preprocessToolArguments(toolName, rawArgs);
    const requestId = `req_${process.pid}_${++this.reqCounter}_${Date.now()}`;

    if (this.isPrimaryHub) {
      if (toolName === 'browser_targets') {
        return this.handleHubBrowserTargetsTool(sessionId, rawArgs);
      }

      const targetPeer = this.resolveTargetPeer(sessionId, rawArgs?.browserId);
      if (!targetPeer || targetPeer.ws.readyState !== WebSocket.OPEN) {
        throw new Error(
          `Not Simple MCP Chrome Extension is not connected to ws://${DEFAULT_HUB_HOST}:${this.port}/extension. Make sure the extension is enabled in Chrome.`
        );
      }

      const rawResult = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingCalls.delete(requestId);
          reject(new Error(`Tool '${toolName}' timed out after ${effectiveTimeoutMs}ms`));
        }, effectiveTimeoutMs);

        this.pendingCalls.set(requestId, { resolve, reject, timer });
        targetPeer.ws.send(
          JSON.stringify({
            type: 'TOOL_CALL',
            requestId,
            sessionId,
            tool: toolName,
            arguments: processedArgs,
          })
        );
      });
      return postprocessToolResult(toolName, rawArgs, rawResult);
    }

    if (!this.secondaryClientSocket || this.secondaryClientSocket.readyState !== WebSocket.OPEN) {
      throw new Error(`Not connected to primary Not Simple MCP Hub on port ${this.port}`);
    }

    const forwardedResult = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(requestId);
        reject(new Error(`Forwarded tool '${toolName}' timed out after ${effectiveTimeoutMs}ms`));
      }, effectiveTimeoutMs);

      this.pendingCalls.set(requestId, { resolve, reject, timer });
      this.secondaryClientSocket!.send(
        JSON.stringify({
          type: 'FORWARD_TOOL_CALL',
          requestId,
          sessionId,
          tool: toolName,
          arguments: processedArgs,
        })
      );
    });
    return postprocessToolResult(toolName, rawArgs, forwardedResult);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.secondaryReconnectTimer) {
      clearTimeout(this.secondaryReconnectTimer);
      this.secondaryReconnectTimer = null;
    }
    for (const p of this.pendingCalls.values()) {
      clearTimeout(p.timer);
    }
    this.pendingCalls.clear();
    if (this.secondaryClientSocket) {
      try { this.secondaryClientSocket.terminate(); } catch {}
      this.secondaryClientSocket = null;
    }
    if (this.wss) {
      for (const client of this.wss.clients) {
        try { client.terminate(); } catch {}
      }
      this.wss.close();
      this.wss = null;
    }
    if (this.httpServer) {
      const srv = this.httpServer;
      this.httpServer = null;
      await new Promise<void>((r) => {
        srv.close(() => r());
        (srv as any).closeAllConnections?.();
      });
    }
  }
}
