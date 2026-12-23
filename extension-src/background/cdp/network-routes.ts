import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { beforeAgentCode, noteAgentCode } from '../page-marks.ts';
import { siteOf } from '../security/address.ts';
import { siteInTab } from './on-site.ts';
import { redactHeaders } from './secrets.ts';
import type { CdpSession } from './session.ts';

interface Route {
  id: string;
  /** It answers for the pages of this site only. */
  site: string;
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
  /** Why Chrome did not let this route answer the last time. */
  refused?: string;
}

type RouteConfig = Omit<Partial<ToolArgs<'network_intercept'>>, 'action' | 'tabId'> & { action?: string };

interface PausedRequest {
  requestId: string;
  resourceType?: string;
  request?: { url?: string; method?: string; headers?: Record<string, string> };
}

/** Without an asterisk a full address means itself, and a piece of an address every address that contains it. */
function globToRegex(pattern: string) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  if (pattern.includes('*')) return new RegExp(`^${escaped}$`, 'i');
  return new RegExp(pattern.includes('://') ? `^${escaped}/?$` : escaped, 'i');
}

/** Of two headers with one name, in whatever case, the later one stays. */
const mergeHeaders = (...all: Record<string, unknown>[]) => [
  ...new Map(all.flatMap((headers) => Object.entries(headers)).map(([name, value]) => [name.toLowerCase(), { name, value: String(value) }])).values(),
];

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
  /**
   * Added request by request: what Chrome is told to send with every request goes to the next site too.
   * shortcut: the handshake of a WebSocket does not get them, Chrome does not hold it. Another way when somebody needs it.
   */
  readonly extraHttpHeaders = new Map<number, { site: string; headers: Record<string, string>; refused?: string }>();
  private routeCounter = 0;

  constructor(session: CdpSession) {
    this.session = session;
    session.onTabEvent((tabId, method, params) => {
      if (method !== 'Fetch.requestPaused') return;
      this.handleFetchPaused(tabId, params as unknown as PausedRequest).catch(() => {});
    });
    session.held.register('network mocks', this.networkRoutes);
    session.held.register('extra headers', this.extraHttpHeaders);
  }

  /** A request that Chrome refuses to answer this way would wait for ever, so it ends as failed. */
  private async answer(tabId: number, by: { refused?: string }, method: string, params: { requestId: string } & Record<string, unknown>) {
    try {
      await chrome.debugger.sendCommand({ tabId }, method, params);
      delete by.refused;
    } catch (err) {
      const isWaiting = await chrome.debugger.sendCommand({ tabId }, 'Fetch.failRequest', { requestId: params.requestId, errorReason: 'Failed' }).then(() => true, () => false);
      // The page may have given the request up meanwhile: then Chrome takes no answer at all, and the rule is not to blame.
      if (isWaiting) by.refused = err instanceof Error ? err.message : String(err);
    }
  }

  private async handleFetchPaused(tabId: number, params: PausedRequest) {
    const requestId = params.requestId;
    const req = params.request || {};
    // A document is the next page itself, everything else belongs to the page that is open.
    const site = params.resourceType === 'Document' ? siteOf(req.url) : await siteInTab(tabId).catch(() => null);
    const extra = this.extraHttpHeaders.get(tabId);
    const added = extra?.site === site ? extra?.headers : undefined;

    const matched = (this.networkRoutes.get(tabId) || []).findLast((r) => {
      if (r.site !== site) return false;
      if (r.method && r.method.toUpperCase() !== (req.method || 'GET').toUpperCase()) {
        return false;
      }
      return r.regex.test(req.url || '');
    });

    if (!matched) {
      if (extra && added) await this.answer(tabId, extra, 'Fetch.continueRequest', { requestId, headers: mergeHeaders(req.headers || {}, added) });
      else await chrome.debugger.sendCommand({ tabId }, 'Fetch.continueRequest', { requestId }).catch(() => {});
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
      await this.answer(tabId, matched, 'Fetch.continueRequest', { requestId, headers: mergeHeaders(req.headers || {}, added || {}, matched.headers) });
      return;
    }

    // default 'fulfill'
    const rawBody =
      typeof matched.body === 'object' && matched.body !== null
        ? JSON.stringify(matched.body)
        : String(matched.body ?? '');
    const defaultContentType =
      typeof matched.body === 'object' && matched.body !== null ? 'application/json' : 'text/plain; charset=utf-8';

    await this.answer(tabId, matched, 'Fetch.fulfillRequest', {
      requestId,
      responseCode: Number(matched.status || 200),
      responseHeaders: mergeHeaders({ 'Content-Type': defaultContentType, 'Access-Control-Allow-Origin': '*' }, matched.headers),
      body: toBase64Utf8(rawBody),
    });
  }

  async addNetworkRoute(tabId: number, routeConfig: RouteConfig) {
    // A mocked answer may be a script.
    await beforeAgentCode(tabId);
    const routeId = `route_${++this.routeCounter}`;
    const route: Route = {
      id: routeId,
      site: await siteInTab(tabId),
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

    // First, or a route that Chrome has not taken would be listed.
    await this.holdRequests(tabId);
    const routes = this.networkRoutes.get(tabId) || [];
    routes.push(route);
    this.networkRoutes.set(tabId, routes);

    return {
      routeId: route.id,
      site: route.site,
      urlPattern: route.urlPattern,
      action: route.action,
      activeRoutes: routes.length,
    };
  }

  private async holdRequests(tabId: number) {
    await this.session.sendCommand(tabId, 'Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  }

  private async letRequestsGo(tabId: number) {
    if (this.networkRoutes.has(tabId) || this.extraHttpHeaders.has(tabId) || !this.session.attachedTabs.has(tabId)) return;
    await this.session.sendCommand(tabId, 'Fetch.disable', {}).catch(() => {});
  }

  listNetworkRoutes(tabId: number) {
    const routes = this.networkRoutes.get(tabId) || [];
    return routes.map(({ regex: _r, ...rest }) => rest);
  }

  async removeNetworkRoute(tabId: number, routeId: string | null = null) {
    const routes = this.networkRoutes.get(tabId) || [];
    const next = routeId ? routes.filter((r) => r.id !== routeId) : [];
    if (routeId && next.length === routes.length) throw new Error(`Route '${routeId}' not found on tab ${tabId}`);
    if (routes.length > 0) await noteAgentCode(tabId);
    if (next.length > 0) {
      this.networkRoutes.set(tabId, next);
    } else {
      this.networkRoutes.delete(tabId);
      await this.letRequestsGo(tabId);
    }
    return { removed: routeId || 'all', remaining: next.length };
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
    const site = await siteInTab(tabId);
    if (Object.keys(cleanHeaders).length === 0) {
      this.extraHttpHeaders.delete(tabId);
      await this.letRequestsGo(tabId);
    } else {
      await this.holdRequests(tabId);
      this.extraHttpHeaders.set(tabId, { site, headers: cleanHeaders });
    }
    return { tabId, site, headers: redactHeaders(cleanHeaders), traceparent };
  }
}
