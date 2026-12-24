// Persistent MCP & QA Userscripts Engine (MV3 .user.js / GM_* API)
// Combines official MV3 chrome.userScripts execution (with GM_* API bridge), persistent Custom CSS
// injection (chrome.scripting.insertCSS), and pre-bundled Declarative DOM Rules (hide/remove/click/fill/attr/storage).

import { NsmError } from '../../protocol/errors.ts';
import type { ToolArgs } from '../../protocol/tools/index.ts';
import { VERSION } from '../../protocol/version.ts';
import { applyDomRules, type DomRule } from '../page/dom-rules.ts';
import type { CDPDebuggerManager } from './cdp-manager.ts';
import { runInPage } from './in-page.ts';
import { beforeAgentCode, holdsSecret, loadPageMarks, noteAgentCode } from './page-marks.ts';
import { hostOf } from './security/address.ts';
import { localStore, once } from './storage.ts';
import type { SecurityManager } from './security-manager.ts';

type RunAt = 'document_start' | 'document_end' | 'document_idle';
type World = 'MAIN' | 'USER_SCRIPT';

export interface Userscript {
  id: string;
  name: string;
  namespace: string;
  version: string;
  description: string;
  matches: string[];
  excludes: string[];
  excludeMatches: string[];
  grants: string[];
  runAt: RunAt;
  world: World;
  allFrames: boolean;
  enabled: boolean;
  js: string;
  css: string;
  rules: DomRule[];
  createdAt: number;
  updatedAt: number;
}

type UserscriptMeta = Omit<
  Userscript,
  'id' | 'allFrames' | 'enabled' | 'js' | 'css' | 'rules' | 'createdAt' | 'updatedAt'
>;

/** A GM_* call sent by a script in the USER_SCRIPT world; its fields are whatever that script passed. */
interface GmRpc {
  __nsmGmRpc?: boolean;
  scriptId: string;
  op?: string;
  key?: unknown;
  value?: unknown;
  title?: unknown;
  text?: unknown;
  url?: unknown;
  method?: unknown;
  headers?: Record<string, string>;
  data?: unknown;
  timeout?: unknown;
}

/** Says what is wrong with the code, null when it is fine, undefined when it could not be checked. */
export type SyntaxCheck = (code: string) => Promise<string | null | undefined>;

interface SyncResult {
  synced: boolean;
  reason?: string;
  registeredCount?: number;
  registrationErrors?: { id: string; error: string }[];
}

const messageOf = (err: unknown) => (err as Error)?.message || String(err);

const isRunAt = (value: string): value is RunAt =>
  value === 'document_start' || value === 'document_end' || value === 'document_idle';

export function normalizeRunAt(raw = 'document_idle'): RunAt {
  const clean = String(raw || 'document_idle')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_');
  if (clean === 'document_body') return 'document_end';
  return isRunAt(clean) ? clean : 'document_idle';
}

export function parseUserscriptHeader(code = ''): { hasHeader: boolean; meta: Partial<UserscriptMeta> } {
  const src = String(code || '');
  const blockMatch = src.match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/i);
  if (!blockMatch) {
    return { hasHeader: false, meta: {} };
  }

  const meta: UserscriptMeta = {
    name: '',
    namespace: 'not-simple-mcp',
    version: '1.0.0',
    description: '',
    matches: [],
    excludes: [],
    excludeMatches: [],
    grants: [],
    runAt: 'document_idle',
    world: 'USER_SCRIPT',
  };

  const lines = blockMatch[1].split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*\/\/\s*@([\w-]+)\s+(.+?)\s*$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (!val) continue;

    if (key === 'name' && !meta.name) meta.name = val;
    else if (key === 'namespace') meta.namespace = val;
    else if (key === 'version') meta.version = val;
    else if (key === 'description') meta.description = val;
    else if (key === 'match' || key === 'include') meta.matches.push(val);
    else if (key === 'exclude' || key === 'exclude-match') meta.excludes.push(val);
    else if (key === 'grant') meta.grants.push(val);
    else if (key === 'run-at') meta.runAt = normalizeRunAt(val);
    else if (key === 'inject-into' || key === 'world') {
      meta.world = /^(?:page|main)$/i.test(val) ? 'MAIN' : 'USER_SCRIPT';
    }
  }

  meta.excludeMatches = [...meta.excludes];
  return { hasHeader: true, meta };
}

export function formatUserScript(script: Partial<Userscript>) {
  const js = String(script.js || '').trim();
  const parsed = parseUserscriptHeader(js);
  if (parsed.hasHeader && !script.css) {
    return js + '\n';
  }

  const headerLines = [
    '// ==UserScript==',
    `// @name         ${script.name || script.id}`,
    `// @namespace    ${script.namespace || 'not-simple-mcp'}`,
    `// @version      ${script.version || '1.0.0'}`,
  ];
  if (script.description) {
    headerLines.push(`// @description  ${script.description}`);
  }
  for (const m of script.matches || []) {
    headerLines.push(`// @match        ${m}`);
  }
  for (const ex of script.excludeMatches || script.excludes || []) {
    headerLines.push(`// @exclude      ${ex}`);
  }
  headerLines.push(`// @run-at       ${String(script.runAt || 'document_idle').replace(/_/g, '-')}`);
  if (script.world === 'MAIN') {
    headerLines.push('// @inject-into  page');
  }
  const grants =
    Array.isArray(script.grants) && script.grants.length > 0
      ? script.grants
      : ['GM_addStyle', 'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues', 'GM_xmlhttpRequest'];
  for (const g of grants) {
    headerLines.push(`// @grant        ${g}`);
  }
  headerLines.push('// ==/UserScript==', '');

  const bodyParts: string[] = [];
  if (script.css && String(script.css).trim()) {
    bodyParts.push(`GM_addStyle(${JSON.stringify(String(script.css))});`);
  }
  if (js) {
    const stripped = parsed.hasHeader
      ? js.replace(/\/\/\s*==UserScript==[\s\S]*?\/\/\s*==\/UserScript==\s*/i, '').trim()
      : js;
    if (stripped) bodyParts.push(stripped);
  }
  return headerLines.join('\n') + bodyParts.join('\n\n') + '\n';
}

