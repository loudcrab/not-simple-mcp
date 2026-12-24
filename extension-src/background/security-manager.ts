// Not Simple MCP — permissions: which calls run at once, which need the person's answer, which are refused, and the log of it.

import { NsmError } from '../../protocol/errors.ts';
import '../shared/i18n.ts';
import type { PageMessage, SecurityPreset, SecuritySettings, SoundKind } from '../shared/messages.ts';
import type { AuditEntry, PermissionContext, PermissionResult, TransitionResult } from './dispatch.ts';
import { withoutSecret } from './in-page.ts';
import { clearNotification, notifyPermission } from './notifications.ts';
import { addressForLog, holdsSecret } from './page-marks.ts';
import { askedInPage } from './page-questions.ts';
import type { RunningCall } from './running-call.ts';
import { closedScheme, hostOf, siteOf, withoutWww } from './security/address.ts';
import { type Answer, type ApprovalSurface, Approvals, withoutTurns } from './security/approvals.ts';
import { type ActionArgs, type ActionContext, addressesOf, type Classification, classify, opensPages } from './security/classify.ts';
import { Grants, printOf } from './security/grants.ts';
import { lockedBy, tighten } from './security/managed.ts';
import { blockedBy, blockedGlobs, blockedMatchPatterns, closedFor, DEFAULT_SECURITY_SETTINGS, isAllowedSite, siteRule } from './security/policy.ts';
import { localStore, managedRules, once } from './storage.ts';
import { tellPage } from './to-page.ts';
import type { TabGroupManager } from './tab-group-manager.ts';

const { t } = globalThis.NsmI18n;

type CheckContext = PermissionContext & Pick<ActionContext, 'summary' | 'detail' | 'script'>;

export type AuditItem = Required<AuditEntry> & { id: string; ts: number };

const MAX_AUDIT_ENTRIES = 500;
const HOUR_MS = 60 * 60_000;

/** The page can cover or hide what lies on it, so its panel only points to the window with the question. */
const pageBanner: ApprovalSurface = {
  show: ({ tabId, requestId, agentName, toolName }) =>
    typeof tabId === 'number' &&
    chrome.tabs?.sendMessage(tabId, { type: 'SHOW_PERMISSION_PROMPT', requestId, agentName, toolName } satisfies PageMessage),
  hide: ({ tabId, requestId }) => typeof tabId === 'number' && tellPage(tabId, { type: 'HIDE_PERMISSION_PROMPT', requestId }),
};

/** The path keeps its case: Chrome minds it when it keeps userscripts off a page. */
const cleanRules = (rules: string[]) =>
  [...new Set(rules.map((r) => String(r).trim().replace(/^([a-z*]+:\/\/)?[^/]*/i, (site) => site.toLowerCase())).filter(Boolean))];

export class SecurityManager {
  private readonly tabGroupManager: TabGroupManager | null;
  private readonly playOffscreenSound: (kind: SoundKind) => unknown;
  /** What the person chose. */
  own: SecuritySettings = structuredClone(DEFAULT_SECURITY_SETTINGS);
  locked = lockedBy({});
  /** What counts: the person's choice made stricter by the rules of an administrator. */
  settings = this.own;
  private readonly grants = new Grants();
  readonly approvals = new Approvals();
  auditLog: AuditItem[] = [];
  private auditPersistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor({
    tabGroupManager,
    playOffscreenSound,
  }: { tabGroupManager?: TabGroupManager; playOffscreenSound?: (kind: SoundKind) => unknown } = {}) {
    this.tabGroupManager = tabGroupManager || null;
    this.playOffscreenSound = playOffscreenSound || (() => {});
    const showQueue = () => this.broadcastApprovalQueue();
    this.approvals.addSurface({ show: showQueue, hide: showQueue });
    this.approvals.addSurface(pageBanner);
    this.approvals.addSurface({
      show: notifyPermission,
      hide: ({ requestId }) => clearNotification(requestId),
    });
  }

