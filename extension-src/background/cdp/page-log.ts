import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { VERSION } from '../../../protocol/version.ts';
import { NsmError } from '../../../protocol/errors.ts';
import { REDACTED } from '../../shared/sensitive.ts';
import { holdsSecret } from '../page-marks.ts';
import type { CdpParams, CdpSession } from './session.ts';

const MAX_BUFFER_SIZE = 1000;
const JWT_VALUE_RE = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;

export interface ConsoleEntry {
  timestamp: number;
  level: string;
  text: string;
  url: string;
  lineNumber?: number;
  columnNumber?: number;
}

type Headers = Record<string, string>;

export interface NetworkEntry {
  requestId: string;
  url: string;
  method: string;
  resourceType: string;
  requestHeaders: Headers;
  postData?: string;
  timestamp: number;
  startedDateTime: string;
  status: number | null;
  statusText: string;
  mimeType: string;
  responseHeaders: Headers;
  encodedDataLength: number;
  durationMs: number | null;
  failed: boolean;
  errorText: string;
}

interface ConsoleEvent {
  timestamp?: number;
  type?: string;
  args?: { value?: unknown; description?: string; type?: string }[];
  stackTrace?: { callFrames?: { url?: string; lineNumber?: number }[] };
}
interface ExceptionEvent {
  timestamp?: number;
  exceptionDetails?: {
    text?: string;
    url?: string;
    lineNumber?: number;
    columnNumber?: number;
    exception?: { description?: string };
  };
}
interface RequestEvent {
  type?: string;
  request?: { url?: string; method?: string; headers?: Headers; postData?: string };
}
interface ResponseInfo {
  status: number;
  statusText?: string;
  mimeType?: string;
  headers?: Headers;
}