export function normalizeMatchPattern(rawPattern = '') {
  const p = String(rawPattern || '').trim();
  if (!p) return null;
  if (p === '<all_urls>') return '<all_urls>';
  // Convert bare domain like "example.com" or "*.example.com" into valid Chrome Match Pattern
  if (!p.includes('://')) {
    const cleanHost = p.replace(/^\/+|\/+$/g, '');
    if (cleanHost.includes('/')) {
      return `*://${cleanHost}`;
    }
    return `*://${cleanHost}/*`;
  }
  // Ensure path exists after host in scheme://host
  const m = p.match(/^(\*|https?|file):\/\/([^/]+)$/i);
  if (m) return `${m[1]}://${m[2]}/*`;
  return p;
}

export function urlMatchesPattern(url = '', rawPattern = '') {
  if (!url || !rawPattern) return false;
  if (!/^(?:https?|file):/i.test(url)) return false;
  const pattern = normalizeMatchPattern(rawPattern);
  if (!pattern) return false;
  if (pattern === '<all_urls>' || pattern === '*://*/*') {
    return /^https?:/i.test(url);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return false;
  }

  const m = pattern.match(/^(\*|https?|file):\/\/([^/]+)(\/.*)$/i);
  if (!m) {
    const fallbackRe = new RegExp(
      '^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$',
      'i'
    );
    return fallbackRe.test(url);
  }

  const [, schemePat, hostPat, pathPat] = m;
  const urlScheme = parsedUrl.protocol.replace(':', '').toLowerCase();
  if (schemePat !== '*' && schemePat.toLowerCase() !== urlScheme) return false;
  if (schemePat === '*' && urlScheme !== 'http' && urlScheme !== 'https') return false;

  // Without a port in the pattern every port fits.
  const [, hostPatLower, portPat = '*'] = hostPat.toLowerCase().match(/^(.*?)(?::(\d+|\*))?$/) as RegExpMatchArray;
  if (portPat !== '*' && portPat !== (parsedUrl.port || (urlScheme === 'https' ? '443' : '80'))) return false;
  const hostLower = parsedUrl.hostname.toLowerCase();
  if (hostPatLower !== '*') {
    if (hostPatLower.startsWith('*.')) {
      const base = hostPatLower.slice(2);
      if (hostLower !== base && !hostLower.endsWith('.' + base)) return false;
    } else if (hostLower !== hostPatLower) {
      return false;
    }
  }

  const fullPath = parsedUrl.pathname + parsedUrl.search;
  const pathRe = new RegExp(
    '^' + pathPat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'
  );
  return pathRe.test(fullPath) || pathRe.test(parsedUrl.pathname);
}

export function scriptMatchesUrl(script: Partial<Userscript>, url = '') {
  if (!script || !url) return false;
  if (!script.matches?.some((pat) => urlMatchesPattern(url, pat))) return false;
  const excludes = Array.isArray(script.excludeMatches)
    ? script.excludeMatches
    : Array.isArray(script.excludes)
      ? script.excludes
      : [];
  if (excludes.some((pat) => urlMatchesPattern(url, pat))) return false;
  return true;
}

/** What a match pattern may look like; Chrome refuses the whole script for any other. */
const MATCH_PATTERN_RE = /^(?:<all_urls>|(?:\*|https?):\/\/[^/]+\/.*|file:\/\/\/.*)$/i;

const RULE_FIELDS = new Set(['type', 'selector', 'value', 'attr', 'key', 'storage', 'persist']);
/** The field each type of rule cannot work without, besides the selector. */
const RULE_NEEDS = new Map<unknown, keyof DomRule>([
  ['hide', 'selector'],
  ['remove', 'selector'],
  ['click', 'selector'],
  ['fill', 'selector'],
  ['setText', 'selector'],
  ['setAttr', 'attr'],
  ['addClass', 'value'],
  ['setStorage', 'key'],
]);

function assertRule(rule: DomRule | null, index: number) {
  const refuse = (problem: string) => {
    throw new NsmError('INVALID_ARGS', `rules[${index}]: ${problem}`);
  };
  const need = RULE_NEEDS.get(rule?.type);
  if (!rule || !need) return refuse(`type must be one of ${[...RULE_NEEDS.keys()].join(', ')}, got ${JSON.stringify(rule?.type)}`);
  const unknown = Object.keys(rule).filter((field) => !RULE_FIELDS.has(field));
  if (unknown.length) refuse(`unknown field ${unknown.join(', ')}; a rule has ${[...RULE_FIELDS].join(', ')}`);
  if (rule.type !== 'setStorage' && !rule.selector) refuse(`selector is required for ${rule.type}`);
  if (!rule[need]) refuse(`${need} is required for ${rule.type}`);
}

