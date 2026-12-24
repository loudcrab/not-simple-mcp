// DevTools Audits (WCAG 2.1 A11y/SEO, Automated Performance Insights, Memory),
// React/Vue/Svelte + CSS Cascade Element Inspector, Multi-Sticker Page Annotator, Storage & Chrome Context.

import { NsmError } from '../../protocol/errors.ts';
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
import { isSecretName, REDACTED } from '../shared/sensitive.ts';
import { redactSecrets } from './cdp/secrets.ts';
import { frameworkOf, runInPage, tabWithoutSecret, withMark, withoutAnySecret, withoutResponsiveSecrets } from './in-page.ts';
import { isOwnWindow } from './own-windows.ts';
import { assertNoSecret } from './page-marks.ts';
import { isLocalPage } from './security/address.ts';
import { tellPage } from './to-page.ts';

interface AuditCdp {
  startTrace(tabId: number, categories?: string[]): Promise<object>;
  stopTrace(tabId: number): Promise<object>;
  getPerformanceMetrics(tabId: number): Promise<Record<string, number>>;
  getCssCascadeForElement(tabId: number, mark: string): Promise<object>;
}

export interface StickerController {
  ensureVisualIndicator(tabId: number): Promise<void>;
  handleAction(tabId: number, args: Partial<ToolArgs<'page_annotate'>>): Promise<unknown>;
}

export async function handleA11ySeoAudit(tabId: number, args: ToolArgs<'a11y_seo_audit'>) {
  const maxIssues = Number(args.maxIssues || 60);
  const audit = await runInPage(tabId, auditA11ySeo, maxIssues);
  if (!audit) throw new Error('The page did not finish the audit');
  return audit;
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
    runInPage(tabId, readWebVitals),
    runInPage(tabId, readPerformanceInsights),
  ]);
  if (!pagePerf || !insights) throw new Error('The page did not give its performance entries');

  return {
    tabId,
    action,
    webVitals: { ...pagePerf, lcpMs: insights.lcpCulprit?.lcpMs ?? null, cls: insights.totalCls },
    cdpMetrics: {
      JSHeapUsedMB: cdpMetrics.JSHeapUsedSize === undefined ? null : Number((cdpMetrics.JSHeapUsedSize / (1024 * 1024)).toFixed(2)),
      Nodes: cdpMetrics.Nodes ?? null,
      Documents: cdpMetrics.Documents ?? null,
      ScriptDurationSec: cdpMetrics.ScriptDuration ?? null,
      LayoutDurationSec: cdpMetrics.LayoutDuration ?? null,
      TaskDurationSec: cdpMetrics.TaskDuration ?? null,
    },
    ...(action === 'insights' || args.includeInsights !== false ? { insights } : {}),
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

  return withMark(tabId, async (mark) => {
    const data = await runInPage(tabId, describeElement, ref || null, selector || null, mark);
    if (!data || 'error' in data) {
      if (fromDevTools && devToolsSelection) {
        return { ...devToolsSelection, fromDevToolsCache: true };
      }
      throw new Error(data?.error || 'inspect_element failed');
    }

    const { secret, ...element } = data;
    const component = args.includeFramework !== false && (await frameworkOf(tabId, mark, secret));
    const cssCascade =
      args.includeCascade !== false && args.includeCssCascade !== false && (await cdp.getCssCascadeForElement(tabId, mark).catch((err: Error) => ({ error: `not read: ${err.message}` })));
    return { ...element, ...component, ...(cssCascade ? { cssCascade } : {}), ...(fromDevTools ? { fromDevTools } : {}) };
  });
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
    if (!(await tellPage(tabId, { type: 'NSM_SET_ANIMATION_FREEZE', frozen }))) {
      throw new Error('The page did not answer, so its animations stay as they were. A page behind an open dialog or an internal page of Chrome cannot answer.');
    }
    return { status: frozen ? 'animations_frozen' : 'animations_resumed', tabId, frozen };
  }

  if (['start_stickers', 'list_stickers', 'resolve_sticker', 'clear_stickers'].includes(action)) {
    return stickerManager.handleAction(tabId, args);
  }

  return (await runInPage(tabId, drawElementBadges, action, Number(args.maxBadges || 60))) || { count: 0, elements: [] };
}

