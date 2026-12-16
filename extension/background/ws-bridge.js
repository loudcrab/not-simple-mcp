// Not Simple MCP — Persistent WebSocket Client Bridge to Local Hub (127.0.0.1:18991)

const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:18991/extension';

export class WebSocketBridge {
  constructor({ toolExecutor, tabGroupManager, securityManager, onEmergencyStop, onStatusChange }) {
    this.toolExecutor = toolExecutor;
    this.tabGroupManager = tabGroupManager;
    this.securityManager = securityManager;
    this.onEmergencyStop = onEmergencyStop || (() => {});
    this.onStatusChange = onStatusChange || (() => {});
    this.bridgeUrl = DEFAULT_BRIDGE_URL;
    this.bridgeToken = '';
    this.browserId = '';
    this.browserLabel = '';
    /** @type {WebSocket | null} */
    this.ws = null;
    this.connected = false;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    /** @type {Map<string, { resolve: Function, reject: Function }>} */
    this.pendingBridgeRequests = new Map();
  }

  async start() {
    try {
      const stored = await chrome.storage.local.get([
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

  async setBrowserLabel(label) {
    const clean = String(label || '').trim().slice(0, 60);
    if (!clean) return this.browserLabel;
    this.browserLabel = clean;
    await chrome.storage?.local?.set({ nsmBrowserLabel: clean }).catch(() => {});
    this.send({
      type: 'HELLO_EXTENSION',
      name: 'not-simple-mcp',
      browserId: this.browserId,
      browserLabel: this.browserLabel,
      version: chrome.runtime.getManifest().version,
      userAgent: navigator.userAgent,
      token: this.bridgeToken || undefined,
    });
    return this.browserLabel;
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
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
    }
    this.connect();
    return { paired: true, tokenPreview: data.token.slice(0, 6) + '...' };
  }

  ensureConnected() {
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      this.connect();
    }
  }

  buildWsUrl() {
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
        this.onStatusChange(true, this.bridgeUrl);
        this.send({
          type: 'HELLO_EXTENSION',
          name: 'not-simple-mcp',
          browserId: this.browserId || 'brw_default',
          browserLabel: this.browserLabel || 'Chrome',
          version: chrome.runtime.getManifest().version,
          userAgent: navigator.userAgent,
          token: this.bridgeToken || undefined,
        });
      };

      ws.onmessage = async (event) => {
        let msg;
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
        this.onStatusChange(false, this.bridgeUrl);
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        // onclose fires automatically
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  scheduleReconnect() {
    if (this.reconnectTimer) return;
    const baseDelay = Math.min(6000, 750 * Math.pow(1.4, this.reconnectAttempt++));
    const jitter = Math.round(Math.random() * 350);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, baseDelay + jitter);
  }

  send(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  async handleMessage(msg) {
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
      await this.onEmergencyStop();
      return;
    }

    if (msg.type === 'SESSION_DISCONNECTED' && msg.sessionId) {
      await this.tabGroupManager.handleSessionDisconnected(msg.sessionId).catch(() => {});
      return;
    }

    if (msg.type === 'LLM_FIND_RESPONSE') {
      const pending = this.pendingBridgeRequests.get(msg.requestId);
      if (pending) {
        this.pendingBridgeRequests.delete(msg.requestId);
        if (msg.error) pending.reject(new Error(msg.error));
        else pending.resolve(msg.matches || []);
      }
      return;
    }

    if (msg.type === 'TOOL_CALL') {
      const { requestId, sessionId = 'default', tool, arguments: toolArgs = {} } = msg;
      try {
        const result = await this.toolExecutor.executeTool(sessionId, tool, toolArgs);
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
          error: err && err.message ? err.message : String(err),
          errorName: err && err.name ? err.name : 'Error',
        });
      }
      return;
    }

    if (msg.type === 'LIST_SESSIONS') {
      const sessions = await this.tabGroupManager.listAllSessions();
      this.send({
        type: 'SESSIONS_LIST',
        requestId: msg.requestId,
        sessions,
      });
    }
  }

  requestLlmFind(payload) {
    if (!this.connected) return Promise.resolve([]);
    const requestId = `llmfind_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingBridgeRequests.delete(requestId);
        resolve([]);
      }, 12000);

      this.pendingBridgeRequests.set(requestId, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      this.send({
        type: 'LLM_FIND_REQUEST',
        requestId,
        ...payload,
      });
    });
  }
}