/** `failLoud`: an error of the script reaches the one who runs it, not only the console. */
function buildGmPrelude(script: Userscript, initialValues: Record<string, unknown> = {}, enableMessaging = true, failLoud = false) {
  const metaJson = JSON.stringify({
    script: {
      id: script.id,
      name: script.name,
      namespace: script.namespace || 'not-simple-mcp',
      version: script.version || '1.0.0',
      description: script.description || '',
      matches: script.matches || [],
      runAt: script.runAt || 'document_idle',
    },
    scriptHandler: 'Not Simple MCP Userscripts',
    version: VERSION,
  });
  const initStoreJson = JSON.stringify(initialValues || {});
  const scriptIdJson = JSON.stringify(script.id);

  return `(function() {
  const __nsmScriptId = ${scriptIdJson};
  const __nsmStore = Object.assign(Object.create(null), ${initStoreJson});
  const __canMessage = ${enableMessaging ? 'true' : 'false'} && typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function';

  function __sendGmRpc(payload) {
    if (!__canMessage) return Promise.resolve(null);
    try {
      return chrome.runtime.sendMessage(Object.assign({ __nsmGmRpc: true, scriptId: __nsmScriptId }, payload)).catch(function() { return null; });
    } catch (_) {
      return Promise.resolve(null);
    }
  }

  function __saveValue(payload) {
    __sendGmRpc(payload).then((reply) => {
      if (reply && reply.ok === false) console.error('[Userscript] ' + payload.key + ' was not saved: ' + reply.error);
    });
  }

  const GM_info = ${metaJson};

  function GM_addStyle(cssText) {
    if (!cssText) return null;
    const style = document.createElement('style');
    style.setAttribute('data-nsm-userscript', __nsmScriptId);
    style.textContent = String(cssText);
    (document.head || document.documentElement || document.body).appendChild(style);
    return style;
  }

  function GM_getValue(key, defaultValue) {
    return Object.prototype.hasOwnProperty.call(__nsmStore, key) ? __nsmStore[key] : defaultValue;
  }

  function GM_setValue(key, value) {
    __nsmStore[key] = value;
    __saveValue({ op: 'setValue', key: String(key), value: value });
    return value;
  }

  function GM_deleteValue(key) {
    delete __nsmStore[key];
    __saveValue({ op: 'deleteValue', key: String(key) });
  }

  function GM_listValues() {
    return Object.keys(__nsmStore);
  }

  function GM_log() {
    console.log.apply(console, ['[Userscript:' + GM_info.script.name + ']'].concat(Array.prototype.slice.call(arguments)));
  }

  function GM_setClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(String(text ?? '')).catch(function() {});
    }
  }

  function GM_notification(textOrOpts, title) {
    const opts = typeof textOrOpts === 'string' ? { text: textOrOpts, title: title || GM_info.script.name } : (textOrOpts || {});
    __sendGmRpc({ op: 'notify', title: opts.title || GM_info.script.name, text: opts.text || '' });
  }

  function GM_xmlhttpRequest(details) {
    if (!details || !details.url) throw new Error('GM_xmlhttpRequest requires details.url');
    if (!__canMessage) {
      fetch(details.url, {
        method: details.method || 'GET',
        headers: details.headers || undefined,
        body: details.data || undefined,
      }).then(async function(r) {
        const responseText = await r.text();
        if (typeof details.onload === 'function') {
          details.onload({ status: r.status, statusText: r.statusText, finalUrl: r.url, responseText: responseText, response: responseText });
        }
      }).catch(function(err) {
        if (typeof details.onerror === 'function') details.onerror({ error: String(err) });
      });
      return;
    }
    __sendGmRpc({
      op: 'xhr',
      url: details.url,
      method: details.method || 'GET',
      headers: details.headers || {},
      data: details.data ?? null,
      timeout: details.timeout || 15000,
    }).then(function(resp) {
      if (!resp || !resp.ok) {
        if (typeof details.onerror === 'function') details.onerror({ error: resp ? resp.error : 'XHR bridge unavailable' });
        return;
      }
      let parsedJson = undefined;
      if (details.responseType === 'json') {
        try { parsedJson = JSON.parse(resp.responseText); } catch (_) {}
      }
      if (typeof details.onload === 'function') {
        details.onload({
          status: resp.status,
          statusText: resp.statusText,
          finalUrl: resp.finalUrl,
          responseHeaders: resp.responseHeaders,
          responseText: resp.responseText,
          response: details.responseType === 'json' ? parsedJson : resp.responseText,
        });
      }
    });
  }

  function GM_registerMenuCommand(caption, fn) {
    window.__nsmUserscriptCommands = window.__nsmUserscriptCommands || [];
    window.__nsmUserscriptCommands.push({ scriptId: __nsmScriptId, caption: String(caption), fn: fn });
    return caption;
  }

  const GM = {
    info: GM_info,
    addStyle: async (c) => GM_addStyle(c),
    getValue: async (k, d) => GM_getValue(k, d),
    setValue: async (k, v) => GM_setValue(k, v),
    deleteValue: async (k) => GM_deleteValue(k),
    listValues: async () => GM_listValues(),
    xmlHttpRequest: GM_xmlhttpRequest,
    notification: GM_notification,
    setClipboard: GM_setClipboard,
    registerMenuCommand: GM_registerMenuCommand,
  };

  try {
${String(script.js || '')}
  } catch (__nsmErr) {
    console.error('[Userscript Error:' + GM_info.script.name + ']', __nsmErr);${failLoud ? '\n    throw __nsmErr;' : ''}
  }
})();`;
}

