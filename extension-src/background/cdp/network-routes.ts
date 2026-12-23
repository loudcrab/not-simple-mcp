import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { beforeAgentCode, noteAgentCode } from '../page-marks.ts';
import { redactHeaders } from './secrets.ts';
import type { CdpSession } from './session.ts';

interface Route {
  id: string;
  urlPattern: string;
  regex: RegExp;
  method: string | null;
  action: string;
  status: number;
  headers: Record<string, unknown>;
  body: unknown;
  errorReason: string;
  delayMs: number;
  hitCount: number;
}

type RouteConfig = Omit<Partial<ToolArgs<'network_intercept'>>, 'action' | 'tabId'> & { action?: string };

interface PausedRequest {
  requestId: string;
  request?: { url?: string; method?: string; headers?: Record<string, string> };
}

/** Without an asterisk a full address means itself, and a piece of an address every address that contains it. */
function globToRegex(pattern: string) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  if (pattern.includes('*')) return new RegExp(`^${escaped}$`, 'i');
  return new RegExp(pattern.includes('://') ? `^${escaped}/?$` : escaped, 'i');
}

function toBase64Utf8(str: string) {
  const bytes = new TextEncoder().encode(String(str ?? ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** Mocked, blocked and changed requests, and the extra headers of a tab. */
export class NetworkRoutes {
  private readonly session: CdpSession;
  private readonly networkRoutes = new Map<number, Route[]>();
  readonly extraHttpHeaders = new Map<number, Record<string, string>>();
  private routeCounter = 0;

  constructor(session: CdpSession) {
    this.session = session;
    session.onTabEvent((tabId, method, params) => {
      if (method !== 'Fetch.requestPaused') return;
      this.handleFetchPaused(tabId, params as unknown as PausedRequest).catch(() => {});
    });
    // Interception ends with the debugger session.
    session.onAttach(async (tabId) => {
      if (!this.networkRoutes.get(tabId)?.length) return;
      await chrome.debugger
        .sendCommand({ tabId }, 'Fetch.enable', { patterns: [{ urlPattern: '*' }] })
        .catch(() => {});
    });
    session.onTabClosed((tabId) => {
      this.networkRoutes.delete(tabId);
      this.extraHttpHeaders.delete(tabId);
    });
  }

  private async handleFetchPaused(tabId: number, params: PausedRequest) {
    const requestId = params.requestId;
    const req = params.request || {};
    const routes = this.networkRoutes.get(tabId) || [];

    const matched = routes.find((r) => {
      if (r.method && r.method.toUpperCase() !== (req.method || 'GET').toUpperCase()) {
        return false;
      }
      return r.regex.test(req.url || '');
    });

    if (!matched) {
      await chrome.debugger.sendCommand({ tabId }, 'Fetch.continueRequest', { requestId }).catch(() => {});
      return;
    }

    matched.hitCount++;
    if (matched.delayMs > 0) {
      await new Promise((r) => setTimeout(r, Math.min(matched.delayMs, 10000)));
    }

    if (matched.action === 'abort') {
      await chrome.debugger
        .sendCommand({ tabId }, 'Fetch.failRequest', {
          requestId,
          errorReason: matched.errorReason || 'Failed',
        })
        .catch(() => {});
      return;
    }

    if (matched.action === 'modify_headers') {
      const merged = { ...(req.headers || {}), ...(matched.headers || {}) };
      const headersArr = Object.entries(merged).map(([name, value]) => ({
        name,
        value: String(value),
      }));
      await chrome.debugger
        .sendCommand({ tabId }, 'Fetch.continueRequest', {
          requestId,
          headers: headersArr,
        })
        .catch(() => {});
      return;
    }

    // default 'fulfill'
    const rawBody =
      typeof matched.body === 'object' && matched.body !== null
        ? JSON.stringify(matched.body)
        : String(matched.body ?? '');
    const defaultContentType =
      typeof matched.body === 'object' && matched.body !== null ? 'application/json' : 'text/plain; charset=utf-8';

    const respHeadersObj = {
      'Content-Type': defaultContentType,
      'Access-Control-Allow-Origin': '*',
      ...(matched.headers || {}),
    };
    const responseHeaders = Object.entries(respHeadersObj).map(([name, value]) => ({
      name,
      value: String(value),
    }));

    await chrome.debugger
      .sendCommand({ tabId }, 'Fetch.fulfillRequest', {
        requestId,
        responseCode: Number(matched.status || 200),
        responseHeaders,
        body: toBase64Utf8(rawBody),
      })
      .catch(() => {});
  }

  async addNetworkRoute(tabId: number, routeConfig: RouteConfig) {
    // A mocked answer may be a script.
    await beforeAgentCode(tabId);
    const routeId = `route_${++this.routeCounter}`;
    const route: Route = {
      id: routeId,
      urlPattern: routeConfig.urlPattern || '*',
      regex: globToRegex(routeConfig.urlPattern || '*'),
      method: routeConfig.method || null,
      action: routeConfig.routeAction || routeConfig.action || 'fulfill',
      status: routeConfig.status || 200,
      headers: routeConfig.headers || {},
      body: routeConfig.body ?? '',
      errorReason: routeConfig.errorReason || 'Failed',
      delayMs: Number(routeConfig.delayMs || 0),
      hitCount: 0,
    };

    const routes = this.networkRoutes.get(tabId) || [];
    routes.push(route);
    this.networkRoutes.set(tabId, routes);

    await this.session.sendCommand(tabId, 'Fetch.enable', {
      patterns: [{ urlPattern: '*' }],
    });

    return {
      routeId: route.id,
      urlPattern: route.urlPattern,
      action: route.action,
      activeRoutes: routes.length,
    };
  }

  listNetworkRoutes(tabId: number) {
    const routes = this.networkRoutes.get(tabId) || [];
    return routes.map(({ regex: _r, ...rest }) => rest);
  }

  async removeNetworkRoute(tabId: number, routeId: string | null = null) {
    if (this.networkRoutes.get(tabId)?.length) await noteAgentCode(tabId);
    if (!routeId) {
      this.networkRoutes.delete(tabId);
      if (this.session.attachedTabs.has(tabId)) {
        await this.session.sendCommand(tabId, 'Fetch.disable', {}).catch(() => {});
      }
      return { removed: 'all', remaining: 0 };
    }
    const routes = this.networkRoutes.get(tabId) || [];
    const next = routes.filter((r) => r.id !== routeId);
    if (next.length === routes.length) throw new Error(`Route '${routeId}' not found on tab ${tabId}`);
    this.networkRoutes.set(tabId, next);
    if (next.length === 0 && this.session.attachedTabs.has(tabId)) {
      await this.session.sendCommand(tabId, 'Fetch.disable', {}).catch(() => {});
    }
    return { removed: routeId, remaining: next.length };
  }

  async setExtraHttpHeaders(tabId: number, headers: Record<string, unknown> = {}, { injectTraceparent = false } = {}) {
    await this.session.ensureAttached(tabId);
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers || {})) {
      if (k && v !== undefined && v !== null) cleanHeaders[String(k)] = String(v);
    }
    let traceparent: string | undefined = cleanHeaders.traceparent;
    if (injectTraceparent && !traceparent) {
      const randHex = (len: number) =>
        Array.from({ length: len }, () => Math.floor(Math.random() * 16).toString(16)).join('');
      traceparent = `00-${randHex(32)}-${randHex(16)}-01`;
      cleanHeaders.traceparent = traceparent;
    }
    await this.session.sendCommand(tabId, 'Network.setExtraHTTPHeaders', { headers: cleanHeaders });
    if (Object.keys(cleanHeaders).length === 0) {
      this.extraHttpHeaders.delete(tabId);
    } else {
      this.extraHttpHeaders.set(tabId, cleanHeaders);
    }
    return { tabId, headers: redactHeaders(cleanHeaders), traceparent };
  }
}
