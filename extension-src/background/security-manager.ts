// Not Simple MCP — Enterprise Security, Action Risk Confirmation Queue & Audit Log Engine

import type { ErrorCode } from '../../protocol/errors.ts';
import type { PermissionPromptPayload, RiskTierName, SecurityPreset, SecuritySettings, SoundKind } from '../shared/messages.ts';
import type { AuditEntry, PermissionResult, TransitionResult } from './dispatch.ts';
import { localStore, sessionStore } from './storage.ts';
import type { TabGroupManager } from './tab-group-manager.ts';

/** The arguments of any tool that the risk rules look at. */
interface ActionArgs {
  action?: string;
  approach?: string;
  arguments?: unknown;
  code?: string;
  cookies?: { url?: string; domain?: string }[];
  css?: string;
  domain?: string;
  domains?: string[];
  expression?: string;
  fields?: { selector?: string; value?: unknown }[];
  filename?: string;
  imageId?: string;
  initScript?: string;
  instruction?: string;
  js?: string;
  key?: string;
  lineNumber?: number;
  matches?: string[];
  name?: string;
  paths?: string[];
  query?: string;
  ref?: string;
  requestId?: string;
  routeAction?: string;
  rules?: unknown[];
  scriptId?: string;
  selector?: string;
  tabId?: number;
  text?: string;
  toolName?: string;
  url?: string;
  urlPattern?: string;
  urls?: string[];
  value?: unknown;
}

interface ActionContext {
  url?: string;
  domain?: string;
  agentName?: string;
  targetLabel?: string;
  isSensitiveField?: boolean;
}

interface Classification {
  /** Set when the refusal is not a security rule. */
  code?: ErrorCode;
  tier: RiskTierName;
  reason: string;
  summary: string;
  detailPreview: string;
}

type Approval = Omit<PermissionPromptPayload, 'type'> & {
  sessionId: string;
  tabId: number | null | undefined;
  createdAt: number;
};

export type AuditItem = Required<AuditEntry> & { id: string; ts: number };

export const SENSITIVE_SITE_PRESET = [
  '*.chase.com',
  '*.bankofamerica.com',
  '*.sberbank.ru',
  '*.tbank.ru',
  'accounts.google.com',
  'mail.google.com',
  'outlook.live.com',
  'web.telegram.org',
  '*.binance.com',
  '*.coinbase.com',
  '*.1password.com',
  '*.bitwarden.com',
];

export const DANGEROUS_ACTION_RE =
  /(?:pay|buy|checkout|purchase|order|transfer|wire|send|submit\s+payment|delete|remove|destroy|drop|purge|merge|deploy|publish|approve|confirm\s+order|оплат|купит|перевест|удал|опублик|отправ|подтверд)/i;

const PROTECTED_SCHEMES = [
  'chrome://',
  'chrome-extension://',
  'edge://',
  'devtools://',
  'javascript:',
  'data:',
  'vbscript:',
  'view-source:',
  'blob:',
];

const MAX_AUDIT_ENTRIES = 500;
const TIMED_PERMISSION_MS = 60 * 60_000;

/** One tool on one site for one session. Compared with the clock at every use, so no timer has to survive. */
export interface TimedPermission {
  sessionId: string;
  toolName: string;
  domain: string;
  expiresAt: number;
}

export const DEFAULT_SECURITY_SETTINGS: SecuritySettings = {
  preset: 'smart_guard',
  protectSensitiveSites: true,
  allowFileUrls: false,
  confirmNewDomains: true,
  confirmJsExecution: true,
  confirmFileUpload: true,
  confirmNetworkBody: true,
  confirmNetworkMock: true,
  confirmStorageAccess: true,
  confirmWorkspaceRead: true,
  confirmAdoptTab: true,
  confirmDangerousClicks: true,
  confirmDomainTransition: true,
  enableInteractiveTabUi: false,
  allowedDomains: ['localhost', '127.0.0.1'],
  blockedDomains: [],
};

export function matchDomainPattern(domain: string, pattern: string) {
  const cleanDomain = String(domain || '').toLowerCase().trim();
  const cleanPattern = String(pattern || '').toLowerCase().trim();
  if (!cleanDomain || !cleanPattern) return false;
  if (cleanDomain === cleanPattern) return true;
  if (cleanPattern.startsWith('*.')) {
    const suffix = cleanPattern.slice(2);
    return cleanDomain === suffix || cleanDomain.endsWith('.' + suffix);
  }
  const escaped = cleanPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  try {
    return new RegExp(`^${escaped}$`, 'i').test(cleanDomain);
  } catch {
    return false;
  }
}