/** This computer and its link-local neighbours; an address in brackets may carry an IPv4 one, as [::ffff:7f00:1]. */
function isLoopbackOrLinkLocalHost(url: string) {
  const h = hostOf(url).replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0') return true;
  if (/^127\.\d+\.\d+\.\d+$/.test(h)) return true;
  if (/^169\.254\.\d+\.\d+$/.test(h)) return true;
  return /^(?:::1?$|fe[89ab]|::(?:ffff:)?(?:7f..|a9fe|0):)/.test(h);
}

/** What each script saved with GM_setValue, by script id. */
export type GmValues = Record<string, Record<string, unknown>>;

export class UserscriptManager {
  private readonly securityManager: SecurityManager | null;
  private readonly scripts = new Map<string, Userscript>();
  private gmValues: GmValues = {};
  private syncQueue: Promise<SyncResult | void> = Promise.resolve();
  /** Scripts whose registered code still carries older GM_setValue values. */
  private readonly staleValues = new Set<string>();

  constructor({ securityManager }: { securityManager?: SecurityManager } = {}) {
    this.securityManager = securityManager || null;
  }

  async isUserScriptsApiAvailable() {
    try {
      if (typeof chrome === 'undefined' || !chrome.userScripts || typeof chrome.userScripts.getScripts !== 'function') {
        return false;
      }
      await chrome.userScripts.getScripts();
      return true;
    } catch {
      return false;
    }
  }

  private readonly load = once(async () => {
    const data = await localStore.get('nsmUserscripts', 'nsmUserscriptValues');
    if (Array.isArray(data.nsmUserscripts)) {
      for (const s of data.nsmUserscripts) {
        if (s && s.id) this.scripts.set(s.id, s);
      }
    }
    if (data.nsmUserscriptValues && typeof data.nsmUserscriptValues === 'object') {
      this.gmValues = data.nsmUserscriptValues;
    }
  });

  private readonly start = once(async () => {
    await this.load();
    await this.securityManager?.loadSettings();
    await this.syncRegisteredUserScripts();
  });

  /** The scripts, and the rules that keep them off sites: an administrator may have changed those since. */
  readonly init = async () => {
    await this.start();
    await this.securityManager?.loadSettings();
  };