/** Chrome gives no result when the page script failed. */
const refusedStorage = (store: string) => new Error(`The page refused access to its ${store}: it is blocked for this page, or full`);

export async function handleStorageManager(tabId: number, tabUrl: string, args: ToolArgs<'storage_manager'>) {
  const action = args.action;
  const includeSecrets = Boolean(args.includeSecrets);
  await assertNoSecret(tabId, args.url);

  const redactValue = (name: string, value: string) => {
    if (includeSecrets) return value;
    return isSecretName(name) ? REDACTED : redactSecrets(value);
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
    if (!created) throw new Error(`Chrome did not take the cookie '${args.name}'`);
    return { set: true, cookie: created };
  }

  if (action === 'delete_cookie') {
    if (!args.name) throw new Error('name is required for delete_cookie');
    const cookie = { url: args.url || tabUrl, name: args.name };
    // Chrome answers the same whether it removed a cookie or found none.
    if (!(await chrome.cookies.get(cookie))) throw new Error(`There is no cookie '${cookie.name}' for ${cookie.url}`);
    if (!(await chrome.cookies.remove(cookie))) throw new Error(`Chrome did not remove the cookie '${cookie.name}'`);
    return { deleted: true, name: args.name };
  }

  if (action === 'get_storage' || action === 'set_storage' || action === 'remove_storage' || action === 'clear_storage') {
    const storeType = args.storageType === 'session' ? 'sessionStorage' : 'localStorage';
    if ((action === 'set_storage' || action === 'remove_storage') && !args.key) throw new NsmError('INVALID_ARGS', `key is required for ${action}`);
    if (action === 'set_storage' && args.value === undefined) throw new NsmError('INVALID_ARGS', 'value is required for set_storage. For an empty one send "".');
    const maxChars = args.key ? 100_000 : 4000;
    const done = await runInPage(tabId, accessStorage, action, storeType, args.key || null, args.value ?? null, maxChars);
    if (!done) throw refusedStorage(storeType);
    if ('error' in done) throw new Error(done.error);
    if (!done.items) return done;
    const items = Object.fromEntries(Object.entries(done.items).map(([name, value]) => [name, redactValue(name, value).slice(0, maxChars)]));
    const truncated = Object.entries(done.truncated).filter(([name]) => items[name] !== REDACTED);
    return { ...done, items, truncated: truncated.length ? Object.fromEntries(truncated) : undefined };
  }

  if (action === 'export_state') {
    const [cookies, localData] = await Promise.all([
      chrome.cookies.getAll({ url: args.url || tabUrl }),
      runInPage(tabId, readLocalStorage),
    ]);
    if (!localData) throw refusedStorage('localStorage');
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
    const failedCookies: { name: string; error: string }[] = [];
    const isRedacted = (value: unknown) => value === '[REDACTED]';
    const cookies = (args.cookies || []) as Partial<chrome.cookies.Cookie & { url: string }>[];
    const entries = (args.localStorage || []) as [string, string][];
    for (const c of cookies) {
      if (isRedacted(c.value)) continue;
      const path = c.path || '/';
      const host = c.domain?.replace(/^\./, '');
      try {
        const created = await chrome.cookies.set({
          url: c.url || (host ? `${c.secure ? 'https:' : new URL(tabUrl).protocol}//${host}${path}` : tabUrl),
          name: c.name,
          value: c.value,
          path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          sameSite: c.sameSite,
          // A cookie of one host must not become a cookie of all its subdomains.
          domain: c.hostOnly ? undefined : c.domain,
          expirationDate: c.session ? undefined : c.expirationDate,
          partitionKey: c.partitionKey,
        });
        if (!created) throw new Error('Chrome did not take it');
        importedCookies++;
      } catch (err) {
        failedCookies.push({ name: String(c.name), error: (err as Error).message });
      }
    }
    const kept = entries.filter(([, value]) => !isRedacted(value));
    if (kept.length && !(await runInPage(tabId, writeLocalStorage, kept))) throw refusedStorage('localStorage');
    if (failedCookies.length && !importedCookies && !kept.length) {
      throw new Error(`No cookie was imported: ${failedCookies.map((c) => `${c.name}: ${c.error}`).join('; ')}`);
    }
    const skippedRedacted = [...cookies.filter((c) => isRedacted(c.value)).map((c) => c.name), ...entries.filter(([, value]) => isRedacted(value)).map(([key]) => key)];
    return {
      importedCookies,
      importedStorageCount: kept.length,
      ...(failedCookies.length ? { failedCookies } : {}),
      ...(skippedRedacted.length ? { skippedRedacted } : {}),
    };
  }

  throw new Error(`Unknown storage_manager action: ${action}`);
}