/** `example.com/admin*` → its host and path patterns; a scheme and a lone slash mean nothing. */
function splitSitePattern(pattern: string): { host: string; path: string } {
  const [, host, path] = /^([^/]*)(.*)$/.exec(String(pattern || '').trim().toLowerCase().replace(/^[a-z*]+:\/\//, '')) || [];
  return { host: (host || '').replace(/:\d+$/, ''), path: path === '/' || path === '/*' ? '' : path || '' };
}

/** The address as the server reads it: `/%61dmin` and `//admin` open the same page as `/admin`. */
function normalizedPath(url: URL): string {
  let path = url.pathname + url.search + url.hash;
  try {
    path = decodeURIComponent(path);
  } catch {}
  return path.replace(/\/{2,}/g, '/').toLowerCase();
}

/** `example.com/admin` covers that page and everything below it, on every port. */
function matchSitePattern(url: string, pattern: string): boolean {
  const { host, path } = splitSitePattern(pattern);
  if (!URL.canParse(url)) return false;
  const target = new URL(url);
  if (!matchDomainPattern(target.hostname, host)) return false;
  if (!path) return true;
  const wanted = path.replace(/\/$/, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${wanted}(?:[/?#].*)?$`, 's').test(normalizedPath(target));
}

export class SecurityManager {
  private readonly tabGroupManager: TabGroupManager | null;
  private readonly playOffscreenSound: (kind: SoundKind) => unknown;
  settings: SecuritySettings;
  private readonly sessionAllowedDomains = new Map<string, Set<string>>();
  private readonly sessionPlans = new Map<string, { domains: string[]; approach: string; approvedAt: number }>();
  private readonly sessionAllowedTools = new Map<string, Set<string>>();
  private timedPermissions: TimedPermission[] = [];
  private readonly pendingApprovals = new Map<string, Approval & { resolve(decision: string): void }>();
  auditLog: AuditItem[] = [];
  uiLang: 'en' | 'ru' = 'en';
  loaded = false;
  private loadPromise: Promise<void> | null = null;
  private auditPersistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor({
    tabGroupManager,
    playOffscreenSound,
  }: { tabGroupManager?: TabGroupManager; playOffscreenSound?: (kind: SoundKind) => unknown } = {}) {
    this.tabGroupManager = tabGroupManager || null;
    this.playOffscreenSound = playOffscreenSound || (() => {});
    this.settings = {
      ...DEFAULT_SECURITY_SETTINGS,
      allowedDomains: [...DEFAULT_SECURITY_SETTINGS.allowedDomains],
      blockedDomains: [...DEFAULT_SECURITY_SETTINGS.blockedDomains],
    };
  }

  async setUiLang(lang: string) {
    this.uiLang = lang === 'ru' ? 'ru' : 'en';
    try {
      await localStore.set({ nsmUiLang: this.uiLang });
    } catch {}
    return this.uiLang;
  }

  async loadSettings() {
    if (this.loaded) return;
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      try {
        const data = await localStore.get('nsmSecuritySettings', 'nsmAuditLog', 'nsmUiLang');

        if (data.nsmUiLang === 'ru' || data.nsmUiLang === 'en') {
          this.uiLang = data.nsmUiLang;
        }

        if (data.nsmSecuritySettings && typeof data.nsmSecuritySettings === 'object') {
          this.settings = {
            ...DEFAULT_SECURITY_SETTINGS,
            ...data.nsmSecuritySettings,
            allowedDomains: Array.isArray(data.nsmSecuritySettings.allowedDomains)
              ? data.nsmSecuritySettings.allowedDomains
              : [...DEFAULT_SECURITY_SETTINGS.allowedDomains],
            blockedDomains: Array.isArray(data.nsmSecuritySettings.blockedDomains)
              ? data.nsmSecuritySettings.blockedDomains
              : [],
          };
        }

        if (Array.isArray(data.nsmAuditLog)) {
          this.auditLog = data.nsmAuditLog.slice(-MAX_AUDIT_ENTRIES);
        }
        this.timedPermissions = (await sessionStore.get('nsmTimedPermissions')).nsmTimedPermissions || [];
      } catch {}
      this.loaded = true;
    })();
    try {
      await this.loadPromise;
    } finally {
      this.loadPromise = null;
    }
  }

  async saveSettings(partial: Partial<SecuritySettings> = {}) {
    await this.loadSettings();
    this.settings = {
      ...this.settings,
      ...partial,
      allowedDomains: Array.isArray(partial.allowedDomains)
        ? Array.from(new Set(partial.allowedDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)))
        : this.settings.allowedDomains,
      blockedDomains: Array.isArray(partial.blockedDomains)
        ? Array.from(new Set(partial.blockedDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)))
        : this.settings.blockedDomains,
    };
    try {
      await localStore.set({ nsmSecuritySettings: this.settings });
    } catch {}
    return this.settings;
  }

  getSettings() {
    return this.settings;
  }

  async setPreset(preset: string) {
    if (!['smart_guard', 'strict_ask', 'autopilot'].includes(preset)) {
      throw new Error(`Invalid security preset: ${preset}`);
    }
    return this.saveSettings({ preset: preset as SecurityPreset });
  }

  extractDomain(url?: string | null) {
    if (!url || url === 'about:blank' || url.startsWith('about:')) return '';
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  isBlockedScheme(url = '') {
    const low = String(url || '').toLowerCase().trim();
    if (!low) return null;
    if (low.startsWith('about:') && low !== 'about:blank') {
      return 'about:';
    }
    for (const s of PROTECTED_SCHEMES) {
      if (low.startsWith(s)) return s;
    }
    if (low.startsWith('file://') && !this.settings.allowFileUrls) {
      return 'file://';
    }
    return null;
  }

  isExplicitlyBlockedDomain(domain: string) {
    if (!domain) return false;
    for (const pat of this.settings.blockedDomains || []) {
      const { host, path } = splitSitePattern(pat);
      if (!path && matchDomainPattern(domain, host)) return `blockedDomains (${pat})`;
    }
    return false;
  }

  private isPathBlocked(url: string) {
    const pat = (this.settings.blockedDomains || []).find((p) => splitSitePattern(p).path && matchSitePattern(url, p));
    return pat ? `blockedDomains (${pat})` : false;
  }

  /** The site or this very page is blocked. */
  isUrlBlocked(url?: string | null) {
    return this.isDomainBlocked(this.extractDomain(url)) || this.isPathBlocked(url || '');
  }

  isDomainBlocked(domain: string) {
    const explicit = this.isExplicitlyBlockedDomain(domain);
    if (explicit) return explicit;
    if (this.settings.protectSensitiveSites && this.settings.preset !== 'autopilot') {
      const explicitlyAllowed = (this.settings.allowedDomains || []).some((a) =>
        matchDomainPattern(domain, a)
      );
      if (!explicitlyAllowed) {
        for (const pat of SENSITIVE_SITE_PRESET) {
          if (matchDomainPattern(domain, pat)) return `sensitiveSitePreset (${pat})`;
        }
      }
    }
    return false;
  }

  getProtectedExcludeMatchPatterns() {
    const patterns = new Set<string>();
    const rawDomains = [...(this.settings.blockedDomains || [])];
    if (this.settings.protectSensitiveSites && this.settings.preset !== 'autopilot') {
      for (const pat of SENSITIVE_SITE_PRESET) {
        const base = pat.replace(/^\*\./, '');
        const allowed = (this.settings.allowedDomains || []).some((a) => matchDomainPattern(base, a));
        if (!allowed) rawDomains.push(pat);
      }
    }
    for (const d of rawDomains) {
      const { host, path } = splitSitePattern(d);
      if (!host) continue;
      const base = path.replace(/\/$/, '');
      const hosts = host.startsWith('*.') ? [host.slice(2), host] : [host];
      for (const h of hosts) {
        // A match pattern ends where it ends, so the page itself and what is below it are two patterns.
        if (path) for (const end of ['', '/*', '?*']) patterns.add(`*://${h}${base}${end}`);
        else patterns.add(`*://${h}/*`);
      }
    }
    return Array.from(patterns);
  }

  isDomainAllowed(sessionId: string, domain: string) {
    if (!domain) return true;
    for (const pat of this.settings.allowedDomains || []) {
      if (matchDomainPattern(domain, pat)) return true;
    }
    if (this.hasTimedPermission(sessionId, domain)) return true;
    const set = this.sessionAllowedDomains.get(sessionId);
    return Boolean(set && set.has(domain));
  }

  private hasTimedPermission(sessionId: string, domain: string, toolName?: string) {
    return this.timedPermissions.some(
      (p) =>
        p.sessionId === sessionId &&
        p.domain === domain &&
        (toolName === undefined || p.toolName === toolName) &&
        Date.now() < p.expiresAt
    );
  }

  private async allowForAnHour(sessionId: string, toolName: string, domain: string) {
    const now = Date.now();
    this.timedPermissions = this.timedPermissions.filter((p) => now < p.expiresAt);
    this.timedPermissions.push({ sessionId, toolName, domain, expiresAt: now + TIMED_PERMISSION_MS });
    await sessionStore.set({ nsmTimedPermissions: this.timedPermissions }).catch(() => {});
  }

  async endTimedPermissions() {
    this.timedPermissions = [];
    await sessionStore.remove('nsmTimedPermissions').catch(() => {});
  }

  /** After a call nobody was asked about. A permission that ends must not turn into one for the session. */
  private rememberDomain(sessionId: string, domain: string) {
    if (!this.hasTimedPermission(sessionId, domain)) this.allowDomainForSession(sessionId, domain);
  }

  allowDomainForSession(sessionId: string, domain: string) {
    if (!domain) return;
    let set = this.sessionAllowedDomains.get(sessionId);
    if (!set) {
      set = new Set();
      this.sessionAllowedDomains.set(sessionId, set);
    }
    set.add(domain);
  }

  async allowDomainPermanently(domain: string) {
    if (!domain) return;
    await this.loadSettings();
    const updated = Array.from(new Set([...(this.settings.allowedDomains || []), domain.toLowerCase()]));
    await this.saveSettings({ allowedDomains: updated });
  }

  allowToolForSession(sessionId: string, toolName: string) {
    let set = this.sessionAllowedTools.get(sessionId);
    if (!set) {
      set = new Set();
      this.sessionAllowedTools.set(sessionId, set);
    }
    set.add(toolName);
  }

  isToolAllowedForSession(sessionId: string, toolName: string) {
    const set = this.sessionAllowedTools.get(sessionId);
    return Boolean(set && set.has(toolName));
  }

  /**
   * Classifies an action into: 'blocked' | 'sensitive' | 'interact' | 'safe_read'
   */
  classifyAction(toolName: string, args: ActionArgs = {}, context: ActionContext = {}): Classification {
    const ru = this.uiLang === 'ru';
    const url = context.url || (toolName === 'navigate' ? args.url : '') || '';
    const domain = context.domain || this.extractDomain(url);

    const blockedScheme = this.isBlockedScheme(url);
    if (blockedScheme) {
      return {
        tier: 'blocked',
        reason: `Protected scheme '${blockedScheme}' is blocked by security policy.`,
        summary: ru ? `Доступ к ${blockedScheme} запрещён` : `Protected scheme ${blockedScheme} blocked`,
        detailPreview: url,
      };
    }

    // Opt-in Interactive In-Tab UI Overlays: blocked if disabled, allowed on all domains except explicit blockedDomains
    if (toolName === 'tab_ui_overlay') {
      if (!this.settings.enableInteractiveTabUi) {
        return {
          tier: 'blocked',
          code: 'FEATURE_DISABLED',
          reason:
            'FeatureDisabledError: Interactive in-tab UI overlays are disabled. Enable "Interactive In-Tab UI" in the Not Simple MCP Popup, Side Panel, or Options studio.',
          summary: ru ? 'Интерактивный UI во вкладках отключён' : 'Interactive in-tab UI is disabled',
          detailPreview: args.action || 'tab_ui_overlay',
        };
      }
      const explicitBlock = this.isExplicitlyBlockedDomain(domain) || this.isPathBlocked(url);
      if (explicitBlock) {
        return {
          tier: 'blocked',
          reason: `Domain '${domain}' is blocked (${explicitBlock}).`,
          summary: ru ? `Домен ${domain} заблокирован` : `Domain ${domain} blocked`,
          detailPreview: url || domain,
        };
      }
      return {
        tier: 'safe_read',
        reason: 'Opt-in interactive in-tab UI overlay enabled by user',
        summary: `tab_ui_overlay.${args.action || 'ask'}`,
        detailPreview: '',
      };
    }

    const blockedReason = this.isDomainBlocked(domain) || this.isPathBlocked(url);
    if (blockedReason) {
      return {
        tier: 'blocked',
        reason: `Domain '${domain}' is blocked (${blockedReason}).`,
        summary: ru ? `Домен ${domain} в списке защиты` : `Domain ${domain} protected`,
        detailPreview: url || domain,
      };
    }

    // Check URLs inside parallel_extract / web_search customUrlTemplate
    if (toolName === 'parallel_extract' && Array.isArray(args.urls)) {
      for (const u of args.urls) {
        const s = this.isBlockedScheme(u);
        if (s) {
          return { tier: 'blocked', reason: `Protected scheme '${s}' in parallel_extract`, summary: s, detailPreview: u };
        }
        const d = this.extractDomain(u);
        const br = this.isUrlBlocked(u);
        if (br) {
          return { tier: 'blocked', reason: `Blocked domain '${d}' in parallel_extract (${br})`, summary: d, detailPreview: u };
        }
      }
    }

    if (toolName === 'update_plan') {
      const domains = Array.isArray(args.domains) ? args.domains.map((d) => String(d).trim().toLowerCase()).filter(Boolean) : [];
      for (const d of domains) {
        const br = this.isDomainBlocked(d);
        if (br) {
          return { tier: 'blocked', reason: `Plan includes blocked domain '${d}' (${br})`, summary: d, detailPreview: d };
        }
      }
      return {
        tier: 'sensitive',
        reason: 'Agent plan approval for multi-domain navigation',
        summary: ru
          ? `План агента (${domains.length} доменов)`
          : `Approve agent plan (${domains.length} domain(s))`,
        detailPreview: `Domains: ${domains.join(', ') || '(current)'}\nApproach: ${String(args.approach || '').slice(0, 400)}`,
      };
    }

    if (toolName === 'execute_page_tool' && (args.action || 'call') === 'call' && this.settings.confirmJsExecution) {
      return {
        tier: 'sensitive',
        reason: 'Invoking page-exposed WebMCP tool in MAIN world',
        summary: ru
          ? `Вызов WebMCP-инструмента "${args.toolName || ''}" на ${domain || 'странице'}`
          : `Invoke WebMCP page tool "${args.toolName || ''}" on ${domain || 'page'}`,
        detailPreview: JSON.stringify({ toolName: args.toolName, arguments: args.arguments || {} }).slice(0, 400),
      };
    }

    if (toolName === 'userscript_manager') {
      const act = args.action || 'list';
      if (['create', 'update', 'run_now'].includes(act)) {
        const headerMatches: string[] = [];
        const rawSrc = String(args.code || args.js || '');
        if (rawSrc.includes('==UserScript==')) {
          for (const line of rawSrc.split(/\r?\n/)) {
            const hm = line.match(/^\s*\/\/\s*@(?:match|include)\s+(.+?)\s*$/i);
            if (hm && hm[1]) headerMatches.push(hm[1].trim());
          }
        }
        const matches = [
          ...(Array.isArray(args.matches) ? args.matches : []),
          ...headerMatches,
        ];
        for (const pat of matches) {
          const low = String(pat || '').trim().toLowerCase();
          if (
            low.startsWith('chrome://') ||
            low.startsWith('chrome-extension://') ||
            low.startsWith('edge://') ||
            low.startsWith('devtools://') ||
            (low.startsWith('file://') && !this.settings.allowFileUrls)
          ) {
            return {
              tier: 'blocked',
              reason: `Protected scheme in userscript match '${pat}'`,
              summary: pat,
              detailPreview: pat,
            };
          }
          const hostMatch = low.match(/^(?:\*|https?):\/\/([^/]+)/);
          const rawHost = hostMatch ? hostMatch[1] : low.includes('://') ? '' : low.split('/')[0];
          const host = rawHost.replace(/^\*\./, '');
          if (host && host !== '*' && host !== '<all_urls>') {
            const br = this.isDomainBlocked(host);
            if (br) {
              return {
                tier: 'blocked',
                reason: `Userscript cannot target protected domain '${host}' (${br})`,
                summary: host,
                detailPreview: pat,
              };
            }
          }
        }
        if (this.settings.confirmJsExecution) {
          const codePreview = String(args.code || args.js || args.css || JSON.stringify(args.rules || [])).slice(0, 500);
          return {
            tier: 'sensitive',
            reason: 'Creating or executing persistent userscript / site mod',
            summary: ru
              ? `Userscript (${act}): "${args.name || args.scriptId || 'script'}"`
              : `Userscript (${act}): "${args.name || args.scriptId || 'script'}"`,
            detailPreview: `matches: ${(args.matches || ['(header/@match)']).join(', ')}\n${codePreview}`,
          };
        }
        return {
          tier: 'interact',
          reason: `Userscript ${act}`,
          summary: `userscript_manager.${act}`,
          detailPreview: String(args.name || args.scriptId || ''),
        };
      }
      if (['toggle', 'delete'].includes(act)) {
        return {
          tier: 'interact',
          reason: `Modify userscript state (${act})`,
          summary: `userscript_manager.${act}`,
          detailPreview: String(args.scriptId || args.name || ''),
        };
      }
    }

    if (toolName === 'set_logpoints' && (args.action || 'add') === 'add' && this.settings.confirmJsExecution) {
      return {
        tier: 'sensitive',
        reason: 'Setting live CDP logpoint expression',
        summary: ru
          ? `Установка CDP Logpoint (${args.urlPattern || ''}:${args.lineNumber || ''})`
          : `Set CDP Logpoint (${args.urlPattern || ''}:${args.lineNumber || ''})`,
        detailPreview: String(args.expression || '').slice(0, 400),
      };
    }

    if (toolName === 'navigate' && args.initScript && this.settings.confirmJsExecution) {
      return {
        tier: 'sensitive',
        reason: 'Injecting pre-document initScript on navigation',
        summary: ru
          ? `Внедрение initScript на ${domain || 'странице'}`
          : `Inject pre-document initScript on ${domain || 'page'}`,
        detailPreview: String(args.initScript).slice(0, 500),
      };
    }

    // 2. Sensitive tier
    if (toolName === 'javascript_tool' && this.settings.confirmJsExecution) {
      return {
        tier: 'sensitive',
        reason: 'Arbitrary JavaScript execution in page context',
        summary: ru
          ? `Выполнение JavaScript на ${domain || 'странице'}`
          : `Execute JavaScript on ${domain || 'page'}`,
        detailPreview: String(args.text || '').slice(0, 600),
      };
    }

    if ((toolName === 'file_upload' || toolName === 'upload_image') && this.settings.confirmFileUpload) {
      const files = Array.isArray(args.paths)
        ? args.paths.join(', ')
        : args.filename || args.imageId || 'image';
      return {
        tier: 'sensitive',
        reason: 'Uploading file or image from host/memory to web page',
        summary: ru
          ? `Загрузка файла на ${domain || 'страницу'}`
          : `Upload file to ${domain || 'page'}`,
        detailPreview: String(files).slice(0, 400),
      };
    }

    if (toolName === 'read_network_body' && this.settings.confirmNetworkBody) {
      return {
        tier: 'sensitive',
        reason: 'Reading raw HTTP response body via CDP',
        summary: ru
          ? `Чтение тела HTTP-ответа (${args.requestId || ''})`
          : `Read HTTP response body (${args.requestId || ''})`,
        detailPreview: `requestId: ${args.requestId || 'unknown'}`,
      };
    }

    if (
      toolName === 'network_intercept' &&
      this.settings.confirmNetworkMock &&
      ['add', 'mock', 'block', 'set_extra_headers'].includes(args.action as string)
    ) {
      return {
        tier: 'sensitive',
        reason: 'Intercepting / mocking live HTTP traffic',
        summary: ru
          ? `Перехват/мок сети (${args.urlPattern || '*'})`
          : `Intercept/mock network (${args.urlPattern || '*'})`,
        detailPreview: `${args.action}: ${args.urlPattern || '*'} → ${args.routeAction || 'fulfill'}`,
      };
    }

    if (toolName === 'storage_manager') {
      const targetUrls: string[] = [];
      if (args.url) targetUrls.push(String(args.url));
      if (args.domain) targetUrls.push(`https://${String(args.domain).replace(/^\./, '')}`);
      if (Array.isArray(args.cookies)) {
        for (const c of args.cookies) {
          if (c?.url) targetUrls.push(String(c.url));
          if (c?.domain) targetUrls.push(`https://${String(c.domain).replace(/^\./, '')}`);
        }
      }
      for (const tu of targetUrls) {
        const bs = this.isBlockedScheme(tu);
        if (bs) {
          return { tier: 'blocked', reason: `Protected scheme '${bs}' in storage_manager`, summary: bs, detailPreview: tu };
        }
        const td = this.extractDomain(tu);
        const bd = this.isUrlBlocked(tu);
        if (bd) {
          return { tier: 'blocked', reason: `Blocked domain '${td}' in storage_manager (${bd})`, summary: td, detailPreview: tu };
        }
      }
      if (this.settings.confirmStorageAccess) {
        const effectiveDomain = (args.url && this.extractDomain(args.url)) || domain || 'page';
        return {
          tier: 'sensitive',
          reason: 'Accessing or modifying browser cookies / web storage',
          summary: ru
            ? `Доступ к Cookies/Storage (${args.action}) на ${effectiveDomain}`
            : `Access Cookies/Storage (${args.action}) on ${effectiveDomain}`,
          detailPreview: `${args.action} ${args.url || ''} ${args.name || args.key || ''}`.trim(),
        };
      }
    }

    if (toolName === 'chrome_context' && this.settings.confirmWorkspaceRead) {
      return {
        tier: 'sensitive',
        reason: 'Reading browser-wide tabs, bookmarks, history or downloads',
        summary: ru ? `Чтение контекста Chrome (${args.action})` : `Read Chrome context (${args.action})`,
        detailPreview: args.query ? `query: ${args.query}` : (args.action as string),
      };
    }

    if (toolName === 'tabs_manage_mcp' && args.action === 'adopt_tab' && this.settings.confirmAdoptTab) {
      return {
        tier: 'sensitive',
        reason: 'Adopting an existing user tab into agent session group',
        summary: ru
          ? `Присоединение пользовательской вкладки #${args.tabId}`
          : `Adopt user tab #${args.tabId}`,
        detailPreview: `tabId=${args.tabId}`,
      };
    }

    if (
      this.settings.confirmDangerousClicks &&
      (['computer', 'smart_act', 'form_input'].includes(toolName) || context.targetLabel)
    ) {
      const action = args.action;
      if (
        toolName !== 'computer' ||
        ['left_click', 'double_click', 'triple_click', 'middle_click', 'right_click', 'long_press', 'type', 'key'].includes(action as string)
      ) {
        const fieldsText = Array.isArray(args.fields)
          ? args.fields.map((f) => `${f?.selector || ''} ${f?.value ?? ''}`).join(' ')
          : '';
        const inspectStr = [
          context.targetLabel || '',
          args.instruction || '',
          args.text || '',
          args.selector || '',
          args.value !== undefined ? String(args.value) : '',
          fieldsText,
        ].join(' ');
        if (context.isSensitiveField || DANGEROUS_ACTION_RE.test(inspectStr)) {
          return {
            tier: 'sensitive',
            reason: 'Potentially irreversible or financial action detected',
            summary: ru
              ? `Опасное действие на ${domain || 'странице'}: "${inspectStr.trim().slice(0, 60)}"`
              : `Sensitive action on ${domain || 'page'}: "${inspectStr.trim().slice(0, 60)}"`,
            detailPreview: `tool=${toolName} action=${action || 'input'} target="${context.targetLabel || args.instruction || args.ref || ''}"`,
          };
        }
      }
    }

    // 3. Interact vs Safe Read
    const interactTools = new Set([
      'navigate',
      'form_input',
      'smart_act',
      'resize_window',
      'gif_creator',
      'handle_dialog',
      'configure_webauthn',
    ]);
    if (
      interactTools.has(toolName) ||
      (toolName === 'workflow_recorder' && ['run', 'schedule'].includes(args.action as string)) ||
      (toolName === 'execute_page_tool' && (args.action || 'call') === 'call')
    ) {
      return {
        tier: 'interact',
        reason: `Interactive browser action (${toolName})`,
        summary: `${toolName} @ ${domain || url || 'page'}`,
        detailPreview: url || JSON.stringify(args).slice(0, 250),
      };
    }

    if (
      toolName === 'computer' &&
      !['screenshot', 'zoom', 'wait', 'scroll_to'].includes(args.action as string)
    ) {
      return {
        tier: 'interact',
        reason: `Input action computer.${args.action}`,
        summary: ru
          ? `Ввод (${args.action}) на ${domain || 'странице'}`
          : `Input (${args.action}) on ${domain || 'page'}`,
        detailPreview: context.targetLabel || JSON.stringify(args).slice(0, 200),
      };
    }

    return {
      tier: 'safe_read',
      reason: `Read-only / safe action (${toolName})`,
      summary: `${toolName}`,
      detailPreview: '',
    };
  }

  shouldPromptUser(
    sessionId: string,
    toolName: string,
    classification: Classification,
    domain: string
  ): 'allow' | 'prompt' | 'block' {
    if (classification.tier === 'blocked') return 'block';
    if (this.settings.preset === 'autopilot') return 'allow';

    if (this.isToolAllowedForSession(sessionId, toolName) || this.hasTimedPermission(sessionId, domain, toolName)) {
      return 'allow';
    }

    if (this.settings.preset === 'strict_ask') {
      if (classification.tier === 'safe_read' && this.isDomainAllowed(sessionId, domain)) {
        return 'allow';
      }
      return 'prompt';
    }

    // smart_guard
    if (classification.tier === 'safe_read') {
      return 'allow';
    }
    if (classification.tier === 'interact') {
      if (toolName === 'navigate') {
        if (!domain || this.isDomainAllowed(sessionId, domain) || !this.settings.confirmNewDomains) {
          if (domain) this.rememberDomain(sessionId, domain);
          return 'allow';
        }
        return 'prompt';
      }
      if (!domain || this.isDomainAllowed(sessionId, domain) || !this.settings.confirmNewDomains) {
        return 'allow';
      }
      return 'prompt';
    }

    // sensitive tier in smart_guard
    return 'prompt';
  }

  async checkToolPermission(
    sessionId: string,
    tabId: number | null | undefined,
    toolName: string,
    targetUrl: string | null = null,
    args: ActionArgs = {},
    context: ActionContext = {}
  ): Promise<PermissionResult> {
    await this.loadSettings();

    let url = targetUrl || undefined;
    if (!url && typeof tabId === 'number' && typeof chrome !== 'undefined' && chrome.tabs?.get) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      url = tab?.url || '';
    }
    const domain = this.extractDomain(url);
    const classification = this.classifyAction(toolName, args, { ...context, url, domain });
    const policyDecision = this.shouldPromptUser(sessionId, toolName, classification, domain);

    if (policyDecision === 'block') {
      this.recordAudit({
        sessionId,
        agentName: context.agentName || sessionId,
        tabId,
        tool: toolName,
        domain,
        riskTier: 'blocked',
        decision: 'blocked_policy',
        status: 'denied',
        summary: classification.reason,
      });
      return {
        allowed: false,
        tier: 'blocked',
        code: classification.code || 'SECURITY_BLOCKED',
        error: `SecurityBlockedError: ${classification.reason}`,
      };
    }

    if (policyDecision === 'allow') {
      if (toolName === 'navigate' && domain) {
        this.rememberDomain(sessionId, domain);
      }
      return { allowed: true, tier: classification.tier, decision: 'auto' };
    }

    // Confirmation required -> multi-channel approval queue (in-page banner + popup + sidepanel + OS notification)
    const agentName =
      context.agentName ||
      this.tabGroupManager?.sessions?.get(sessionId)?.agentName ||
      this.tabGroupManager?.sessions?.get(sessionId)?.baseTitle ||
      sessionId;

    if (this.tabGroupManager) {
      await this.tabGroupManager.markWaitingForAck(sessionId).catch(() => {});
    }
    this.playOffscreenSound('action_required');

    const requestId = `perm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    const decision = await new Promise<string>((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingApprovals.delete(requestId);
        this.broadcastApprovalQueue();
        resolve('deny_timeout');
      }, 90000);

      this.pendingApprovals.set(requestId, {
        requestId,
        sessionId,
        agentName,
        tabId,
        toolName,
        domain: domain || '(browser)',
        riskTier: classification.tier,
        summary: classification.summary,
        detailPreview: classification.detailPreview || '',
        createdAt: Date.now(),
        resolve: (ans) => {
          clearTimeout(timeout);
          this.pendingApprovals.delete(requestId);
          this.broadcastApprovalQueue();
          resolve(ans);
        },
      });

      this.broadcastApprovalQueue();

      if (typeof tabId === 'number' && typeof chrome !== 'undefined' && chrome.tabs?.sendMessage) {
        chrome.tabs
          .sendMessage(tabId, {
            type: 'SHOW_PERMISSION_PROMPT',
            requestId,
            agentName,
            toolName,
            domain: domain || '(browser)',
            riskTier: classification.tier,
            summary: classification.summary,
            detailPreview: classification.detailPreview || '',
          })
          .catch(() => {
            // Do NOT auto-allow! User can approve from Popup, Side Panel, or OS Notification.
          });
      }

      if (typeof chrome !== 'undefined' && chrome.notifications?.create) {
        const isRu = this.uiLang === 'ru';
        chrome.notifications.create(
          requestId,
          {
            type: 'basic',
            iconUrl: 'icons/icon-128.png',
            title: `Not Simple MCP — ${agentName}`,
            message: `${classification.summary}\n${
              isRu ? 'Откройте Popup или вкладку для подтверждения.' : 'Open Popup or active tab to respond.'
            }`,
            buttons: [
              { title: isRu ? 'Разрешить 1 раз' : 'Allow Once' },
              { title: isRu ? 'Запретить' : 'Deny' },
            ],
            priority: 2,
          },
          () => {
            void chrome.runtime?.lastError;
          }
        );
      }
    });

    if (typeof chrome !== 'undefined' && chrome.notifications?.clear) {
      chrome.notifications.clear(requestId, () => {
        void chrome.runtime?.lastError;
      });
    }

    if (this.tabGroupManager) {
      await this.tabGroupManager.markRunning(sessionId).catch(() => {});
    }

    if (decision === 'allow_domain') {
      if (domain) await this.allowDomainPermanently(domain);
      if (domain) this.allowDomainForSession(sessionId, domain);
      this.allowToolForSession(sessionId, toolName);
      return { allowed: true, tier: classification.tier, decision };
    }
    if (decision === 'allow_session') {
      if (domain) this.allowDomainForSession(sessionId, domain);
      this.allowToolForSession(sessionId, toolName);
      return { allowed: true, tier: classification.tier, decision };
    }
    if (decision === 'allow_hour') {
      await this.allowForAnHour(sessionId, toolName, domain);
      return { allowed: true, tier: classification.tier, decision };
    }
    if (decision === 'allow_once') {
      return { allowed: true, tier: classification.tier, decision };
    }

    this.recordAudit({
      sessionId,
      agentName,
      tabId,
      tool: toolName,
      domain,
      riskTier: classification.tier,
      decision,
      status: 'denied',
      summary: classification.summary,
    });

    return {
      allowed: false,
      tier: classification.tier,
      code: 'PERMISSION_DENIED',
      error: `PermissionDeniedError: User denied '${toolName}' on '${domain || 'browser'}' (${decision}).`,
    };
  }

  handlePromptResponse(requestId: string, decision: string) {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) return false;
    pending.resolve(decision);
    return true;
  }

  cancelAllPending(reason = 'emergency_stop') {
    for (const pending of Array.from(this.pendingApprovals.values())) {
      pending.resolve(reason);
    }
    this.pendingApprovals.clear();
    this.broadcastApprovalQueue();
  }

  listPendingApprovals(): Approval[] {
    return Array.from(this.pendingApprovals.values()).map(
      ({ requestId, sessionId, agentName, tabId, toolName, domain, riskTier, summary, detailPreview, createdAt }) => ({
        requestId,
        sessionId,
        agentName,
        tabId,
        toolName,
        domain,
        riskTier,
        summary,
        detailPreview,
        createdAt,
      })
    );
  }

  broadcastApprovalQueue() {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime
          .sendMessage({
            type: 'APPROVAL_QUEUE_UPDATED',
            approvals: this.listPendingApprovals(),
          })
          .catch(() => {});
      }
    } catch {}
  }

  recordAudit(entry: AuditEntry) {
    const item: AuditItem = {
      id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ts: Date.now(),
      sessionId: entry.sessionId || 'default',
      agentName: entry.agentName || entry.sessionId || 'Agent',
      tabId: entry.tabId ?? null,
      tool: entry.tool || '',
      domain: entry.domain || '',
      riskTier: entry.riskTier || 'safe_read',
      decision: entry.decision || 'auto',
      status: entry.status || 'ok',
      durationMs: entry.durationMs ?? 0,
      summary: String(entry.summary || '').slice(0, 200),
    };
    this.auditLog.push(item);
    if (this.auditLog.length > MAX_AUDIT_ENTRIES) {
      this.auditLog.splice(0, this.auditLog.length - MAX_AUDIT_ENTRIES);
    }
    this.scheduleAuditPersist();
    return item;
  }

  scheduleAuditPersist() {
    if (this.auditPersistTimer) return;
    this.auditPersistTimer = setTimeout(() => {
      this.auditPersistTimer = null;
      localStore.set({ nsmAuditLog: this.auditLog }).catch(() => {});
    }, 600);
  }

  getAuditLog({
    limit = 100,
    sessionId,
    riskTier,
  }: { limit?: number; sessionId?: string; riskTier?: string } = {}) {
    let list = this.auditLog;
    if (sessionId) list = list.filter((e) => e.sessionId === sessionId);
    if (riskTier) list = list.filter((e) => e.riskTier === riskTier);
    return list.slice(-limit).reverse();
  }

  async clearAuditLog() {
    this.auditLog = [];
    try {
      await localStore.remove('nsmAuditLog');
    } catch {}
  }

  approvePlanDomains(sessionId: string, domains: string[] = [], approach = '') {
    const clean = domains.map((d) => String(d || '').trim().toLowerCase()).filter(Boolean);
    for (const d of clean) {
      this.allowDomainForSession(sessionId, d);
    }
    const plan = { domains: clean, approach: String(approach || ''), approvedAt: Date.now() };
    this.sessionPlans.set(sessionId, plan);
    return plan;
  }

  async checkUnexpectedDomainTransition(
    sessionId: string,
    tabId: number,
    fromUrl: string,
    toUrl: string,
    agentName = ''
  ): Promise<TransitionResult> {
    await this.loadSettings();
    const fromDomain = this.extractDomain(fromUrl);
    const toDomain = this.extractDomain(toUrl);
    if (!fromDomain || !toDomain) return { ok: true };

    const blocked = this.isUrlBlocked(toUrl) || this.isBlockedScheme(toUrl);
    if (fromDomain === toDomain && !blocked) return { ok: true };
    if (blocked) {
      this.recordAudit({
        sessionId,
        agentName: agentName || sessionId,
        tabId,
        tool: 'domain_transition',
        domain: toDomain,
        riskTier: 'blocked',
        decision: 'blocked_policy',
        status: 'denied',
        summary: `Blocked redirect ${fromDomain} -> ${toDomain}`,
      });
      return {
        ok: false,
        code: 'DOMAIN_TRANSITION_BLOCKED',
        error: `DomainTransitionBlockedError: Navigation from '${fromDomain}' redirected to blocked destination '${toDomain}' (${blocked}).`,
      };
    }

    if (
      this.settings.preset === 'autopilot' ||
      !this.settings.confirmDomainTransition ||
      this.isDomainAllowed(sessionId, toDomain)
    ) {
      this.rememberDomain(sessionId, toDomain);
      return { ok: true, fromDomain, toDomain };
    }

    const ru = this.uiLang === 'ru';
    const perm = await this.checkToolPermission(
      sessionId,
      tabId,
      'navigate',
      toUrl,
      { url: toUrl },
      {
        agentName,
        targetLabel: ru
          ? `Переход между доменами: ${fromDomain} → ${toDomain}`
          : `Domain transition: ${fromDomain} → ${toDomain}`,
      }
    );
    if (!perm.allowed) {
      return {
        ok: false,
        code: 'DOMAIN_TRANSITION_PAUSED',
        error: `DomainTransitionPausedError: Agent paused due to navigation from '${fromDomain}' to unapproved domain '${toDomain}'.`,
      };
    }
    this.rememberDomain(sessionId, toDomain);
    return { ok: true, fromDomain, toDomain };
  }
}