  /** Call at the top level: a message or a navigation may be what woke the service worker. */
  registerListeners() {
    // Handle GM_* RPC calls coming from USER_SCRIPT world
    chrome.runtime?.onUserScriptMessage?.addListener((msg, sender, sendResponse) => {
      if (!msg || !msg.__nsmGmRpc || !msg.scriptId) return false;
      this.handleGmRpc(msg, sender)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: messageOf(err) }));
      return true;
    });

    // Inject persistent Custom CSS & Declarative DOM rules across tab navigations
    chrome.tabs?.onUpdated?.addListener((tabId, changeInfo, tab) => {
      if (changeInfo.status === 'loading' && tab?.url) {
        this.applyCssAndRulesToTab(tabId, tab.url, 'document_start').catch(() => {});
      } else if (changeInfo.status === 'complete' && tab?.url) {
        this.applyCssAndRulesToTab(tabId, tab.url, 'document_idle').catch(() => {});
      }
    });
  }

  assertSafeGmFetchUrl(rawUrl = '') {
    let parsed: URL;
    try {
      parsed = new URL(String(rawUrl || ''));
    } catch {
      throw new Error(`Invalid URL in GM_xmlhttpRequest: ${rawUrl}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported protocol in GM_xmlhttpRequest: ${parsed.protocol}`);
    }
    if (isLoopbackOrLinkLocalHost(parsed.href)) {
      throw new Error(`GM_xmlhttpRequest to loopback/local host '${parsed.hostname}' is blocked for security.`);
    }
    if (this.securityManager) {
      const blockedScheme = this.securityManager.isBlockedScheme(parsed.href);
      if (blockedScheme) throw new Error(`Blocked scheme in GM_xmlhttpRequest: ${blockedScheme}`);
      const domain = this.securityManager.extractDomain(parsed.href);
      const blockedDomain = this.securityManager.isUrlBlocked(parsed.href);
      if (blockedDomain) throw new Error(`Blocked domain in GM_xmlhttpRequest: ${domain}`);
    }
    return parsed.href;
  }

  async handleGmRpc(msg: GmRpc, sender?: chrome.runtime.MessageSender) {
    await this.init();
    if (typeof chrome !== 'undefined' && chrome.runtime?.id && sender?.id && sender.id !== chrome.runtime.id) {
      return { ok: false, error: 'Unauthorized sender' };
    }
    const { scriptId, op } = msg;
    const script = this.scripts.get(scriptId);
    if (!script || !script.enabled) {
      return { ok: false, error: 'Unknown or disabled userscript' };
    }
    const senderUrl = sender?.url || sender?.tab?.url || '';
    if (senderUrl) {
      if (!scriptMatchesUrl(script, senderUrl)) {
        return { ok: false, error: 'Sender URL does not match userscript @match scope' };
      }
      if (this.securityManager) {
        if (this.securityManager.isBlockedScheme(senderUrl)) {
          return { ok: false, error: 'Sender scheme is protected' };
        }
        if (this.securityManager.isUrlBlocked(senderUrl)) {
          return { ok: false, error: 'Sender domain is protected' };
        }
      }
    }

    if (op === 'setValue') {
      if (!this.gmValues[scriptId]) this.gmValues[scriptId] = {};
      this.gmValues[scriptId][String(msg.key)] = msg.value;
      await this.persistValues();
      await this.refreshValues(scriptId);
      return { ok: true };
    }

    if (op === 'deleteValue') {
      if (this.gmValues[scriptId]) {
        delete this.gmValues[scriptId][String(msg.key)];
        await this.persistValues();
        await this.refreshValues(scriptId);
      }
      return { ok: true };
    }

    if (op === 'notify') {
      if (chrome.notifications?.create) {
        chrome.notifications.create({
          type: 'basic',
          iconUrl: 'icons/icon-128.png',
          title: String(msg.title || 'Not Simple MCP Userscript').slice(0, 80),
          message: String(msg.text || '').slice(0, 240),
        });
      }
      return { ok: true };
    }

    if (op === 'xhr') {
      const url = this.assertSafeGmFetchUrl(String(msg.url || ''));
      const method = String(msg.method || 'GET').toUpperCase();
      const body = msg.data !== null && msg.data !== undefined && !/^(?:GET|HEAD)$/.test(method) ? String(msg.data) : undefined;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(30000, Number(msg.timeout || 15000)));
      try {
        const resp = await fetch(url, {
          method,
          headers: msg.headers && typeof msg.headers === 'object' ? msg.headers : undefined,
          body,
          signal: controller.signal,
        });
        // Chrome names the address of a redirect only after it went there, so the last one is checked before the answer is read.
        const finalUrl = this.assertSafeGmFetchUrl(resp.url || url);
        const responseText = await resp.text();
        const headerLines: string[] = [];
        resp.headers.forEach((v, k) => headerLines.push(`${k}: ${v}`));
        return {
          ok: true,
          status: resp.status,
          statusText: resp.statusText,
          finalUrl,
          responseHeaders: headerLines.join('\r\n'),
          responseText: responseText.slice(0, 500000),
        };
      } finally {
        clearTimeout(timer);
      }
    }

    return { ok: false, error: `Unsupported GM op: ${op}` };
  }

  /** `undo` runs when Chrome has not saved the scripts: then nothing has changed. */
  private async persist(undo: () => unknown) {
    await localStore.set({ nsmUserscripts: [...this.scripts.values()], nsmUserscriptValues: this.gmValues }).catch(async (err) => {
      await undo();
      throw err;
    });
  }

  async persistValues() {
    await localStore.set({ nsmUserscriptValues: this.gmValues });
  }

  async syncRegisteredUserScripts() {
    this.syncQueue = this.syncQueue.then(() => this._doSyncRegisteredUserScripts()).catch(() => {});
    return this.syncQueue;
  }

  private registeredCode(script: Userscript) {
    return buildGmPrelude(script, this.gmValues[script.id] || {}, script.world !== 'MAIN');
  }

  /** GM_getValue answers at once, so the values are part of the registered code: the next page load has to get the new ones. */
  private refreshValues(scriptId: string) {
    if (!this.staleValues.has(scriptId)) {
      this.staleValues.add(scriptId);
      this.syncQueue = this.syncQueue
        .then(async () => {
          this.staleValues.delete(scriptId);
          const script = this.scripts.get(scriptId);
          if (script?.enabled) await chrome.userScripts.update([{ id: scriptId, js: [{ code: this.registeredCode(script) }] }]);
        })
        .catch(() => {});
    }
    return this.syncQueue;
  }

  async _doSyncRegisteredUserScripts(): Promise<SyncResult> {
    // The settings may change before the scripts are read, and scripts that are not known here would be taken out of Chrome.
    await this.load();
    // Without the rules nobody knows which sites to leave out.
    await this.securityManager?.loadSettings();

    const apiAvailable = await this.isUserScriptsApiAvailable();
    if (!apiAvailable) return { synced: false, reason: 'userScripts_api_unavailable' };

    try {
      await chrome.userScripts.configureWorld({
        messaging: true,
      });
    } catch {}

    const existing = await chrome.userScripts.getScripts().catch(() => []);
    const nsmIds = existing.filter((s) => String(s.id || '').startsWith('us_')).map((s) => s.id);
    if (nsmIds.length > 0) {
      await chrome.userScripts.unregister({ ids: nsmIds }).catch(() => {});
    }

    const toRegister: chrome.userScripts.RegisteredUserScript[] = [];
    for (const script of this.scripts.values()) {
      if (!script.enabled) continue;
      if (!script.js || !String(script.js).trim()) continue;

      const matches = (script.matches || []).map(normalizeMatchPattern).filter((p) => p !== null);
      if (matches.length === 0) continue;
      const autoProtectedExcludes =
        typeof this.securityManager?.getProtectedExcludeMatchPatterns === 'function'
          ? this.securityManager.getProtectedExcludeMatchPatterns()
          : [];
      const excludeMatches = Array.from(
        new Set([
          ...(script.excludes || []).map(normalizeMatchPattern).filter((p) => p !== null),
          ...autoProtectedExcludes,
        ])
      );
      const world = script.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT';

      const def: chrome.userScripts.RegisteredUserScript = {
        id: script.id,
        matches,
        runAt: normalizeRunAt(script.runAt),
        world,
        allFrames: Boolean(script.allFrames),
        js: [{ code: this.registeredCode(script) }],
      };
      if (excludeMatches.length > 0) {
        def.excludeMatches = excludeMatches;
      }
      const excludeGlobs = this.securityManager?.getProtectedExcludeGlobs() ?? [];
      if (excludeGlobs.length > 0) def.excludeGlobs = excludeGlobs;
      toRegister.push(def);
    }

    let registeredCount = 0;
    const registrationErrors: { id: string; error: string }[] = [];
    for (const def of toRegister) {
      try {
        await chrome.userScripts.register([def]);
        registeredCount++;
      } catch (err) {
        registrationErrors.push({
          id: def.id,
          error: messageOf(err),
        });
      }
    }
    return {
      synced: true,
      registeredCount,
      ...(registrationErrors.length > 0 ? { registrationErrors } : {}),
    };
  }

  async applyCssAndRulesToTab(
    tabId: number,
    tabUrl: string,
    phase: 'document_start' | 'document_idle' | 'immediate' = 'document_idle'
  ) {
    await this.init();
    await loadPageMarks();
    if (!tabUrl || !/^https?:/i.test(tabUrl)) return;
    if (this.securityManager) {
      if (this.securityManager.isBlockedScheme(tabUrl)) return;
      if (this.securityManager.isUrlBlocked(tabUrl)) return;
    }
    if (holdsSecret(tabId)) return;

    for (const script of this.scripts.values()) {
      if (!script.enabled) continue;
      if (!scriptMatchesUrl(script, tabUrl)) continue;

      // 1. Custom CSS works via chrome.scripting.insertCSS even without Allow User Scripts toggle
      if (phase === 'document_start' || phase === 'immediate') {
        if (script.css && String(script.css).trim() && chrome.scripting?.insertCSS) {
          await chrome.scripting
            .insertCSS({
              target: { tabId },
              css: String(script.css),
            })
            .catch(() => {});
        }
      }

      // 2. Declarative DOM / Storage rules work via pre-bundled function (100% MV3 CSP compliant)
      if ((phase === 'document_idle' || phase === 'immediate') && Array.isArray(script.rules) && script.rules.length > 0) {
        await this.executeDeclarativeRulesOnTab(tabId, script.rules, script.id).catch(() => {});
      }
    }
  }

  async executeDeclarativeRulesOnTab(tabId: number, rules: DomRule[] = [], scriptId = '') {
    return (await runInPage(tabId, applyDomRules, rules, scriptId)) || { applied: 0, errors: ['the page did not run the rules'] };
  }

  findScript(idOrName: string | undefined): Userscript | null {
    if (!idOrName) return null;
    const byId = this.scripts.get(idOrName);
    if (byId) return byId;
    const low = String(idOrName).trim().toLowerCase();
    for (const s of this.scripts.values()) {
      if (s.id.toLowerCase() === low || String(s.name || '').toLowerCase() === low) {
        return s;
      }
    }
    return null;
  }

  /** The person was asked about this script as it was then. */
  assertUnchanged(script: Userscript) {
    if (this.scripts.get(script.id) === script) return;
    throw new NsmError('PERMISSION_DENIED', `PermissionDeniedError: Userscript '${script.name}' was changed or deleted while the user was asked about it. Nothing was done. Look at action="get" and repeat the call.`);
  }

  validateScriptTargets(matches: string[] = []) {
    if (!matches.length) {
      throw new NsmError('INVALID_ARGS', 'matches is required: name the sites, as ["https://example.com/*"], or ["<all_urls>"] for every site');
    }
    if (!this.securityManager) return;
    for (const pat of matches) {
      const low = String(pat || '').toLowerCase();
      if (low.startsWith('chrome://') || low.startsWith('chrome-extension://') || low.startsWith('devtools://')) {
        throw new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: Userscript match pattern '${pat}' targets a protected browser scheme.`);
      }
      const hostMatch = low.match(/^(?:\*|https?):\/\/([^/]+)/);
      const host = hostMatch ? hostMatch[1].replace(/^\*\./, '') : '';
      if (host && host !== '*') {
        const blocked = this.securityManager.isDomainBlocked(host);
        if (blocked) {
          throw new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: Userscript cannot target protected/blocked domain '${host}' (${blocked}).`);
        }
      }
    }
  }

  /** The script as `create` or `update` will leave it. Nothing is saved yet: this is what the person is asked about. */
  draft(payload: Partial<ToolArgs<'userscript_manager'>>): Userscript {
    // null means "not given": it must not overwrite what is saved.
    const given = payload.code ?? payload.js;
    const rawCode = String(given ?? '');
    const parsed = parseUserscriptHeader(rawCode);

    const isUpdate = payload.action === 'update';
    const wanted = payload.scriptId || payload.id || (isUpdate ? payload.name : undefined);
    const existing = this.findScript(wanted);
    if (isUpdate && !existing) {
      throw wanted
        ? new Error(`Userscript '${wanted}' not found. Pass the scriptId that action="list" shows.`)
        : new NsmError('INVALID_ARGS', 'scriptId is required for update');
    }
    // The question about a new script would not say that an old one goes.
    if (payload.action === 'create' && existing) {
      throw new NsmError('INVALID_ARGS', `Userscript '${wanted}' exists already, and nothing was saved. To change it use action="update"; to add another one leave out scriptId.`);
    }
    const id =
      existing?.id ||
      (payload.id && String(payload.id).startsWith('us_')
        ? String(payload.id)
        : `us_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`);

    const name = String(payload.name || parsed.meta.name || existing?.name || 'Untitled Userscript')
      .trim()
      .slice(0, 100);

    const rawMatches =
      Array.isArray(payload.matches) && payload.matches.length > 0
        ? payload.matches
        : parsed.meta.matches?.length
          ? parsed.meta.matches
          : existing?.matches || [];
    const matches = rawMatches.map(normalizeMatchPattern).filter((p) => p !== null);

    const rawExcludes =
      Array.isArray(payload.excludeMatches)
        ? payload.excludeMatches
        : Array.isArray(payload.excludes)
          ? payload.excludes
          : parsed.meta.excludes?.length
            ? parsed.meta.excludes
            : existing?.excludeMatches || existing?.excludes || [];
    const excludes = rawExcludes.map(normalizeMatchPattern).filter((p) => p !== null);
    const unreadable = [...matches, ...excludes].find((p) => !MATCH_PATTERN_RE.test(p));
    if (unreadable) {
      throw new NsmError('INVALID_ARGS', `'${unreadable}' is not a match pattern; write it as https://example.com/* or *://*.example.com/*`);
    }

    const js =
      given != null
        ? rawCode
        : existing?.js || '';
    const css = payload.css != null ? String(payload.css) : existing?.css || '';
    const rules: DomRule[] = Array.isArray(payload.rules) ? payload.rules : existing?.rules || [];
    payload.rules?.forEach(assertRule);

    return {
      id,
      name,
      namespace: String(payload.namespace || parsed.meta.namespace || existing?.namespace || 'not-simple-mcp').slice(0, 80),
      version: String(payload.version || parsed.meta.version || existing?.version || '1.0.0').slice(0, 32),
      description: String(payload.description ?? parsed.meta.description ?? existing?.description ?? '').slice(0, 300),
      matches,
      excludes,
      excludeMatches: excludes,
      grants: parsed.meta.grants?.length ? parsed.meta.grants : existing?.grants || [],
      runAt: normalizeRunAt(payload.runAt || parsed.meta.runAt || existing?.runAt || 'document_idle'),
      world: (payload.world || parsed.meta.world || existing?.world || 'USER_SCRIPT') === 'MAIN' ? 'MAIN' : 'USER_SCRIPT',
      allFrames: payload.allFrames != null ? Boolean(payload.allFrames) : Boolean(existing?.allFrames),
      enabled: payload.enabled != null ? Boolean(payload.enabled) : existing ? Boolean(existing.enabled) : true,
      js,
      css,
      rules,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
  }

  async createOrUpdate(payload: Partial<ToolArgs<'userscript_manager'>> = {}) {
    await this.init();
    return this.save(this.draft(payload), payload.applyToOpenTabs);
  }

  async save(script: Userscript, applyToOpenTabs = true, syntaxError?: SyntaxCheck) {
    this.validateScriptTargets(script.matches);
    const problem = script.js.trim() ? await syntaxError?.(buildGmPrelude(script)) : null;
    if (problem) throw new NsmError('INVALID_ARGS', `The code of the userscript cannot run: ${problem}`);

    const { id } = script;
    const existing = this.scripts.get(id);
    if (existing) await this.noteWhereItRan(existing);
    const undo = () => {
      if (existing) this.scripts.set(id, existing);
      else this.scripts.delete(id);
      return this.syncRegisteredUserScripts();
    };
    this.scripts.set(id, script);
    const syncRes = await this.syncRegisteredUserScripts();
    const refused = syncRes?.registrationErrors?.find((e) => e.id === id);
    if (refused) {
      await undo();
      throw new Error(`Chrome did not take the userscript: ${refused.error}`);
    }
    await this.persist(undo);

    if (applyToOpenTabs && script.enabled && typeof chrome !== 'undefined' && chrome.tabs?.query) {
      const openTabs = await chrome.tabs.query({}).catch(() => []);
      for (const t of openTabs) {
        if (t.id && t.url && scriptMatchesUrl(script, t.url)) {
          await this.applyCssAndRulesToTab(t.id, t.url, 'immediate').catch(() => {});
        }
      }
    }

    const userScriptsApiAvailable = await this.isUserScriptsApiAvailable();
    const notes = [
      !userScriptsApiAvailable &&
        script.js &&
        `Enable "Allow User Scripts" (or Developer Mode) on chrome://extensions/?id=${chrome.runtime?.id || ''} so Chrome executes persistent JS userscripts automatically on future page loads. Custom CSS and Declarative DOM rules are active immediately.`,
      problem === undefined && 'The JavaScript was not checked for syntax errors: there was no tab to read it in.',
    ];
    return {
      status: existing ? 'updated' : 'created',
      script,
      userScriptsApiAvailable,
      sync: syncRes,
      note: notes.filter(Boolean).join(' ') || undefined,
    };
  }

  /** Its code stays in the open pages after it is changed, turned off or deleted. */
  private async noteWhereItRan(script: Userscript) {
    const tabs = await chrome.tabs?.query?.({}).catch(() => []);
    for (const { id, url } of tabs || []) if (id && url && scriptMatchesUrl(script, url)) await noteAgentCode(id);
  }

  async toggle(idOrName: string | undefined, enabled?: boolean) {
    await this.init();
    const script = this.findScript(idOrName);
    if (!script) throw new Error(`Userscript '${idOrName}' not found`);
    await this.noteWhereItRan(script);
    const before = { enabled: script.enabled, updatedAt: script.updatedAt };
    script.enabled = enabled !== undefined ? Boolean(enabled) : !script.enabled;
    script.updatedAt = Date.now();
    await this.persist(() => Object.assign(script, before));
    await this.syncRegisteredUserScripts();

    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      const tabs = await chrome.tabs.query({}).catch(() => []);
      for (const t of tabs) {
        if (!t.id || !t.url || !scriptMatchesUrl(script, t.url)) continue;
        if (!script.enabled && script.css && chrome.scripting?.removeCSS) {
          await chrome.scripting.removeCSS({ target: { tabId: t.id }, css: String(script.css) }).catch(() => {});
        } else if (script.enabled) {
          await this.applyCssAndRulesToTab(t.id, t.url, 'immediate').catch(() => {});
        }
      }
    }

    return { id: script.id, name: script.name, enabled: script.enabled };
  }

  async remove(idOrName: string | undefined) {
    await this.init();
    const script = this.findScript(idOrName);
    if (!script) throw new Error(`Userscript '${idOrName}' not found`);
    await this.noteWhereItRan(script);

    const values = this.gmValues[script.id];
    this.scripts.delete(script.id);
    delete this.gmValues[script.id];
    await this.persist(() => {
      this.scripts.set(script.id, script);
      if (values) this.gmValues[script.id] = values;
    });
    await this.syncRegisteredUserScripts();

    if (script.css && typeof chrome !== 'undefined' && chrome.tabs?.query && chrome.scripting?.removeCSS) {
      const tabs = await chrome.tabs.query({}).catch(() => []);
      for (const t of tabs) {
        if (t.id && t.url && scriptMatchesUrl(script, t.url)) {
          await chrome.scripting.removeCSS({ target: { tabId: t.id }, css: String(script.css) }).catch(() => {});
        }
      }
    }
    return { deleted: script.id, name: script.name };
  }

  async list({ url = '' } = {}) {
    await this.init();
    const userScriptsApiAvailable = await this.isUserScriptsApiAvailable();
    const items = Array.from(this.scripts.values()).map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      version: s.version,
      matches: s.matches,
      excludes: s.excludes,
      runAt: s.runAt,
      world: s.world,
      enabled: Boolean(s.enabled),
      hasJs: Boolean(s.js && String(s.js).trim()),
      hasCss: Boolean(s.css && String(s.css).trim()),
      rulesCount: Array.isArray(s.rules) ? s.rules.length : 0,
      matchesCurrentTab: url ? scriptMatchesUrl(s, url) : undefined,
      updatedAt: s.updatedAt,
    }));
    return {
      count: items.length,
      enabledCount: items.filter((i) => i.enabled).length,
      userScriptsApiAvailable,
      scripts: items,
    };
  }

  async get(idOrName: string | undefined) {
    await this.init();
    const script = this.findScript(idOrName);
    if (!script) throw new Error(`Userscript '${idOrName}' not found`);
    return {
      script,
      storedValues: this.gmValues[script.id] || {},
      userjsSource: formatUserScript(script),
    };
  }

  async runNow(tabId: number, idOrName: string | undefined, cdpManager: CDPDebuggerManager | null = null) {
    await this.init();
    const script = this.findScript(idOrName);
    if (!script) throw new Error(`Userscript '${idOrName}' not found`);

    if (typeof chrome !== 'undefined' && chrome.tabs?.get) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      const tabUrl = tab?.url || '';
      if (this.securityManager && tabUrl) {
        const bs = this.securityManager.isBlockedScheme(tabUrl);
        if (bs) throw new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: Cannot execute userscript on protected scheme '${bs}'`);
        const td = this.securityManager.extractDomain(tabUrl);
        const bd = this.securityManager.isUrlBlocked(tabUrl);
        if (bd) throw new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: Cannot execute userscript on protected domain '${td}' (${bd})`);
      }
    }

    await beforeAgentCode(tabId);
    const applied: {
      scriptId: string;
      name: string;
      tabId: number;
      cssInjected: boolean;
      rulesApplied: number;
      jsExecuted: boolean;
    } = { scriptId: script.id, name: script.name, tabId, cssInjected: false, rulesApplied: 0, jsExecuted: false };

    if (script.css && String(script.css).trim() && typeof chrome !== 'undefined' && chrome.scripting?.insertCSS) {
      await chrome.scripting.insertCSS({ target: { tabId }, css: String(script.css) });
      applied.cssInjected = true;
    }

    const errors: string[] = [];
    if (Array.isArray(script.rules) && script.rules.length > 0) {
      const r = await this.executeDeclarativeRulesOnTab(tabId, script.rules, script.id);
      applied.rulesApplied = r.applied;
      errors.push(...r.errors);
    }

    if (script.js && String(script.js).trim() && cdpManager) {
      const code = buildGmPrelude(script, this.gmValues[script.id] || {}, false, true);
      const evalRes = await cdpManager.sendCommand<{
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      }>(tabId, 'Runtime.evaluate', {
        expression: code,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      applied.jsExecuted = !evalRes?.exceptionDetails;
      if (evalRes?.exceptionDetails) {
        errors.push(evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text || 'the code failed');
      }
    }
    if (errors.length) {
      const { cssInjected, rulesApplied, jsExecuted } = applied;
      throw new Error(`Userscript '${script.name}' failed: ${errors.join('; ')}. Done before that: ${JSON.stringify({ cssInjected, rulesApplied, jsExecuted })}`);
    }

    return applied;
  }
}