  /** A failed read fails the call that needs the rules, and the next one reads again: without them everything would be open. */
  async loadSettings() {
    await this.loadOwn();
    await this.loadManaged();
  }

  private readonly loadOwn = once(async () => {
    const { nsmSecuritySettings: saved, nsmAuditLog } = await localStore.get('nsmSecuritySettings', 'nsmAuditLog');
    await this.grants.load();
    if (saved && typeof saved === 'object') {
      const { allowedDomains, blockedDomains } = DEFAULT_SECURITY_SETTINGS;
      this.own = {
        ...DEFAULT_SECURITY_SETTINGS,
        ...saved,
        allowedDomains: Array.isArray(saved.allowedDomains) ? saved.allowedDomains : [...allowedDomains],
        blockedDomains: Array.isArray(saved.blockedDomains) ? saved.blockedDomains : [...blockedDomains],
      };
    }
    // Lines of this start may be there already.
    if (Array.isArray(nsmAuditLog)) this.auditLog = [...nsmAuditLog, ...this.auditLog].slice(-MAX_AUDIT_ENTRIES);
  });

  private readManaged = async () => {
    this.locked = lockedBy(await managedRules());
    this.settings = tighten(this.own, this.locked);
  };
  private loadManaged = once(this.readManaged);

  /** The administrator has changed them. */
  async loadManagedRules() {
    this.loadManaged = once(this.readManaged);
    await this.loadSettings();
  }

