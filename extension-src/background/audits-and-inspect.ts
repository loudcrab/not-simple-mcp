// Not Simple MCP v2.3 — DevTools Audits (WCAG 2.1 A11y/SEO, Automated Performance Insights, Memory),
// React/Vue/Svelte + CSS Cascade Element Inspector, Multi-Sticker Page Annotator, Storage & Chrome Context.

import type { ToolArgs } from '../../protocol/tools/index.ts';
import {
  accessStorage,
  auditA11ySeo,
  describeElement,
  drawElementBadges,
  readLocalStorage,
  readPerformanceInsights,
  readWebVitals,
  writeLocalStorage,
} from '../page/audits.ts';
import type { DevToolsSelection } from '../shared/messages.ts';
import { runInPage } from './in-page.ts';
import { isOwnWindow } from './own-windows.ts';
import { assertNoSecret } from './page-marks.ts';
import { isLocalPage } from './security/address.ts';
import { tellPage } from './to-page.ts';

interface AuditCdp {
  startTrace(tabId: number, categories?: string[]): Promise<object>;
  stopTrace(tabId: number): Promise<object>;
  getPerformanceMetrics(tabId: number): Promise<Record<string, number>>;
  getCssCascadeForElement(tabId: number, target: { ref?: string; selector?: string }): Promise<unknown>;
}

export interface StickerController {
  ensureVisualIndicator(tabId: number): Promise<void>;
  handleAction(tabId: number, args: Partial<ToolArgs<'page_annotate'>>): Promise<unknown>;
}

const SENSITIVE_STORAGE_RE = /(?:token|session|auth|jwt|password|passwd|secret|key|sid|csrf)/i;

export async function handleA11ySeoAudit(tabId: number, args: ToolArgs<'a11y_seo_audit'>) {
  const maxIssues = Number(args.maxIssues || 60);
  return (await runInPage(tabId, auditA11ySeo, maxIssues)) || { error: 'Audit failed' };
}

export async function handlePerformanceAudit(cdp: AuditCdp, tabId: number, args: ToolArgs<'performance_audit'>) {
  const action = args.action || 'snapshot';
  if (action === 'start_trace') {
    return cdp.startTrace(tabId, args.categories);
  }
  if (action === 'stop_trace') {
    const traceOut = await cdp.stopTrace(tabId);
    const insights = await runInPage(tabId, readPerformanceInsights).catch(() => null);
    return insights ? { ...traceOut, insights } : traceOut;
  }

  const [cdpMetrics, pagePerf, insights] = await Promise.all([
    cdp.getPerformanceMetrics(tabId).catch((): Record<string, number> => ({})),
    runInPage(tabId, readWebVitals)
      .then((r) => r || {})
      .catch(() => ({})),
    action === 'insights' || args.includeInsights !== false
      ? runInPage(tabId, readPerformanceInsights).catch(() => null)
      : Promise.resolve(null),
  ]);

  return {
    tabId,
    action,
    webVitals: pagePerf,
    cdpMetrics: {
      JSHeapUsedMB: Number(((cdpMetrics.JSHeapUsedSize || 0) / (1024 * 1024)).toFixed(2)),
      Nodes: cdpMetrics.Nodes ?? null,
      Documents: cdpMetrics.Documents ?? null,
      ScriptDurationSec: cdpMetrics.ScriptDuration ?? null,
      LayoutDurationSec: cdpMetrics.LayoutDuration ?? null,
      TaskDurationSec: cdpMetrics.TaskDuration ?? null,
    },
    ...(insights ? { insights } : {}),
  };
}

export async function handleInspectElement(
  cdp: AuditCdp,
  tabId: number,
  args: ToolArgs<'inspect_element'>,
  devToolsSelection: DevToolsSelection | null = null
) {
  let { ref, selector } = args;
  const fromDevTools = Boolean(args.fromDevTools);

  if (fromDevTools) {
    if (!devToolsSelection) {
      throw new Error(
        'No element selected in F12 DevTools Elements ($0) for this tab yet. Open Chrome DevTools (F12) -> Elements and click a node, or pass ref / selector.'
      );
    }
    ref = devToolsSelection.ref || ref;
    selector = !ref ? devToolsSelection.selector || selector : selector;
  }

  if (!ref && !selector) {
    throw new Error('Provide ref, selector, or fromDevTools=true for inspect_element');
  }

  const data = await runInPage(tabId, describeElement, ref || null, selector || null, args.includeFramework !== false);
  if (!data || 'error' in data) {
    if (fromDevTools && devToolsSelection) {
      return { ...devToolsSelection, fromDevToolsCache: true };
    }
    throw new Error(data?.error || 'inspect_element failed');
  }

  let cssCascade: unknown;
  if (args.includeCascade !== false && args.includeCssCascade !== false && cdp?.getCssCascadeForElement) {
    cssCascade = await cdp
      .getCssCascadeForElement(tabId, { ref: data.ref || ref, selector })
      .catch(() => null);
  }
  return { ...data, ...(cssCascade ? { cssCascade } : {}), ...(fromDevTools ? { fromDevTools } : {}) };
}

