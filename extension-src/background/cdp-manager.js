// Not Simple MCP — Chrome DevTools Protocol (CDP) Manager
// Handles debugger attach/detach, foreign extension iframe cleanup, focus emulation,
// per-window focus mutex, console/network/HAR buffers, Fetch interception & mocking,
// device/network/CPU/geo emulation, JS dialogs, Tracing, Memory diagnostics, and PDF/fullpage captures.

const MAX_BUFFER_SIZE = 1000;
const MAX_TRACE_EVENTS = 15000;

const NETWORK_PRESETS = {
  none: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
  slow_3g: { offline: false, latency: 400, downloadThroughput: (500 * 1024) / 8, uploadThroughput: (500 * 1024) / 8 },
  fast_3g: { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 },
  '4g': { offline: false, latency: 40, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (1.5 * 1024 * 1024) / 8 },
};

const JWT_VALUE_RE = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;

function globToRegex(pattern = '*') {
  const escaped = String(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(String(str ?? ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export class CDPDebuggerManager {
  constructor() {
    /** @type {Set<number>} */
    this.attachedTabs = new Set();
    /** @type {Map<number, Promise<void>>} */
    this.attachPromises = new Map();
    /** @type {Set<number>} */
    this.autoMutedTabs = new Set();
    /** @type {Map<number, Array<object>>} */
    this.consoleBuffers = new Map();
    /** @type {Map<number, Array<object>>} */
    this.networkBuffers = new Map();
    /** @type {Map<number, Map<string, object>>} */
    this.networkById = new Map();
    /** @type {Map<number, Set<string>>} */
    this.inFlightRequests = new Map();
    /** @type {Map<number, string>} */
    this.lastMainDomain = new Map();
    /** @type {Map<number, { scaleX: number, scaleY: number, viewportWidth: number, viewportHeight: number }>} */
    this.lastScreenshotScale = new Map();
    /** @type {Map<number, { force: boolean, triggered: boolean, message: string }>} */
    this.beforeUnloadState = new Map();
    /** @type {Map<number, { accept: boolean, promptText?: string }>} */
    this.dialogPolicies = new Map();
    /** @type {Map<number, object>} */
    this.lastDialogs = new Map();
    /** @type {Map<number, Array<object>>} */
    this.networkRoutes = new Map();
    /** @type {Map<number, Promise<any>>} */
    this.windowFocusLocks = new Map();
    /** @type {Map<number, { active: boolean, startedAt: number, categories: Array<string>, eventCount: number, categoryCounts: Record<string, number>, sampleEvents: Array<object>, completeWaiter?: Function }>} */
    this.traces = new Map();
    /** @type {Map<number, { usedSize: number, totalSize: number, nodes: number, documents: number, listeners: number, ts: number }>} */
    this.lastMemorySnapshots = new Map();
    /** @type {Map<number, { byteLength: number, chunkCount: number, chunks: string[] }>} */
    this.heapChunks = new Map();
    /** @type {Set<number>} */
    this.preserveLogTabs = new Set();
    /** @type {Map<number, Map<string, { id: string, breakpointId: string, urlPattern: string, lineNumber: number, columnNumber?: number, expression: string }>>} */
    this.logpoints = new Map();
    /** @type {Map<number, Array<{ identifier: string, sourcePreview: string }>>} */
    this.initScripts = new Map();
    /** @type {Map<number, Record<string, string>>} */
    this.extraHttpHeaders = new Map();
    /** @type {Map<number, { active: boolean, startedAt: number, format: string, frameCount: number }>} */
    this.screencasts = new Map();
    /** @type {Map<number, { authenticatorId: string, protocol: string, transport: string }>} */
    this.webAuthnAuthenticators = new Map();
    this.routeCounter = 0;
    this.logpointCounter = 0;

    this.registerEvents();
  }

  registerEvents() {
    if (typeof chrome === 'undefined' || !chrome.debugger) return;

    chrome.debugger.onDetach?.addListener((source) => {
      if (source && typeof source.tabId === 'number') {
        this.attachedTabs.delete(source.tabId);
        this.inFlightRequests.delete(source.tabId);
        this.restoreMuteIfNeeded(source.tabId);
      }
    });

    chrome.tabs?.onRemoved?.addListener((tabId) => {
      this.cleanupTabState(tabId);
    });

    chrome.debugger.onEvent?.addListener((source, method, params) => {
      if (method === 'Tracing.dataCollected' && params?.value) {
        for (const [tabId, tr] of this.traces.entries()) {
          if (!tr.active) continue;
          if (typeof source?.tabId === 'number' && source.tabId !== tabId) continue;
          const items = Array.isArray(params.value) ? params.value : [];
          tr.eventCount += items.length;
          for (const ev of items) {
            const cat = ev.cat || 'other';
            tr.categoryCounts[cat] = (tr.categoryCounts[cat] || 0) + 1;
            if (tr.sampleEvents.length < 200 && ev.dur && ev.dur > 5000) {
              tr.sampleEvents.push({ name: ev.name, cat: ev.cat, durMs: Number((ev.dur / 1000).toFixed(2)) });
            }
            if (tr.eventCount >= MAX_TRACE_EVENTS) break;
          }
        }
        return;
      }

      if (method === 'Tracing.tracingComplete') {
        for (const [tabId, tr] of this.traces.entries()) {
          if (typeof source?.tabId === 'number' && source.tabId !== tabId) continue;
          if (tr.completeWaiter) {
            const w = tr.completeWaiter;
            tr.completeWaiter = null;
            w();
          }
        }
        return;
      }

      const tabId = source && source.tabId;
      if (typeof tabId !== 'number') return;
      this.handleDebuggerEvent(tabId, method, params || {});
    });
  }

  cleanupTabState(tabId) {
    this.attachedTabs.delete(tabId);
    this.autoMutedTabs.delete(tabId);
    this.consoleBuffers.delete(tabId);
    this.networkBuffers.delete(tabId);
    this.networkById.delete(tabId);
    this.inFlightRequests.delete(tabId);
    this.lastMainDomain.delete(tabId);
    this.lastScreenshotScale.delete(tabId);
    this.beforeUnloadState.delete(tabId);
    this.dialogPolicies.delete(tabId);
    this.lastDialogs.delete(tabId);
    this.networkRoutes.delete(tabId);
    this.traces.delete(tabId);
    this.lastMemorySnapshots.delete(tabId);
    this.heapChunks.delete(tabId);
    this.preserveLogTabs.delete(tabId);
    this.logpoints.delete(tabId);
    this.initScripts.delete(tabId);
    this.extraHttpHeaders.delete(tabId);
    if (this.screencasts.has(tabId)) {
      this.screencasts.delete(tabId);
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({ type: 'SCREENCAST_ABORT', tabId }).catch(() => {});
      }
    }
    this.webAuthnAuthenticators.delete(tabId);
  }

  extractDomain(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  }

  async withWindowFocusLock(windowId, fn) {
    const prev = this.windowFocusLocks.get(windowId) || Promise.resolve();
    let release;
    const next = new Promise((r) => (release = r));
    this.windowFocusLocks.set(windowId, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  handleDebuggerEvent(tabId, method, params) {
    // 1. Page navigation domain tracking
    if (method === 'Page.frameNavigated' && params.frame && !params.frame.parentId) {
      const newDomain = this.extractDomain(params.frame.url);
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

    // 1b. Screencast frames streamed to Offscreen MediaRecorder
    if (method === 'Page.screencastFrame' && params.data) {
      const sc = this.screencasts.get(tabId);
      if (sc && sc.active) {
        sc.frameCount++;
        chrome.runtime
          ?.sendMessage({
            type: 'SCREENCAST_FRAME',
            tabId,
            data: params.data,
            format: sc.format || 'jpeg',
          })
          .catch(() => {});
      }
      chrome.debugger
        .sendCommand({ tabId }, 'Page.screencastFrameAck', { sessionId: params.sessionId })
        .catch(() => {});
      return;
    }

    // 2. JavaScript Dialog / beforeunload interception
    if (method === 'Page.javascriptDialogOpening') {
      const dialogType = params.type || 'alert';
      const dialogRecord = {
        type: dialogType,
        message: params.message || '',
        defaultPrompt: params.defaultPrompt || '',
        url: params.url || '',
        timestamp: Date.now(),
        handled: false,
      };
      this.lastDialogs.set(tabId, dialogRecord);

      if (dialogType === 'beforeunload') {
        const state = this.beforeUnloadState.get(tabId);
        if (state) {
          state.triggered = true;
          state.message = params.message || 'Page has unsaved changes (beforeunload).';
          dialogRecord.handled = true;
          chrome.debugger
            .sendCommand({ tabId }, 'Page.handleJavaScriptDialog', {
              accept: Boolean(state.force),
            })
            .catch(() => {});
          return;
        }
      }

      const policy = this.dialogPolicies.get(tabId);
      if (policy) {
        dialogRecord.handled = true;
        chrome.debugger
          .sendCommand({ tabId }, 'Page.handleJavaScriptDialog', {
            accept: Boolean(policy.accept),
            promptText: policy.promptText,
          })
          .catch(() => {});
      }
      return;
    }

    // 3. Fetch interception & mocking
    if (method === 'Fetch.requestPaused') {
      this.handleFetchPaused(tabId, params).catch(() => {});
      return;
    }

    // 4. Heap snapshot chunks
    if (method === 'HeapProfiler.addHeapSnapshotChunk' && params.chunk) {
      const hc = this.heapChunks.get(tabId);
      if (hc) {
        hc.chunkCount++;
        hc.byteLength += params.chunk.length;
        if (hc.byteLength <= 120 * 1024 * 1024) {
          hc.chunks.push(params.chunk);
        }
      }
      return;
    }

    // 5. Console messages
    if (method === 'Runtime.consoleAPICalled') {
      const buf = this.consoleBuffers.get(tabId) || [];
      const text = (params.args || [])
        .map((arg) => {
          if (arg.value !== undefined) {
            return typeof arg.value === 'object' ? JSON.stringify(arg.value) : String(arg.value);
          }
          return arg.description || arg.type || '';
        })
        .join(' ');

      const topFrame = params.stackTrace?.callFrames?.[0];
      buf.push({
        timestamp: params.timestamp || Date.now(),
        level: params.type || 'log',
        text,
        url: topFrame?.url || '',
        lineNumber: topFrame?.lineNumber,
      });
      if (buf.length > MAX_BUFFER_SIZE) buf.shift();
      this.consoleBuffers.set(tabId, buf);
      return;
    }

    // 6. Uncaught exceptions
    if (method === 'Runtime.exceptionThrown') {
      const buf = this.consoleBuffers.get(tabId) || [];
      const details = params.exceptionDetails || {};
      const desc = details.exception?.description || details.text || 'Uncaught exception';
      buf.push({
        timestamp: params.timestamp || Date.now(),
        level: 'error',
        text: desc,
        url: details.url || '',
        lineNumber: details.lineNumber,
        columnNumber: details.columnNumber,
      });
      if (buf.length > MAX_BUFFER_SIZE) buf.shift();
      this.consoleBuffers.set(tabId, buf);
      return;
    }

    // 7. Network requests & in-flight tracking
    if (method === 'Network.requestWillBeSent') {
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

      inflight.add(params.requestId);

      const entry = {
        requestId: params.requestId,
        url: params.request?.url || '',
        method: params.request?.method || 'GET',
        resourceType: params.type || 'Other',
        requestHeaders: params.request?.headers || {},
        postData: params.request?.postData ? String(params.request.postData).slice(0, 4096) : undefined,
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
      buf.push(entry);
      map.set(params.requestId, entry);
      if (buf.length > MAX_BUFFER_SIZE) {
        const oldest = buf.shift();
        if (oldest) map.delete(oldest.requestId);
      }
      return;
    }

    if (method === 'Network.responseReceived') {
      const map = this.networkById.get(tabId);
      const entry = map && map.get(params.requestId);
      if (entry && params.response) {
        entry.status = params.response.status;
        entry.statusText = params.response.statusText || '';
        entry.mimeType = params.response.mimeType || '';
        entry.responseHeaders = params.response.headers || {};
        entry.durationMs = Date.now() - entry.timestamp;
      }
      return;
    }

    if (method === 'Network.loadingFinished') {
      this.inFlightRequests.get(tabId)?.delete(params.requestId);
      const map = this.networkById.get(tabId);
      const entry = map && map.get(params.requestId);
      if (entry) {
        entry.encodedDataLength = params.encodedDataLength || 0;
        entry.durationMs = Date.now() - entry.timestamp;
      }
      return;
    }

    if (method === 'Network.loadingFailed') {
      this.inFlightRequests.get(tabId)?.delete(params.requestId);
      const map = this.networkById.get(tabId);
      const entry = map && map.get(params.requestId);
      if (entry) {
        entry.failed = true;
        entry.errorText = params.errorText || 'Failed';
        entry.durationMs = Date.now() - entry.timestamp;
      }
    }
  }

  async handleFetchPaused(tabId, params) {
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

  async ensureAttached(tabId) {
    if (this.attachedTabs.has(tabId)) return;
    if (this.attachPromises.has(tabId)) {
      return this.attachPromises.get(tabId);
    }

    const promise = (async () => {
      try {
        await chrome.debugger.attach({ tabId }, '1.3');
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        if (
          (msg.includes('Already attached') || msg.includes('already attached')) &&
          !/another debugger/i.test(msg)
        ) {
          this.attachedTabs.add(tabId);
          return;
        }
        if (msg.includes('chrome-extension://')) {
          await this.stripExtensionInterference(tabId);
        } else {
          throw err;
        }
      }

      this.attachedTabs.add(tabId);

      // Mute background tab before enabling focus emulation so video/audio doesn't autoplay audibly
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab && !tab.active && !tab.mutedInfo?.muted) {
          await chrome.tabs.update(tabId, { muted: true });
          this.autoMutedTabs.add(tabId);
        }
      } catch {}

      await Promise.allSettled([
        chrome.debugger.sendCommand({ tabId }, 'Runtime.enable', {}),
        chrome.debugger.sendCommand({ tabId }, 'Network.enable', { maxPostDataSize: 65536 }),
        chrome.debugger.sendCommand({ tabId }, 'Page.enable', {}),
        chrome.debugger.sendCommand({ tabId }, 'DOM.enable', {}),
        chrome.debugger.sendCommand({ tabId }, 'Performance.enable', {}),
        chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', {
          enabled: true,
        }),
      ]);

      // Re-enable Fetch interception if routes exist for this tab
      const routes = this.networkRoutes.get(tabId);
      if (routes && routes.length > 0) {
        await chrome.debugger
          .sendCommand({ tabId }, 'Fetch.enable', { patterns: [{ urlPattern: '*' }] })
          .catch(() => {});
      }
    })();

    this.attachPromises.set(tabId, promise);
    try {
      await promise;
    } finally {
      this.attachPromises.delete(tabId);
    }
  }

  async stripExtensionInterference(tabId) {
    const myOrigin = `chrome-extension://${chrome.runtime.id}`;
    await chrome.scripting
      .executeScript({
        target: { tabId, allFrames: true },
        injectImmediately: true,
        args: [myOrigin],
        func: (selfOrigin) => {
          const dom = typeof chrome !== 'undefined' && chrome.dom ? chrome.dom : null;
          const roots = [document];
          const removed = [];
          while (roots.length > 0) {
            const root = roots.pop();
            if (!root || !root.querySelectorAll) continue;
            for (const el of root.querySelectorAll('*')) {
              if (
                el instanceof HTMLIFrameElement ||
                el.tagName === 'IFRAME' ||
                el.tagName === 'EMBED' ||
                el.tagName === 'OBJECT'
              ) {
                const src = String(el.src || el.getAttribute('src') || el.getAttribute('data') || '');
                if (src.startsWith('chrome-extension://') && !src.startsWith(selfOrigin)) {
                  removed.push(src);
                  el.remove();
                  continue;
                }
              }
              try {
                const sr =
                  dom && typeof dom.openOrClosedShadowRoot === 'function'
                    ? dom.openOrClosedShadowRoot(el)
                    : el.shadowRoot;
                if (sr) roots.push(sr);
              } catch {}
            }
          }
          return removed;
        },
      })
      .catch(() => {});

    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      await new Promise((r) => setTimeout(r, 75 * (attempt + 1)));
      try {
        await chrome.debugger.attach({ tabId }, '1.3');
        return;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('Failed to attach debugger after stripping extension iframes');
  }

  async restoreMuteIfNeeded(tabId) {
    if (this.autoMutedTabs.has(tabId)) {
      this.autoMutedTabs.delete(tabId);
      await chrome.tabs.update(tabId, { muted: false }).catch(() => {});
    }
  }

  async detach(tabId) {
    await this.restoreMuteIfNeeded(tabId);
    if (this.screencasts.has(tabId)) {
      this.screencasts.delete(tabId);
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({ type: 'SCREENCAST_ABORT', tabId }).catch(() => {});
      }
    }
    if (!this.attachedTabs.has(tabId)) return;
    this.attachedTabs.delete(tabId);
    this.inFlightRequests.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
  }

  async detachMany(tabIds = []) {
    for (const id of tabIds) {
      await this.detach(id);
      await chrome.tabs.sendMessage(id, { type: 'HIDE_AGENT_INDICATORS' }).catch(() => {});
    }
  }

  async detachAll() {
    for (const tabId of Array.from(this.attachedTabs)) {
      await this.detach(tabId);
      await chrome.tabs.sendMessage(tabId, { type: 'HIDE_AGENT_INDICATORS' }).catch(() => {});
    }
  }

  async sendCommand(tabId, method, params = {}) {
    await this.ensureAttached(tabId);
    try {
      return await chrome.debugger.sendCommand({ tabId }, method, params);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      if (/not attached/i.test(msg)) {
        this.attachedTabs.delete(tabId);
        await this.ensureAttached(tabId);
        return chrome.debugger.sendCommand({ tabId }, method, params);
      }
      throw err;
    }
  }

  scaleCoordinateToViewport(tabId, coordinate) {
    if (!Array.isArray(coordinate) || coordinate.length < 2) {
      throw new Error('coordinate must be [x, y]');
    }
    const [rawX, rawY] = coordinate;
    const scale = this.lastScreenshotScale.get(tabId);
    if (!scale) {
      return [Math.round(rawX), Math.round(rawY)];
    }
    return [Math.round(rawX * scale.scaleX), Math.round(rawY * scale.scaleY)];
  }

  async captureScreenshot(tabId, { format = 'png', quality, clip, fullPage = false } = {}) {
    await chrome.tabs.sendMessage(tabId, { type: 'HIDE_FOR_TOOL_USE' }).catch(() => {});

    try {
      await this.ensureAttached(tabId);
      const metrics = await this.sendCommand(tabId, 'Page.getLayoutMetrics').catch(() => null);
      const viewportWidth =
        metrics?.cssVisualViewport?.clientWidth ||
        metrics?.layoutViewport?.clientWidth ||
        1280;
      const viewportHeight =
        metrics?.cssVisualViewport?.clientHeight ||
        metrics?.layoutViewport?.clientHeight ||
        800;

      const captureParams = {
        format,
        fromSurface: true,
      };
      if (typeof quality === 'number') captureParams.quality = quality;
      if (fullPage) {
        captureParams.captureBeyondViewport = true;
        if (metrics?.cssContentSize) {
          captureParams.clip = {
            x: 0,
            y: 0,
            width: Math.min(16384, Math.ceil(metrics.cssContentSize.width || viewportWidth)),
            height: Math.min(16384, Math.ceil(metrics.cssContentSize.height || viewportHeight)),
            scale: 1,
          };
        }
      } else if (clip) {
        captureParams.clip = {
          x: clip.x,
          y: clip.y,
          width: clip.width,
          height: clip.height,
          scale: clip.scale || 1,
        };
      }

      const shot = await this.sendCommand(tabId, 'Page.captureScreenshot', captureParams);
      const base64 = shot.data;

      const dpr =
        metrics?.cssVisualViewport?.scale ||
        metrics?.layoutViewport?.pageScaleFactor ||
        1;
      this.lastScreenshotScale.set(tabId, {
        scaleX: 1 / dpr,
        scaleY: 1 / dpr,
        viewportWidth,
        viewportHeight,
      });

      return {
        base64,
        dataUrl: `data:image/${format};base64,${base64}`,
        viewportWidth,
        viewportHeight,
      };
    } catch {
      // Fallback via captureVisibleTab protected by per-window focus mutex so parallel agents don't clobber active tab
      const tab = await chrome.tabs.get(tabId);
      return this.withWindowFocusLock(tab.windowId, async () => {
        const [prevActive] = await chrome.tabs.query({ active: true, windowId: tab.windowId }).catch(() => []);
        try {
          if (!tab.active) {
            await chrome.tabs.update(tabId, { active: true });
            await new Promise((r) => setTimeout(r, 120));
          }
          const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
            format: format === 'jpeg' ? 'jpeg' : 'png',
            quality,
          });
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          return {
            base64,
            dataUrl,
            viewportWidth: tab.width || 1280,
            viewportHeight: tab.height || 800,
          };
        } finally {
          if (prevActive && prevActive.id && prevActive.id !== tabId) {
            await chrome.tabs.update(prevActive.id, { active: true }).catch(() => {});
          }
        }
      });
    } finally {
      await chrome.tabs.sendMessage(tabId, { type: 'SHOW_AFTER_TOOL_USE' }).catch(() => {});
    }
  }

  async printToPdf(tabId, options = {}) {
    await this.ensureAttached(tabId);
    const pdf = await this.sendCommand(tabId, 'Page.printToPDF', {
      landscape: Boolean(options.landscape),
      displayHeaderFooter: Boolean(options.displayHeaderFooter),
      printBackground: options.printBackground !== false,
      scale: typeof options.scale === 'number' ? options.scale : 1,
      preferCSSPageSize: true,
    });
    return {
      base64: pdf.data,
      mimeType: 'application/pdf',
      byteLength: Math.floor((pdf.data.length * 3) / 4),
    };
  }

  // ==================== NETWORK ROUTES & BODIES & HAR ====================

  async addNetworkRoute(tabId, routeConfig) {
    const routeId = `route_${++this.routeCounter}`;
    const route = {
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

    await this.sendCommand(tabId, 'Fetch.enable', {
      patterns: [{ urlPattern: '*' }],
    });

    return {
      routeId: route.id,
      urlPattern: route.urlPattern,
      action: route.action,
      activeRoutes: routes.length,
    };
  }

  listNetworkRoutes(tabId) {
    const routes = this.networkRoutes.get(tabId) || [];
    return routes.map(({ regex: _r, ...rest }) => rest);
  }

  async removeNetworkRoute(tabId, routeId = null) {
    if (!routeId) {
      this.networkRoutes.delete(tabId);
      if (this.attachedTabs.has(tabId)) {
        await this.sendCommand(tabId, 'Fetch.disable', {}).catch(() => {});
      }
      return { removed: 'all', remaining: 0 };
    }
    const routes = this.networkRoutes.get(tabId) || [];
    const next = routes.filter((r) => r.id !== routeId);
    this.networkRoutes.set(tabId, next);
    if (next.length === 0 && this.attachedTabs.has(tabId)) {
      await this.sendCommand(tabId, 'Fetch.disable', {}).catch(() => {});
    }
    return { removed: routeId, remaining: next.length };
  }

  async getNetworkResponseBody(tabId, requestId, { maxChars = 25000 } = {}) {
    await this.ensureAttached(tabId);
    const map = this.networkById.get(tabId);
    const meta = map?.get(requestId) || null;
    const res = await this.sendCommand(tabId, 'Network.getResponseBody', { requestId });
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

  exportHar(tabId, { urlPattern } = {}) {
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
        creator: { name: 'Not Simple MCP', version: '2.4.0' },
        entries,
      },
    };
  }

  getInFlightCount(tabId) {
    return this.inFlightRequests.get(tabId)?.size || 0;
  }

  // ==================== EMULATION & DIALOGS ====================

  async emulateEnvironment(tabId, opts = {}) {
    await this.ensureAttached(tabId);
    const applied = [];

    if (opts.preset === 'reset') {
      await Promise.allSettled([
        this.sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride', {}),
        this.sendCommand(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: false }),
        this.sendCommand(tabId, 'Network.emulateNetworkConditions', NETWORK_PRESETS.none),
        this.sendCommand(tabId, 'Emulation.setCPUThrottlingRate', { rate: 1 }),
        this.sendCommand(tabId, 'Emulation.setEmulatedMedia', { features: [] }),
        this.sendCommand(tabId, 'Emulation.clearGeolocationOverride', {}),
      ]);
      return { reset: true, tabId };
    }

    const viewportPresets = {
      mobile: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, touch: true },
      tablet: { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true, touch: true },
      desktop: { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false, touch: false },
      desktop_hd: { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false, touch: false },
    };

    const vp = opts.preset && viewportPresets[opts.preset] ? viewportPresets[opts.preset] : null;
    if (vp || (typeof opts.width === 'number' && typeof opts.height === 'number')) {
      const width = Number(opts.width || vp?.width || 1280);
      const height = Number(opts.height || vp?.height || 800);
      const dsf = Number(opts.deviceScaleFactor || vp?.deviceScaleFactor || 1);
      const mobile = opts.mobile !== undefined ? Boolean(opts.mobile) : Boolean(vp?.mobile);
      await this.sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: dsf,
        mobile,
      });
      await this.sendCommand(tabId, 'Emulation.setTouchEmulationEnabled', {
        enabled: opts.touch !== undefined ? Boolean(opts.touch) : Boolean(vp?.touch || mobile),
      });
      applied.push(`viewport=${width}x${height}@${dsf}x`);
    }

    if (opts.network && NETWORK_PRESETS[opts.network]) {
      await this.sendCommand(tabId, 'Network.emulateNetworkConditions', NETWORK_PRESETS[opts.network]);
      applied.push(`network=${opts.network}`);
    }

    if (typeof opts.cpuThrottlingRate === 'number' && opts.cpuThrottlingRate >= 1) {
      await this.sendCommand(tabId, 'Emulation.setCPUThrottlingRate', {
        rate: opts.cpuThrottlingRate,
      });
      applied.push(`cpu=${opts.cpuThrottlingRate}x`);
    }

    if (opts.colorScheme || opts.reducedMotion) {
      const features = [];
      if (opts.colorScheme) features.push({ name: 'prefers-color-scheme', value: opts.colorScheme });
      if (opts.reducedMotion) features.push({ name: 'prefers-reduced-motion', value: 'reduce' });
      await this.sendCommand(tabId, 'Emulation.setEmulatedMedia', { features });
      applied.push(`media=${JSON.stringify(features)}`);
    }

    if (opts.geolocation && typeof opts.geolocation.latitude === 'number') {
      await this.sendCommand(tabId, 'Emulation.setGeolocationOverride', {
        latitude: opts.geolocation.latitude,
        longitude: opts.geolocation.longitude,
        accuracy: opts.geolocation.accuracy || 50,
      });
      applied.push(`geo=${opts.geolocation.latitude},${opts.geolocation.longitude}`);
    }

    if (opts.timezone) {
      await this.sendCommand(tabId, 'Emulation.setTimezoneOverride', { timezoneId: opts.timezone }).catch(() => {});
      applied.push(`tz=${opts.timezone}`);
    }

    if (opts.locale) {
      await this.sendCommand(tabId, 'Emulation.setLocaleOverride', { locale: opts.locale }).catch(() => {});
      applied.push(`locale=${opts.locale}`);
    }

    if (opts.userAgent) {
      await this.sendCommand(tabId, 'Emulation.setUserAgentOverride', { userAgent: opts.userAgent });
      applied.push('userAgent=custom');
    }

    return { tabId, applied };
  }

  setDialogPolicy(tabId, { accept = true, promptText } = {}) {
    this.dialogPolicies.set(tabId, { accept: Boolean(accept), promptText });
    return { tabId, policy: this.dialogPolicies.get(tabId) };
  }

  async respondToDialog(tabId, { accept = true, promptText } = {}) {
    await this.ensureAttached(tabId);
    await this.sendCommand(tabId, 'Page.handleJavaScriptDialog', {
      accept: Boolean(accept),
      promptText,
    });
    const last = this.lastDialogs.get(tabId);
    if (last) last.handled = true;
    return { tabId, responded: true, accept: Boolean(accept) };
  }

  getLastDialog(tabId) {
    return this.lastDialogs.get(tabId) || null;
  }

  // ==================== TRACING & MEMORY ====================

  async startTrace(tabId, categories) {
    await this.ensureAttached(tabId);
    const cats =
      Array.isArray(categories) && categories.length > 0
        ? categories
        : ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing', 'v8.execute'];
    this.traces.set(tabId, {
      active: true,
      startedAt: Date.now(),
      categories: cats,
      eventCount: 0,
      categoryCounts: {},
      sampleEvents: [],
    });
    await this.sendCommand(tabId, 'Tracing.start', {
      categories: cats.join(','),
      transferMode: 'ReportEvents',
    });
    return { status: 'trace_started', tabId, categories: cats };
  }

  async stopTrace(tabId) {
    const tr = this.traces.get(tabId);
    if (!tr || !tr.active) {
      return { status: 'no_active_trace', tabId };
    }
    const waiter = new Promise((resolve) => {
      tr.completeWaiter = resolve;
      setTimeout(resolve, 4000);
    });
    await this.sendCommand(tabId, 'Tracing.end', {});
    await waiter;
    tr.active = false;
    return {
      status: 'trace_stopped',
      tabId,
      durationMs: Date.now() - tr.startedAt,
      eventCount: tr.eventCount,
      categoryCounts: tr.categoryCounts,
      slowEvents: tr.sampleEvents.sort((a, b) => b.durMs - a.durMs).slice(0, 25),
    };
  }

  async getPerformanceMetrics(tabId) {
    await this.ensureAttached(tabId);
    const res = await this.sendCommand(tabId, 'Performance.getMetrics', {});
    const map = {};
    for (const m of res?.metrics || []) {
      map[m.name] = m.value;
    }
    return map;
  }

  async getMemoryDiagnostics(tabId, args = {}) {
    const action = args.action || 'snapshot';
    await this.ensureAttached(tabId);

    if (action === 'count_instances') {
      return this.countLiveInstances(
        tabId,
        args.className || args.constructorName || args.prototypeExpression || ''
      );
    }
    if (action === 'detached_dom' || action === 'heap_retainers') {
      return this.analyzeHeapSnapshot(tabId, {
        mode: action,
        targetFilter: args.targetFilter || args.className || args.constructorName || '',
        maxRetainers: Number(args.maxRetainers || 15),
      });
    }

    if (action === 'gc') {
      await this.sendCommand(tabId, 'HeapProfiler.collectGarbage', {});
    }
    const [domCounters, perfMetrics] = await Promise.all([
      this.sendCommand(tabId, 'Memory.getDOMCounters', {}).catch(() => ({})),
      this.getPerformanceMetrics(tabId).catch(() => ({})),
    ]);

    const current = {
      usedHeapMB: Number(((perfMetrics.JSHeapUsedSize || 0) / (1024 * 1024)).toFixed(2)),
      totalHeapMB: Number(((perfMetrics.JSHeapTotalSize || 0) / (1024 * 1024)).toFixed(2)),
      documents: domCounters.documents ?? perfMetrics.Documents ?? 0,
      nodes: domCounters.nodes ?? perfMetrics.Nodes ?? 0,
      jsEventListeners: domCounters.jsEventListeners ?? perfMetrics.JSEventListeners ?? 0,
      ts: Date.now(),
    };

    const prev = this.lastMemorySnapshots.get(tabId) || null;
    this.lastMemorySnapshots.set(tabId, current);

    const delta = prev
      ? {
          usedHeapMB: Number((current.usedHeapMB - prev.usedHeapMB).toFixed(2)),
          nodes: current.nodes - prev.nodes,
          jsEventListeners: current.jsEventListeners - prev.jsEventListeners,
          elapsedSec: Number(((current.ts - prev.ts) / 1000).toFixed(1)),
        }
      : null;

    return { tabId, action, current, delta };
  }

  async countLiveInstances(tabId, className = '') {
    const clean = String(className || '').trim();
    if (!clean) {
      throw new Error('className (e.g. "HTMLDivElement", "WebSocket", "Map") is required for count_instances');
    }
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(clean)) {
      throw new Error(
        `Invalid constructor/prototype identifier '${clean}'. Only dotted identifier paths (e.g. "WebSocket" or "window.MyStore") are allowed.`
      );
    }
    const segmentsJson = JSON.stringify(clean.split('.'));
    const objectGroup = `nsm_qo_${Date.now()}`;
    await this.sendCommand(tabId, 'HeapProfiler.collectGarbage', {}).catch(() => {});
    try {
      const protoEval = await this.sendCommand(tabId, 'Runtime.evaluate', {
        expression: `(() => {
          const parts = ${segmentsJson};
          let cur = globalThis;
          for (const part of parts) {
            if (cur == null) return null;
            cur = cur[part];
          }
          if (typeof cur === 'function' && cur.prototype) return cur.prototype;
          if (cur && typeof cur === 'object') return cur;
          return null;
        })()`,
        objectGroup,
        returnByValue: false,
      });

      if (protoEval?.exceptionDetails || !protoEval?.result?.objectId) {
        throw new Error(`Constructor or prototype '${clean}' not found in global scope`);
      }

      const queried = await this.sendCommand(tabId, 'Runtime.queryObjects', {
        prototypeObjectId: protoEval.result.objectId,
        objectGroup,
      });

      const countEval = await this.sendCommand(tabId, 'Runtime.callFunctionOn', {
        objectId: queried.objects.objectId,
        functionDeclaration: `function() {
          return {
            count: Array.isArray(this) ? this.length : 0,
            sampleKeys: Array.isArray(this) && this[0] && typeof this[0] === 'object'
              ? Object.keys(this[0]).slice(0, 15)
              : [],
          };
        }`,
        returnByValue: true,
      });

      return {
        tabId,
        action: 'count_instances',
        className: clean,
        liveInstances: countEval?.result?.value?.count ?? 0,
        sampleKeys: countEval?.result?.value?.sampleKeys || [],
      };
    } finally {
      await this.sendCommand(tabId, 'Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
    }
  }

  async analyzeHeapSnapshot(tabId, { mode = 'heap_retainers', targetFilter = '', maxRetainers = 15 } = {}) {
    await this.ensureAttached(tabId);
    await this.sendCommand(tabId, 'HeapProfiler.enable', {}).catch(() => {});
    await this.sendCommand(tabId, 'HeapProfiler.collectGarbage', {}).catch(() => {});

    this.heapChunks.set(tabId, { byteLength: 0, chunkCount: 0, chunks: [] });
    try {
      await this.sendCommand(tabId, 'HeapProfiler.takeHeapSnapshot', {
        reportProgress: false,
        captureNumericValue: false,
      });
      const hc = this.heapChunks.get(tabId);
      if (!hc || hc.chunks.length === 0) {
        throw new Error('Empty V8 heap snapshot received');
      }
      const rawJson = hc.chunks.join('');
      const parsed = JSON.parse(rawJson);
      const analysis = parseV8HeapSnapshot(parsed, {
        targetFilter,
        maxRetainers: Math.min(40, Math.max(1, maxRetainers)),
      });
      return {
        tabId,
        action: mode,
        snapshotMB: Number((hc.byteLength / (1024 * 1024)).toFixed(2)),
        ...analysis,
      };
    } finally {
      this.heapChunks.delete(tabId);
      await this.sendCommand(tabId, 'HeapProfiler.disable', {}).catch(() => {});
    }
  }

  // ==================== CSS CASCADE & VAR(--TOKEN) INSPECTOR ====================

  async getCssCascadeForElement(tabId, { ref, selector } = {}) {
    await this.ensureAttached(tabId);
    await Promise.allSettled([
      this.sendCommand(tabId, 'DOM.enable', {}),
      this.sendCommand(tabId, 'CSS.enable', {}),
    ]);
    // Ensure DOM document tree is initialized in CDP before requestNode
    await this.sendCommand(tabId, 'DOM.getDocument', { depth: 1 }).catch(() => {});

    const objectGroup = `nsm_css_${Date.now()}`;
    try {
      const expr = ref
        ? `(window.__nsmElementMap && window.__nsmElementMap[${JSON.stringify(ref)}]?.deref()) || null`
        : `document.querySelector(${JSON.stringify(selector || '')})`;
      const evalRes = await this.sendCommand(tabId, 'Runtime.evaluate', {
        expression: expr,
        objectGroup,
        returnByValue: false,
      });
      if (!evalRes?.result?.objectId || evalRes?.result?.subtype === 'null') {
        return null;
      }

      const reqNode = await this.sendCommand(tabId, 'DOM.requestNode', {
        objectId: evalRes.result.objectId,
      });
      const nodeId = reqNode?.nodeId;
      if (!nodeId) return null;

      const [matched, computedRes] = await Promise.all([
        this.sendCommand(tabId, 'CSS.getMatchedStylesForNode', { nodeId }),
        this.sendCommand(tabId, 'CSS.getComputedStyleForNode', { nodeId }),
      ]);

      const computedMap = new Map();
      for (const p of computedRes?.computedStyle || []) {
        computedMap.set(p.name, p.value);
      }

      const resolvedVars = {};
      const winningProps = new Set();
      const collectVars = (val = '') => {
        for (const m of String(val).matchAll(/var\(\s*(--[\w-]+)/g)) {
          const varName = m[1];
          if (!(varName in resolvedVars)) {
            resolvedVars[varName] = computedMap.get(varName) ?? null;
          }
        }
      };

      const inlineProps = [];
      for (const p of matched?.inlineStyle?.cssProperties || []) {
        if (!p.name || p.disabled || p.parsedOk === false) continue;
        const propName = p.name.toLowerCase();
        collectVars(p.value);
        const isOverloaded = winningProps.has(propName) && !/!important/i.test(p.value || '');
        if (!isOverloaded) winningProps.add(propName);
        inlineProps.push({
          name: p.name,
          value: p.value,
          important: Boolean(p.important || /!important/i.test(p.value || '')),
          overloaded: isOverloaded,
        });
      }

      const rawRules = (matched?.matchedCSSRules || []).slice().reverse();
      const cascadeRules = [];
      for (const item of rawRules) {
        const rule = item?.rule;
        if (!rule || rule.origin === 'user-agent') continue;
        const selectorText = rule.selectorList?.text || '';
        const media = (rule.media || [])
          .map((m) => m.text)
          .filter(Boolean);
        const layers = (rule.layers || [])
          .map((l) => l.name)
          .filter(Boolean);
        const props = [];
        for (const p of rule.style?.cssProperties || []) {
          if (!p.name || p.disabled || p.parsedOk === false) continue;
          // Skip internal longhand expansions without explicit text when shorthand already reported
          if (!p.text && p.implicit) continue;
          const propName = p.name.toLowerCase();
          collectVars(p.value);
          const imp = Boolean(p.important || /!important/i.test(p.text || p.value || ''));
          const overloaded = winningProps.has(propName) && !imp;
          if (!overloaded) winningProps.add(propName);
          props.push({
            name: p.name,
            value: p.value,
            important: imp || undefined,
            overloaded,
          });
        }
        if (props.length > 0) {
          cascadeRules.push({
            selector: selectorText,
            origin: rule.origin,
            styleSheetId: rule.styleSheetId || undefined,
            sourceLine:
              typeof rule.style?.range?.startLine === 'number'
                ? rule.style.range.startLine + 1
                : undefined,
            media: media.length ? media : undefined,
            layers: layers.length ? layers : undefined,
            properties: props.slice(0, 35),
          });
        }
      }

      return {
        inlineStyle: inlineProps.length > 0 ? inlineProps : undefined,
        matchedRules: cascadeRules.slice(0, 30),
        resolvedCssVariables: Object.keys(resolvedVars).length > 0 ? resolvedVars : undefined,
      };
    } finally {
      await this.sendCommand(tabId, 'Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
    }
  }

  // ==================== LIVE CDP LOGPOINTS ====================

  async addLogpoint(tabId, { urlPattern, lineNumber, columnNumber = 0, expression, condition: userCondition } = {}) {
    if (!urlPattern) throw new Error('urlPattern (e.g. "FilterStore.ts" or "app.js") is required');
    if (typeof lineNumber !== 'number' || lineNumber < 1) {
      throw new Error('lineNumber (1-based line number) is required');
    }
    const cleanExpr = String(expression || '').trim();
    if (!cleanExpr) throw new Error('expression (e.g. "{ query, items: items.length }") is required');
    const cleanCond = String(userCondition || '').trim();

    await this.ensureAttached(tabId);
    await this.sendCommand(tabId, 'Debugger.enable', {});

    const escapedPat = String(urlPattern)
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    const urlRegex = `.*${escapedPat}.*`;
    const zeroBasedLine = Math.max(0, Math.floor(lineNumber) - 1);
    const label = `[NSM Logpoint ${urlPattern}:${lineNumber}]`;
    const logCall = `(console.log(${JSON.stringify(label)}, (${cleanExpr})), false)`;
    const condition = cleanCond ? `(Boolean(${cleanCond}) && ${logCall})` : logCall;

    const bp = await this.sendCommand(tabId, 'Debugger.setBreakpointByUrl', {
      lineNumber: zeroBasedLine,
      columnNumber: Math.max(0, Number(columnNumber || 0)),
      urlRegex,
      condition,
    });

    const id = `lp_${++this.logpointCounter}`;
    let tabMap = this.logpoints.get(tabId);
    if (!tabMap) {
      tabMap = new Map();
      this.logpoints.set(tabId, tabMap);
    }
    const entry = {
      id,
      breakpointId: bp.breakpointId,
      urlPattern,
      lineNumber,
      columnNumber: Number(columnNumber || 0),
      expression: cleanExpr,
      resolvedLocations: bp.locations || [],
    };
    tabMap.set(id, entry);
    return entry;
  }

  listLogpoints(tabId) {
    const tabMap = this.logpoints.get(tabId);
    return tabMap ? Array.from(tabMap.values()) : [];
  }

  async removeLogpoint(tabId, logpointId) {
    const tabMap = this.logpoints.get(tabId);
    if (!tabMap) return { removed: 0 };
    const entry = tabMap.get(logpointId);
    if (!entry) throw new Error(`Logpoint '${logpointId}' not found on tab ${tabId}`);
    tabMap.delete(logpointId);
    await this.sendCommand(tabId, 'Debugger.removeBreakpoint', {
      breakpointId: entry.breakpointId,
    }).catch(() => {});
    return { removed: logpointId, remaining: tabMap.size };
  }

  async clearLogpoints(tabId) {
    const tabMap = this.logpoints.get(tabId);
    if (!tabMap || tabMap.size === 0) return { cleared: 0 };
    const count = tabMap.size;
    for (const entry of tabMap.values()) {
      await this.sendCommand(tabId, 'Debugger.removeBreakpoint', {
        breakpointId: entry.breakpointId,
      }).catch(() => {});
    }
    this.logpoints.delete(tabId);
    return { cleared: count };
  }

  // ==================== INIT SCRIPTS, HARD RELOAD & EXTRA HEADERS ====================

  async addInitScript(tabId, source) {
    const clean = String(source || '').trim();
    if (!clean) throw new Error('initScript source cannot be empty');
    await this.ensureAttached(tabId);
    const res = await this.sendCommand(tabId, 'Page.addScriptToEvaluateOnNewDocument', {
      source: clean,
    });
    const list = this.initScripts.get(tabId) || [];
    list.push({ identifier: res.identifier, sourcePreview: clean.slice(0, 120) });
    this.initScripts.set(tabId, list);
    return { identifier: res.identifier, activeInitScripts: list.length };
  }

  async clearInitScripts(tabId) {
    const list = this.initScripts.get(tabId) || [];
    for (const item of list) {
      await this.sendCommand(tabId, 'Page.removeScriptToEvaluateOnNewDocument', {
        identifier: item.identifier,
      }).catch(() => {});
    }
    this.initScripts.delete(tabId);
    return { cleared: list.length };
  }

  async reloadTab(tabId, { ignoreCache = false } = {}) {
    await this.ensureAttached(tabId);
    await this.sendCommand(tabId, 'Page.reload', { ignoreCache: Boolean(ignoreCache) });
    return { reloaded: true, ignoreCache: Boolean(ignoreCache) };
  }

  async setExtraHttpHeaders(tabId, headers = {}, { injectTraceparent = false } = {}) {
    await this.ensureAttached(tabId);
    const cleanHeaders = {};
    for (const [k, v] of Object.entries(headers || {})) {
      if (k && v !== undefined && v !== null) cleanHeaders[String(k)] = String(v);
    }
    let traceparent = cleanHeaders.traceparent;
    if (injectTraceparent && !traceparent) {
      const randHex = (len) =>
        Array.from({ length: len }, () => Math.floor(Math.random() * 16).toString(16)).join('');
      traceparent = `00-${randHex(32)}-${randHex(16)}-01`;
      cleanHeaders.traceparent = traceparent;
    }
    await this.sendCommand(tabId, 'Network.setExtraHTTPHeaders', { headers: cleanHeaders });
    if (Object.keys(cleanHeaders).length === 0) {
      this.extraHttpHeaders.delete(tabId);
    } else {
      this.extraHttpHeaders.set(tabId, cleanHeaders);
    }
    return { tabId, headers: cleanHeaders, traceparent };
  }

  // ==================== TRANSPARENT ELEMENT PNG & WEBM SCREENCAST ====================

  async captureElementScreenshot(
    tabId,
    { ref, selector, omitBackground = false, isolateElement = false, padding = 0, scale = 2 } = {}
  ) {
    if (!ref && !selector) {
      throw new Error('Provide ref or selector for element screenshot');
    }
    await chrome.tabs.sendMessage(tabId, { type: 'HIDE_FOR_TOOL_USE' }).catch(() => {});
    await this.ensureAttached(tabId);

    let isolatedApplied = false;
    try {
      const boxRes = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [ref || null, selector || null, Boolean(omitBackground && isolateElement)],
        func: (targetRef, sel, shouldIsolate) => {
          const el = targetRef
            ? window.__nsmElementMap?.[targetRef]?.deref()
            : sel
              ? document.querySelector(sel)
              : null;
          if (!el || !el.isConnected) return { error: `Element ${targetRef || sel} not found` };
          el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return { error: 'Element has zero width/height' };

          if (shouldIsolate) {
            const st = document.createElement('style');
            st.id = 'nsm-temp-isolate-bg';
            st.textContent = 'html, body { background: transparent !important; }';
            (document.head || document.documentElement).appendChild(st);
          }

          return {
            x: Math.max(0, r.left + window.scrollX),
            y: Math.max(0, r.top + window.scrollY),
            viewportX: Math.max(0, r.left),
            viewportY: Math.max(0, r.top),
            width: Math.ceil(r.width),
            height: Math.ceil(r.height),
          };
        },
      });
      const rect = boxRes?.[0]?.result;
      if (!rect || rect.error) throw new Error(rect?.error || 'Failed to measure element');
      isolatedApplied = Boolean(omitBackground && isolateElement);

      if (omitBackground) {
        await this.sendCommand(tabId, 'Emulation.setDefaultBackgroundColorOverride', {
          color: { r: 0, g: 0, b: 0, a: 0 },
        });
      }

      const pad = Math.max(0, Math.min(200, Number(padding || 0)));
      const clipX = Math.max(0, rect.x - pad);
      const clipY = Math.max(0, rect.y - pad);
      const clipW = Math.min(8192, rect.width + pad * 2);
      const clipH = Math.min(8192, rect.height + pad * 2);

      const shot = await this.sendCommand(tabId, 'Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: true,
        clip: {
          x: clipX,
          y: clipY,
          width: clipW,
          height: clipH,
          scale: Math.min(4, Math.max(1, Number(scale || 2))),
        },
      });

      return {
        base64: shot.data,
        dataUrl: `data:image/png;base64,${shot.data}`,
        width: rect.width,
        height: rect.height,
        omitBackground: Boolean(omitBackground),
        mimeType: 'image/png',
      };
    } finally {
      if (omitBackground) {
        await this.sendCommand(tabId, 'Emulation.setDefaultBackgroundColorOverride', {}).catch(() => {});
      }
      if (isolatedApplied) {
        await chrome.scripting
          .executeScript({
            target: { tabId },
            world: 'MAIN',
            func: () => document.getElementById('nsm-temp-isolate-bg')?.remove(),
          })
          .catch(() => {});
      }
      await chrome.tabs.sendMessage(tabId, { type: 'SHOW_AFTER_TOOL_USE' }).catch(() => {});
    }
  }

  async startScreencast(tabId, { maxWidth = 1280, maxHeight = 800, quality = 82, fps = 25, everyNthFrame = 1 } = {}, ensureOffscreen = null) {
    await this.ensureAttached(tabId);
    if (typeof ensureOffscreen === 'function') await ensureOffscreen();

    const enc = await chrome.runtime.sendMessage({
      type: 'SCREENCAST_START',
      tabId,
      width: maxWidth,
      height: maxHeight,
      fps,
    });
    if (!enc || !enc.success) {
      throw new Error(enc?.error || 'Failed to initialize offscreen WebM screencast encoder');
    }

    this.screencasts.set(tabId, {
      active: true,
      startedAt: Date.now(),
      format: 'jpeg',
      frameCount: 0,
    });

    await this.sendCommand(tabId, 'Page.startScreencast', {
      format: 'jpeg',
      quality: Math.min(100, Math.max(30, Number(quality || 82))),
      maxWidth: Number(maxWidth || 1280),
      maxHeight: Number(maxHeight || 800),
      everyNthFrame: Math.max(1, Number(everyNthFrame || 1)),
    });

    return { status: 'screencast_recording', tabId, maxWidth, maxHeight, fps };
  }

  async stopScreencast(tabId) {
    const sc = this.screencasts.get(tabId);
    if (!sc) {
      throw new Error(`No active screencast recording on tab ${tabId}`);
    }
    sc.active = false;
    await this.sendCommand(tabId, 'Page.stopScreencast', {}).catch(() => {});
    this.screencasts.delete(tabId);

    const encoded = await chrome.runtime.sendMessage({
      type: 'SCREENCAST_STOP',
      tabId,
    });
    if (!encoded || !encoded.success) {
      throw new Error(encoded?.error || 'Failed to finalize WebM screencast');
    }
    return {
      status: 'screencast_stopped',
      tabId,
      mimeType: 'video/webm',
      byteLength: encoded.byteLength,
      width: encoded.width,
      height: encoded.height,
      frameCount: encoded.frameCount,
      durationMs: encoded.durationMs,
      base64: encoded.base64,
    };
  }

  // ==================== VIRTUAL WEBAUTHN / PASSKEYS ====================

  async configureWebAuthn(tabId, args = {}) {
    await this.ensureAttached(tabId);
    const action = args.action || (args.enabled === false ? 'disable' : 'enable');
    const existing = this.webAuthnAuthenticators.get(tabId);

    if (action === 'disable') {
      if (existing?.authenticatorId) {
        await this.sendCommand(tabId, 'WebAuthn.removeVirtualAuthenticator', {
          authenticatorId: existing.authenticatorId,
        }).catch(() => {});
      }
      await this.sendCommand(tabId, 'WebAuthn.disable', {}).catch(() => {});
      this.webAuthnAuthenticators.delete(tabId);
      return { status: 'webauthn_disabled', tabId };
    }

    await this.sendCommand(tabId, 'WebAuthn.enable', { enableUI: false });

    if (action === 'list_credentials') {
      if (!existing?.authenticatorId) throw new Error('No active virtual authenticator on this tab');
      const creds = await this.sendCommand(tabId, 'WebAuthn.getCredentials', {
        authenticatorId: existing.authenticatorId,
      });
      return { tabId, authenticatorId: existing.authenticatorId, credentials: creds?.credentials || [] };
    }

    if (action === 'clear_credentials') {
      if (!existing?.authenticatorId) throw new Error('No active virtual authenticator on this tab');
      await this.sendCommand(tabId, 'WebAuthn.clearCredentials', {
        authenticatorId: existing.authenticatorId,
      });
      return { tabId, authenticatorId: existing.authenticatorId, cleared: true };
    }

    if (action === 'set_user_verified') {
      if (!existing?.authenticatorId) throw new Error('No active virtual authenticator on this tab');
      await this.sendCommand(tabId, 'WebAuthn.setUserVerified', {
        authenticatorId: existing.authenticatorId,
        isUserVerified: args.isUserVerified !== false,
      });
      return { tabId, authenticatorId: existing.authenticatorId, isUserVerified: args.isUserVerified !== false };
    }

    if (action === 'add_credential') {
      if (!existing?.authenticatorId) throw new Error('No active virtual authenticator on this tab. Call action="enable" first.');
      if (!args.credential || typeof args.credential !== 'object') {
        throw new Error('credential object ({ credentialId, isResidentCredential, rpId, privateKey, signCount, userHandle? }) is required for add_credential');
      }
      await this.sendCommand(tabId, 'WebAuthn.addCredential', {
        authenticatorId: existing.authenticatorId,
        credential: args.credential,
      });
      return { status: 'credential_added', tabId, authenticatorId: existing.authenticatorId };
    }

    if (action !== 'enable') {
      throw new Error(`Unknown configure_webauthn action: ${action}`);
    }

    // action === 'enable'
    if (existing?.authenticatorId) {
      await this.sendCommand(tabId, 'WebAuthn.removeVirtualAuthenticator', {
        authenticatorId: existing.authenticatorId,
      }).catch(() => {});
    }

    const protocol = args.protocol === 'u2f' ? 'u2f' : 'ctap2';
    const transport = ['internal', 'usb', 'nfc', 'ble', 'hybrid'].includes(args.transport)
      ? args.transport
      : 'internal';
    const hasResidentKey = protocol === 'u2f' ? false : args.hasResidentKey !== false;
    const hasUserVerification = protocol === 'u2f' ? false : args.hasUserVerification !== false;

    const added = await this.sendCommand(tabId, 'WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol,
        transport,
        hasResidentKey,
        hasUserVerification,
        isUserVerified: args.isUserVerified !== false,
        automaticPresenceSimulation: args.automaticPresenceSimulation !== false,
      },
    });

    const record = {
      authenticatorId: added.authenticatorId,
      protocol,
      transport,
      hasResidentKey,
      hasUserVerification,
    };
    this.webAuthnAuthenticators.set(tabId, record);
    return { status: 'webauthn_enabled', tabId, ...record };
  }

  // ==================== BUFFER QUERIES & WIPE LOGS ====================

  wipeLogs(tabId, { clearConsole = true, clearNetwork = true, clearDialogs = true, preserveLog } = {}) {
    const consoleCleared = clearConsole ? (this.consoleBuffers.get(tabId)?.length || 0) : 0;
    const networkCleared = clearNetwork ? (this.networkBuffers.get(tabId)?.length || 0) : 0;
    if (clearConsole) this.consoleBuffers.set(tabId, []);
    if (clearNetwork) {
      this.networkBuffers.set(tabId, []);
      this.networkById.set(tabId, new Map());
    }
    if (clearDialogs) this.lastDialogs.delete(tabId);
    if (typeof preserveLog === 'boolean') {
      if (preserveLog) this.preserveLogTabs.add(tabId);
      else this.preserveLogTabs.delete(tabId);
    }
    return {
      tabId,
      consoleCleared,
      networkCleared,
      preserveLog: this.preserveLogTabs.has(tabId),
    };
  }

  getConsoleMessages(tabId, { pattern, onlyErrors = false, clear = false, preserveLog, limit = 100 } = {}) {
    if (typeof preserveLog === 'boolean') {
      if (preserveLog) this.preserveLogTabs.add(tabId);
      else this.preserveLogTabs.delete(tabId);
    }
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

  getNetworkRequests(tabId, { urlPattern, clear = false, preserveLog, limit = 100 } = {}) {
    if (typeof preserveLog === 'boolean') {
      if (preserveLog) this.preserveLogTabs.add(tabId);
      else this.preserveLogTabs.delete(tabId);
    }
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

/**
 * Parses a V8 HeapProfiler JSON snapshot to locate Detached DOM nodes, top memory constructors,
 * and shortest BFS retaining paths from GC roots.
 */
export function parseV8HeapSnapshot(rawSnapshot, { targetFilter = '', maxRetainers = 15 } = {}) {
  const snapshotJson = typeof rawSnapshot === 'string' ? JSON.parse(rawSnapshot) : rawSnapshot;
  const meta = snapshotJson?.snapshot?.meta;
  const nodes = snapshotJson?.nodes;
  const edges = snapshotJson?.edges;
  const strings = snapshotJson?.strings;

  if (!meta || !Array.isArray(nodes) || !Array.isArray(edges) || !Array.isArray(strings)) {
    throw new Error('Malformed V8 heap snapshot format');
  }

  const nodeFields = meta.node_fields;
  const nodeStride = nodeFields.length;
  const nodeTypes = meta.node_types[0];
  const typeIdx = nodeFields.indexOf('type');
  const nameIdx = nodeFields.indexOf('name');
  const idIdx = nodeFields.indexOf('id');
  const selfSizeIdx = nodeFields.indexOf('self_size');
  const edgeCountIdx = nodeFields.indexOf('edge_count');

  const edgeFields = meta.edge_fields;
  const edgeStride = edgeFields.length;
  const edgeTypes = meta.edge_types[0];
  const eTypeIdx = edgeFields.indexOf('type');
  const eNameIdx = edgeFields.indexOf('name_or_index');
  const eToNodeIdx = edgeFields.indexOf('to_node');

  const nodeCount = Math.floor(nodes.length / nodeStride);
  const edgeStarts = new Int32Array(nodeCount + 1);
  let runningEdgeOffset = 0;

  const constructorStats = new Map();
  const detachedCandidates = [];
  const filterLower = String(targetFilter || '').trim().toLowerCase();

  for (let n = 0; n < nodeCount; n++) {
    edgeStarts[n] = runningEdgeOffset;
    const base = n * nodeStride;
    const eCount = nodes[base + edgeCountIdx];
    runningEdgeOffset += eCount * edgeStride;

    const nType = nodeTypes[nodes[base + typeIdx]] || '';
    const nName = strings[nodes[base + nameIdx]] || '';
    const selfSize = nodes[base + selfSizeIdx] || 0;

    if (nType === 'object' || nType === 'native') {
      const prev = constructorStats.get(nName) || { name: nName, count: 0, selfSizeBytes: 0 };
      prev.count++;
      prev.selfSizeBytes += selfSize;
      constructorStats.set(nName, prev);
    }

    const isDetached = nName.startsWith('Detached ') || /^Detached\b/i.test(nName);
    const matchesFilter = filterLower ? nName.toLowerCase().includes(filterLower) : isDetached;

    if (matchesFilter && n > 0) {
      detachedCandidates.push({
        nodeOrdinal: n,
        id: `@${nodes[base + idIdx]}`,
        type: nType,
        name: nName,
        selfSizeBytes: selfSize,
      });
    }
  }
  edgeStarts[nodeCount] = runningEdgeOffset;

  const targetOrdinals = new Set(
    detachedCandidates
      .sort((a, b) => b.selfSizeBytes - a.selfSizeBytes)
      .slice(0, maxRetainers)
      .map((c) => c.nodeOrdinal)
  );

  // BFS from GC Root (ordinal 0) to discover shortest strong retaining paths
  const parentNode = new Int32Array(nodeCount).fill(-1);
  const parentEdgeLabel = new Array(nodeCount);
  const visited = new Uint8Array(nodeCount);
  const queue = new Int32Array(nodeCount);
  let head = 0;
  let tail = 0;

  if (nodeCount > 0 && targetOrdinals.size > 0) {
    visited[0] = 1;
    queue[tail++] = 0;
    let remainingTargets = targetOrdinals.size;

    while (head < tail && remainingTargets > 0) {
      const cur = queue[head++];
      const eStart = edgeStarts[cur];
      const eEnd = edgeStarts[cur + 1];

      for (let e = eStart; e < eEnd; e += edgeStride) {
        const edgeType = edgeTypes[edges[e + eTypeIdx]] || '';
        if (edgeType === 'weak' || edgeType === 'shortcut') continue;

        const toRaw = edges[e + eToNodeIdx];
        const toOrd = Math.floor(toRaw / nodeStride);
        if (toOrd <= 0 || toOrd >= nodeCount || visited[toOrd]) continue;

        visited[toOrd] = 1;
        parentNode[toOrd] = cur;
        const rawEdgeName = edges[e + eNameIdx];
        parentEdgeLabel[toOrd] =
          edgeType === 'element' || edgeType === 'hidden'
            ? `[${rawEdgeName}]`
            : `.${strings[rawEdgeName] || rawEdgeName}`;
        queue[tail++] = toOrd;

        if (targetOrdinals.has(toOrd)) {
          remainingTargets--;
        }
      }
    }
  }

  const buildPath = (ord) => {
    const chain = [];
    let cur = ord;
    let guard = 0;
    while (cur > 0 && parentNode[cur] !== -1 && guard++ < 14) {
      const p = parentNode[cur];
      const pBase = p * nodeStride;
      const pName = strings[nodes[pBase + nameIdx]] || nodeTypes[nodes[pBase + typeIdx]] || 'root';
      const edgeLbl = parentEdgeLabel[cur] || '';
      chain.unshift(`${pName}${edgeLbl}`);
      cur = p;
    }
    return chain.join(' -> ');
  };

  const retainers = detachedCandidates.slice(0, maxRetainers).map((c) => ({
    id: c.id,
    name: c.name,
    type: c.type,
    selfSizeBytes: c.selfSizeBytes,
    retainingPath: buildPath(c.nodeOrdinal) || '(unreachable / pending GC)',
  }));

  const topConstructors = Array.from(constructorStats.values())
    .sort((a, b) => b.selfSizeBytes - a.selfSizeBytes)
    .slice(0, 20)
    .map((x) => ({
      constructor: x.name,
      count: x.count,
      selfSizeKB: Number((x.selfSizeBytes / 1024).toFixed(1)),
    }));

  const totalDetachedDomCount = Array.from(constructorStats.values())
    .filter((x) => x.name.startsWith('Detached '))
    .reduce((acc, x) => acc + x.count, 0);

  return {
    totalNodes: nodeCount,
    detachedDomCount: totalDetachedDomCount,
    matchedCount: detachedCandidates.length,
    retainers,
    topConstructors,
  };
}

