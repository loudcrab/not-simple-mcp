// Not Simple MCP v2.3 — Unified 47-Tool Execution Engine
// Combines isolated multi-agent Tab Groups, per-tab concurrency locking, Risk/Audit security checks,
// Accessibility Tree [ref_N] + Snapshot Diffs, React/Vue Fiber & CSS Cascade Inspector, CDP Logpoints,
// Persistent .user.js QA Userscripts, Screencast/Transparent PNG, Heap Retainers, WebAuthn & Playwright Codegen.

import {
  extractPageStructured,
  handleParallelExtract,
  handleWebSearch,
  handleSemanticTabSearch,
} from './research-engine.js';
import {
  handleA11ySeoAudit,
  handlePerformanceAudit,
  handleInspectElement,
  handlePageAnnotate,
  handleStorageManager,
  handleChromeContext,
} from './audits-and-inspect.js';
import { DownloadTracker, SessionTraceManager, WorkflowManager } from './workflow-manager.js';
import { UserscriptManager, formatUserScript } from './userscript-manager.js';

const ROLE_SYNONYMS = {
  button: ['button', 'submit', 'tab', 'switch', 'menuitem'],
  btn: ['button', 'submit'],
  link: ['link'],
  input: ['textbox', 'searchbox', 'combobox', 'spinbutton'],
  field: ['textbox', 'searchbox', 'combobox'],
  textbox: ['textbox', 'searchbox'],
  search: ['searchbox', 'textbox'],
  checkbox: ['checkbox', 'switch'],
  radio: ['radio'],
  dropdown: ['combobox', 'listbox'],
  select: ['combobox', 'listbox', 'option'],
  menu: ['menu', 'menubar', 'menuitem'],
  tab: ['tab'],
  slider: ['slider'],
  heading: ['heading'],
  image: ['img'],
  icon: ['img', 'button'],
};

const SENSITIVE_KEY_RE =
  /^(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|authorization|cookie|set-cookie|session[_-]?id|jwt|bearer)$/i;
const JWT_VALUE_RE = /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/;
const MAX_CACHED_IMAGES = 50;

const KEY_DEFINITIONS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
};

function editDistanceAtMostOne(a, b) {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      diffs++;
      if (diffs > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else {
        i++;
        j++;
      }
    }
  }
  return true;
}

