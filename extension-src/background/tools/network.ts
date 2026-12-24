import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { NsmError } from '../../../protocol/errors.ts';
import { isRedirect, type NetworkEntry } from '../cdp/page-log.ts';
import { redactHeaders } from '../cdp/secrets.ts';
import type { ToolContext } from './context.ts';

/** The longer the list, the less of one long address, header or body is in it. */
function brief(requests: NetworkEntry[]) {
  const room = Math.max(500, Math.floor(50_000 / requests.length));
  const cut = (text: string) => (text.length > room ? `${text.slice(0, room)}...[cut in the list, see read_network_body]` : text);
  const cutAll = (headers: Record<string, string>) => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, cut(value)]));
  return requests.map((r) =>
    // Nothing else has the rest of it.
    isRedirect(r)
      ? r
      : { ...r, url: cut(r.url), requestHeaders: cutAll(r.requestHeaders), responseHeaders: cutAll(r.responseHeaders), postData: r.postData && cut(r.postData) }
  );
}

export class NetworkTools {
  constructor(private readonly ctx: ToolContext) {}

  async handleReadConsole(tabId: number, args: ToolArgs<'read_console_messages'>, sessionId = 'default') {
    const recording = await this.ctx.cdp.startRecording(tabId);
    const { messages, ...about } = this.ctx.cdp.getConsoleMessages(tabId, {
      pattern: args.pattern,
      onlyErrors: Boolean(args.onlyErrors),
      clear: Boolean(args.clear),
      preserveLog: args.preserveLog,
      limit: Number(args.limit || 100),
    }, sessionId);
    return { tabId, ...about, ...recording, messages };
  }

  async handleReadNetwork(tabId: number, args: ToolArgs<'read_network_requests'>, sessionId = 'default') {
    const recording = await this.ctx.cdp.startRecording(tabId);
    if (args.format === 'har') {
      return { tabId, format: 'har', ...recording, ...this.ctx.cdp.exportHar(tabId, args, sessionId) };
    }
    const { requests, ...about } = this.ctx.cdp.getNetworkRequests(tabId, {
      urlPattern: args.urlPattern,
      clear: Boolean(args.clear),
      preserveLog: args.preserveLog,
      limit: Number(args.limit || 100),
    }, sessionId);
    return { tabId, ...about, ...recording, requests: brief(requests) };
  }

  readNetworkBody(tabId: number, args: ToolArgs<'read_network_body'>, sessionId = 'default') {
    return this.ctx.cdp.getNetworkResponseBody(tabId, args.requestId, {
      maxChars: Number(args.maxChars || args.max_chars || 25000),
    }, sessionId);
  }

  async handleNetworkIntercept(tabId: number, args: ToolArgs<'network_intercept'>) {
    const action = args.action || 'list';
    if (action === 'set_extra_headers') {
      return this.ctx.cdp.setExtraHttpHeaders(tabId, args.headers || args.extraHeaders || {}, {
        injectTraceparent: Boolean(args.injectTraceparent),
      });
    }
    if (action === 'clear_extra_headers') {
      return this.ctx.cdp.setExtraHttpHeaders(tabId, {});
    }
    if (action === 'add' || action === 'mock' || action === 'block') {
      return this.ctx.cdp.addNetworkRoute(tabId, {
        ...args,
        routeAction: action === 'block' ? 'abort' : args.routeAction || 'fulfill',
      });
    }
    if (action === 'list') {
      const extra = this.ctx.cdp.extraHttpHeaders.get(tabId);
      return {
        tabId,
        routes: this.ctx.cdp.listNetworkRoutes(tabId),
        ...(extra ? { extraHeaders: redactHeaders(extra.headers), extraHeadersSite: extra.site, extraHeadersRefused: extra.refused } : {}),
      };
    }
    if (action === 'remove' || action === 'clear') {
      if (action === 'remove' && !args.routeId) {
        throw new NsmError('INVALID_ARGS', 'routeId is required for remove; action "clear" removes every route of the tab');
      }
      return this.ctx.cdp.removeNetworkRoute(tabId, action === 'clear' ? null : args.routeId);
    }
    throw new Error(`Unknown network_intercept action: ${action}`);
  }
}