export async function handlePageAnnotate(
  tabId: number,
  args: ToolArgs<'page_annotate'>,
  stickerManager: StickerController
) {
  const action = args.action || 'show';

  if (action === 'freeze_animations' || action === 'unfreeze_animations') {
    const frozen = action === 'freeze_animations';
    await stickerManager.ensureVisualIndicator(tabId);
    await tellPage(tabId, { type: 'NSM_SET_ANIMATION_FREEZE', frozen });
    return { status: frozen ? 'animations_frozen' : 'animations_resumed', tabId, frozen };
  }

  if (['start_stickers', 'list_stickers', 'resolve_sticker', 'clear_stickers'].includes(action)) {
    return stickerManager.handleAction(tabId, args);
  }

  return (await runInPage(tabId, drawElementBadges, action, Number(args.maxBadges || 60))) || { count: 0, elements: [] };
}

export async function handleStorageManager(tabId: number, tabUrl: string, args: ToolArgs<'storage_manager'>) {
  const action = args.action;
  const includeSecrets = Boolean(args.includeSecrets);
  await assertNoSecret(tabId, args.url);

  const redactValue = (k: string, v: unknown) => {
    if (!includeSecrets && SENSITIVE_STORAGE_RE.test(String(k))) return '[REDACTED]';
    return String(v ?? '');
  };

  // Cookies do not know ports, whatever opens on this host gets them all.
  const sharedCookies = isLocalPage(args.url || tabUrl)
    ? { note: 'Cookies belong to the host, not to the port: some of these may come from another app on this computer.' }
    : {};

  if (action === 'get_cookies') {
    const cookies = await chrome.cookies.getAll({ url: args.url || tabUrl });
    return {
      count: cookies.length,
      ...sharedCookies,
      cookies: cookies.map((c) => ({
        name: c.name,
        value: redactValue(c.name, c.value),
        domain: c.domain,
        path: c.path,
        httpOnly: c.httpOnly,
        secure: c.secure,
      })),
    };
  }

  if (action === 'set_cookie') {
    if (!args.name) throw new Error('name is required for set_cookie');
    const created = await chrome.cookies.set({
      url: args.url || tabUrl,
      name: args.name,
      value: String(args.value ?? ''),
      domain: args.domain,
      path: args.path || '/',
      secure: args.secure !== undefined ? Boolean(args.secure) : undefined,
      httpOnly: Boolean(args.httpOnly),
      expirationDate: args.expirationDate,
    });
    return { set: true, cookie: created };
  }

  if (action === 'delete_cookie') {
    if (!args.name) throw new Error('name is required for delete_cookie');
    const removed = await chrome.cookies.remove({ url: args.url || tabUrl, name: args.name });
    return { deleted: Boolean(removed), name: args.name };
  }

  if (action === 'get_storage' || action === 'set_storage' || action === 'remove_storage' || action === 'clear_storage') {
    const storeType = args.storageType === 'session' ? 'sessionStorage' : 'localStorage';
    return (
      (await runInPage(tabId, accessStorage, action, storeType, args.key || null, args.value ?? null, includeSecrets)) || {}
    );
  }

  if (action === 'export_state') {
    const [cookies, localData] = await Promise.all([
      chrome.cookies.getAll({ url: args.url || tabUrl }),
      runInPage(tabId, readLocalStorage).then((r) => r || { origin: '', localStorage: [] }),
    ]);
    return {
      origin: localData.origin,
      ...sharedCookies,
      cookies: cookies.map((c) => ({
        ...c,
        value: redactValue(c.name, c.value),
      })),
      localStorage: localData.localStorage.map(([k, v]) => [k, redactValue(k, v)]),
    };
  }

  if (action === 'import_state') {
    let importedCookies = 0;
    if (Array.isArray(args.cookies)) {
      for (const c of args.cookies as Partial<chrome.cookies.Cookie & { url: string }>[]) {
        if (!c.name || c.value === '[REDACTED]') continue;
        await chrome.cookies
          .set({
            url: c.url || tabUrl,
            name: c.name,
            value: c.value,
            path: c.path || '/',
            secure: c.secure,
            httpOnly: c.httpOnly,
          })
          .catch(() => {});
        importedCookies++;
      }
    }
    if (Array.isArray(args.localStorage)) {
      await runInPage(tabId, writeLocalStorage, args.localStorage as [string, string][]);
    }
    return { importedCookies, importedStorageCount: Array.isArray(args.localStorage) ? args.localStorage.length : 0 };
  }

  throw new Error(`Unknown storage_manager action: ${action}`);
}