function domainOf(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** Console and network activity of every attached tab. */
export class PageLog {
  private readonly session: CdpSession;
  private readonly consoleBuffers = new Map<number, ConsoleEntry[]>();
  private readonly networkBuffers = new Map<number, NetworkEntry[]>();
  private readonly networkById = new Map<number, Map<string, NetworkEntry>>();
  private readonly inFlightRequests = new Map<number, Set<string>>();
  private readonly lastMainDomain = new Map<number, string>();
  private readonly preserveLogTabs = new Set<number>();
  /** Sent while the page held a secret, so it may be in them; known longer than the entries, which a tool can clear. */
  private readonly withheld = new Map<number, Set<string>>();

  constructor(session: CdpSession) {
    this.session = session;
    session.onTabEvent((tabId, method, params) => this.handleEvent(tabId, method, params));
    session.onDetached((tabId) => this.inFlightRequests.delete(tabId));
    session.onTabClosed((tabId) => {
      this.consoleBuffers.delete(tabId);
      this.networkBuffers.delete(tabId);
      this.networkById.delete(tabId);
      this.inFlightRequests.delete(tabId);
      this.lastMainDomain.delete(tabId);
      this.preserveLogTabs.delete(tabId);
      this.withheld.delete(tabId);
    });
  }

  private pushConsole(tabId: number, entry: ConsoleEntry) {
    if (holdsSecret(tabId)) Object.assign(entry, { text: REDACTED, url: '' });
    const buf = this.consoleBuffers.get(tabId) || [];
    buf.push(entry);
    if (buf.length > MAX_BUFFER_SIZE) buf.shift();
    this.consoleBuffers.set(tabId, buf);
  }

  private setPreserveLog(tabId: number, preserveLog: boolean | undefined) {
    if (typeof preserveLog !== 'boolean') return;
    if (preserveLog) this.preserveLogTabs.add(tabId);
    else this.preserveLogTabs.delete(tabId);
  }

  private handleEvent(tabId: number, method: string, params: CdpParams) {
    if (method === 'Page.frameNavigated') {
      const { frame } = params as { frame?: { url: string; parentId?: string } };
      if (!frame || frame.parentId) return;
      const newDomain = domainOf(frame.url);
      const prevDomain = this.lastMainDomain.get(tabId);
      if (prevDomain && newDomain && prevDomain !== newDomain && !this.preserveLogTabs.has(tabId)) {
        this.consoleBuffers.set(tabId, []);
        this.networkBuffers.set(tabId, []);
        this.networkById.set(tabId, new Map());
        this.inFlightRequests.set(tabId, new Set());
      }
      if (newDomain) this.lastMainDomain.set(tabId, newDomain);
      return;
    }

    if (method === 'Runtime.consoleAPICalled') {
      const event = params as ConsoleEvent;
      const text = (event.args || [])
        .map((arg) => {
          if (arg.value !== undefined) {
            return typeof arg.value === 'object' ? JSON.stringify(arg.value) : String(arg.value);
          }
          return arg.description || arg.type || '';
        })
        .join(' ');

      const topFrame = event.stackTrace?.callFrames?.[0];
      this.pushConsole(tabId, {
        timestamp: event.timestamp || Date.now(),
        level: event.type || 'log',
        text,
        url: topFrame?.url || '',
        lineNumber: topFrame?.lineNumber,
      });
      return;
    }

    if (method === 'Runtime.exceptionThrown') {
      const event = params as ExceptionEvent;
      const details = event.exceptionDetails || {};
      const desc = details.exception?.description || details.text || 'Uncaught exception';
      this.pushConsole(tabId, {
        timestamp: event.timestamp || Date.now(),
        level: 'error',
        text: desc,
        url: details.url || '',
        lineNumber: details.lineNumber,
        columnNumber: details.columnNumber,
      });
      return;
    }

    const { requestId } = params as { requestId: string };

    if (method === 'Network.requestWillBeSent') {
      const { request, type } = params as RequestEvent;
      let buf = this.networkBuffers.get(tabId);
      let map = this.networkById.get(tabId);
      let inflight = this.inFlightRequests.get(tabId);
      if (!buf) {
        buf = [];
        this.networkBuffers.set(tabId, buf);
      }
      if (!map) {
        map = new Map();
        this.networkById.set(tabId, map);
      }
      if (!inflight) {
        inflight = new Set();
        this.inFlightRequests.set(tabId, inflight);
      }

      inflight.add(requestId);

      const entry: NetworkEntry = {
        requestId,
        url: request?.url || '',
        method: request?.method || 'GET',
        resourceType: type || 'Other',
        requestHeaders: request?.headers || {},
        postData: request?.postData ? String(request.postData).slice(0, 4096) : undefined,
        timestamp: Date.now(),
        startedDateTime: new Date().toISOString(),
        status: null,
        statusText: '',
        mimeType: '',
        responseHeaders: {},
        encodedDataLength: 0,
        durationMs: null,
        failed: false,
        errorText: '',
      };
      if (holdsSecret(tabId)) {
        const ids = this.withheld.get(tabId) || new Set();
        this.withheld.set(tabId, ids.add(requestId));
        const origin = URL.canParse(entry.url) ? new URL(entry.url).origin : '';
        Object.assign(entry, { url: `${origin}/${REDACTED}`, requestHeaders: {}, postData: undefined });
      }
      buf.push(entry);
      map.set(requestId, entry);
      if (buf.length > MAX_BUFFER_SIZE) {
        const oldest = buf.shift();
        if (oldest) map.delete(oldest.requestId);
      }
      return;
    }

    if (method === 'Network.responseReceived') {
      const map = this.networkById.get(tabId);
      const entry = map && map.get(requestId);
      const { response } = params as { response?: ResponseInfo };
      if (entry && response) {
        entry.status = response.status;
        entry.statusText = response.statusText || '';
        entry.mimeType = response.mimeType || '';
        entry.responseHeaders = (!this.withheld.get(tabId)?.has(requestId) && response.headers) || {};
        entry.durationMs = Date.now() - entry.timestamp;
      }
      return;
    }

    if (method === 'Network.loadingFinished') {
      this.inFlightRequests.get(tabId)?.delete(requestId);
      const map = this.networkById.get(tabId);
      const entry = map && map.get(requestId);
      if (entry) {
        entry.encodedDataLength = (params as { encodedDataLength?: number }).encodedDataLength || 0;
        entry.durationMs = Date.now() - entry.timestamp;
      }
      return;
    }

    if (method === 'Network.loadingFailed') {
      this.inFlightRequests.get(tabId)?.delete(requestId);
      const map = this.networkById.get(tabId);
      const entry = map && map.get(requestId);
      if (entry) {
        entry.failed = true;
        entry.errorText = (params as { errorText?: string }).errorText || 'Failed';
        entry.durationMs = Date.now() - entry.timestamp;
      }
    }
  }

  async getNetworkResponseBody(tabId: number, requestId: string, { maxChars = 25000 } = {}) {
    if (this.withheld.get(tabId)?.has(requestId)) {
      throw new NsmError('SECURITY_BLOCKED', 'SecurityBlockedError: This request was sent while the page held a value the person typed, so it stays closed.');
    }
    await this.session.ensureAttached(tabId);
    const map = this.networkById.get(tabId);
    const meta = map?.get(requestId) || null;
    const res = await this.session.sendCommand<{ body?: string; base64Encoded?: boolean }>(
      tabId,
      'Network.getResponseBody',
      { requestId }
    );
    let body = res?.body || '';
    if (res?.base64Encoded && !String(meta?.mimeType || '').includes('text') && !String(meta?.mimeType || '').includes('json')) {
      return {
        requestId,
        base64Encoded: true,
        mimeType: meta?.mimeType || 'application/octet-stream',
        byteLength: Math.floor((body.length * 3) / 4),
        bodyPreview: body.slice(0, 1024),
        meta,
      };
    }
    if (res?.base64Encoded) {
      try {
        body = atob(body);
      } catch {}
    }
    body = body.replace(JWT_VALUE_RE, '[REDACTED_JWT]');
    const truncated = body.length > maxChars;
    return {
      requestId,
      url: meta?.url || '',
      method: meta?.method || '',
      status: meta?.status ?? null,
      mimeType: meta?.mimeType || '',
      requestHeaders: meta?.requestHeaders || {},
      responseHeaders: meta?.responseHeaders || {},
      postData: meta?.postData,
      truncated,
      body: truncated ? body.slice(0, maxChars) + '\n...[truncated]' : body,
    };
  }

  exportHar(tabId: number, { urlPattern }: { urlPattern?: string } = {}) {
    const entries = this.getNetworkRequests(tabId, { urlPattern, limit: MAX_BUFFER_SIZE }).map((r) => ({
      startedDateTime: r.startedDateTime || new Date(r.timestamp).toISOString(),
      time: r.durationMs ?? 0,
      request: {
        method: r.method,
        url: r.url,
        httpVersion: 'HTTP/1.1',
        headers: Object.entries(r.requestHeaders || {}).map(([name, value]) => ({ name, value: String(value) })),
        queryString: [],
        headersSize: -1,
        bodySize: r.postData ? r.postData.length : 0,
      },
      response: {
        status: r.status || 0,
        statusText: r.statusText || '',
        httpVersion: 'HTTP/1.1',
        headers: Object.entries(r.responseHeaders || {}).map(([name, value]) => ({ name, value: String(value) })),
        content: {
          size: r.encodedDataLength || 0,
          mimeType: r.mimeType || 'application/octet-stream',
        },
        headersSize: -1,
        bodySize: r.encodedDataLength || 0,
      },
      cache: {},
      timings: { send: 0, wait: r.durationMs ?? 0, receive: 0 },
    }));

    return {
      log: {
        version: '1.2',
        creator: { name: 'Not Simple MCP', version: VERSION },
        entries,
      },
    };
  }

  getInFlightCount(tabId: number) {
    return this.inFlightRequests.get(tabId)?.size || 0;
  }

  wipe(
    tabId: number,
    { clearConsole = true, clearNetwork = true, preserveLog }: Partial<ToolArgs<'wipe_logs'>> = {}
  ) {
    const consoleCleared = clearConsole ? (this.consoleBuffers.get(tabId)?.length || 0) : 0;
    const networkCleared = clearNetwork ? (this.networkBuffers.get(tabId)?.length || 0) : 0;
    if (clearConsole) this.consoleBuffers.set(tabId, []);
    if (clearNetwork) {
      this.networkBuffers.set(tabId, []);
      this.networkById.set(tabId, new Map());
    }
    this.setPreserveLog(tabId, preserveLog);
    return {
      tabId,
      consoleCleared,
      networkCleared,
      preserveLog: this.preserveLogTabs.has(tabId),
    };
  }

  getConsoleMessages(tabId: number, { pattern, onlyErrors = false, clear = false, preserveLog, limit = 100 }: Partial<ToolArgs<'read_console_messages'>> = {}) {
    this.setPreserveLog(tabId, preserveLog);
    const buf = this.consoleBuffers.get(tabId) || [];
    let filtered = buf;

    if (onlyErrors) {
      filtered = filtered.filter((m) => m.level === 'error' || m.level === 'warning');
    }
    if (pattern) {
      try {
        const re = new RegExp(pattern, 'i');
        filtered = filtered.filter((m) => re.test(m.text) || re.test(m.url));
      } catch {
        const lower = String(pattern).toLowerCase();
        filtered = filtered.filter((m) => m.text.toLowerCase().includes(lower));
      }
    }

    const result = filtered.slice(-limit);
    if (clear) {
      this.consoleBuffers.set(tabId, []);
    }
    return result;
  }

  getNetworkRequests(tabId: number, { urlPattern, clear = false, preserveLog, limit = 100 }: Partial<ToolArgs<'read_network_requests'>> = {}) {
    this.setPreserveLog(tabId, preserveLog);
    const buf = this.networkBuffers.get(tabId) || [];
    let filtered = buf;

    if (urlPattern) {
      const lower = String(urlPattern).toLowerCase();
      filtered = filtered.filter((r) => r.url.toLowerCase().includes(lower));
    }

    const result = filtered.slice(-limit);
    if (clear) {
      this.networkBuffers.set(tabId, []);
      this.networkById.set(tabId, new Map());
    }
    return result;
  }
}
