import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { VERSION } from '../../../protocol/version.ts';
import { NsmError } from '../../../protocol/errors.ts';
import { REDACTED } from '../../shared/sensitive.ts';
import { holdsSecret } from '../page-marks.ts';
import { containsPattern } from '../url-pattern.ts';
import { showValue, type RemoteObject } from './remote-object.ts';
import { redactHeaders, redactSecrets } from './secrets.ts';
import type { CdpParams, CdpSession } from './session.ts';

const MAX_BUFFER_SIZE = 1000;
const MAX_MESSAGE_CHARS = 10_000;
const MAX_POST_CHARS = 4096;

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
  /** `postData` is only the beginning, or missing because Chrome found it too long for the event. */
  postDataTruncated?: true;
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
  webSocket?: { open: boolean; sent: number; received: number };
}

interface ConsoleEvent {
  timestamp?: number;
  type?: string;
  args?: RemoteObject[];
  stackTrace?: { callFrames?: { url?: string; lineNumber?: number }[] };
}
interface ExceptionEvent {
  timestamp?: number;
  exceptionDetails?: {
    text?: string;
    url?: string;
    lineNumber?: number;
    columnNumber?: number;
    exception?: RemoteObject;
  };
}
interface RequestEvent {
  type?: string;
  request?: { url?: string; method?: string; headers?: Headers; postData?: string; hasPostData?: boolean };
  /** The answer to the request before this one: both have the same id. */
  redirectResponse?: ResponseInfo;
}
interface ResponseInfo {
  status: number;
  statusText?: string;
  mimeType?: string;
  headers?: Headers;
  encodedDataLength?: number;
}

/** An address as it is written down: without secrets and without the content of a data: address. */
const cleanUrl = (url = '') => (url.startsWith('data:') && url.length > 200 ? `${url.slice(0, 200)}…` : redactSecrets(url));

/** Control characters, without those that stand between messages or colour a log, and the first byte of MessagePack. */
const NOT_TEXT_RE = /^[\x80-\x9f]|[\0-\x08\x0e-\x1a]/;
/** Nothing in it says what is a secret, so the content stays closed. */
const notText = (bytes: number) => `[not text, ${bytes} bytes]`;
const bytesIn = (base64: string) => (base64.length * 3) / 4 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);

/** What was sent, without secrets. Chrome gives a body that is not UTF-8 with a character for every byte. */
const cleanSent = (sent: string, maxChars = sent.length) =>
  NOT_TEXT_RE.test(sent) ? notText(/[^\0-\xff]/.test(sent) ? new Blob([sent]).size : sent.length) : redactSecrets(sent.slice(0, maxChars));

/** `read_network_body` knows only the last address of a chain of redirects. */
export const isRedirect = ({ status }: NetworkEntry) => status !== null && status >= 300 && status < 400 && status !== 304;

/** A text body that Chrome gives as bytes, in the charset of the answer. */
function decodeText(base64: string, headers: Headers = {}): string {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const [, type] = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type') ?? [];
  const charset = /charset="?([^\s;"]+)/i.exec(String(type))?.[1];
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    // Not a charset the browser knows.
    return new TextDecoder().decode(bytes);
  }
}

/** The last `limit` of what was found, and what the answer has to say about the rest. `kept` is the size of the log. */
function lastOf<T>(found: T[], limit: number, kept: number): [shown: T[], about: { count: number; total?: number; truncated?: string }] {
  const shown = found.slice(-limit);
  const isCut = shown.length < found.length;
  const missing = [
    ...(isCut ? [`the last ${shown.length} of ${found.length}: pass limit or a filter for the others`] : []),
    ...(kept === MAX_BUFFER_SIZE ? [`the log keeps only the last ${MAX_BUFFER_SIZE}, older ones are gone`] : []),
  ];
  return [shown, { count: shown.length, ...(isCut ? { total: found.length } : {}), ...(missing.length ? { truncated: missing.join('; ') } : {}) }];
}