  async saveSettings(partial: Partial<SecuritySettings> = {}) {
    await this.loadSettings();
    if (partial.preset && this.locked.presets.includes(partial.preset)) throw new Error('Your administrator does not allow this mode.');
    const before = this.own;
    this.own = {
      ...this.own,
      ...partial,
      allowedDomains: Array.isArray(partial.allowedDomains) ? cleanRules(partial.allowedDomains) : this.own.allowedDomains,
      blockedDomains: Array.isArray(partial.blockedDomains) ? cleanRules(partial.blockedDomains) : this.own.blockedDomains,
    };
    this.settings = tighten(this.own, this.locked);
    await localStore.set({ nsmSecuritySettings: this.own }).catch((err) => {
      this.own = before;
      this.settings = tighten(before, this.locked);
      throw err;
    });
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

  asksBeforeRisk() {
    return this.settings.confirmDangerousClicks && this.settings.preset !== 'autopilot';
  }

  extractDomain(url?: string | null) {
    return hostOf(url);
  }

  /** Why no tool may touch this address, or null. Pass a full address: `fullAddress` makes one from what an agent typed. */
  blockedBy(url: string): string | null {
    return blockedBy(this.settings, url);
  }

  closedFor(toolName: string, url: string): string | null {
    return closedFor(this.settings, toolName, url);
  }

  assertNotBlocked(url: string) {
    const reason = this.blockedBy(url);
    if (reason) throw new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: ${reason}`);
  }

  isBlockedScheme(url = '') {
    return closedScheme(url, this.settings.allowFileUrls);
  }

  /** The site or this very page is blocked. */
  isUrlBlocked(url?: string | null) {
    return siteRule(this.settings, url || '') ?? false;
  }

  isDomainBlocked(domain: string) {
    return this.isUrlBlocked(`https://${domain}/`);
  }

  getProtectedExcludeMatchPatterns() {
    return blockedMatchPatterns(this.settings);
  }

  getProtectedExcludeGlobs() {
    return blockedGlobs(this.settings);
  }

  /** Addresses without a host (a blank page, an allowed file) are not a site that needs an answer. */
  isDomainAllowed(sessionId: string, domain: string) {
    return !domain || isAllowedSite(this.settings, domain) || this.grants.hasSite(sessionId, domain);
  }

  /** Without a session there is no tab of an agent. */
  private answeredSites = (sessionId: string, tabId: number) => this.tabGroupManager?.sessions.get(sessionId)?.answeredSites?.[tabId];

  /** A blank tab opened by a page shares that page's origin until navigated away. */
  private effectiveUrl(sessionId: string, tabId: number, url = ''): string {
    if (hostOf(url) || !/^about:blank(?:[?#]|$)/i.test(url)) return url;
    return this.tabGroupManager?.sessions.get(sessionId)?.blankOpenerUrl?.[tabId] || url;
  }

  /** The page in the tab is on a site that the person has not answered for, neither in this tab nor for longer. A closed one is refused and needs no answer. */
  isNewSite(sessionId: string, tabId: number, url = '', answered = this.answeredSites(sessionId, tabId)): boolean {
    const actual = this.effectiveUrl(sessionId, tabId, url);
    const { preset, confirmDomainTransition } = this.settings;
    if (!answered || preset === 'autopilot' || !confirmDomainTransition || this.blockedBy(actual)) return false;
    return !answered.includes(siteOf(actual)) && !this.isDomainAllowed(sessionId, siteOf(actual));
  }

  /** For a tool that opens an address by itself and asks nobody on the way: it may have led to a site that is closed or new. */
  assertLed(sessionId: string, asked: string, url: string) {
    this.assertNotBlocked(url);
    if (!this.isNewSite(sessionId, -1, url, [siteOf(asked)])) return;
    throw new NsmError('DOMAIN_TRANSITION_PAUSED', `DomainTransitionPausedError: The address led to '${hostOf(url)}', which the user has not allowed. Nothing from there was read. Open it with navigate, which asks the user.`);
  }

  /** Why an agent may not see the page in this tab, outside of a call that asks about it. */
  closedInTab(tab: chrome.tabs.Tab): string | null {
    const session = this.tabGroupManager?.findSessionByTab(tab);
    const check = (raw?: string) => {
      const actual = session ? this.effectiveUrl(session.sessionId, tab.id as number, raw) : raw || '';
      if (this.isUrlBlocked(actual)) return this.blockedBy(actual);
      return session && this.isNewSite(session.sessionId, tab.id as number, actual) ? `The user has not allowed '${hostOf(actual)}' yet.` : null;
    };
    return check(tab.url) || (tab.pendingUrl && tab.pendingUrl !== tab.url ? check(tab.pendingUrl) : null);
  }

  /** Synchronous check of a URL in `tabId` without calling chrome.tabs.get (for CDP events). */
  closedInTabUrl(tabId: number, url: string, sessionId?: string): string | null {
    if (!url) return 'The site of this page is unknown.';
    const session = sessionId ? this.tabGroupManager?.sessions.get(sessionId) ?? null : this.tabGroupManager?.findSessionByTabId(tabId) ?? null;
    const actual = session ? this.effectiveUrl(session.sessionId, tabId, url) : url;
    if (this.isUrlBlocked(actual)) return this.blockedBy(actual);
    return session && this.isNewSite(session.sessionId, tabId, actual) ? `The user has not allowed '${hostOf(actual)}' yet.` : null;
  }

  /** Resolves `about:blank` in `tabId` to its opener URL synchronously at arrival time. */
  resolveTabUrl(tabId: number, url: string): string {
    if (!url) return '';
    const session = this.tabGroupManager?.findSessionByTabId(tabId);
    return session ? this.effectiveUrl(session.sessionId, tabId, url) : url;
  }

  /**
   * Whether `sessionId` may read a console or network log entry attributed to `url` in `tabId`.
   * Entries without a known site stay hidden. A subframe of another site inside an allowed page is hidden only when
   * that subframe's site is blocked, and shown when it is merely unknown so ordinary debugging keeps working.
   * Target request URLs (including redirect hops) are judged ONLY against blocked sites, not against the allowed list.
   */
  canReadLog(sessionId: string, tabId: number, url: string, hostPageUrl?: string, targetUrls?: string[]): boolean {
    if (!url) return false;
    if (targetUrls?.some((u) => u && this.isUrlBlocked(u))) return false;
    const effective = this.effectiveUrl(sessionId, tabId, url);
    if (hostPageUrl) {
      if (this.isUrlBlocked(effective)) return false;
      return this.canReadLog(sessionId, tabId, hostPageUrl);
    }
    if (this.isUrlBlocked(effective)) return false;
    if (!this.isNewSite(sessionId, tabId, effective)) return true;
    const allowed = this.tabGroupManager?.sessions.get(sessionId)?.logAllowedSites?.[tabId];
    const site = siteOf(effective);
    return Boolean(site && allowed?.includes(site));
  }

  /** Whether `sessionId` may see a download reported on `tabId`. */
  canSeeDownload(sessionId: string, tabId: number, tabUrl: string, dl: { url: string; finalUrl?: string; referrer?: string }): boolean {
    const clean = (raw?: string) => (raw || '').replace(/^blob:/i, '');
    const urls = [clean(dl.finalUrl), clean(dl.url), clean(dl.referrer)].filter(Boolean);
    if (urls.length === 0 || urls.some((u) => this.isUrlBlocked(u))) return false;
    if (this.closedInTabUrl(tabId, tabUrl, sessionId)) return false;
    const tabSite = siteOf(this.effectiveUrl(sessionId, tabId, tabUrl));
    const refSite = siteOf(clean(dl.referrer));
    if (refSite && tabSite && refSite !== tabSite) return false;
    const dlUrl = clean(dl.finalUrl) || clean(dl.url);
    const dlSite = siteOf(dlUrl);
    if ((refSite && refSite === tabSite) || (dlSite && dlSite === tabSite)) return true;
    return Boolean(dlUrl && !this.isNewSite(sessionId, tabId, dlUrl));
  }

  /** The tab may stay on this site without another question. Not in Autopilot, where nobody was asked, and an answer for an hour ends. */
  settleSite(sessionId: string, tabId: number, url: string, { leaving = false, keepBlank = false } = {}) {
    const session = this.tabGroupManager?.sessions.get(sessionId);
    if (!session) return;
    if (!leaving && !keepBlank && !/^about:blank(?:[?#]|$)/i.test(url)) delete session.blankOpenerUrl?.[tabId];
    if (this.settings.preset === 'autopilot') return;
    // Until the page has come, the tab stands where it was.
    const before = leaving ? (session.answeredSites?.[tabId] ?? []) : [];
    const site = siteOf(url);
    const stays = this.grants.endsFor(sessionId, site) ? [] : [site];
    session.answeredSites = { ...session.answeredSites, [tabId]: [...before, ...stays] };
    if (site && !this.isUrlBlocked(url)) {
      const seen = session.logAllowedSites?.[tabId] ?? [];
      if (!seen.includes(site)) {
        session.logAllowedSites = { ...session.logAllowedSites, [tabId]: [...seen.slice(-99), site] };
      }
    }
  }

  /**
   * Before anything is done or read in a tab, and again before the result is given out: a link, a script or another tab may
   * have led it to a new site. `cameFrom` is the address before the call. A refusal changes nothing: the next call asks again.
   */
  async checkSiteInTab(
    sessionId: string,
    tabId: number,
    url: string,
    { agentName, call, cameFrom = url }: { agentName?: string; call?: RunningCall; cameFrom?: string } = {}
  ): Promise<TransitionResult> {
    await this.loadSettings();
    const actual = this.effectiveUrl(sessionId, tabId, url);
    const isClosed = Boolean(this.blockedBy(actual));
    const isNew = this.isNewSite(sessionId, tabId, actual);
    const site = this.answeredSites(sessionId, tabId)?.at(-1);
    const from = site ? `https://${site}/` : cameFrom === url ? '' : cameFrom;
    const led: TransitionResult =
      isNew || (isClosed && (actual !== cameFrom || actual !== url))
        ? await this.checkUnexpectedDomainTransition(sessionId, tabId, from, actual, agentName, call)
        : { ok: true };
    if (led.ok && !isClosed) this.settleSite(sessionId, tabId, actual, { keepBlank: actual !== url });
    return led;
  }

  async endGrants() {
    await this.grants.clear();
  }

  classifyAction(toolName: string, args: ActionArgs = {}, context: ActionContext & { url?: string } = {}): Classification {
    const url = context.url || (toolName === 'navigate' ? args.url : '') || '';
    return classify(this.settings, toolName, args, { ...context, urls: addressesOf(toolName, args, url) });
  }

  private decide(sessionId: string, toolName: string, args: ActionArgs, tier: Classification['tier'], domains: string[], subjects: string[], known: boolean): 'allow' | 'ask' | 'block' {
    const { preset, confirmNewDomains } = this.settings;
    if (tier === 'blocked') return 'block';
    const sensitive = tier === 'sensitive';
    // A tab of the person is theirs to give in every mode.
    const takesTab = toolName === 'tabs_manage_mcp' && sensitive;
    if (preset === 'autopilot' && !takesTab) return 'allow';
    if (domains.length > 0 && subjects.length > 0 && domains.every((domain) => subjects.every((subject) => this.grants.has(sessionId, subject, domain)))) return 'allow';
    if (preset === 'strict_ask') return tier === 'safe_read' && known ? 'allow' : 'ask';
    if (sensitive) return 'ask';
    const needsKnownSite = confirmNewDomains && (tier === 'interact' || opensPages(toolName, args));
    return needsKnownSite && !known ? 'ask' : 'allow';
  }

  /** `target` is the page the call acts on, or every page it is going to open. Without one it is the page in the tab. */
  async checkToolPermission(
    sessionId: string,
    tabId: number | null | undefined,
    toolName: string,
    target: string | string[] | null = null,
    args: ActionArgs = {},
    context: CheckContext = {}
  ): Promise<PermissionResult> {
    await this.loadSettings();
    const inTab = async () => (typeof tabId === 'number' && (await chrome.tabs?.get(tabId).catch(() => null))?.url) || '';
    const siteBefore = siteOf(await inTab());
    const urls = Array.isArray(target) ? target : addressesOf(toolName, args, target || (await inTab()));
    const domains = [...new Set(urls.map(hostOf))];
    const { tier, code, reason, summary, detailPreview, covers } = classify(this.settings, toolName, args, { ...context, urls });
    const subjects = covers === undefined ? [toolName] : await Promise.all(covers.map(printOf));
    const agentName = context.agentName || this.nameOf(sessionId);
    const { note } = context;
    const logRefusal = (asked: string[], decision: string, why: string) => {
      if (note) note.refused = true;
      this.recordAudit({ sessionId, agentName, tabId, tool: note?.tool ?? toolName, domain: asked.join(', '), riskTier: tier, decision, status: 'denied', summary: why });
    };
    const allow = (decision: string): PermissionResult => {
      if (note) Object.assign(note, { riskTier: tier, decision });
      return { allowed: true, tier, decision };
    };
    const refuse = (asked: string[], decision: string, why: string, errorCode: NsmError['code'], error: string): PermissionResult => {
      logRefusal(asked, decision, why);
      return { allowed: false, tier, code: errorCode, error };
    };

    const unknown = domains.filter((domain) => withoutWww(domain) !== context.answeredSite && !this.isDomainAllowed(sessionId, domain));
    const verdict = this.decide(sessionId, toolName, args, tier, domains, subjects, unknown.length === 0);
    if (verdict === 'block') return refuse(domains, 'blocked_policy', reason, code || 'SECURITY_BLOCKED', `SecurityBlockedError: ${reason}`);
    if (verdict === 'allow') {
      // Whoever switched off the question about new sites has answered it. Autopilot is no answer.
      if (toolName === 'navigate' && unknown.length > 0 && this.settings.preset !== 'autopilot') await this.approvePlanDomains(sessionId, unknown);
      return allow('auto');
    }
    const onlyTheSiteIsNew = unknown.length > 0 && this.decide(sessionId, toolName, args, tier, domains, subjects, true) === 'allow';
    if (onlyTheSiteIsNew && (await this.grants.takeVisits(sessionId, unknown))) return allow('allow_once');

    // Asked on every surface at once: the page, the popup, the side panel, a notification.
    await this.tabGroupManager?.markWaitingForAck(sessionId).catch(() => {});
    this.playOffscreenSound('action_required');
    const asked = tier === 'sensitive' || unknown.length === 0 ? domains : unknown;
    const site = asked.filter(Boolean).join(', ');
    let shownSummary = summary;
    let shownDetail = detailPreview;
    if (typeof tabId === 'number' && holdsSecret(tabId)) {
      const checked = await withoutSecret(tabId, { summary, detailPreview }, undefined, 800).catch(() => null);
      if (checked) {
        shownSummary = checked.summary;
        shownDetail = checked.detailPreview;
      } else {
        const safeUrls = urls.map((u) => addressForLog(tabId, u));
        const fallback = classify(this.settings, toolName, args, { ...context, urls, shownUrls: safeUrls });
        shownSummary = fallback.summary;
        shownDetail = fallback.detailPreview;
        for (let i = 0; i < urls.length; i++) {
          if (urls[i] && urls[i] !== safeUrls[i]) {
            shownSummary = shownSummary.split(urls[i]).join(safeUrls[i]);
            shownDetail = shownDetail.split(urls[i]).join(safeUrls[i]);
          }
        }
      }
    }
    const question = { sessionId, agentName, tabId, toolName, domain: site || '(browser)', riskTier: tier, summary: shownSummary, detailPreview: shownDetail };
    const decision = await askedInPage(tabId, this.approvals.ask(question, context.call))
      .catch((stopped: unknown) => {
        logRefusal(asked, 'cancelled', shownSummary);
        throw stopped;
      })
      .finally(() => this.tabGroupManager?.markAnswered(sessionId).catch(() => {}));

    const keep = async (expiresAt: number | null) => {
      for (const subject of subjects) await this.grants.add({ sessionId, subject, expiresAt }, asked);
    };
    if (decision === 'allow_hour') await keep(Date.now() + HOUR_MS);
    else if (decision === 'allow_session' || decision === 'allow_domain') {
      await keep(null);
      // The action is allowed all the same: only the next session has to ask again.
      if (decision === 'allow_domain') await this.saveSettings({ allowedDomains: [...this.own.allowedDomains, ...asked] }).catch(console.error);
    } else if (decision !== 'allow_once') {
      return refuse(asked, decision, shownSummary, 'PERMISSION_DENIED', `PermissionDeniedError: User denied '${toolName}' on '${site || 'browser'}' (${decision}).`);
    }
    // The answer was about the page they saw.
    const siteNow = siteOf(await inTab());
    if (siteNow !== siteBefore && !opensPages(toolName, args)) {
      const moved = `The tab went from '${siteBefore || 'a blank page'}' to '${siteNow || 'a blank page'}' while the user was answering.`;
      return refuse(asked, 'page_changed', moved, 'PERMISSION_DENIED', `PermissionDeniedError: ${moved} Nothing was done. Look at the page and repeat the call.`);
    }
    return allow(decision);
  }

  /**
   * For a tool that opens several pages: what stands against each of them, or null. One blocked address does not
   * stop the others, and all new sites are in one question.
   */
  async checkPages(
    sessionId: string,
    tabId: number | null | undefined,
    toolName: string,
    urls: string[],
    args: ActionArgs,
    context: CheckContext = {}
  ): Promise<(string | null)[]> {
    await this.loadSettings();
    const refusals = urls.map((url) => {
      const reason = this.blockedBy(url);
      if (!reason) return null;
      this.recordAudit({ sessionId, tabId, tool: toolName, domain: hostOf(url), riskTier: 'blocked', decision: 'blocked_policy', status: 'denied', summary: reason });
      return `SecurityBlockedError: ${reason}`;
    });
    const open = urls.filter((_, i) => !refusals[i]);
    if (open.length === 0) return refusals;
    const isKnown = (url: string) => this.isDomainAllowed(sessionId, hostOf(url));
    const known = new Set(open.filter(isKnown));
    const perm = await this.checkToolPermission(sessionId, tabId, toolName, open, args, context);
    if (perm.allowed) return refusals;
    return urls.map((url, i) => refusals[i] ?? (known.has(url) ? null : perm.error));
  }

  handlePromptResponse(requestId: string, decision: Answer) {
    return this.approvals.answer(requestId, decision);
  }

  cancelAllPending() {
    this.approvals.answerAll('emergency_stop');
  }

  listPendingApprovals() {
    return this.approvals.list();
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

  private nameOf(sessionId: string) {
    const session = this.tabGroupManager?.sessions?.get(sessionId);
    return session?.agentName || session?.baseTitle || sessionId;
  }

  recordAudit(entry: AuditEntry) {
    const item: AuditItem = {
      id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ts: Date.now(),
      sessionId: entry.sessionId || 'default',
      agentName: withoutTurns(entry.agentName || this.nameOf(entry.sessionId) || 'Agent'),
      tabId: entry.tabId ?? null,
      tool: entry.tool || '',
      domain: entry.domain || '',
      riskTier: entry.riskTier || 'safe_read',
      decision: entry.decision || 'auto',
      status: entry.status || 'ok',
      durationMs: entry.durationMs ?? 0,
      summary: withoutTurns(String(entry.summary || '')).slice(0, 200),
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
      // Not over lines that are still to be read.
      this.loadSettings().then(() => localStore.set({ nsmAuditLog: this.auditLog })).catch(() => {});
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
    await localStore.remove('nsmAuditLog');
  }

  /** The agent may open these sites until the browser closes. */
  async approvePlanDomains(sessionId: string, domains: string[]) {
    await this.grants.add({ sessionId, subject: '', expiresAt: null }, domains);
  }

  /** An answer for longer opens the sites of a plan as long as it lasts. */
  async approvePlanOnce(sessionId: string, domains: string[]) {
    await this.grants.allowVisits(sessionId, domains);
  }

  async checkUnexpectedDomainTransition(
    sessionId: string,
    tabId: number,
    fromUrl: string,
    toUrl: string,
    agentName = '',
    call?: RunningCall
  ): Promise<TransitionResult> {
    await this.loadSettings();
    const fromDomain = hostOf(fromUrl);
    const toDomain = hostOf(toUrl);
    const blocked = this.blockedBy(toUrl);
    if (!blocked && (!toDomain || siteOf(fromUrl) === siteOf(toUrl))) return { ok: true };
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
        error: `DomainTransitionBlockedError: Navigation from '${fromDomain}' went to a blocked address. ${blocked}`,
      };
    }

    if (
      this.settings.preset === 'autopilot' ||
      !this.settings.confirmDomainTransition ||
      this.isDomainAllowed(sessionId, toDomain)
    ) {
      return { ok: true, fromDomain, toDomain };
    }

    const perm = await this.checkToolPermission(
      sessionId,
      tabId,
      'navigate',
      toUrl,
      { url: toUrl },
      {
        agentName,
        call,
        summary: t('ask_site_change', { from: fromDomain || t('ask_blank_page'), to: toDomain }),
      }
    );
    if (!perm.allowed) {
      return {
        ok: false,
        code: 'DOMAIN_TRANSITION_PAUSED',
        error: `DomainTransitionPausedError: Agent paused due to navigation from '${fromDomain || 'a blank page'}' to unapproved domain '${toDomain}'. Every call on this tab asks the user again until navigate leaves that site.`,
      };
    }
    return { ok: true, fromDomain, toDomain };
  }
}