export async function handleChromeContext(args: ToolArgs<'chrome_context'>) {
  const action = args.action || 'list_all_tabs';
  const query = String(args.query || '').trim();
  const limit = Math.min(100, Math.max(1, Number(args.limit || 30)));

  if (action === 'list_all_tabs') {
    const tabs = (await chrome.tabs.query({})).filter((t) => !isOwnWindow(t));
    const filtered = query
      ? tabs.filter(
          (t) =>
            (t.title || '').toLowerCase().includes(query.toLowerCase()) ||
            (t.url || '').toLowerCase().includes(query.toLowerCase())
        )
      : tabs;
    return {
      totalTabs: tabs.length,
      tabs: filtered.slice(0, limit).map((t) => ({
        tabId: t.id,
        windowId: t.windowId,
        groupId: t.groupId,
        active: Boolean(t.active),
        title: t.title || '',
        url: t.url || '',
      })),
    };
  }

  if (action === 'search_history') {
    const items = await chrome.history.search({
      text: query,
      maxResults: limit,
      startTime: typeof args.startTime === 'number' ? args.startTime : Date.now() - 7 * 24 * 3600 * 1000,
    });
    return {
      count: items.length,
      items: items.map((h) => ({
        title: h.title || '',
        url: h.url || '',
        visitCount: h.visitCount || 0,
        lastVisitTime: h.lastVisitTime ? new Date(h.lastVisitTime).toISOString() : '',
      })),
    };
  }

  if (action === 'search_bookmarks') {
    const items = query
      ? await chrome.bookmarks.search(query)
      : await chrome.bookmarks.getRecent(limit);
    return {
      count: Math.min(limit, items.length),
      bookmarks: items.slice(0, limit).map((b) => ({
        id: b.id,
        parentId: b.parentId,
        title: b.title || '',
        url: b.url || '',
      })),
    };
  }

  if (action === 'add_bookmark') {
    if (!args.title || !args.url) throw new Error('title and url are required for add_bookmark');
    const created = await chrome.bookmarks.create({
      parentId: args.parentId,
      title: args.title,
      url: args.url,
    });
    return { created };
  }

  if (action === 'delete_bookmark') {
    if (!args.bookmarkId) throw new Error('bookmarkId is required for delete_bookmark');
    await chrome.bookmarks.remove(String(args.bookmarkId));
    return { deleted: true, bookmarkId: args.bookmarkId };
  }

  if (action === 'search_downloads') {
    const items = await chrome.downloads.search({
      query: query ? [query] : undefined,
      limit,
      orderBy: ['-startTime'],
    });
    return {
      count: items.length,
      downloads: items.map((d) => ({
        id: d.id,
        filename: d.filename,
        url: d.url,
        state: d.state,
        fileSize: d.fileSize,
        startTime: d.startTime,
      })),
    };
  }

  if (action === 'list_extensions') {
    const manifest = chrome.runtime.getManifest();
    const selfInfo = {
      id: chrome.runtime.id,
      name: manifest.name,
      version: manifest.version,
      enabled: true,
      installType: 'development',
      self: true,
    };
    const hasMgmt = Boolean(
      chrome.permissions?.contains &&
        (await chrome.permissions.contains({ permissions: ['management'] }).catch(() => false))
    );
    if (!hasMgmt || !chrome.management?.getAll) {
      return {
        managementPermissionGranted: false,
        extensions: [selfInfo],
        note: 'Grant optional "Dev Extension Management" permission in Not Simple MCP Options -> Local Bridge to inspect or reload other unpacked extensions.',
      };
    }
    const all = await chrome.management.getAll();
    const filtered = all
      .filter((ext) => !args.unpackedOnly || ext.installType === 'development')
      .filter((ext) => !query || ext.name.toLowerCase().includes(query.toLowerCase()) || ext.id.includes(query))
      .map((ext) => ({
        id: ext.id,
        name: ext.name,
        version: ext.version,
        enabled: ext.enabled,
        installType: ext.installType,
        self: ext.id === chrome.runtime.id,
      }));
    return { managementPermissionGranted: true, count: filtered.length, extensions: filtered };
  }

  if (action === 'reload_extension') {
    const targetId = String(args.extensionId || 'self').trim();
    if (!targetId || targetId === 'self' || targetId === chrome.runtime.id) {
      setTimeout(() => {
        try {
          chrome.runtime.reload();
        } catch {}
      }, 150);
      return { status: 'reloading_self', extensionId: chrome.runtime.id };
    }

    const hasMgmt = Boolean(
      chrome.permissions?.contains &&
        (await chrome.permissions.contains({ permissions: ['management'] }).catch(() => false))
    );
    if (!hasMgmt || !chrome.management?.setEnabled) {
      throw new Error(
        'Optional "management" permission is not granted yet. Click "Enable Dev Extension Management" in Not Simple MCP Options -> Local Bridge first.'
      );
    }
    const info = await chrome.management.get(targetId);
    if (info.installType !== 'development') {
      throw new Error(`Extension '${info.name}' (${targetId}) is not an unpacked development extension.`);
    }
    await chrome.management.setEnabled(targetId, false);
    await new Promise((r) => setTimeout(r, 120));
    await chrome.management.setEnabled(targetId, true);
    return { status: 'reloaded', extensionId: targetId, name: info.name, version: info.version };
  }

  throw new Error(`Unknown chrome_context action: ${action}`);
}