const cut = (text: string, maxChars: number) =>
  text.length > maxChars ? `${text.slice(0, maxChars)}\n...[truncated, ${text.length} characters in all]` : text;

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
  /** Requests sent on a site nobody has allowed or that is closed; outlives log clearing so read_network_body stays closed too. */
  private readonly closedRequests = new Map<number, Set<string>>();
  private readonly currentUrl = new Map<number, string>();
  private readonly mainFrameId = new Map<number, string>();
  private readonly entryPage = new WeakMap<ConsoleEntry | NetworkEntry, string>();
  private readonly requestPage = new Map<number, Map<string, string>>();
  private readonly pendingChecks = new Map<number, Promise<void>>();
  private readonly recordingSince = new Map<number, number>();

  constructor(session: CdpSession) {
    this.session = session;
    session.onTabEvent((tabId, method, params) => this.handleEvent(tabId, method, params));
    session.onDetached((tabId) => {
      this.inFlightRequests.delete(tabId);
      this.recordingSince.delete(tabId);
    });
    session.onTabClosed((tabId) => {
      this.consoleBuffers.delete(tabId);
      this.networkBuffers.delete(tabId);
      this.networkById.delete(tabId);
      this.inFlightRequests.delete(tabId);
      this.lastMainDomain.delete(tabId);
      this.preserveLogTabs.delete(tabId);
      this.withheld.delete(tabId);
      this.closedRequests.delete(tabId);
      this.currentUrl.delete(tabId);
      this.mainFrameId.delete(tabId);
      this.requestPage.delete(tabId);
      this.pendingChecks.delete(tabId);
      this.recordingSince.delete(tabId);
    });
  }

  /** Console and network are recorded only while the debugger is attached: an empty log must not look like a silent page. */
  async startRecording(tabId: number) {
    await this.session.ensureAttached(tabId);
    await this.pendingChecks.get(tabId);
    if (!this.currentUrl.has(tabId)) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab?.url) this.currentUrl.set(tabId, tab.url);
    }
    const since = this.recordingSince.get(tabId);
    if (since) return { recordingSince: new Date(since).toISOString() };
    const now = Date.now();
    this.recordingSince.set(tabId, now);
    return {
      recordingSince: new Date(now).toISOString(),
      note: 'Recording started with this call. What the page did before it may be missing: reload the page or repeat the action, then read again.',
    };
  }

  private pushConsole(tabId: number, entry: ConsoleEntry) {
    if (holdsSecret(tabId)) Object.assign(entry, { text: REDACTED, url: '' });
    const pageUrl = this.currentUrl.get(tabId);
    if (pageUrl) this.entryPage.set(entry, pageUrl);
    const buf = this.consoleBuffers.get(tabId) || [];
    const extra = entry.text.length - MAX_MESSAGE_CHARS;
    entry.text = redactSecrets(entry.text.slice(0, MAX_MESSAGE_CHARS)) + (extra > 0 ? ` [${extra} more characters]` : '');
    entry.url = cleanUrl(entry.url);
    buf.push(entry);
    if (buf.length > MAX_BUFFER_SIZE) buf.shift();
    this.consoleBuffers.set(tabId, buf);
  }

  private headersOf(tabId: number, requestId: string, headers?: Headers) {
    return this.withheld.get(tabId)?.has(requestId) ? {} : redactHeaders(headers);
  }

  private takeResponse(tabId: number, entry: NetworkEntry, response: ResponseInfo) {
    entry.status = response.status;
    entry.statusText = response.statusText || '';
    entry.mimeType = response.mimeType || '';
    entry.responseHeaders = this.headersOf(tabId, entry.requestId, response.headers);
    entry.durationMs = Date.now() - entry.timestamp;
  }

  private setPreserveLog(tabId: number, preserveLog: boolean | undefined) {
    if (typeof preserveLog !== 'boolean') return;
    if (preserveLog) this.preserveLogTabs.add(tabId);
    else this.preserveLogTabs.delete(tabId);
  }

  /** Queues a check for the page the tab has just left, in order, so reads wait for it. */
  private checkLeft(tabId: number, url: string) {
    const prev = this.pendingChecks.get(tabId) ?? Promise.resolve();
    const next = prev.then(() => this.forgetClosed(tabId, url)).catch(() => {});
    this.pendingChecks.set(tabId, next);
  }

  /** Nobody has allowed the site the tab was on: what it said and sent is not for the agent, even with preserveLog. */
  private async forgetClosed(tabId: number, url: string) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || !this.session.closedSite({ ...tab, url })) return;
    const keep = <T extends ConsoleEntry | NetworkEntry>(entries: T[] | undefined) =>
      (entries ?? []).filter((e) => this.entryPage.get(e) !== url);
    this.consoleBuffers.set(tabId, keep(this.consoleBuffers.get(tabId)));
    this.networkBuffers.set(tabId, keep(this.networkBuffers.get(tabId)));
    const byId = this.networkById.get(tabId);
    if (byId) {
      for (const [id, e] of byId) if (this.entryPage.get(e) === url) byId.delete(id);
    }
    const reqPages = this.requestPage.get(tabId);
    if (reqPages) {
      const closed = this.closedRequests.get(tabId) ?? new Set<string>();
      for (const [id, pageUrl] of reqPages) {
        if (pageUrl === url) {
          closed.add(id);
          reqPages.delete(id);
        }
      }
      if (closed.size) this.closedRequests.set(tabId, closed);
    }
  }

  private onMainFrameUrl(tabId: number, nextUrl: string, documentChanged: boolean) {
    const prevUrl = this.currentUrl.get(tabId);
    this.currentUrl.set(tabId, nextUrl);
    if (prevUrl && prevUrl !== nextUrl) this.checkLeft(tabId, prevUrl);
    if (!documentChanged) return;
    const newDomain = domainOf(nextUrl);
    const prevDomain = this.lastMainDomain.get(tabId);
    if (prevDomain && prevDomain !== newDomain && !this.preserveLogTabs.has(tabId)) {
      this.consoleBuffers.set(tabId, []);
      this.networkBuffers.set(tabId, []);
      this.networkById.set(tabId, new Map());
      this.inFlightRequests.set(tabId, new Set());
    }
    if (newDomain) this.lastMainDomain.set(tabId, newDomain);
    else this.lastMainDomain.delete(tabId);
  }

  private handleEvent(tabId: number, method: string, params: CdpParams) {
    if (method === 'Page.frameNavigated') {
      const { frame } = params as { frame?: { id?: string; url: string; parentId?: string } };
      if (!frame || frame.parentId) return;
      if (frame.id) this.mainFrameId.set(tabId, frame.id);
      this.onMainFrameUrl(tabId, frame.url, true);
      return;
    }
    if (method === 'Page.navigatedWithinDocument') {
      const { frameId, url } = params as { frameId?: string; url?: string };
      if (frameId && url && frameId === this.mainFrameId.get(tabId)) this.onMainFrameUrl(tabId, url, false);
      return;
    }

    if (method === 'Runtime.consoleAPICalled') {
      const event = params as ConsoleEvent;
      const text = (event.args || []).map(showValue).join(' ');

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
      const thrown = details.exception;
      const text = thrown?.subtype === 'error' && thrown.description;
      this.pushConsole(tabId, {
        timestamp: event.timestamp || Date.now(),
        level: 'error',
        text: text || [details.text || 'Uncaught exception', thrown && showValue(thrown)].filter(Boolean).join(' '),
        url: details.url || '',
        lineNumber: details.lineNumber,
        columnNumber: details.columnNumber,
      });
      return;
    }

    const { requestId } = params as { requestId: string };

    if (method === 'Network.requestWillBeSent' || method === 'Network.webSocketCreated') {
      const { request, type, redirectResponse } = params as RequestEvent;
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

      const redirected = map.get(requestId);
      if (redirected && redirectResponse) {
        this.takeResponse(tabId, redirected, redirectResponse);
        redirected.encodedDataLength = redirectResponse.encodedDataLength || 0;
      }
      const isSocket = method === 'Network.webSocketCreated';
      // A socket stays open for as long as the page lives: it does not keep the network busy.
      if (!isSocket) inflight.add(requestId);

      const sent = request?.postData ?? '';
      // A secret that is cut in two is recognised by its name, so the text is cut again after the check.
      const postData = cleanSent(sent, 2 * MAX_POST_CHARS);
      const postDataTruncated = postData.length > MAX_POST_CHARS || (sent.length > 2 * MAX_POST_CHARS && !NOT_TEXT_RE.test(sent)) || (!sent && request?.hasPostData);

      const entry: NetworkEntry = {
        requestId,
        url: cleanUrl(request?.url ?? (params as { url?: string }).url),
        method: request?.method || 'GET',
        resourceType: isSocket ? 'WebSocket' : type || 'Other',
        requestHeaders: redactHeaders(request?.headers),
        postData: postData.slice(0, MAX_POST_CHARS) || undefined,
        ...(postDataTruncated ? { postDataTruncated } : {}),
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
        ...(isSocket ? { webSocket: { open: true, sent: 0, received: 0 } } : {}),
      };
      if (holdsSecret(tabId)) {
        const ids = this.withheld.get(tabId) || new Set();
        this.withheld.set(tabId, ids.add(requestId));
        const origin = URL.canParse(entry.url) ? new URL(entry.url).origin : '';
        Object.assign(entry, { url: `${origin}/${REDACTED}`, requestHeaders: {}, postData: undefined, postDataTruncated: undefined });
      }
      const pageUrl =
        (method === 'Network.requestWillBeSent' && type === 'Document' && (params as { loaderId?: string }).loaderId === requestId && request?.url) ||
        this.currentUrl.get(tabId) ||
        (params as { documentURL?: string }).documentURL ||
        '';
      if (pageUrl) {
        this.entryPage.set(entry, pageUrl);
        let reqPages = this.requestPage.get(tabId);
        if (!reqPages) {
          reqPages = new Map();
          this.requestPage.set(tabId, reqPages);
        }
        reqPages.set(requestId, pageUrl);
        if (reqPages.size > MAX_BUFFER_SIZE * 2) {
          const first = reqPages.keys().next().value;
          if (first !== undefined) reqPages.delete(first);
        }
      }
      buf.push(entry);
      map.set(requestId, entry);
      if (buf.length > MAX_BUFFER_SIZE) {
        const oldest = buf.shift();
        if (oldest && map.get(oldest.requestId) === oldest) map.delete(oldest.requestId);
      }
      return;
    }

    const socketEntry = method.startsWith('Network.webSocket') ? this.networkById.get(tabId)?.get(requestId) : undefined;
    if (socketEntry?.webSocket) {
      if (method === 'Network.webSocketFrameSent') socketEntry.webSocket.sent++;
      if (method === 'Network.webSocketFrameReceived') socketEntry.webSocket.received++;
      if (method === 'Network.webSocketWillSendHandshakeRequest') {
        socketEntry.requestHeaders = this.headersOf(tabId, requestId, (params as RequestEvent).request?.headers);
      }
      if (method === 'Network.webSocketFrameError') {
        socketEntry.failed = true;
        socketEntry.errorText = (params as { errorMessage?: string }).errorMessage || 'Failed';
      }
      if (method === 'Network.webSocketClosed') {
        socketEntry.webSocket.open = false;
        socketEntry.durationMs = Date.now() - socketEntry.timestamp;
      }
    }

    if (method === 'Network.responseReceived' || method === 'Network.webSocketHandshakeResponseReceived') {
      const map = this.networkById.get(tabId);
      const entry = map && map.get(requestId);
      const { response } = params as { response?: ResponseInfo };
      if (entry && response) this.takeResponse(tabId, entry, response);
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

  /** All that a request has sent. Chrome gives it raw: it is cleaned here, as a whole, before anything cuts it. */
  private async wholePostData(tabId: number, { requestId, requestHeaders }: NetworkEntry) {
    try {
      const sent = await this.session.sendCommand<{ postData: string; base64Encoded?: boolean }>(tabId, 'Network.getRequestPostData', { requestId });
      const text = sent.base64Encoded ? decodeText(sent.postData, requestHeaders) : sent.postData;
      // The decoder puts this in place of bytes that are no letters.
      return sent.base64Encoded && text.includes('\ufffd') ? notText(bytesIn(sent.postData)) : cleanSent(text);
    } catch {
      return null;
    }
  }

  async getNetworkResponseBody(tabId: number, requestId: string, { maxChars = 25000 } = {}) {
    await this.pendingChecks.get(tabId);
    if (this.withheld.get(tabId)?.has(requestId)) {
      throw new NsmError('SECURITY_BLOCKED', 'SecurityBlockedError: This request was sent while the page held a value the person typed, so it stays closed.');
    }
    if (this.closedRequests.get(tabId)?.has(requestId)) {
      throw new NsmError('SECURITY_BLOCKED', 'SecurityBlockedError: This request was sent on a site that is not allowed, so it stays closed.');
    }
    const pageUrl = this.requestPage.get(tabId)?.get(requestId);
    if (pageUrl) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      const closed = tab && this.session.closedSite({ ...tab, url: pageUrl });
      if (closed) throw new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: ${closed}`);
    }
    await this.session.ensureAttached(tabId);
    const map = this.networkById.get(tabId);
    const meta = map?.get(requestId) || null;
    let bodyNote = '';
    const res = await this.session
      .sendCommand<{ body?: string; base64Encoded?: boolean }>(tabId, 'Network.getResponseBody', { requestId })
      .catch((err: Error) => {
        // A 204, a redirect, or a body Chrome has already dropped. What was sent and the headers are still known.
        if (!meta) throw err;
        bodyNote = `Chrome has no body for this request: ${err.message}`;
        return null;
      });
    const whole = meta?.postDataTruncated ? await this.wholePostData(tabId, meta) : null;
    const postData = whole ?? meta?.postData;
    let body = res?.body || '';
    if (res?.base64Encoded && !/text|json/.test(meta?.mimeType || '')) body = notText(bytesIn(body));
    else body = redactSecrets(res?.base64Encoded ? decodeText(body, meta?.responseHeaders) : body);
    return {
      requestId,
      url: meta?.url || '',
      method: meta?.method || '',
      status: meta?.status ?? null,
      mimeType: meta?.mimeType || '',
      requestHeaders: meta?.requestHeaders || {},
      responseHeaders: meta?.responseHeaders || {},
      postData: postData && cut(postData, maxChars),
      ...(meta?.postDataTruncated && whole === null ? { postDataTruncated: `At most the first ${MAX_POST_CHARS} characters: Chrome no longer has the rest` } : {}),
      truncated: body.length > maxChars,
      body: cut(body, maxChars),
      ...(bodyNote ? { bodyNote } : {}),
    };
  }

  exportHar(tabId: number, args: Partial<ToolArgs<'read_network_requests'>> = {}) {
    const { requests, ...about } = this.getNetworkRequests(tabId, { ...args, limit: args.limit || MAX_BUFFER_SIZE });
    const entries = requests.map((r) => ({
      startedDateTime: r.startedDateTime || new Date(r.timestamp).toISOString(),
      time: r.durationMs ?? 0,
      request: {
        method: r.method,
        url: r.url,
        httpVersion: 'HTTP/1.1',
        headers: Object.entries(r.requestHeaders || {}).map(([name, value]) => ({ name, value: String(value) })),
        queryString: [],
        headersSize: -1,
        bodySize: r.postDataTruncated ? -1 : r.postData?.length ?? 0,
        ...(r.postData || r.postDataTruncated
          ? {
              postData: {
                mimeType: Object.entries(r.requestHeaders).find(([name]) => name.toLowerCase() === 'content-type')?.[1] || '',
                text: r.postData || '',
                ...(r.postDataTruncated ? { comment: `At most the first ${MAX_POST_CHARS} characters${isRedirect(r) ? '' : ', read_network_body has all of it'}` } : {}),
              },
            }
          : {}),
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
        redirectURL: Object.entries(r.responseHeaders).find(([name]) => name.toLowerCase() === 'location')?.[1] || '',
        headersSize: -1,
        bodySize: r.encodedDataLength || 0,
      },
      cache: {},
      timings: { send: 0, wait: r.durationMs ?? 0, receive: 0 },
    }));

    return { ...about, har: { log: { version: '1.2', creator: { name: 'Not Simple MCP', version: VERSION }, entries } } };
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

    const [messages, about] = lastOf(filtered, limit, buf.length);
    if (clear) {
      this.consoleBuffers.set(tabId, []);
    }
    return { ...about, messages };
  }

  getNetworkRequests(tabId: number, { urlPattern, clear = false, preserveLog, limit = 100 }: Partial<ToolArgs<'read_network_requests'>> = {}) {
    this.setPreserveLog(tabId, preserveLog);
    const buf = this.networkBuffers.get(tabId) || [];
    let filtered = buf;

    if (urlPattern) filtered = filtered.filter((r) => containsPattern(r.url, urlPattern));

    const [requests, about] = lastOf(filtered, limit, buf.length);
    if (clear) {
      this.networkBuffers.set(tabId, []);
      this.networkById.set(tabId, new Map());
    }
    return { ...about, requests };
  }
}
