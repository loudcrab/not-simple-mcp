// Not Simple MCP — Persistent WebSocket Client Bridge to Local Hub (127.0.0.1:18991)

import type { TabGroupManager } from './tab-group-manager.ts';
import type { BrowserToolExecutor } from './tools.ts';

const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:18991/extension';

type HubMessage =
  | { type: 'PING' }
  | { type: 'RENAME_BROWSER'; label?: string; requestId?: string }
  | { type: 'EMERGENCY_STOP' }
  | { type: 'SESSION_DISCONNECTED'; sessionId?: string }
  | { type: 'TOOL_CALL'; requestId: string; sessionId?: string; tool: string; arguments?: Record<string, unknown> }
  | { type: 'LIST_SESSIONS'; requestId: string };

interface BridgeDeps {
  toolExecutor: Pick<BrowserToolExecutor, 'executeTool'>;
  tabGroupManager: Pick<TabGroupManager, 'handleSessionDisconnected' | 'listAllSessions'>;
  onEmergencyStop(): unknown;
  onStatusChange(connected: boolean): void;
}

export class WebSocketBridge {
  bridgeUrl = DEFAULT_BRIDGE_URL;
  bridgeToken = '';
  browserId = '';
  browserLabel = '';
  connected = false;
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;

  constructor(private readonly deps: BridgeDeps) {}

  async start() {
    try {
      const stored = await chrome.storage.local.get<{
        nsmBridgeUrl?: string;
        nsmBridgeToken?: string;
        nsmBrowserId?: string;
        nsmBrowserLabel?: string;
      }>([
        'nsmBridgeUrl',
        'nsmBridgeToken',
        'nsmBrowserId',
        'nsmBrowserLabel',
      ]);
      if (stored?.nsmBridgeUrl) this.bridgeUrl = stored.nsmBridgeUrl;
      if (stored?.nsmBridgeToken) this.bridgeToken = stored.nsmBridgeToken;
      if (stored?.nsmBrowserId) {
        this.browserId = stored.nsmBrowserId;
      } else {
        this.browserId = `brw_${Math.random().toString(36).slice(2, 8)}`;
        await chrome.storage.local.set({ nsmBrowserId: this.browserId }).catch(() => {});
      }
      if (stored?.nsmBrowserLabel) {
        this.browserLabel = stored.nsmBrowserLabel;
      } else {
        const ua = navigator.userAgent || '';
        const brand = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : 'Chrome';
        this.browserLabel = `${brand} (${this.browserId.slice(-4)})`;
      }
    } catch {}
    this.connect();
  }

  async setBrowserLabel(label: string) {
    const clean = String(label || '').trim().slice(0, 60);
    if (!clean) return this.browserLabel;
    this.browserLabel = clean;
    await chrome.storage?.local?.set({ nsmBrowserLabel: clean }).catch(() => {});
    this.sendHello();
    return this.browserLabel;
  }

  private sendHello() {
    this.send({
      type: 'HELLO_EXTENSION',
      name: 'not-simple-mcp',
      browserId: this.browserId || 'brw_default',
      browserLabel: this.browserLabel || 'Chrome',
      version: chrome.runtime.getManifest().version,
      userAgent: navigator.userAgent,
      token: this.bridgeToken || undefined,
    });
  }

  async pairWithLocalHub() {
    const httpBase = this.bridgeUrl
      .replace(/^ws:/i, 'http:')
      .replace(/^wss:/i, 'https:')
      .replace(/\/extension.*$/, '');

    const resp = await fetch(`${httpBase}/api/pair-info`);
    if (!resp.ok) {
      throw new Error(`Hub returned HTTP ${resp.status}`);
    }
    const data = await resp.json();
    if (!data?.token) {
      throw new Error('Hub did not return a pairing token');
    }
    this.bridgeToken = data.token;
    await chrome.storage.local.set({ nsmBridgeToken: data.token }).catch(() => {});
    this.reconnect();
    return { paired: true, tokenPreview: data.token.slice(0, 6) + '...' };
  }

  /** Drops the current socket so the new address or token is used. */
  reconnect() {
    try {
      this.ws?.close();
    } catch {}
    this.connect();
  }

  async saveEndpoint({ bridgeUrl, bridgeToken }: { bridgeUrl?: string; bridgeToken?: string }) {
    if (bridgeUrl) {
      this.bridgeUrl = bridgeUrl;
      await chrome.storage.local.set({ nsmBridgeUrl: bridgeUrl }).catch(() => {});
    }
    if (typeof bridgeToken === 'string') {
      this.bridgeToken = bridgeToken;
      await chrome.storage.local.set({ nsmBridgeToken: bridgeToken }).catch(() => {});
    }
    this.reconnect();
  }

  ensureConnected() {
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      this.connect();
    }
  }

  private buildWsUrl() {
    if (!this.bridgeToken) return this.bridgeUrl;
    const sep = this.bridgeUrl.includes('?') ? '&' : '?';
    return `${this.bridgeUrl}${sep}token=${encodeURIComponent(this.bridgeToken)}`;
  }

  connect() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    try {
      const ws = new WebSocket(this.buildWsUrl());
      this.ws = ws;

      ws.onopen = () => {
        this.connected = true;
        this.reconnectAttempt = 0;
        this.deps.onStatusChange(true);
        this.sendHello();
      };

      ws.onmessage = async (event) => {
        let msg: HubMessage;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        await this.handleMessage(msg);
      };

      ws.onclose = () => {
        this.connected = false;
        this.ws = null;
        this.deps.onStatusChange(false);
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        // onclose fires automatically
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    const baseDelay = Math.min(6000, 750 * Math.pow(1.4, this.reconnectAttempt++));
    const jitter = Math.round(Math.random() * 350);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, baseDelay + jitter);
  }

  private send(payload: { type: string; [field: string]: unknown }) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  private async handleMessage(msg: HubMessage) {
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'PING') {
      this.send({ type: 'PONG', ts: Date.now() });
      return;
    }

    if (msg.type === 'RENAME_BROWSER' && msg.label) {
      const updated = await this.setBrowserLabel(msg.label);
      if (msg.requestId) {
        this.send({
          type: 'TOOL_RESULT',
          requestId: msg.requestId,
          success: true,
          result: { browserId: this.browserId, label: updated },
        });
      }
      return;
    }

    if (msg.type === 'EMERGENCY_STOP') {
      await this.deps.onEmergencyStop();
      return;
    }

    if (msg.type === 'SESSION_DISCONNECTED' && msg.sessionId) {
      await this.deps.tabGroupManager.handleSessionDisconnected(msg.sessionId).catch(() => {});
      return;
    }

    if (msg.type === 'TOOL_CALL') {
      const { requestId, sessionId = 'default', tool, arguments: toolArgs = {} } = msg;
      try {
        const result = await this.deps.toolExecutor.executeTool(sessionId, tool, toolArgs);
        this.send({
          type: 'TOOL_RESULT',
          requestId,
          sessionId,
          success: true,
          result,
        });
      } catch (err) {
        this.send({
          type: 'TOOL_RESULT',
          requestId,
          sessionId,
          success: false,
          error: err instanceof Error && err.message ? err.message : String(err),
          errorName: err instanceof Error && err.name ? err.name : 'Error',
        });
      }
      return;
    }

    if (msg.type === 'LIST_SESSIONS') {
      const sessions = await this.deps.tabGroupManager.listAllSessions();
      this.send({
        type: 'SESSIONS_LIST',
        requestId: msg.requestId,
        sessions,
      });
    }
  }
}
