import type { ToolArgs } from '../../../protocol/tools/index.ts';
import '../../shared/i18n.ts';
import { handleChromeContext } from '../audits-and-inspect.ts';
import { assertAllowed, type SessionCall } from '../dispatch.ts';
import { withoutAnySecret } from '../in-page.ts';
import { handleParallelExtract, handleSemanticTabSearch, handleWebSearch, searchAddress } from '../research-engine.ts';
import { cut } from '../security/classify.ts';
import type { ToolContext } from './context.ts';

const { t } = globalThis.NsmI18n;

/** The change a person is asked about, with the name of what it changes. Reading has the words of the rules. */
async function changeAsked({ action, title, url, bookmarkId = '', extensionId = 'self' }: ToolArgs<'chrome_context'>): Promise<string | undefined> {
  const named = (name = '', address = '') => [cut(name), address && `(${cut(address)})`].filter(Boolean).join(' ');
  if (action === 'add_bookmark') return t('ask_bookmark_add', { what: named(title, url) });
  if (action === 'delete_bookmark') {
    const raw = await chrome.bookmarks.get(bookmarkId).catch(() => []);
    const checked = await withoutAnySecret(raw);
    const [mark] = checked.checked ? checked.result : [];
    return t('ask_bookmark_delete', { what: named(mark?.title, mark?.url) || bookmarkId });
  }
  if (action !== 'reload_extension') return undefined;
  const isSelf = extensionId === 'self' || extensionId === chrome.runtime.id;
  const other = isSelf ? chrome.runtime.getManifest() : await chrome.management?.get(extensionId).catch(() => null);
  return t('ask_extension_reload', { what: cut(other?.name || extensionId) });
}

export class ResearchTools {
  constructor(private readonly ctx: ToolContext) {}

  async runWebSearch(args: ToolArgs<'web_search'>, { sessionId, call, note }: SessionCall) {
    note.about = `"${args.query}"`;
    await this.ctx.tabGroups.markRunning(sessionId);
    try {
      const perm = await this.ctx.permissions.checkToolPermission(
        sessionId,
        args.tabId || null,
        'web_search',
        (note.url = searchAddress(args)),
        args,
        { call, note }
      );
      assertAllowed(perm);
      return await handleWebSearch(this.ctx.tabGroups, this.ctx.permissions, call, args);
    } finally {
      this.ctx.tabGroups.scheduleIdle(sessionId);
    }
  }

  async runParallelExtract(args: ToolArgs<'parallel_extract'>, { sessionId, call, note }: SessionCall) {
    await this.ctx.tabGroups.markRunning(sessionId);
    try {
      const res = await handleParallelExtract(this.ctx.tabGroups, this.ctx.permissions, call, args);
      note.about = `(${res.succeeded} of ${res.totalRequested} pages)`;
      return res;
    } finally {
      this.ctx.tabGroups.scheduleIdle(sessionId);
    }
  }

  async runSemanticTabSearch(args: ToolArgs<'semantic_tab_search'>, { sessionId, call, note }: SessionCall) {
    if (args.scope === 'all_tabs') {
      const perm = await this.ctx.permissions.checkToolPermission(
        sessionId,
        null,
        'chrome_context',
        null,
        { action: 'list_all_tabs', query: args.query },
        { call, note, summary: t('ask_search_tabs') }
      );
      assertAllowed(perm);
    }
    return handleSemanticTabSearch(this.ctx.tabGroups, this.ctx.permissions, call, args);
  }

  async runChromeContext(args: ToolArgs<'chrome_context'>, { sessionId, startTs, call, note }: SessionCall) {
    const perm = await this.ctx.permissions.checkToolPermission(sessionId, null, 'chrome_context', null, args, { call, note, summary: await changeAsked(args) });
    assertAllowed(perm);
    const res = await handleChromeContext(args);
    this.ctx.traces.recordSpan({
      sessionId,
      tool: 'chrome_context',
      action: args.action,
      startTs,
      endTs: Date.now(),
      status: 'ok',
    });
    return res;
  }
}