export function scoreFindItems(items, query) {
  const cleanQuery = String(query || '').toLowerCase().trim();
  if (!cleanQuery) return [];

  const tokens = cleanQuery
    .split(/[\s,._\-/]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  const targetRoles = new Set();
  for (const tok of tokens) {
    if (ROLE_SYNONYMS[tok]) {
      for (const r of ROLE_SYNONYMS[tok]) targetRoles.add(r);
    }
  }

  const scored = [];
  for (const item of items) {
    let score = 0;
    const reasons = [];

    const name = (item.name || '').toLowerCase();
    const aria = (item.ariaLabel || '').toLowerCase();
    const label = (item.labelText || '').toLowerCase();
    const placeholder = (item.placeholder || '').toLowerCase();
    const title = (item.title || '').toLowerCase();
    const alt = (item.alt || '').toLowerCase();
    const testId = (item.testId || '').toLowerCase();
    const idAttr = (item.idAttr || '').toLowerCase();
    const value = (item.value || '').toLowerCase();
    const container = (item.containerText || '').toLowerCase();
    const role = (item.role || '').toLowerCase();

    const primaryText = `${name} ${aria} ${label} ${placeholder} ${title} ${alt}`.trim();

    if (primaryText.includes(cleanQuery)) {
      score += 65;
      reasons.push('exact phrase in label/name');
    } else if (testId.includes(cleanQuery) || idAttr.includes(cleanQuery)) {
      score += 55;
      reasons.push('exact match in testId/id');
    }

    if (targetRoles.size > 0) {
      if (targetRoles.has(role)) {
        score += 35;
        reasons.push(`role=${role}`);
      } else {
        score -= 25;
      }
    } else if (
      ['button', 'link', 'textbox', 'combobox', 'checkbox', 'radio', 'searchbox', 'switch'].includes(role)
    ) {
      score += 12;
    }

    let matchedTokens = 0;
    const primaryWords = primaryText.split(/[\s,._\-/]+/).filter(Boolean);

    for (const tok of tokens) {
      if (ROLE_SYNONYMS[tok] && ROLE_SYNONYMS[tok].includes(role)) {
        matchedTokens++;
        continue;
      }
      if (name === tok || aria === tok || label === tok || testId === tok) {
        score += 35;
        matchedTokens++;
        reasons.push(`exact="${tok}"`);
      } else if (primaryText.includes(tok)) {
        score += 22;
        matchedTokens++;
        reasons.push(`label~"${tok}"`);
      } else if (testId.includes(tok) || idAttr.includes(tok)) {
        score += 18;
        matchedTokens++;
        reasons.push(`id~"${tok}"`);
      } else if (value.includes(tok)) {
        score += 14;
        matchedTokens++;
        reasons.push(`value~"${tok}"`);
      } else if (container.includes(tok)) {
        score += 8;
        matchedTokens++;
        reasons.push(`context~"${tok}"`);
      } else if (tok.length >= 4 && primaryWords.some((w) => editDistanceAtMostOne(w, tok))) {
        score += 10;
        matchedTokens++;
        reasons.push(`fuzzy~"${tok}"`);
      }
    }

    if (tokens.length > 1 && matchedTokens === tokens.length) {
      score += 25;
    }

    if (score > 0) {
      scored.push({
        ref: item.ref,
        role: item.role,
        name: item.name || item.ariaLabel || item.labelText || item.placeholder || item.testId || '',
        value: item.value || undefined,
        score,
        reason: reasons.slice(0, 3).join(', '),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 20);
}

const DEFAULT_JS_LIMITS = { maxChars: 120000, maxItems: 1000 };

export function sanitizeJsValue(val, depth = 0, limits = DEFAULT_JS_LIMITS) {
  if (depth > 6 || val === null || val === undefined) return val;
  const maxChars = limits?.maxChars || DEFAULT_JS_LIMITS.maxChars;
  const maxItems = limits?.maxItems || DEFAULT_JS_LIMITS.maxItems;
  if (typeof val === 'string') {
    if (JWT_VALUE_RE.test(val.trim())) return '[REDACTED_JWT]';
    if (val.length > maxChars) return val.slice(0, maxChars) + '... [truncated]';
    return val;
  }
  if (Array.isArray(val)) {
    return val.slice(0, maxItems).map((item) => sanitizeJsValue(item, depth + 1, limits));
  }
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeJsValue(v, depth + 1, limits);
      }
    }
    return out;
  }
  return val;
}

export function computeSnapshotDiff(prevSignatures = {}, nextSignatures = {}) {
  const added = [];
  const changed = [];
  const removed = [];
  let unchangedCount = 0;

  for (const [ref, nextLine] of Object.entries(nextSignatures)) {
    if (!(ref in prevSignatures)) {
      added.push(`+ ${nextLine}`);
    } else if (prevSignatures[ref] !== nextLine) {
      changed.push(`~ ${nextLine} (was: ${prevSignatures[ref]})`);
    } else {
      unchangedCount++;
    }
  }

  for (const [ref, prevLine] of Object.entries(prevSignatures)) {
    if (!(ref in nextSignatures)) {
      removed.push(`- ${prevLine}`);
    }
  }

  const diffLines = [...added.slice(0, 120), ...changed.slice(0, 120), ...removed.slice(0, 80)];
  return {
    addedCount: added.length,
    changedCount: changed.length,
    removedCount: removed.length,
    unchangedCount,
    diffText: diffLines.length > 0 ? diffLines.join('\n') : '(no visible accessibility changes)',
    added: added.slice(0, 80),
    changed: changed.slice(0, 80),
    removed: removed.slice(0, 60),
  };
}

export class BrowserToolExecutor {
  constructor({
    tabGroupManager,
    cdpManager,
    permissionManager,
    tabUiManager,
    downloadTracker,
    traceManager,
    workflowManager,
    userscriptManager,
    playOffscreenSound,
    ensureOffscreenDocument,
    requestLlmFind,
  }) {
    this.tabGroupManager = tabGroupManager;
    this.cdp = cdpManager;
    this.permissions = permissionManager;
    this.tabUiManager = tabUiManager || null;
    this.downloadTracker = downloadTracker || new DownloadTracker();
    this.traceManager = traceManager || new SessionTraceManager();
    this.workflowManager =
      workflowManager ||
      new WorkflowManager({
        tabGroupManager,
        getToolExecutor: () => this,
      });
    this.userscriptManager =
      userscriptManager ||
      new UserscriptManager({
        securityManager: permissionManager,
      });
    this.playOffscreenSound = playOffscreenSound || (() => {});
    this.ensureOffscreenDocument = ensureOffscreenDocument || (async () => {});
    this.requestLlmFind = requestLlmFind || null;

    /** @type {Map<string, { dataUrl: string, base64: string, width: number, height: number, ts: number }>} */
    this.capturedImages = new Map();
    this.imageCounter = 0;

    /** @type {Map<number, { active: boolean, frames: Array<object>, startedAt: number }>} */
    this.gifRecorders = new Map();

    /** @type {Map<number, Promise<any>>} */
    this.tabQueues = new Map();

    /** @type {Map<string, Function>} */
    this.pendingTabAsks = new Map();
    /** @type {Map<string, Function>} */
    this.pendingPickers = new Map();
    /** @type {Map<number, Record<string, string>>} */
    this.lastSnapshots = new Map();
    /** @type {Map<number, object>} */
    this.devToolsSelections = new Map();
    /** @type {Map<number, Array<object>>} */
    this.tabStickers = new Map();
    /** @type {Map<string, Function>} */
    this.pendingStickerSessions = new Map();
    this.lastUserPick = null;
  }

  setDevToolsSelection(tabId, selection) {
    if (typeof tabId === 'number' && selection) {
      this.devToolsSelections.set(tabId, selection);
    }
  }

  async recordStickerFromPage(tabId, sticker) {
    if (typeof tabId !== 'number' || !sticker) return null;
    const enriched = { ...sticker };
    if (sticker.selector && typeof chrome !== 'undefined' && chrome.scripting?.executeScript) {
      const meta = await chrome.scripting
        .executeScript({
          target: { tabId },
          world: 'MAIN',
          args: [sticker.selector],
          func: (sel) => {
            const node = document.querySelector(sel);
            if (!node) return null;
            return {
              ref: typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(node) : null,
              framework: typeof window.__nsmInspectFramework === 'function' ? window.__nsmInspectFramework(node) : null,
            };
          },
        })
        .then((r) => r?.[0]?.result || null)
        .catch(() => null);
      if (meta?.ref) enriched.ref = meta.ref;
      if (meta?.framework) enriched.framework = meta.framework;
    }
    const list = this.tabStickers.get(tabId) || [];
    const idx = list.findIndex((s) => s.id === enriched.id);
    if (idx >= 0) list[idx] = enriched;
    else list.push(enriched);
    this.tabStickers.set(tabId, list);
    return enriched;
  }

  resolveStickerSession(requestId, payload) {
    const fn = this.pendingStickerSessions.get(requestId);
    if (!fn) return false;
    this.pendingStickerSessions.delete(requestId);
    fn(payload);
    return true;
  }

  cleanupTab(tabId) {
    this.lastSnapshots.delete(tabId);
    this.devToolsSelections.delete(tabId);
    this.tabStickers.delete(tabId);
    this.gifRecorders.delete(tabId);
  }

  resolveTabAsk(requestId, decision) {
    const fn = this.pendingTabAsks.get(requestId);
    if (!fn) return false;
    this.pendingTabAsks.delete(requestId);
    fn(decision);
    return true;
  }

  resolvePickerResult(requestId, payload) {
    const fn = this.pendingPickers.get(requestId);
    if (!fn) return false;
    this.pendingPickers.delete(requestId);
    fn(payload);
    return true;
  }

  async ensureVisualIndicatorInjected(tabId) {
    if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) return;
    await chrome.scripting
      .executeScript({
        target: { tabId },
        files: ['shared/i18n.js', 'content/cursor-motion.js', 'content/agent-visual-indicator.js'],
      })
      .catch(() => {});
  }

  attachDownloadNotes(tabId, sinceTs, out) {
    if (!out || typeof out !== 'object' || !this.downloadTracker) return out;
    const dls = this.downloadTracker.getRecentForTab(tabId, sinceTs);
    if (dls.length > 0) {
      out.downloads = dls;
    }
    return out;
  }

  async withTabLock(tabId, fn) {
    if (typeof tabId !== 'number' || Number.isNaN(tabId)) {
      return fn();
    }
    const prev = this.tabQueues.get(tabId) || Promise.resolve();
    let release;
    const next = new Promise((r) => (release = r));
    this.tabQueues.set(tabId, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  cacheImage(shot) {
    const imageId = `img_${++this.imageCounter}`;
    this.capturedImages.set(imageId, { ...shot, ts: Date.now() });
    if (this.capturedImages.size > MAX_CACHED_IMAGES) {
      const oldestKey = this.capturedImages.keys().next().value;
      if (oldestKey) this.capturedImages.delete(oldestKey);
    }
    return imageId;
  }

  async resolveTargetLabelForSecurity(tabId, args) {
    if (!args) return { targetLabel: '' };
    const refs = [];
    const selectors = [];
    if (args.ref) refs.push(args.ref);
    if (args.submitRef) refs.push(args.submitRef);
    if (args.selector) selectors.push(args.selector);
    if (Array.isArray(args.fields)) {
      for (const f of args.fields) {
        if (f?.ref) refs.push(f.ref);
        if (f?.selector) selectors.push(f.selector);
      }
    }
    const coord = Array.isArray(args.coordinate) ? args.coordinate : null;
    if (refs.length === 0 && selectors.length === 0 && !coord) return { targetLabel: '' };

    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [refs, selectors, coord],
        func: (refList, selList, pt) => {
          const candidates = [];
          for (const r of refList || []) {
            const el = window.__nsmElementMap?.[r]?.deref();
            if (el) candidates.push(el);
          }
          for (const s of selList || []) {
            try {
              const el = document.querySelector(s);
              if (el) candidates.push(el);
            } catch {}
          }
          if (Array.isArray(pt) && pt.length >= 2) {
            const el = document.elementFromPoint(pt[0], pt[1]);
            if (el) candidates.push(el);
          }
          if (candidates.length === 0) return { targetLabel: '' };
          const labels = [];
          let isSensitiveField = false;
          for (const el of candidates) {
            const text = (
              el.innerText ||
              el.value ||
              el.getAttribute('aria-label') ||
              el.getAttribute('name') ||
              el.getAttribute('placeholder') ||
              ''
            )
              .trim()
              .slice(0, 100);
            if (text) labels.push(text);
            if (
              el.tagName?.toLowerCase() === 'input' &&
              (el.type === 'password' || /cc-|card|cvv/i.test(el.autocomplete || el.name || ''))
            ) {
              isSensitiveField = true;
            }
          }
          return { targetLabel: labels.join(' | ').slice(0, 240), isSensitiveField };
        },
      });
      return res?.[0]?.result || { targetLabel: '' };
    } catch {
      return { targetLabel: '' };
    }
  }

  async executeTool(sessionId = 'default', toolName, args = {}, internalOpts = {}) {
    const startTs = Date.now();
    const skipLock = Boolean(internalOpts.skipLock);

    // 1. Session-level & Workspace tools (no existing tabId confinement required)
    if (toolName === 'tabs_context_mcp') {
      return this.tabGroupManager.getOrCreateSessionTabContext(sessionId, {
        createIfEmpty: args.createIfEmpty !== false,
        displayName: args.displayName || 'Not Simple',
        color: args.color || null,
        lifecycle: args.lifecycle || null,
        isolatedWindow: args.isolatedWindow !== undefined ? Boolean(args.isolatedWindow) : null,
      });
    }

    if (toolName === 'tabs_create_mcp') {
      const targetUrl = args.url || 'about:blank';
      if (targetUrl && targetUrl !== 'about:blank') {
        const perm = await this.permissions.checkToolPermission(
          sessionId,
          null,
          'navigate',
          targetUrl,
          { url: targetUrl }
        );
        if (!perm.allowed) throw new Error(perm.error);
      }
      await this.tabGroupManager.markRunning(sessionId);
      try {
        const created = await this.tabGroupManager.createTabInSession(sessionId, {
          url: targetUrl,
          active: Boolean(args.active),
          displayName: args.displayName,
          color: args.color,
          lifecycle: args.lifecycle,
          isolatedWindow: args.isolatedWindow !== undefined ? Boolean(args.isolatedWindow) : null,
        });
        this.permissions.recordAudit({
          sessionId,
          tabId: created.createdTabId,
          tool: toolName,
          domain: this.permissions.extractDomain(targetUrl),
          riskTier: targetUrl === 'about:blank' ? 'safe_read' : 'interact',
          decision: 'auto',
          status: 'ok',
          durationMs: Date.now() - startTs,
          summary: `tabs_create_mcp(${targetUrl})`,
        });
        return created;
      } finally {
        this.tabGroupManager.scheduleMarkCompleted(sessionId);
      }
    }

    if (toolName === 'tabs_manage_mcp') {
      if (args.action === 'adopt_tab') {
        const perm = await this.permissions.checkToolPermission(sessionId, args.tabId, toolName, null, args);
        if (!perm.allowed) throw new Error(perm.error);
      }
      return this.tabGroupManager.manageSessionGroup(sessionId, args);
    }

    if (toolName === 'web_search') {
      await this.tabGroupManager.markRunning(sessionId);
      try {
        const perm = await this.permissions.checkToolPermission(
          sessionId,
          args.tabId || null,
          toolName,
          args.customUrlTemplate || `https://${args.engine || 'duckduckgo'}.com`,
          args
        );
        if (!perm.allowed) throw new Error(perm.error);
        const res = await handleWebSearch(this.tabGroupManager, this.permissions, sessionId, args);
        this.permissions.recordAudit({
          sessionId,
          tabId: args.tabId,
          tool: toolName,
          domain: args.engine || 'duckduckgo',
          riskTier: 'safe_read',
          decision: perm.decision || 'auto',
          status: 'ok',
          durationMs: Date.now() - startTs,
          summary: `web_search("${args.query}") -> ${res.resultCount} results`,
        });
        return res;
      } finally {
        this.tabGroupManager.scheduleMarkCompleted(sessionId);
      }
    }

    if (toolName === 'parallel_extract') {
      await this.tabGroupManager.markRunning(sessionId);
      try {
        const res = await handleParallelExtract(this.tabGroupManager, this.permissions, sessionId, args);
        this.permissions.recordAudit({
          sessionId,
          tool: toolName,
          riskTier: 'safe_read',
          decision: 'auto',
          status: 'ok',
          durationMs: Date.now() - startTs,
          summary: `parallel_extract(${res.succeeded}/${res.totalRequested} OK)`,
        });
        return res;
      } finally {
        this.tabGroupManager.scheduleMarkCompleted(sessionId);
      }
    }

    if (toolName === 'semantic_tab_search') {
      if (args.scope === 'all_tabs') {
        const perm = await this.permissions.checkToolPermission(sessionId, null, 'chrome_context', null, {
          action: 'list_all_tabs',
          query: args.query,
        });
        if (!perm.allowed) throw new Error(perm.error);
      }
      return handleSemanticTabSearch(this.tabGroupManager, sessionId, args);
    }

    if (toolName === 'chrome_context') {
      const perm = await this.permissions.checkToolPermission(sessionId, null, toolName, null, args);
      if (!perm.allowed) throw new Error(perm.error);
      const res = await handleChromeContext(args);
      this.permissions.recordAudit({
        sessionId,
        tool: toolName,
        riskTier: perm.tier || 'sensitive',
        decision: perm.decision || 'auto',
        status: 'ok',
        durationMs: Date.now() - startTs,
        summary: `chrome_context.${args.action}`,
      });
      this.traceManager.recordSpan({
        sessionId,
        tool: toolName,
        action: args.action,
        startTs,
        endTs: Date.now(),
        status: 'ok',
      });
      return res;
    }

    if (toolName === 'update_plan') {
      const perm = await this.permissions.checkToolPermission(sessionId, args.tabId || null, toolName, null, args);
      if (!perm.allowed) throw new Error(perm.error);
      const plan = this.permissions.approvePlanDomains(sessionId, args.domains || [], args.approach || '');
      this.traceManager.recordSpan({
        sessionId,
        tool: toolName,
        startTs,
        endTs: Date.now(),
        status: 'ok',
      });
      return { status: 'plan_approved', sessionId, ...plan };
    }

    if (toolName === 'session_trace') {
      return this.handleSessionTrace(sessionId, args);
    }

    if (toolName === 'request_user_tab') {
      return this.handleRequestUserTab(sessionId, args);
    }

    if (toolName === 'pick_from_page') {
      return this.handlePickFromPage(sessionId, args);
    }

    if (toolName === 'workflow_recorder') {
      const perm = await this.permissions.checkToolPermission(sessionId, args.tabId || null, toolName, null, args);
      if (!perm.allowed) throw new Error(perm.error);
      return this.handleWorkflowRecorder(sessionId, args);
    }

    if (toolName === 'userscript_manager') {
      let targetTabUrl = null;
      if (typeof args.tabId === 'number') {
        const asserted = await this.tabGroupManager.assertTabConfinement(sessionId, args.tabId);
        targetTabUrl = asserted.tab?.url || null;
      }
      const perm = await this.permissions.checkToolPermission(
        sessionId,
        args.tabId || null,
        toolName,
        targetTabUrl,
        args
      );
      if (!perm.allowed) throw new Error(perm.error);
      const res = await this.handleUserscriptManager(sessionId, args, targetTabUrl);
      this.permissions.recordAudit({
        sessionId,
        tabId: args.tabId || null,
        tool: toolName,
        riskTier: perm.tier || 'safe_read',
        decision: perm.decision || 'auto',
        status: 'ok',
        durationMs: Date.now() - startTs,
        summary: `userscript_manager.${args.action || 'list'}`,
      });
      return res;
    }

    if (toolName === 'wipe_logs' && args.tabId === undefined) {
      const clearedTrace = args.clearTraces !== false ? this.traceManager.clear(sessionId) : { cleared: 0 };
      return { status: 'wiped', scope: 'session', traceSpansCleared: clearedTrace.cleared };
    }

    // 2. All tab-targeted tools enforce strict tab confinement
    const tabId = Number(args.tabId);
    const runForTab = async () => {
      const { tab, session } = await this.tabGroupManager.assertTabConfinement(sessionId, tabId);

      // Resolve clicked/filled target label for dangerous-action guard
      let extraContext = { agentName: session.agentName || session.baseTitle };
      if (
        (toolName === 'computer' &&
          ['left_click', 'double_click', 'triple_click', 'middle_click', 'right_click'].includes(args.action)) ||
        toolName === 'form_input'
      ) {
        const resolvedMeta = await this.resolveTargetLabelForSecurity(tabId, args);
        extraContext = { ...extraContext, ...resolvedMeta };
      }

      const targetPermUrl =
        toolName === 'navigate'
          ? args.url
          : toolName === 'storage_manager'
            ? args.url || tab.url
            : tab.url;

      const perm = await this.permissions.checkToolPermission(
        sessionId,
        tabId,
        toolName,
        targetPermUrl,
        args,
        extraContext
      );
      if (!perm.allowed) {
        throw new Error(perm.error);
      }

      await this.tabGroupManager.markRunning(sessionId);
      const urlBeforeAction = tab.url || '';
      this.downloadTracker?.noteTabAction(tabId);

      try {
        let out;
        switch (toolName) {
          case 'navigate':
            out = await this.handleNavigate(session, tabId, args);
            break;
          case 'read_page':
            out = await this.handleReadPage(tabId, args);
            break;
          case 'find':
            out = await this.handleFind(tabId, args);
            break;
          case 'smart_act':
            out = await this.handleSmartAct(session, tabId, args);
            break;
          case 'form_input':
            out = await this.handleFormInput(session, tabId, args);
            break;
          case 'computer':
            out = await this.handleComputer(session, tabId, args);
            break;
          case 'javascript_tool':
            out = await this.handleJavaScriptTool(tabId, args);
            break;
          case 'get_page_text':
            out = await this.handleGetPageText(tabId, args);
            break;
          case 'extract_markdown':
            out = await extractPageStructured(tabId, args);
            break;
          case 'wait_for':
            out = await this.handleWaitFor(tabId, args);
            break;
          case 'read_console_messages':
            out = await this.handleReadConsole(tabId, args);
            break;
          case 'read_network_requests':
            out = await this.handleReadNetwork(tabId, args);
            break;
          case 'read_network_body':
            out = await this.cdp.getNetworkResponseBody(tabId, args.requestId, {
              maxChars: Number(args.maxChars || args.max_chars || 25000),
            });
            break;
          case 'network_intercept':
            out = await this.handleNetworkIntercept(tabId, args);
            break;
          case 'emulate_environment':
            out = await this.cdp.emulateEnvironment(tabId, args);
            break;
          case 'resize_window':
            out = await this.handleResizeWindow(tab, args);
            break;
          case 'capture_page':
            out = await this.handleCapturePage(tabId, args);
            break;
          case 'handle_dialog':
            out = await this.handleDialog(tabId, args);
            break;
          case 'a11y_seo_audit':
            await this.ensureAccessibilityScript(tabId);
            out = await handleA11ySeoAudit(tabId, args);
            break;
          case 'performance_audit':
            out = await handlePerformanceAudit(this.cdp, tabId, args);
            break;
          case 'memory_diagnostics':
            out = await this.cdp.getMemoryDiagnostics(tabId, args);
            break;
          case 'inspect_element':
            await this.ensureAccessibilityScript(tabId);
            out = await handleInspectElement(this.cdp, tabId, args, this.devToolsSelections.get(tabId) || null);
            break;
          case 'page_annotate':
            await this.ensureAccessibilityScript(tabId);
            out = await handlePageAnnotate(tabId, args, this.buildStickerController(session));
            break;
          case 'set_logpoints':
            out = await this.handleSetLogpoints(tabId, args);
            break;
          case 'wipe_logs':
            out = this.handleWipeLogs(sessionId, tabId, args);
            break;
          case 'configure_webauthn':
            out = await this.cdp.configureWebAuthn(tabId, args);
            break;
          case 'storage_manager':
            out = await handleStorageManager(this.cdp, tabId, tab.url, args);
            break;
          case 'upload_image':
            out = await this.handleUploadImage(tabId, args);
            break;
          case 'file_upload':
            out = await this.handleFileUpload(tabId, args);
            break;
          case 'gif_creator':
            out = await this.handleGifCreator(tabId, args);
            break;
          case 'browser_batch':
            out = await this.handleBrowserBatch(sessionId, tabId, args);
            break;
          case 'tab_ui_overlay':
            if (!this.tabUiManager) throw new Error('TabUiOverlayManager is not initialized');
            out = await this.tabUiManager.execute(session, tabId, args);
            break;
          case 'execute_page_tool':
            out = await this.handleExecutePageTool(tabId, args);
            break;
          default:
            throw new Error(`Unknown tool: ${toolName}`);
        }

        // Attach automatic download tracking notes on interactive / navigation tools
        if (['navigate', 'computer', 'form_input', 'smart_act', 'javascript_tool', 'browser_batch'].includes(toolName)) {
          out = this.attachDownloadNotes(tabId, startTs, out);
        }

        // Check unexpected cross-domain transitions after interactive page actions
        if (
          typeof chrome !== 'undefined' &&
          ['computer', 'form_input', 'smart_act', 'javascript_tool', 'execute_page_tool'].includes(toolName)
        ) {
          const afterTab = await chrome.tabs?.get?.(tabId).catch(() => null);
          if (afterTab?.url && urlBeforeAction && afterTab.url !== urlBeforeAction) {
            const trans = await this.permissions.checkUnexpectedDomainTransition(
              sessionId,
              tabId,
              urlBeforeAction,
              afterTab.url,
              session.agentName || session.baseTitle
            );
            if (!trans.ok) {
              throw new Error(trans.error);
            }
            if (trans.toDomain && out && typeof out === 'object') {
              out.domainTransition = { from: trans.fromDomain, to: trans.toDomain };
            }
          }
        }

        const endTs = Date.now();
        this.permissions.recordAudit({
          sessionId,
          agentName: session.agentName || session.baseTitle,
          tabId,
          tool: toolName,
          domain: this.permissions.extractDomain(tab.url),
          riskTier: perm.tier || 'safe_read',
          decision: perm.decision || 'auto',
          status: 'ok',
          durationMs: endTs - startTs,
          summary: `${toolName}${args.action ? '.' + args.action : ''}`,
        });
        this.traceManager?.recordSpan({
          sessionId,
          agentName: session.agentName || session.baseTitle,
          tool: toolName,
          action: args.action,
          tabId,
          url: tab.url,
          startTs,
          endTs,
          status: 'ok',
        });

        return out;
      } catch (err) {
        const endTs = Date.now();
        this.permissions.recordAudit({
          sessionId,
          agentName: session.agentName || session.baseTitle,
          tabId,
          tool: toolName,
          domain: this.permissions.extractDomain(tab.url),
          riskTier: perm.tier || 'safe_read',
          decision: perm.decision || 'auto',
          status: 'error',
          durationMs: endTs - startTs,
          summary: err?.message || String(err),
        });
        this.traceManager?.recordSpan({
          sessionId,
          agentName: session.agentName || session.baseTitle,
          tool: toolName,
          action: args.action,
          tabId,
          url: tab.url,
          startTs,
          endTs,
          status: 'error',
          error: err?.message || String(err),
        });
        throw err;
      } finally {
        if (!skipLock) {
          this.tabGroupManager.scheduleMarkCompleted(sessionId);
        }
      }
    };

    return skipLock ? runForTab() : this.withTabLock(tabId, runForTab);
  }

  async waitForTabLoad(tabId, timeoutMs = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const t = await chrome.tabs.get(tabId).catch(() => null);
      if (!t || t.status === 'complete') return t;
      await new Promise((r) => setTimeout(r, 150));
    }
    return chrome.tabs.get(tabId).catch(() => null);
  }

  async ensureAccessibilityScript(tabId) {
    const check = await chrome.scripting
      .executeScript({
        target: { tabId },
        world: 'MAIN',
        func: () => typeof window.__generateAccessibilityTree === 'function',
      })
      .catch(() => [{ result: false }]);

    if (!check?.[0]?.result) {
      await chrome.scripting
        .executeScript({
          target: { tabId },
          world: 'MAIN',
          files: ['content/accessibility-tree.js'],
        })
        .catch(() => {});
    }
  }

  async recordGifFrameIfActive(tabId, meta = {}) {
    const rec = this.gifRecorders.get(tabId);
    if (!rec || !rec.active) return;
    try {
      const shot = await this.cdp.captureScreenshot(tabId, { format: 'png' });
      rec.frames.push({
        dataUrl: shot.dataUrl,
        timestamp: Date.now(),
        delay: meta.delay || 850,
        coordinate: meta.coordinate || null,
        startCoordinate: meta.startCoordinate || null,
        label: meta.label || '',
      });
    } catch {}
  }

  // ==================== HANDLERS ====================

  async handleNavigate(session, tabId, args) {
    const rawUrl = String(args.url || (args.reload ? 'reload' : '')).trim();
    const force = Boolean(args.force);
    if (!rawUrl) throw new Error('url is required for navigate');

    let cdpAttached = false;
    try {
      await this.cdp.ensureAttached(tabId);
      cdpAttached = true;
    } catch {}

    let initScriptMeta = null;
    if (cdpAttached && args.clearInitScripts) {
      await this.cdp.clearInitScripts(tabId).catch(() => {});
    }
    if (cdpAttached && args.initScript) {
      initScriptMeta = await this.cdp.addInitScript(tabId, args.initScript);
    }

    this.cdp.beforeUnloadState.set(tabId, {
      force,
      triggered: false,
      message: '',
    });

    try {
      if (rawUrl.toLowerCase() === 'back') {
        await chrome.tabs.goBack(tabId);
      } else if (rawUrl.toLowerCase() === 'forward') {
        await chrome.tabs.goForward(tabId);
      } else if (rawUrl.toLowerCase() === 'reload' || args.reload === true) {
        if (cdpAttached) {
          await this.cdp.reloadTab(tabId, { ignoreCache: Boolean(args.ignoreCache) });
        } else {
          await chrome.tabs.reload(tabId, { bypassCache: Boolean(args.ignoreCache) });
        }
      } else {
        const normalizedUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl)
          ? rawUrl
          : `https://${rawUrl}`;
        if (args.relaxCoop && typeof chrome !== 'undefined' && chrome.declarativeNetRequest?.updateSessionRules) {
          const ruleId = 900000 + (tabId % 90000);
          await chrome.declarativeNetRequest
            .updateSessionRules({
              removeRuleIds: [ruleId],
              addRules: [
                {
                  id: ruleId,
                  priority: 1,
                  action: {
                    type: 'modifyHeaders',
                    responseHeaders: [
                      {
                        header: 'cross-origin-opener-policy',
                        operation: 'set',
                        value: 'same-origin-allow-popups',
                      },
                    ],
                  },
                  condition: {
                    tabIds: [tabId],
                    resourceTypes: ['main_frame'],
                  },
                },
              ],
            })
            .catch(() => {});
        }
        if (cdpAttached) {
          const navRes = await this.cdp.sendCommand(tabId, 'Page.navigate', { url: normalizedUrl });
          if (navRes?.errorText && /ERR_ABORTED|DOWNLOAD/i.test(String(navRes.errorText))) {
            await new Promise((r) => setTimeout(r, 400));
            const dls = this.downloadTracker?.getRecentForTab(tabId, Date.now() - 3000) || [];
            if (dls.length > 0) {
              return {
                status: 'download_started',
                tabId,
                url: normalizedUrl,
                message: 'URL responded with a file download instead of a document navigation.',
                downloads: dls,
              };
            }
          }
        } else {
          await chrome.tabs.update(tabId, { url: normalizedUrl });
        }
      }

      await new Promise((r) => setTimeout(r, 250));
      const unloadState = this.cdp.beforeUnloadState.get(tabId);
      if (unloadState && unloadState.triggered && !force) {
        return {
          status: 'navigate_beforeunload_blocked',
          message:
            unloadState.message ||
            'Navigation was blocked by a beforeunload dialog (unsaved changes). Retry with force=true to proceed.',
          tabId,
        };
      }

      const updatedTab = await this.waitForTabLoad(tabId, 12000);
      if (updatedTab) {
        await this.tabGroupManager.injectMinimizedClickGuardIfNeeded(tabId, updatedTab.windowId);
      }

      await chrome.tabs
        .sendMessage(tabId, {
          type: 'SHOW_AGENT_INDICATORS',
          label: `${session.agentName || 'Not Simple MCP'}: ${updatedTab?.title || rawUrl}`,
          accentColor: session.accentColor || '#38bdf8',
          agentName: session.agentName || session.baseTitle,
        })
        .catch(() => {});

      await this.recordGifFrameIfActive(tabId, { label: `Navigate → ${rawUrl.slice(0, 45)}` });

      return {
        status: rawUrl.toLowerCase() === 'reload' || args.reload ? 'reloaded' : 'navigated',
        tabId,
        url: updatedTab?.url || rawUrl,
        title: updatedTab?.title || '',
        ...(args.ignoreCache ? { ignoreCache: true } : {}),
        ...(initScriptMeta ? { initScript: initScriptMeta } : {}),
      };
    } finally {
      this.cdp.beforeUnloadState.delete(tabId);
    }
  }

  async handleReadPage(tabId, args = {}) {
    await this.ensureAccessibilityScript(tabId);
    const filter = args.filter || 'all';
    const depth = typeof args.depth === 'number' ? args.depth : 15;
    const maxChars = typeof args.max_chars === 'number' ? args.max_chars : 50000;
    const refId = args.ref_id || null;
    const boxes = Boolean(args.boxes);
    const wantDiff = Boolean(args.diff || args.mode === 'diff');

    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: (f, d, m, r, b) =>
        window.__generateAccessibilityTree(f, d, m, r, { boxes: b, snapshotMap: true }),
      args: [filter, depth, maxChars, refId, boxes],
    });

    const res = results?.[0]?.result;
    if (!res) throw new Error('Failed to generate accessibility tree');
    if (res.error) throw new Error(res.error);

    const prevSignatures = this.lastSnapshots.get(tabId) || null;
    if (res.refSignatures && !refId) {
      this.lastSnapshots.set(tabId, res.refSignatures);
    }

    if (wantDiff && prevSignatures) {
      const diff = computeSnapshotDiff(prevSignatures, res.refSignatures || {});
      return {
        mode: 'diff',
        url: res.url,
        title: res.title,
        viewport: res.viewport,
        ...diff,
      };
    }

    const { refSignatures: _omit, ...cleanOut } = res;
    if (wantDiff && !prevSignatures) {
      cleanOut.mode = 'full_baseline';
    }
    return cleanOut;
  }

  async maybeAttachActionSnapshot(tabId, includeSnapshot, out) {
    if (!includeSnapshot || includeSnapshot === 'none' || !out || typeof out !== 'object') {
      return out;
    }
    await new Promise((r) => setTimeout(r, 120));
    try {
      const snap = await this.handleReadPage(tabId, {
        diff: includeSnapshot === 'diff',
        filter: includeSnapshot === 'interactive' ? 'interactive' : 'all',
      });
      out.snapshot = snap;
    } catch {}
    return out;
  }

  async handleFind(tabId, args) {
    const query = String(args.query || '').trim();
    if (!query) throw new Error('query is required for find');

    await this.ensureAccessibilityScript(tabId);
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () =>
        window.__generateAccessibilityTree('all', 15, 50000, null, { findData: true }),
    });

    const treeData = results?.[0]?.result;
    if (!treeData || treeData.error) {
      throw new Error(treeData?.error || 'Failed to read page for find');
    }

    let matches = scoreFindItems(treeData.items || [], query);

    if ((matches.length === 0 || args.useLlmFallback) && this.requestLlmFind) {
      try {
        const llmMatches = await this.requestLlmFind({
          query,
          pageContent: treeData.pageContent,
          url: treeData.url,
          title: treeData.title,
        });
        if (Array.isArray(llmMatches) && llmMatches.length > 0) {
          matches = llmMatches;
        }
      } catch (e) {
        console.warn('[Find LLM Fallback] failed:', e);
      }
    }

    return {
      query,
      matchCount: matches.length,
      matches,
      viewport: treeData.viewport,
    };
  }

  async handleSmartAct(session, tabId, args) {
    const instruction = String(args.instruction || '').trim();
    if (!instruction) throw new Error('instruction is required for smart_act');

    // Parse simple action intent: fill / type / select / check / hover / click
    const fillMatch = instruction.match(/^(?:fill|type|enter|input|введи|заполни)\s+(.+?)\s+(?:with|as|=|:)\s+(.+)$/i);
    const query = fillMatch ? fillMatch[1] : instruction.replace(/^(?:click|press|tap|hover|open|select|нажми|кликни)\s+/i, '');

    const found = await this.handleFind(tabId, {
      query,
      useLlmFallback: Boolean(args.useLlmFallback),
    });

    if (!found.matches || found.matches.length === 0) {
      throw new Error(`smart_act could not find any element matching "${query}"`);
    }

    const best = found.matches[0];
    if (fillMatch || args.value !== undefined) {
      const val = args.value !== undefined ? args.value : fillMatch[2].replace(/^["']|["']$/g, '');
      const res = await this.handleFormInput(session, tabId, {
        ref: best.ref,
        value: val,
        includeSnapshot: args.includeSnapshot,
      });
      return { instruction, matched: best, action: 'form_input', result: res };
    }

    const actionType = /^hover/i.test(instruction) ? 'hover' : 'left_click';
    const res = await this.handleComputer(session, tabId, {
      action: actionType,
      ref: best.ref,
      includeSnapshot: args.includeSnapshot,
    });
    return { instruction, matched: best, action: actionType, result: res };
  }

  async fillSingleFormControl(session, tabId, { ref, selector, value }) {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: (targetRef, targetSel, inputVal) => {
        let el = null;
        let resolved = null;
        if (targetRef) {
          resolved = window.__nsmResolveRef ? window.__nsmResolveRef(targetRef, true) : null;
          if (!resolved || resolved.error) {
            return { error: resolved?.error || `Element ${targetRef} not found` };
          }
          el = window.__nsmElementMap?.[targetRef]?.deref();
        } else if (targetSel) {
          el = document.querySelector(targetSel);
          if (el) {
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const r = el.getBoundingClientRect();
            resolved = {
              x: Math.round(r.left + r.width / 2),
              y: Math.round(r.top + r.height / 2),
              label: el.getAttribute('aria-label') || el.getAttribute('name') || targetSel,
            };
          }
        }
        if (!el || !el.isConnected) {
          return { error: `Element ${targetRef || targetSel} detached or not found` };
        }

        if (el.tagName.toLowerCase() === 'label') {
          const control =
            el.control ||
            (el.htmlFor ? document.getElementById(el.htmlFor) : null) ||
            el.querySelector('input, select, textarea');
          if (control) el = control;
        }

        el.focus();
        const tag = el.tagName.toLowerCase();

        if (tag === 'select') {
          const strVal = String(inputVal);
          let matched = false;
          for (const opt of el.options) {
            if (opt.value === strVal || opt.textContent.trim() === strVal) {
              el.value = opt.value;
              matched = true;
              break;
            }
          }
          if (!matched) el.value = strVal;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } else if (tag === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
          const shouldCheck = Boolean(inputVal) && String(inputVal).toLowerCase() !== 'false';
          if (el.checked !== shouldCheck) {
            el.click();
          }
          el.checked = shouldCheck;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } else if (el.getAttribute('contenteditable') === 'true') {
          el.textContent = String(inputVal);
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: String(inputVal) }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          const proto =
            tag === 'textarea'
              ? window.HTMLTextAreaElement.prototype
              : window.HTMLInputElement.prototype;
          const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (nativeSetter) {
            nativeSetter.call(el, String(inputVal));
          } else {
            el.value = String(inputVal);
          }
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }

        return {
          success: true,
          ref: targetRef || (typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(el) : undefined),
          selector: targetSel || undefined,
          tag,
          x: resolved?.x ?? 0,
          y: resolved?.y ?? 0,
          label: resolved?.label || '',
        };
      },
      args: [ref || null, selector || null, value],
    });

    const res = results?.[0]?.result;
    if (!res || res.error) throw new Error(res?.error || 'form_input failed');

    await chrome.tabs
      .sendMessage(tabId, {
        type: 'CURSOR_ACTION',
        action: 'click',
        x: res.x,
        y: res.y,
        label: `Input: ${String(value).slice(0, 18)}`,
        accentColor: session.accentColor || '#38bdf8',
        agentName: session.agentName || session.baseTitle,
      })
      .catch(() => {});

    await this.recordGifFrameIfActive(tabId, {
      coordinate: [res.x, res.y],
      label: `Fill ${res.label || ref || selector}: "${String(value).slice(0, 25)}"`,
    });

    return res;
  }

  async handleFormInput(session, tabId, args) {
    await this.ensureAccessibilityScript(tabId);

    // Batch multi-field fill mode (fields: [{ ref?, selector?, query?, value }])
    if (Array.isArray(args.fields) && args.fields.length > 0) {
      const filled = [];
      for (const item of args.fields) {
        let targetRef = item.ref || null;
        const targetSel = item.selector || null;
        if (!targetRef && !targetSel && (item.query || item.label)) {
          const found = await this.handleFind(tabId, { query: item.query || item.label });
          if (!found.matches?.length) {
            throw new Error(`Batch form_input could not find field matching "${item.query || item.label}"`);
          }
          targetRef = found.matches[0].ref;
        }
        const single = await this.fillSingleFormControl(session, tabId, {
          ref: targetRef,
          selector: targetSel,
          value: item.value,
        });
        filled.push(single);
      }

      if (args.submitRef) {
        await this.handleComputer(session, tabId, { action: 'left_click', ref: args.submitRef });
      } else if (args.submitKey) {
        await this.dispatchSingleKey(tabId, String(args.submitKey), 0);
      }

      const batchOut = {
        success: true,
        filledCount: filled.length,
        fields: filled,
        submitted: Boolean(args.submitRef || args.submitKey),
      };
      return this.maybeAttachActionSnapshot(tabId, args.includeSnapshot, batchOut);
    }

    const { ref, selector, value } = args;
    if (!ref && !selector) {
      throw new Error('Provide ref (e.g. "ref_5"), selector, or fields[] array for form_input');
    }
    const singleOut = await this.fillSingleFormControl(session, tabId, { ref, selector, value });
    if (args.submitRef) {
      await this.handleComputer(session, tabId, { action: 'left_click', ref: args.submitRef });
      singleOut.submitted = true;
    } else if (args.submitKey) {
      await this.dispatchSingleKey(tabId, String(args.submitKey), 0);
      singleOut.submitted = true;
    }
    return this.maybeAttachActionSnapshot(tabId, args.includeSnapshot, singleOut);
  }

  parseModifiers(modStr = '') {
    if (!modStr) return 0;
    const parts = String(modStr).toLowerCase().split('+').map((s) => s.trim());
    let mask = 0;
    if (parts.includes('alt') || parts.includes('option')) mask |= 1;
    if (parts.includes('ctrl') || parts.includes('control')) mask |= 2;
    if (parts.includes('meta') || parts.includes('cmd') || parts.includes('command') || parts.includes('win')) mask |= 4;
    if (parts.includes('shift')) mask |= 8;
    return mask;
  }

  async resolveActionCoordinates(tabId, args) {
    if (args.ref) {
      await this.ensureAccessibilityScript(tabId);
      const res = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: (r) => window.__nsmResolveRef(r, true),
        args: [args.ref],
      });
      const data = res?.[0]?.result;
      if (!data || data.error) {
        throw new Error(data?.error || `Failed to resolve ref '${args.ref}'`);
      }
      return [data.x, data.y, data.label || args.ref];
    }
    if (Array.isArray(args.coordinate) && args.coordinate.length >= 2) {
      const [x, y] = this.cdp.scaleCoordinateToViewport(tabId, args.coordinate);
      return [x, y, `${x},${y}`];
    }
    throw new Error('Either coordinate: [x, y] or ref: "ref_N" is required for this action');
  }

  async verifyHitTestForRef(tabId, ref, x, y) {
    if (!ref || typeof chrome === 'undefined' || !chrome.scripting?.executeScript) return null;
    const runCheck = async (cx, cy) =>
      chrome.scripting
        .executeScript({
          target: { tabId },
          world: 'MAIN',
          args: [ref, cx, cy],
          func: (targetRef, px, py) =>
            typeof window.__nsmCheckHitTest === 'function' ? window.__nsmCheckHitTest(targetRef, px, py) : null,
        })
        .then((r) => r?.[0]?.result || null)
        .catch(() => null);

    let check = await runCheck(x, y);
    if (check?.occluded) {
      // Auto-recenter once in case a sticky header/footer covered the edge of the element
      const recentered = await chrome.scripting
        .executeScript({
          target: { tabId },
          world: 'MAIN',
          args: [ref],
          func: (targetRef) => {
            const el = window.__nsmElementMap?.[targetRef]?.deref();
            if (!el) return null;
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          },
        })
        .then((r) => r?.[0]?.result || null)
        .catch(() => null);
      if (recentered) {
        check = await runCheck(recentered.x, recentered.y);
        if (check) check.recenteredPoint = [recentered.x, recentered.y];
      }
    }
    return check;
  }

  async handleComputer(session, tabId, args) {
    const action = args.action;
    if (!action) throw new Error('action is required for computer tool');

    if (action === 'wait') {
      const sec = Math.min(30, Math.max(0.1, Number(args.duration || 1)));
      await new Promise((r) => setTimeout(r, sec * 1000));
      return { action: 'wait', duration: sec };
    }

    if (action === 'screenshot') {
      const shot = await this.cdp.captureScreenshot(tabId, { format: 'png' });
      const imageId = this.cacheImage(shot);
      return {
        action: 'screenshot',
        imageId,
        viewportWidth: shot.viewportWidth,
        viewportHeight: shot.viewportHeight,
        base64: shot.base64,
        mimeType: 'image/png',
      };
    }

    if (action === 'zoom') {
      const region = args.region;
      if (!Array.isArray(region) || region.length < 4) {
        throw new Error('region: [x0, y0, x1, y1] is required for zoom');
      }
      const [x0, y0] = this.cdp.scaleCoordinateToViewport(tabId, [region[0], region[1]]);
      const [x1, y1] = this.cdp.scaleCoordinateToViewport(tabId, [region[2], region[3]]);
      const clip = {
        x: Math.min(x0, x1),
        y: Math.min(y0, y1),
        width: Math.max(10, Math.abs(x1 - x0)),
        height: Math.max(10, Math.abs(y1 - y0)),
        scale: 2,
      };
      const shot = await this.cdp.captureScreenshot(tabId, { format: 'png', clip });
      return {
        action: 'zoom',
        region,
        base64: shot.base64,
        mimeType: 'image/png',
      };
    }

    if (action === 'scroll_to') {
      if (!args.ref) throw new Error('ref is required for scroll_to');
      const [x, y, label] = await this.resolveActionCoordinates(tabId, args);
      await this.recordGifFrameIfActive(tabId, {
        coordinate: [x, y],
        label: `Scroll to ${label}`,
      });
      return { action: 'scroll_to', ref: args.ref, x, y };
    }

    if (
      [
        'left_click',
        'right_click',
        'double_click',
        'triple_click',
        'middle_click',
        'hover',
      ].includes(action)
    ) {
      let [x, y, label] = await this.resolveActionCoordinates(tabId, args);
      let occlusionInfo = null;

      if (args.ref && action !== 'hover' && args.skipHitTest !== true && args.checkOcclusion !== false) {
        const hitCheck = await this.verifyHitTestForRef(tabId, args.ref, x, y);
        if (hitCheck?.recenteredPoint) {
          [x, y] = hitCheck.recenteredPoint;
        }
        if (hitCheck?.occluded) {
          occlusionInfo = hitCheck.occludedBy;
          if (args.failOnOccluded) {
            const ob = hitCheck.occludedBy;
            throw new Error(
              `ElementOccludedError: Target [${args.ref}] at (${x},${y}) is covered by <${ob.tagName}${ob.id ? '#' + ob.id : ''}> [${ob.ref || '?'}] (z-index=${ob.zIndex}). Dismiss the overlay/modal first or pass skipHitTest=true.`
            );
          }
        }
      }

      const modifiers = this.parseModifiers(args.modifiers);

      await chrome.tabs
        .sendMessage(tabId, {
          type: 'CURSOR_ACTION',
          action,
          x,
          y,
          label: action === 'hover' ? 'Hover' : 'Click',
          accentColor: session.accentColor || '#38bdf8',
          agentName: session.agentName || session.baseTitle,
        })
        .catch(() => {});

      try {
        await this.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x,
          y,
          modifiers,
        });

        if (action !== 'hover') {
          const button =
            action === 'right_click'
              ? 'right'
              : action === 'middle_click'
                ? 'middle'
                : 'left';
          const clickCount =
            action === 'triple_click' ? 3 : action === 'double_click' ? 2 : 1;

          for (let c = 1; c <= clickCount; c++) {
            await this.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x,
              y,
              button,
              clickCount: c,
              modifiers,
            });
            await this.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x,
              y,
              button,
              clickCount: c,
              modifiers,
            });
          }
        }
      } catch {
        await chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          args: [x, y, args.ref || null, action],
          func: (cx, cy, targetRef, act) => {
            const weak = targetRef && window.__nsmElementMap ? window.__nsmElementMap[targetRef] : null;
            const el = (weak && weak.deref()) || document.elementFromPoint(cx, cy);
            if (!el) return;
            for (const ev of ['pointerover', 'mouseover', 'pointermove', 'mousemove']) {
              el.dispatchEvent(new MouseEvent(ev, { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
            }
            if (act !== 'hover') {
              for (const ev of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
                el.dispatchEvent(new MouseEvent(ev, { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
              }
              if (typeof el.click === 'function') el.click();
            }
          },
        });
      }

      await this.recordGifFrameIfActive(tabId, {
        coordinate: [x, y],
        label: `${action.replace('_', ' ')} (${label})`,
      });

      const clickOut = { action, x, y, ref: args.ref };
      if (occlusionInfo) {
        clickOut.occlusionWarning = `Target [${args.ref}] at (${x},${y}) appeared covered by <${occlusionInfo.tagName}${occlusionInfo.id ? '#' + occlusionInfo.id : ''}> [${occlusionInfo.ref || ''}] (z-index=${occlusionInfo.zIndex}).`;
        clickOut.occludedBy = occlusionInfo;
      }
      return this.maybeAttachActionSnapshot(tabId, args.includeSnapshot, clickOut);
    }

    if (action === 'left_click_drag') {
      let sx;
      let sy;
      let ex;
      let ey;
      if (args.start_ref) {
        [sx, sy] = await this.resolveActionCoordinates(tabId, { ref: args.start_ref });
      } else if (Array.isArray(args.start_coordinate)) {
        [sx, sy] = this.cdp.scaleCoordinateToViewport(tabId, args.start_coordinate);
      } else {
        throw new Error('Provide start_ref or start_coordinate for left_click_drag');
      }

      if (args.ref) {
        [ex, ey] = await this.resolveActionCoordinates(tabId, { ref: args.ref });
      } else if (Array.isArray(args.coordinate)) {
        [ex, ey] = this.cdp.scaleCoordinateToViewport(tabId, args.coordinate);
      } else {
        throw new Error('Provide ref or coordinate for left_click_drag destination');
      }

      await chrome.tabs
        .sendMessage(tabId, {
          type: 'CURSOR_ACTION',
          action: 'drag',
          startX: sx,
          startY: sy,
          x: ex,
          y: ey,
          accentColor: session.accentColor || '#38bdf8',
          agentName: session.agentName || session.baseTitle,
        })
        .catch(() => {});

      await this.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy });
      await this.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: sx,
        y: sy,
        button: 'left',
        clickCount: 1,
      });

      const steps = 10;
      for (let i = 1; i <= steps; i++) {
        const ix = Math.round(sx + ((ex - sx) * i) / steps);
        const iy = Math.round(sy + ((ey - sy) * i) / steps);
        await this.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: ix,
          y: iy,
          button: 'left',
        });
      }

      await this.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: ex,
        y: ey,
        button: 'left',
        clickCount: 1,
      });

      // Also dispatch HTML5 DragEvent sequence if source is draggable="true" (Kanban / tree DnD)
      if (args.start_ref && typeof chrome !== 'undefined' && chrome.scripting?.executeScript) {
        await chrome.scripting
          .executeScript({
            target: { tabId },
            world: 'MAIN',
            args: [args.start_ref, args.ref || null, sx, sy, ex, ey],
            func: (sRef, eRef, x0, y0, x1, y1) => {
              const src = window.__nsmElementMap?.[sRef]?.deref();
              const dst = eRef ? window.__nsmElementMap?.[eRef]?.deref() : document.elementFromPoint(x1, y1);
              if (!src || !dst || !src.draggable) return;
              const dt = new DataTransfer();
              src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, clientX: x0, clientY: y0, dataTransfer: dt }));
              dst.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, clientX: x1, clientY: y1, dataTransfer: dt }));
              dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x1, clientY: y1, dataTransfer: dt }));
              dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x1, clientY: y1, dataTransfer: dt }));
              src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, clientX: x1, clientY: y1, dataTransfer: dt }));
            },
          })
          .catch(() => {});
      }

      await this.recordGifFrameIfActive(tabId, {
        startCoordinate: [sx, sy],
        coordinate: [ex, ey],
        label: `Drag [${sx},${sy}] → [${ex},${ey}]`,
      });

      return this.maybeAttachActionSnapshot(tabId, args.includeSnapshot, {
        action,
        start: [sx, sy],
        end: [ex, ey],
        start_ref: args.start_ref,
        ref: args.ref,
      });
    }

    if (action === 'scroll') {
      const [x, y] = args.coordinate
        ? this.cdp.scaleCoordinateToViewport(tabId, args.coordinate)
        : [640, 400];
      const dir = args.scroll_direction || 'down';
      const ticks = Number(args.scroll_amount || 3);
      const px = ticks * 120;
      const deltaX = dir === 'left' ? -px : dir === 'right' ? px : 0;
      const deltaY = dir === 'up' ? -px : dir === 'down' ? px : 0;

      const tab = await chrome.tabs.get(tabId);
      const win = tab ? await chrome.windows.get(tab.windowId).catch(() => null) : null;

      if (win && win.state === 'minimized') {
        await chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          func: (cx, cy, dx, dy) => {
            let el = document.elementFromPoint(cx, cy);
            while (el && el !== document.body && el !== document.documentElement) {
              const st = window.getComputedStyle(el);
              const canY = (st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight;
              const canX = (st.overflowX === 'auto' || st.overflowX === 'scroll') && el.scrollWidth > el.clientWidth;
              if ((dy !== 0 && canY) || (dx !== 0 && canX)) {
                el.scrollBy({ left: dx, top: dy, behavior: 'instant' });
                return;
              }
              el = el.parentElement;
            }
            window.scrollBy({ left: dx, top: dy, behavior: 'instant' });
          },
          args: [x, y, deltaX, deltaY],
        });
      } else {
        await this.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x,
          y,
          deltaX,
          deltaY,
        });
      }

      await this.recordGifFrameIfActive(tabId, {
        coordinate: [x, y],
        label: `Scroll ${dir} (${ticks})`,
      });

      return { action: 'scroll', direction: dir, amount: ticks, x, y };
    }

    if (action === 'type') {
      const text = String(args.text || '');
      let focusCheck = null;
      if (typeof chrome !== 'undefined' && chrome.scripting?.executeScript) {
        focusCheck = await chrome.scripting
          .executeScript({
            target: { tabId },
            world: 'MAIN',
            func: () => {
              const el = document.activeElement;
              const designOn = document.designMode === 'on' || Boolean(document.body?.isContentEditable);
              if (designOn) return { hasEditableFocus: true, tag: 'body[designMode]' };
              if (!el || el === document.body || el === document.documentElement) {
                return { hasEditableFocus: false, tag: el ? el.tagName.toLowerCase() : 'none' };
              }
              const tag = el.tagName.toLowerCase();
              if (el.isContentEditable) return { hasEditableFocus: true, tag };
              if (tag === 'textarea') return { hasEditableFocus: !el.disabled && !el.readOnly, tag };
              if (tag === 'input') {
                const nonText = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);
                const t = (el.type || 'text').toLowerCase();
                return { hasEditableFocus: !nonText.has(t) && !el.disabled && !el.readOnly, tag: `input[${t}]` };
              }
              return { hasEditableFocus: false, tag };
            },
          })
          .then((r) => r?.[0]?.result || null)
          .catch(() => null);
      }

      await this.cdp.sendCommand(tabId, 'Input.insertText', { text });
      await this.recordGifFrameIfActive(tabId, { label: `Type "${text.slice(0, 28)}"` });

      const out = { action: 'type', length: text.length };
      if (focusCheck && focusCheck.hasEditableFocus === false) {
        out.noFocusWarning = `No editable field was focused before typing (activeElement=${focusCheck.tag}). Typed characters may have been ignored; click a target [ref_N] or use form_input.`;
        out.focusedElement = focusCheck.tag;
      }
      return out;
    }

    if (action === 'key') {
      const rawText = String(args.text || '').trim();
      const repeat = Math.min(100, Math.max(1, Number(args.repeat || 1)));
      const modifiers = this.parseModifiers(args.modifiers);
      const keys = rawText.split(/\s+/).filter(Boolean);

      for (let r = 0; r < repeat; r++) {
        for (const k of keys) {
          if (k.includes('+')) {
            const comboParts = k.split('+');
            const mainKey = comboParts.pop();
            const comboMask = this.parseModifiers(comboParts.join('+')) | modifiers;
            await this.dispatchSingleKey(tabId, mainKey, comboMask);
          } else {
            await this.dispatchSingleKey(tabId, k, modifiers);
          }
        }
      }

      await this.recordGifFrameIfActive(tabId, { label: `Key: ${rawText}` });
      return { action: 'key', keys: rawText, repeat };
    }

    throw new Error(`Unsupported computer action: ${action}`);
  }

  async dispatchSingleKey(tabId, keyName, modifiers = 0) {
    const def = KEY_DEFINITIONS[keyName] || {
      key: keyName,
      code: keyName.length === 1 ? `Key${keyName.toUpperCase()}` : keyName,
      windowsVirtualKeyCode: keyName.length === 1 ? keyName.toUpperCase().charCodeAt(0) : 0,
      text: keyName.length === 1 && (modifiers & 6) === 0 ? keyName : undefined,
    };

    await this.cdp.sendCommand(tabId, 'Input.dispatchKeyEvent', {
      type: def.text ? 'keyDown' : 'rawKeyDown',
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.windowsVirtualKeyCode,
      modifiers,
      text: def.text,
    });
    await this.cdp.sendCommand(tabId, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.windowsVirtualKeyCode,
      modifiers,
    });
  }

  async handleJavaScriptTool(tabId, args) {
    const code = String(args.text || '').trim();
    if (!code) throw new Error('text (JavaScript code) is required');
    const maxChars = Math.min(500000, Math.max(1000, Number(args.maxChars || DEFAULT_JS_LIMITS.maxChars)));
    const maxItems = Math.min(10000, Math.max(10, Number(args.maxItems || DEFAULT_JS_LIMITS.maxItems)));
    const limits = { maxChars, maxItems };

    const isAsyncIife = /^\(?\s*async\b/.test(code);
    let evalRes = await this.cdp.sendCommand(tabId, 'Runtime.evaluate', {
      expression: code,
      replMode: !isAsyncIife,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });

    if (
      evalRes?.exceptionDetails &&
      String(evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text || '').includes(
        'Illegal return statement'
      )
    ) {
      evalRes = await this.cdp.sendCommand(tabId, 'Runtime.evaluate', {
        expression: `(async () => {\n${code}\n})()`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
    }

    if (evalRes?.exceptionDetails) {
      return {
        error:
          evalRes.exceptionDetails.exception?.description ||
          evalRes.exceptionDetails.text ||
          'JavaScript evaluation error',
        isException: true,
      };
    }

    const rawVal = evalRes?.result?.value !== undefined ? evalRes.result.value : evalRes?.result?.description;
    const response = {
      result: sanitizeJsValue(rawVal, 0, limits),
      type: evalRes?.result?.type || 'undefined',
    };
    if (Array.isArray(rawVal) && rawVal.length > maxItems) {
      response.totalLength = rawVal.length;
      response.truncatedItems = rawVal.length - maxItems;
    } else if (typeof rawVal === 'string' && rawVal.length > maxChars) {
      response.totalChars = rawVal.length;
      response.truncated = true;
    }
    return response;
  }

  async handleGetPageText(tabId, args) {
    const maxChars = typeof args.max_chars === 'number' ? args.max_chars : 50000;
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: (limit) => {
        const candidates = [
          document.querySelector('article'),
          document.querySelector('main'),
          document.querySelector('[role="main"]'),
          document.body,
        ].filter(Boolean);
        const root = candidates[0] || document.documentElement;
        const text = (root.innerText || root.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
        return {
          title: document.title,
          url: location.href,
          text: text.length > limit ? text.slice(0, limit) + '\n...[truncated]' : text,
          length: text.length,
        };
      },
      args: [maxChars],
    });
    return res?.[0]?.result || { text: '' };
  }

  async handleWaitFor(tabId, args) {
    const timeoutMs = Math.min(45000, Math.max(500, Number(args.timeoutMs || 15000)));
    const selector = args.selector || null;
    const state = args.state || 'visible'; // 'visible' | 'attached' | 'hidden'
    const text = args.text || null;
    const urlPattern = args.urlPattern || null;
    const networkIdle = Boolean(args.networkIdle);
    const idleMs = Math.min(5000, Math.max(200, Number(args.idleMs || 500)));

    if (!selector && !text && !urlPattern && !networkIdle) {
      throw new Error('Specify at least one condition: selector, text, urlPattern, or networkIdle=true');
    }

    const startedAt = Date.now();
    let idleSince = null;

    while (Date.now() - startedAt < timeoutMs) {
      let ok = true;

      if (urlPattern) {
        const t = await chrome.tabs.get(tabId).catch(() => null);
        if (!t || !String(t.url || '').includes(urlPattern)) ok = false;
      }

      if (ok && (selector || text)) {
        const checkRes = await chrome.scripting
          .executeScript({
            target: { tabId },
            world: 'MAIN',
            args: [selector, state, text],
            func: (sel, st, txt) => {
              if (txt && !(document.body?.innerText || '').includes(txt)) {
                return false;
              }
              if (sel) {
                const el = document.querySelector(sel);
                if (st === 'attached') return Boolean(el);
                if (st === 'hidden') {
                  if (!el) return true;
                  const cs = window.getComputedStyle(el);
                  return cs.display === 'none' || cs.visibility === 'hidden' || el.offsetHeight === 0;
                }
                // visible
                if (!el) return false;
                const cs = window.getComputedStyle(el);
                return cs.display !== 'none' && cs.visibility !== 'hidden' && (el.offsetWidth > 0 || el.offsetHeight > 0);
              }
              return true;
            },
          })
          .then((r) => Boolean(r?.[0]?.result))
          .catch(() => false);
        if (!checkRes) ok = false;
      }

      if (ok && networkIdle) {
        const inFlight = this.cdp.getInFlightCount(tabId);
        if (inFlight === 0) {
          if (!idleSince) idleSince = Date.now();
          if (Date.now() - idleSince < idleMs) ok = false;
        } else {
          idleSince = null;
          ok = false;
        }
      }

      if (ok) {
        return { matched: true, elapsedMs: Date.now() - startedAt };
      }

      await new Promise((r) => setTimeout(r, 150));
    }

    throw new Error(`wait_for timed out after ${timeoutMs}ms`);
  }

  async handleReadConsole(tabId, args) {
    const messages = this.cdp.getConsoleMessages(tabId, {
      pattern: args.pattern,
      onlyErrors: Boolean(args.onlyErrors),
      clear: Boolean(args.clear),
      preserveLog: args.preserveLog,
      limit: Number(args.limit || 100),
    });
    return { tabId, count: messages.length, messages };
  }

  async handleReadNetwork(tabId, args) {
    if (args.format === 'har') {
      return { tabId, format: 'har', har: this.cdp.exportHar(tabId, { urlPattern: args.urlPattern }) };
    }
    const requests = this.cdp.getNetworkRequests(tabId, {
      urlPattern: args.urlPattern,
      clear: Boolean(args.clear),
      preserveLog: args.preserveLog,
      limit: Number(args.limit || 100),
    });
    return { tabId, count: requests.length, requests };
  }

  async handleNetworkIntercept(tabId, args) {
    const action = args.action || 'list';
    if (action === 'set_extra_headers') {
      return this.cdp.setExtraHttpHeaders(tabId, args.headers || args.extraHeaders || {}, {
        injectTraceparent: Boolean(args.injectTraceparent),
      });
    }
    if (action === 'clear_extra_headers') {
      return this.cdp.setExtraHttpHeaders(tabId, {});
    }
    if (action === 'add' || action === 'mock' || action === 'block') {
      return this.cdp.addNetworkRoute(tabId, {
        ...args,
        routeAction: action === 'block' ? 'abort' : args.routeAction || 'fulfill',
      });
    }
    if (action === 'list') {
      return {
        tabId,
        routes: this.cdp.listNetworkRoutes(tabId),
        extraHeaders: this.cdp.extraHttpHeaders?.get(tabId) || undefined,
      };
    }
    if (action === 'remove' || action === 'clear') {
      return this.cdp.removeNetworkRoute(tabId, action === 'clear' ? null : args.routeId);
    }
    throw new Error(`Unknown network_intercept action: ${action}`);
  }

  async handleCapturePage(tabId, args) {
    const mode = args.mode || 'fullpage_screenshot';
    if (mode === 'pdf') {
      return this.cdp.printToPdf(tabId, args);
    }
    if (mode === 'screencast_start') {
      return this.cdp.startScreencast(tabId, args, this.ensureOffscreenDocument);
    }
    if (mode === 'screencast_stop') {
      return this.cdp.stopScreencast(tabId);
    }
    if (mode === 'element') {
      await this.ensureAccessibilityScript(tabId);
      const elShot = await this.cdp.captureElementScreenshot(tabId, {
        ref: args.ref,
        selector: args.selector,
        omitBackground: Boolean(args.omitBackground),
        isolateElement: Boolean(args.isolateElement),
        padding: args.padding || 0,
        scale: args.scale || 2,
      });
      const imageId = this.cacheImage(elShot);
      return {
        mode: 'element',
        imageId,
        width: elShot.width,
        height: elShot.height,
        omitBackground: elShot.omitBackground,
        base64: elShot.base64,
        mimeType: 'image/png',
      };
    }
    const shot = await this.cdp.captureScreenshot(tabId, {
      format: args.format === 'jpeg' ? 'jpeg' : 'png',
      quality: args.quality,
      fullPage: mode === 'fullpage_screenshot',
    });
    const imageId = this.cacheImage(shot);
    return {
      mode,
      imageId,
      viewportWidth: shot.viewportWidth,
      viewportHeight: shot.viewportHeight,
      base64: shot.base64,
      mimeType: args.format === 'jpeg' ? 'image/jpeg' : 'image/png',
    };
  }

  async handleDialog(tabId, args) {
    const action = args.action || 'get_last';
    if (action === 'set_policy') {
      return this.cdp.setDialogPolicy(tabId, { accept: args.accept, promptText: args.promptText });
    }
    if (action === 'respond') {
      return this.cdp.respondToDialog(tabId, { accept: args.accept, promptText: args.promptText });
    }
    if (action === 'get_last') {
      return { tabId, dialog: this.cdp.getLastDialog(tabId) };
    }
    throw new Error(`Unknown handle_dialog action: ${action}`);
  }

  async handleResizeWindow(tab, args) {
    const width = Number(args.width);
    const height = Number(args.height);
    if (!width || !height) throw new Error('width and height are required');
    const updated = await chrome.windows.update(tab.windowId, {
      width: Math.round(width),
      height: Math.round(height),
    });
    return { windowId: updated.id, width: updated.width, height: updated.height };
  }

  async handleUploadImage(tabId, args) {
    const { imageId, base64Data, ref, coordinate, filename = 'image.png' } = args;
    let base64 = base64Data;
    if (!base64 && imageId) {
      const saved = this.capturedImages.get(imageId);
      if (!saved) throw new Error(`Image with imageId '${imageId}' not found`);
      base64 = saved.base64;
    }
    if (!base64) throw new Error('Either imageId or base64Data is required for upload_image');

    return this.injectFilesIntoPage(tabId, [{ name: filename, mimeType: 'image/png', base64 }], {
      ref,
      coordinate,
    });
  }

  async handleFileUpload(tabId, args) {
    const files = args.files;
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('files array ([{ name, mimeType, base64 }]) is required for file_upload');
    }
    return this.injectFilesIntoPage(tabId, files, { ref: args.ref, coordinate: args.coordinate });
  }

  async injectFilesIntoPage(tabId, filesData, { ref, coordinate }) {
    await this.ensureAccessibilityScript(tabId);
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: (items, targetRef, coord) => {
        const dt = new DataTransfer();
        for (const f of items) {
          const bin = atob(f.base64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const fileObj = new File([bytes], f.name, {
            type: f.mimeType || 'application/octet-stream',
            lastModified: Date.now(),
          });
          dt.items.add(fileObj);
        }

        if (targetRef) {
          const weak = window.__nsmElementMap && window.__nsmElementMap[targetRef];
          const el = weak?.deref();
          if (!el) return { error: `Element ${targetRef} not found` };
          if (el.tagName.toLowerCase() === 'input' && el.type === 'file') {
            el.files = dt.files;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return { success: true, mode: 'input_files', count: dt.files.length };
          }
          for (const evType of ['dragenter', 'dragover', 'drop']) {
            el.dispatchEvent(new DragEvent(evType, { bubbles: true, cancelable: true, dataTransfer: dt }));
          }
          return { success: true, mode: 'drop_on_ref', count: dt.files.length };
        }

        if (Array.isArray(coord) && coord.length >= 2) {
          const targetEl = document.elementFromPoint(coord[0], coord[1]) || document.body;
          for (const evType of ['dragenter', 'dragover', 'drop']) {
            targetEl.dispatchEvent(
              new DragEvent(evType, {
                bubbles: true,
                cancelable: true,
                clientX: coord[0],
                clientY: coord[1],
                dataTransfer: dt,
              })
            );
          }
          return { success: true, mode: 'drop_at_coordinate', count: dt.files.length };
        }

        return { error: 'Provide either ref or coordinate for file upload' };
      },
      args: [filesData, ref || null, coordinate || null],
    });

    const out = res?.[0]?.result;
    if (!out || out.error) throw new Error(out?.error || 'Failed to upload file');
    return out;
  }

  async handleGifCreator(tabId, args) {
    const action = args.action;
    if (action === 'start_recording') {
      const shot = await this.cdp.captureScreenshot(tabId, { format: 'png' });
      this.gifRecorders.set(tabId, {
        active: true,
        startedAt: Date.now(),
        frames: [{ dataUrl: shot.dataUrl, timestamp: Date.now(), delay: 900, label: 'Start recording' }],
      });
      return { status: 'recording_started', tabId, frameCount: 1 };
    }

    if (action === 'stop_recording') {
      const rec = this.gifRecorders.get(tabId);
      if (!rec) return { status: 'not_recording', frameCount: 0 };
      const shot = await this.cdp.captureScreenshot(tabId, { format: 'png' }).catch(() => null);
      if (shot) {
        rec.frames.push({ dataUrl: shot.dataUrl, timestamp: Date.now(), delay: 1100, label: 'Completed' });
      }
      rec.active = false;
      return { status: 'recording_stopped', tabId, frameCount: rec.frames.length };
    }

    if (action === 'clear') {
      this.gifRecorders.delete(tabId);
      return { status: 'cleared', tabId };
    }

    if (action === 'export') {
      const rec = this.gifRecorders.get(tabId);
      if (!rec || rec.frames.length === 0) {
        throw new Error('No GIF frames recorded for this tab. Call start_recording first.');
      }
      await this.ensureOffscreenDocument();
      const filename = args.filename || `not-simple-mcp-${Date.now()}.gif`;

      const encoded = await chrome.runtime.sendMessage({
        type: 'GENERATE_GIF',
        frames: rec.frames,
        options: args.options || {},
      });

      if (!encoded || !encoded.success) {
        throw new Error(encoded?.error || 'GIF encoding failed in offscreen document');
      }

      if (args.download !== false) {
        const gifId = `gif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        await chrome.storage.local.set({
          [`nsmGif_${gifId}`]: {
            base64: encoded.base64,
            filename,
            timestamp: Date.now(),
          },
        });
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        const viewerTab = await chrome.tabs.create({
          url: chrome.runtime.getURL(`gif_viewer.html?id=${encodeURIComponent(gifId)}`),
          windowId: tab?.windowId,
          active: false,
        });
        if (tab?.groupId && tab.groupId !== -1) {
          await chrome.tabs.group({ tabIds: [viewerTab.id], groupId: tab.groupId }).catch(() => {});
        }
      }

      return {
        status: 'exported',
        filename,
        frameCount: encoded.frameCount,
        width: encoded.width,
        height: encoded.height,
        byteLength: encoded.byteLength,
        base64: args.includeBase64 ? encoded.base64 : undefined,
      };
    }

    throw new Error(`Unknown gif_creator action: ${action}`);
  }

  async handleBrowserBatch(sessionId, tabId, args) {
    const steps = args.steps;
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new Error('steps array is required for browser_batch');
    }
    const screenshotOnFailure = args.screenshotOnFailure !== false;

    const results = [];
    let failureShot = null;
    try {
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        const stepTool = step.tool || step.name;
        const stepArgs = { ...(step.arguments || step.args || {}), tabId };
        const beforeTab =
          typeof chrome !== 'undefined' ? await chrome.tabs?.get?.(tabId).catch(() => null) : null;
        const urlBefore = beforeTab?.url || '';

        if (typeof chrome !== 'undefined' && chrome.tabs?.sendMessage) {
          await chrome.tabs
            .sendMessage(tabId, {
              type: 'UPDATE_PHANTOM_CURSOR_STEP',
              step: i + 1,
              total: steps.length,
              tool: stepTool,
            })
            .catch(() => {});
        }

        try {
          // Recursive call skips re-acquiring tab lock since browser_batch already holds it
          const res = await this.executeTool(sessionId, stepTool, stepArgs, { skipLock: true });
          results.push({ step: i + 1, tool: stepTool, status: 'ok', result: res });
          await this.waitForTabLoad(tabId, 3000);
        } catch (err) {
          const afterTab =
            typeof chrome !== 'undefined' ? await chrome.tabs?.get?.(tabId).catch(() => null) : null;
          const urlAfter = afterTab?.url || '';
          const redirected = Boolean(urlBefore && urlAfter && urlBefore !== urlAfter && stepTool !== 'navigate');
          const msg = err && err.message ? err.message : String(err);
          const stepErr = {
            step: i + 1,
            tool: stepTool,
            status: 'error',
            error: redirected ? `${msg} (Note: page redirected from ${urlBefore} to ${urlAfter})` : msg,
            urlAtFailure: urlAfter || urlBefore,
          };
          if (screenshotOnFailure && this.cdp?.captureScreenshot) {
            const shot = await this.cdp.captureScreenshot(tabId, { format: 'png' }).catch(() => null);
            if (shot?.base64) {
              const imageId = this.cacheImage(shot);
              failureShot = {
                imageId,
                failedStep: i + 1,
                viewportWidth: shot.viewportWidth,
                viewportHeight: shot.viewportHeight,
                base64: shot.base64,
                mimeType: 'image/png',
              };
              stepErr.screenshotImageId = imageId;
            }
          }
          results.push(stepErr);
          if (args.stopOnError !== false) break;
        }
      }
    } finally {
      if (typeof chrome !== 'undefined' && chrome.tabs?.sendMessage) {
        await chrome.tabs
          .sendMessage(tabId, { type: 'UPDATE_PHANTOM_CURSOR_STEP', step: 0, total: 0 })
          .catch(() => {});
      }
    }

    const out = {
      tabId,
      executedSteps: results.length,
      totalSteps: steps.length,
      results,
    };
    if (failureShot) {
      out.failureScreenshot = {
        imageId: failureShot.imageId,
        failedStep: failureShot.failedStep,
        viewportWidth: failureShot.viewportWidth,
        viewportHeight: failureShot.viewportHeight,
      };
      out.base64 = failureShot.base64;
      out.mimeType = 'image/png';
    }
    return out;
  }

  // ==================== NEW v2.2 HANDLERS ====================

  async handleRequestUserTab(sessionId, args = {}) {
    let targetTab = null;
    if (typeof args.tabId === 'number') {
      targetTab = await chrome.tabs.get(args.tabId).catch(() => null);
    } else if (args.hint) {
      const q = String(args.hint).toLowerCase();
      const all = await chrome.tabs.query({});
      targetTab =
        all.find(
          (t) =>
            !String(t.url || '').startsWith('chrome://') &&
            (String(t.title || '').toLowerCase().includes(q) || String(t.url || '').toLowerCase().includes(q))
        ) || null;
    }
    if (!targetTab) {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      targetTab = activeTab || null;
    }
    if (!targetTab || !targetTab.id) {
      throw new Error('No candidate user tab found to share.');
    }

    const blockedScheme = this.permissions.isBlockedScheme(targetTab.url || '');
    if (blockedScheme) {
      throw new Error(`SecurityBlockedError: Tab #${targetTab.id} uses protected scheme '${blockedScheme}'.`);
    }
    const domain = this.permissions.extractDomain(targetTab.url || '');
    const blockedDomain = this.permissions.isDomainBlocked(domain);
    if (blockedDomain) {
      throw new Error(`SecurityBlockedError: Tab #${targetTab.id} domain '${domain}' is blocked (${blockedDomain}).`);
    }

    if (this.permissions.getSettings().preset === 'autopilot') {
      const { tab } = await this.tabGroupManager.grantSharedTab(sessionId, targetTab.id, {
        adoptIntoGroup: Boolean(args.adoptIntoGroup),
      });
      return {
        status: 'shared',
        sharedTabId: tab.id,
        title: tab.title || '',
        url: tab.url || '',
        note: 'The user shared this tab. Do not close it or navigate away from it unless explicitly asked.',
      };
    }

    const session = this.tabGroupManager.sessions.get(sessionId);
    const agentName = session?.agentName || session?.baseTitle || sessionId;
    const accentColor = session?.accentColor || '#3B82F6';
    const requestId = `tabask_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const timeoutMs = Math.min(300, Math.max(15, Number(args.timeoutSec || 120))) * 1000;

    await this.ensureVisualIndicatorInjected(targetTab.id);
    this.playOffscreenSound('action_required');

    const decision = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingTabAsks.delete(requestId);
        resolve('timeout');
      }, timeoutMs);

      this.pendingTabAsks.set(requestId, (ans) => {
        clearTimeout(timer);
        resolve(ans);
      });

      chrome.tabs
        .sendMessage(targetTab.id, {
          type: 'SHOW_TAB_ASK',
          requestId,
          agentName,
          accentColor,
          hint: args.hint || `Allow ${agentName} to read and interact with "${targetTab.title || domain}"?`,
          position: args.position === 'bottom' ? 'bottom' : 'top',
        })
        .catch(async () => {
          // Fallback to Popup / Side Panel / OS Notification approval queue if page is non-scriptable
          const perm = await this.permissions.checkToolPermission(
            sessionId,
            targetTab.id,
            'tabs_manage_mcp',
            targetTab.url,
            { action: 'adopt_tab', tabId: targetTab.id }
          );
          this.resolveTabAsk(requestId, perm.allowed ? 'allow' : 'deny');
        });
    });

    await chrome.tabs.sendMessage(targetTab.id, { type: 'HIDE_TAB_ASK' }).catch(() => {});

    if (decision !== 'allow') {
      throw new Error(`TabShareDeclinedError: User declined sharing tab #${targetTab.id} (${decision}).`);
    }

    const { tab } = await this.tabGroupManager.grantSharedTab(sessionId, targetTab.id, {
      adoptIntoGroup: Boolean(args.adoptIntoGroup),
    });
    return {
      status: 'shared',
      sharedTabId: tab.id,
      title: tab.title || '',
      url: tab.url || '',
      shared: true,
      note: 'The user shared this tab. Do not close it or navigate away from it unless explicitly asked.',
    };
  }

  async handlePickFromPage(sessionId, args = {}) {
    const mode = args.mode || 'element';
    if (mode === 'get_last') {
      return {
        status: this.lastUserPick ? 'ok' : 'empty',
        lastPick: this.lastUserPick,
      };
    }

    let targetTabId = typeof args.tabId === 'number' ? args.tabId : null;
    if (targetTabId) {
      await this.tabGroupManager.assertTabConfinement(sessionId, targetTabId);
    } else {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!activeTab?.id) throw new Error('No active Chrome tab available for interactive picker');
      targetTabId = activeTab.id;
    }

    await chrome.tabs.update(targetTabId, { active: true }).catch(() => {});
    await this.ensureAccessibilityScript(targetTabId);
    await this.ensureVisualIndicatorInjected(targetTabId);
    this.playOffscreenSound('action_required');

    const requestId = `pick_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const timeoutMs = Math.min(600, Math.max(15, Number(args.timeoutSec || 180))) * 1000;
    const session = this.tabGroupManager?.sessions?.get(sessionId);

    const picked = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPickers.delete(requestId);
        resolve({ status: 'timeout', mode });
      }, timeoutMs);

      this.pendingPickers.set(requestId, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });

      chrome.tabs
        .sendMessage(targetTabId, {
          type: 'NSM_START_PICKER',
          requestId,
          mode,
          prompt: args.prompt || '',
          accentColor: session?.accentColor || '#3B82F6',
        })
        .catch(() => {
          this.resolvePickerResult(requestId, {
            status: 'error',
            error: 'Cannot inject visual picker on this page (protected or non-scriptable tab).',
          });
        });
    });

    if (!picked || picked.status !== 'picked') {
      return {
        tabId: targetTabId,
        mode,
        status: picked?.status || 'cancelled',
        error: picked?.error,
      };
    }

    const out = {
      tabId: targetTabId,
      mode,
      status: 'picked',
      ts: Date.now(),
    };

    if (mode === 'element' && picked.element) {
      out.element = picked.element;
      if (picked.element.selector && !picked.element.inShadowDom) {
        const enriched = await chrome.scripting
          .executeScript({
            target: { tabId: targetTabId },
            world: 'MAIN',
            args: [picked.element.selector],
            func: (sel) => {
              const node = document.querySelector(sel);
              if (!node) return null;
              return {
                ref: typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(node) : null,
                framework: typeof window.__nsmInspectFramework === 'function' ? window.__nsmInspectFramework(node) : null,
              };
            },
          })
          .then((r) => r?.[0]?.result || null)
          .catch(() => null);
        if (enriched?.ref) out.element.ref = enriched.ref;
        if (enriched?.framework) out.element.framework = enriched.framework;
      }
    }

    const cropRegion = mode === 'region' ? picked.region : args.includeCrop !== false ? picked.element?.region : null;
    if (Array.isArray(cropRegion) && cropRegion.length >= 4 && this.cdp?.captureScreenshot) {
      const [x0, y0, x1, y1] = cropRegion;
      const w = Math.max(12, Math.abs(x1 - x0));
      const h = Math.max(12, Math.abs(y1 - y0));
      const shot = await this.cdp
        .captureScreenshot(targetTabId, {
          format: 'png',
          clip: picked.fullViewport ? undefined : { x: Math.min(x0, x1), y: Math.min(y0, y1), width: w, height: h, scale: 2 },
        })
        .catch(() => null);
      if (shot?.base64) {
        out.imageId = this.cacheImage(shot);
        out.region = cropRegion;
        out.base64 = shot.base64;
        out.mimeType = 'image/png';
      }
    }

    this.lastUserPick = {
      ...out,
      base64: undefined,
    };
    return out;
  }

  async handleWorkflowRecorder(sessionId, args = {}) {
    await this.workflowManager.init();
    const action = args.action || 'list';

    if (action === 'list') {
      return {
        workflows: Array.from(this.workflowManager.workflows.values()).map((w) => ({
          id: w.id,
          name: w.name,
          startUrl: w.startUrl,
          stepCount: w.stepCount,
          updatedAt: w.updatedAt,
        })),
        activeRecordings: this.workflowManager.getActiveRecordings(),
        schedules: Array.from(this.workflowManager.schedules.values()),
      };
    }

    if (action === 'get') {
      const wf = this.workflowManager.findWorkflow(args.workflowId || args.name);
      if (!wf) throw new Error(`Workflow '${args.workflowId || args.name}' not found`);
      return { workflow: wf };
    }

    if (action === 'to_batch') {
      const wf = this.workflowManager.findWorkflow(args.workflowId || args.name);
      if (!wf) throw new Error(`Workflow '${args.workflowId || args.name}' not found`);
      return { workflowId: wf.id, name: wf.name, steps: this.workflowManager.toBrowserBatchSteps(wf) };
    }

    if (action === 'export_playwright') {
      const wf = this.workflowManager.findWorkflow(args.workflowId || args.name);
      if (!wf) throw new Error(`Workflow '${args.workflowId || args.name}' not found`);
      const specCode = this.workflowManager.toPlaywrightSpec(wf, {
        testName: args.testName || wf.name,
        framework: args.framework || 'playwright',
      });
      return {
        workflowId: wf.id,
        name: wf.name,
        framework: args.framework || 'playwright',
        textContent: specCode,
        specCode,
      };
    }

    if (action === 'save') {
      const wf = await this.workflowManager.saveCustomWorkflow(args);
      return { status: 'saved', workflow: wf };
    }

    if (action === 'delete') {
      return this.workflowManager.deleteWorkflow(args.workflowId || args.name);
    }

    if (action === 'start') {
      let targetTabId = typeof args.tabId === 'number' ? args.tabId : null;
      if (!targetTabId) {
        const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        targetTabId = active?.id || null;
      }
      if (!targetTabId) throw new Error('tabId or active browser tab is required to start recording');
      return this.workflowManager.startRecording(targetTabId, {
        name: args.name,
        skipSensitiveInputs: args.skipSensitiveInputs !== false,
      });
    }

    if (action === 'pause' || action === 'resume') {
      let targetTabId = typeof args.tabId === 'number' ? args.tabId : null;
      if (!targetTabId) {
        targetTabId = this.workflowManager.getActiveRecordings()[0]?.tabId || null;
      }
      return this.workflowManager.pauseRecording(targetTabId, action === 'pause');
    }

    if (action === 'stop') {
      let targetTabId = typeof args.tabId === 'number' ? args.tabId : null;
      if (!targetTabId) {
        targetTabId = this.workflowManager.getActiveRecordings()[0]?.tabId || null;
      }
      if (!targetTabId) throw new Error('No active workflow recording to stop');
      return this.workflowManager.stopRecording(targetTabId, {
        save: args.save !== false,
        name: args.name,
      });
    }

    if (action === 'run') {
      return this.workflowManager.runWorkflow(sessionId, args.workflowId || args.name, {
        tabId: args.tabId,
        startUrl: args.startUrl,
        variables: args.variables || {},
      });
    }

    if (action === 'schedule') {
      return this.workflowManager.scheduleWorkflow({
        workflowId: args.workflowId || args.name,
        intervalMinutes: args.intervalMinutes,
        dailyAt: args.dailyAt,
        startUrl: args.startUrl,
        lifecycle: args.lifecycle || 'ephemeral',
      });
    }

    if (action === 'unschedule') {
      return this.workflowManager.unscheduleWorkflow(args.scheduleId);
    }

    if (action === 'list_schedules') {
      return { schedules: Array.from(this.workflowManager.schedules.values()) };
    }

    throw new Error(`Unknown workflow_recorder action: ${action}`);
  }

  async handleExecutePageTool(tabId, args = {}) {
    const action = args.action || (args.toolName ? 'call' : 'list');
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [action, args.toolName || '', args.arguments || {}],
      func: async (act, name, callArgs) => {
        const discovered = [];
        const handlers = new Map();

        // 1. W3C WebMCP navigator.modelContext / registered tools
        const mc = navigator.modelContext;
        if (mc) {
          const list = Array.isArray(mc.tools)
            ? mc.tools
            : typeof mc.getTools === 'function'
              ? await mc.getTools()
              : [];
          for (const t of list || []) {
            if (t && t.name) {
              discovered.push({
                name: t.name,
                description: t.description || '',
                inputSchema: t.inputSchema || t.parameters || { type: 'object' },
                source: 'navigator.modelContext',
              });
              if (typeof t.execute === 'function') handlers.set(t.name, t.execute.bind(t));
              else if (typeof mc.callTool === 'function') {
                handlers.set(t.name, (a) => mc.callTool(t.name, a));
              }
            }
          }
        }

        // 2. Global window.__webMcpTools / window.__mcpTools registry
        for (const key of ['__webMcpTools', '__mcpTools', '__nsmPageTools']) {
          const reg = window[key];
          if (Array.isArray(reg)) {
            for (const t of reg) {
              if (t && t.name && !handlers.has(t.name)) {
                discovered.push({
                  name: t.name,
                  description: t.description || '',
                  inputSchema: t.inputSchema || t.parameters || { type: 'object' },
                  source: `window.${key}`,
                });
                if (typeof t.execute === 'function') handlers.set(t.name, t.execute.bind(t));
                else if (typeof t.handler === 'function') handlers.set(t.name, t.handler.bind(t));
              }
            }
          } else if (reg && typeof reg === 'object') {
            for (const [k, v] of Object.entries(reg)) {
              if (typeof v === 'function' && !handlers.has(k)) {
                discovered.push({ name: k, description: '', inputSchema: { type: 'object' }, source: `window.${key}` });
                handlers.set(k, v);
              } else if (v && typeof v === 'object' && typeof v.execute === 'function' && !handlers.has(k)) {
                discovered.push({
                  name: k,
                  description: v.description || '',
                  inputSchema: v.inputSchema || { type: 'object' },
                  source: `window.${key}`,
                });
                handlers.set(k, v.execute.bind(v));
              }
            }
          }
        }

        // 3. Declarative <script type="application/mcp+json"> manifests
        document.querySelectorAll('script[type="application/mcp+json"]').forEach((sc) => {
          try {
            const parsed = JSON.parse(sc.textContent || '{}');
            const list = Array.isArray(parsed.tools) ? parsed.tools : [];
            for (const t of list) {
              if (t && t.name && !discovered.some((d) => d.name === t.name)) {
                discovered.push({
                  name: t.name,
                  description: t.description || '',
                  inputSchema: t.inputSchema || { type: 'object' },
                  source: 'script[application/mcp+json]',
                });
              }
            }
          } catch {}
        });

        if (act === 'list') {
          return { toolCount: discovered.length, tools: discovered };
        }

        const fn = handlers.get(name);
        if (!fn) {
          return {
            error: `Page tool '${name}' not found. Discovered tools: ${discovered.map((d) => d.name).join(', ') || '(none)'}`,
          };
        }
        const out = await fn(callArgs);
        return { ok: true, toolName: name, output: out };
      },
    });

    const raw = res?.[0]?.result;
    if (!raw) throw new Error('Failed to inspect or invoke WebMCP page tools');
    if (raw.error) throw new Error(raw.error);
    if (action === 'call') {
      return {
        tabId,
        toolName: raw.toolName,
        result: sanitizeJsValue(raw.output),
      };
    }
    return { tabId, ...raw };
  }

  buildStickerController(session) {
    return {
      ensureVisualIndicator: (tid) => this.ensureVisualIndicatorInjected(tid),
      handleAction: async (tabId, args = {}) => {
        const action = args.action;
        if (action === 'list_stickers') {
          const list = this.tabStickers.get(tabId) || [];
          const filtered = args.status ? list.filter((s) => s.status === args.status) : list;
          return {
            tabId,
            totalCount: list.length,
            openCount: list.filter((s) => s.status === 'open').length,
            resolvedCount: list.filter((s) => s.status === 'resolved').length,
            stickers: filtered,
          };
        }

        if (action === 'resolve_sticker') {
          const list = this.tabStickers.get(tabId) || [];
          const target = list.find(
            (s) => s.id === args.stickerId || String(s.index) === String(args.stickerId || args.index)
          );
          if (!target) {
            throw new Error(`Sticker '${args.stickerId || args.index}' not found on tab ${tabId}`);
          }
          target.status = 'resolved';
          target.resolutionNote = args.resolutionNote || args.note || 'Resolved';
          target.resolvedAt = Date.now();
          await chrome.tabs.sendMessage(tabId, { type: 'NSM_SYNC_STICKERS', stickers: list }).catch(() => {});
          return { status: 'resolved', tabId, sticker: target };
        }

        if (action === 'clear_stickers') {
          const count = this.tabStickers.get(tabId)?.length || 0;
          this.tabStickers.delete(tabId);
          await chrome.tabs.sendMessage(tabId, { type: 'NSM_CLEAR_STICKERS' }).catch(() => {});
          return { status: 'cleared_stickers', tabId, cleared: count };
        }

        if (action === 'start_stickers') {
          await chrome.tabs.update(tabId, { active: true }).catch(() => {});
          await this.ensureAccessibilityScript(tabId);
          await this.ensureVisualIndicatorInjected(tabId);
          this.playOffscreenSound('action_required');

          const requestId = `stk_sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const existingStickers = this.tabStickers.get(tabId) || [];

          if (args.waitForDone === false) {
            await chrome.tabs.sendMessage(tabId, {
              type: 'NSM_START_STICKER_MODE',
              requestId,
              prompt: args.prompt || '',
              freezeAnimations: Boolean(args.freezeAnimations),
              accentColor: session?.accentColor || '#3B82F6',
              existingStickers,
            });
            return { status: 'sticker_mode_started', tabId, requestId };
          }

          const timeoutMs = Math.min(600, Math.max(15, Number(args.timeoutSec || 300))) * 1000;
          const doneRes = await new Promise((resolve) => {
            const timer = setTimeout(() => {
              this.pendingStickerSessions.delete(requestId);
              resolve({ status: 'timeout' });
            }, timeoutMs);

            this.pendingStickerSessions.set(requestId, (payload) => {
              clearTimeout(timer);
              resolve(payload);
            });

            chrome.tabs
              .sendMessage(tabId, {
                type: 'NSM_START_STICKER_MODE',
                requestId,
                prompt: args.prompt || '',
                freezeAnimations: Boolean(args.freezeAnimations),
                accentColor: session?.accentColor || '#3B82F6',
                existingStickers,
              })
              .catch(() => {
                this.resolveStickerSession(requestId, {
                  status: 'error',
                  error: 'Cannot inject visual sticker overlay on this page.',
                });
              });
          });

          const list = this.tabStickers.get(tabId) || [];
          return {
            status: doneRes?.status || 'done',
            tabId,
            count: list.length,
            stickers: list,
          };
        }

        throw new Error(`Unsupported sticker action: ${action}`);
      },
    };
  }

  async handleSetLogpoints(tabId, args = {}) {
    const action = args.action || 'add';
    if (action === 'add') {
      const added = await this.cdp.addLogpoint(tabId, args);
      return { status: 'logpoint_added', tabId, logpoint: added };
    }
    if (action === 'list') {
      return { tabId, logpoints: this.cdp.listLogpoints(tabId) };
    }
    if (action === 'remove') {
      if (!args.logpointId) throw new Error('logpointId is required for set_logpoints.remove');
      return this.cdp.removeLogpoint(tabId, args.logpointId);
    }
    if (action === 'clear') {
      return this.cdp.clearLogpoints(tabId);
    }
    throw new Error(`Unknown set_logpoints action: ${action}`);
  }

  handleWipeLogs(sessionId, tabId, args = {}) {
    const cdpCleared = this.cdp.wipeLogs(tabId, {
      clearConsole: args.clearConsole !== false,
      clearNetwork: args.clearNetwork !== false,
      clearDialogs: args.clearDialogs !== false,
      preserveLog: args.preserveLog,
    });
    const traceCleared = args.clearTraces ? this.traceManager.clear(sessionId).cleared : 0;
    if (args.clearSnapshotCache) {
      this.lastSnapshots.delete(tabId);
    }
    return {
      status: 'wiped',
      ...cdpCleared,
      traceSpansCleared: traceCleared,
    };
  }

  async handleUserscriptManager(_sessionId, args = {}, currentTabUrl = null) {
    await this.userscriptManager.init();
    const action = args.action || 'list';

    if (action === 'check_api') {
      const available = await this.userscriptManager.isUserScriptsApiAvailable();
      return {
        userScriptsApiAvailable: available,
        extensionId: typeof chrome !== 'undefined' && chrome.runtime?.id ? chrome.runtime.id : '',
        instructions: available
          ? 'chrome.userScripts MV3 API is enabled and ready for persistent JS userscripts.'
          : 'To run persistent JS userscripts automatically on page load, open chrome://extensions, click Details on Not Simple MCP, and enable "Allow User Scripts" (or enable Developer Mode). Custom CSS and Declarative DOM rules work immediately even without it.',
      };
    }

    if (action === 'list') {
      return this.userscriptManager.list({ url: args.url || currentTabUrl || '' });
    }

    if (action === 'get') {
      return this.userscriptManager.get(args.scriptId || args.name);
    }

    if (action === 'create' || action === 'update') {
      return this.userscriptManager.createOrUpdate(args);
    }

    if (action === 'toggle') {
      return this.userscriptManager.toggle(args.scriptId || args.name, args.enabled);
    }

    if (action === 'delete') {
      return this.userscriptManager.remove(args.scriptId || args.name);
    }

    if (action === 'export_userjs') {
      const found = await this.userscriptManager.get(args.scriptId || args.name);
      const source = formatUserScript(found.script);
      return {
        scriptId: found.script.id,
        name: found.script.name,
        filename: `${found.script.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'script'}.user.js`,
        textContent: source,
        userjsSource: source,
      };
    }

    if (action === 'run_now') {
      if (typeof args.tabId !== 'number') {
        throw new Error('tabId is required for userscript_manager action="run_now"');
      }
      return this.userscriptManager.runNow(args.tabId, args.scriptId || args.name, this.cdp);
    }

    throw new Error(`Unknown userscript_manager action: ${action}`);
  }

  async handleSessionTrace(sessionId, args = {}) {
    const action = args.action || 'export_jsonl';
    const targetSession = args.allSessions ? undefined : args.targetSessionId || sessionId;

    if (action === 'toggle_pill') {
      this.traceManager.showTracePill = Boolean(args.enabled);
      if (typeof args.tabId === 'number' && typeof chrome !== 'undefined') {
        await this.ensureVisualIndicatorInjected(args.tabId);
        await chrome.tabs
          .sendMessage(args.tabId, {
            type: 'UPDATE_TRACE_PILL',
            visible: this.traceManager.showTracePill,
            spanCount: this.traceManager.getSpans({ sessionId: targetSession }).length,
          })
          .catch(() => {});
      }
      return { showTracePill: this.traceManager.showTracePill };
    }

    if (action === 'clear') {
      return this.traceManager.clear(targetSession);
    }

    if (action === 'list_spans') {
      const spans = this.traceManager.getSpans({ sessionId: targetSession, limit: args.limit || 100 });
      return { count: spans.length, spans };
    }

    return this.traceManager.exportJsonl({ sessionId: targetSession, limit: args.limit || 1000 });
  }
}
