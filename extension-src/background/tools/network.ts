import type { ToolArgs } from '../../../protocol/tools/index.ts';
import type { ToolContext } from './context.ts';

export class NetworkTools {
  constructor(private readonly ctx: ToolContext) {}

  async handleReadConsole(tabId: number, args: ToolArgs<'read_console_messages'>) {
    const messages = this.ctx.cdp.getConsoleMessages(tabId, {
      pattern: args.pattern,
      onlyErrors: Boolean(args.onlyErrors),
      clear: Boolean(args.clear),
      preserveLog: args.preserveLog,
      limit: Number(args.limit || 100),
    });
    return { tabId, count: messages.length, messages };
  }

  async handleReadNetwork(tabId: number, args: ToolArgs<'read_network_requests'>) {
    if (args.format === 'har') {
      return { tabId, format: 'har', har: this.ctx.cdp.exportHar(tabId, { urlPattern: args.urlPattern }) };
    }
    const requests = this.ctx.cdp.getNetworkRequests(tabId, {
      urlPattern: args.urlPattern,
      clear: Boolean(args.clear),
      preserveLog: args.preserveLog,
      limit: Number(args.limit || 100),
    });
    return { tabId, count: requests.length, requests };
  }

  readNetworkBody(tabId: number, args: ToolArgs<'read_network_body'>) {
    return this.ctx.cdp.getNetworkResponseBody(tabId, args.requestId, {
      maxChars: Number(args.maxChars || args.max_chars || 25000),
    });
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
      return {
        tabId,
        routes: this.ctx.cdp.listNetworkRoutes(tabId),
        extraHeaders: this.ctx.cdp.extraHttpHeaders?.get(tabId) || undefined,
      };
    }
    if (action === 'remove' || action === 'clear') {
      return this.ctx.cdp.removeNetworkRoute(tabId, action === 'clear' ? null : args.routeId);
    }
    throw new Error(`Unknown network_intercept action: ${action}`);
  }
}