/** What the query has found only by a hidden value is left out: the answer would tell the value. */
async function foundWithoutSecrets<Item extends object>(items: Item[], query: string): Promise<{ items: Item[]; notChecked: number }> {
  if (items.length === 0) return { items: [], notChecked: 0 };
  const checked = await withoutAnySecret(items);
  if (!checked.checked) return { items: [], notChecked: items.length };
  const words = query ? query.toLowerCase().split(/\s+/) : [];
  const visible = (item: Item) =>
    (['title', 'url', 'filename'] as const)
      .map((key) => (item as Record<string, unknown>)[key])
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.split(REDACTED).join(' '))
      .join('\n')
      .toLowerCase();
  const kept = checked.result.filter((item, i) => {
    if (words.length === 0 || JSON.stringify(item) === JSON.stringify(items[i])) return true;
    const text = visible(item);
    return words.every((word) => text.includes(word));
  });
  return { items: kept, notChecked: 0 };
}

const uncheckedNote = (notChecked: number) =>
  notChecked
    ? {
        notChecked,
        note: `${notChecked} ${notChecked === 1 ? 'item was' : 'items were'} left out because a tab holding a value the person typed could not be checked right now.`,
      }
    : {};

export async function handleChromeContext(args: ToolArgs<'chrome_context'>) {
  const action = args.action || 'list_all_tabs';
  const query = String(args.query || '').trim();
  const limit = Math.min(100, Math.max(1, Number(args.limit || 30)));

  if (action === 'list_all_tabs') {
    const own = (await chrome.tabs.query({})).filter((t) => !isOwnWindow(t));
    // Before the search: what it finds would tell what is hidden.
    const perTab = await Promise.all(
      own.map(async (t) => ({
        tabId: t.id,
        windowId: t.windowId,
        groupId: t.groupId,
        active: Boolean(t.active),
        ...(await tabWithoutSecret(t.id as number, { title: t.title || '', url: t.url || '' })),
      }))
    );
    const checked = await withoutAnySecret(perTab);
    const tabs = checked.checked ? checked.result : query ? [] : await withoutResponsiveSecrets(perTab);
    const notChecked = !checked.checked && query ? perTab.length : 0;
    const filtered = query
      ? tabs.filter((t) => `${t.title}\n${t.url}`.split(REDACTED).join(' ').toLowerCase().includes(query.toLowerCase()))
      : tabs;
    return {
      totalTabs: perTab.length,
      tabs: filtered.slice(0, limit),
      ...uncheckedNote(notChecked),
    };
  }

  if (action === 'search_history') {
    const items = await chrome.history.search({
      text: query,
      maxResults: limit,
      startTime: typeof args.startTime === 'number' ? args.startTime : Date.now() - 7 * 24 * 3600 * 1000,
    });
    const visits = items.map((h) => ({
      title: h.title || '',
      url: h.url || '',
      visitCount: h.visitCount || 0,
      lastVisitTime: h.lastVisitTime ? new Date(h.lastVisitTime).toISOString() : '',
    }));
    const { items: found, notChecked } = await foundWithoutSecrets(visits, query);
    return { count: found.length, items: found, ...uncheckedNote(notChecked) };
  }

  if (action === 'search_bookmarks') {
    const items = query
      ? await chrome.bookmarks.search(query)
      : await chrome.bookmarks.getRecent(limit);
    const marks = items.slice(0, limit).map((b) => ({
      id: b.id,
      parentId: b.parentId,
      title: b.title || '',
      url: b.url || '',
    }));
    const { items: found, notChecked } = await foundWithoutSecrets(marks, query);
    return { count: found.length, bookmarks: found, ...uncheckedNote(notChecked) };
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
    const files = items.map((d) => ({
      id: d.id,
      filename: d.filename,
      url: d.url,
      state: d.state,
      fileSize: d.fileSize,
      startTime: d.startTime,
    }));
    const { items: found, notChecked } = await foundWithoutSecrets(files, query);
    return { count: found.length, downloads: found, ...uncheckedNote(notChecked) };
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
