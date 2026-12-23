import * as z from 'zod';
import { defineTool, freeObject } from '../define.ts';

export const read_console_messages = defineTool({
  name: 'read_console_messages',
  description:
    'Read buffered console messages, CDP logpoint outputs, and uncaught exceptions captured via CDP.',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    pattern: z.string().optional(),
    onlyErrors: z.boolean().optional(),
    clear: z.boolean().optional(),
    preserveLog: z.boolean().describe('Keep console & network logs across cross-domain navigations/redirects.').optional(),
    limit: z.number().optional(),
  },
});

export const read_network_requests = defineTool({
  name: 'read_network_requests',
  description:
    'Read captured HTTP requests/responses via CDP, or export a full HAR 1.2 archive (format="har").',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    urlPattern: z.string().describe('Part of the address, found anywhere in it and in any case; * stands for any characters ("*.js" also finds data.json).').optional(),
    format: z.enum(['list', 'har']).optional(),
    clear: z.boolean().optional(),
    preserveLog: z.boolean().describe('Keep network waterfall across cross-domain redirects.').optional(),
    limit: z.number().describe('The last so many requests (default: 100, for format="har" all of them).').optional(),
  },
});

export const read_network_body = defineTool({
  name: 'read_network_body',
  description:
    'Fetch full request headers, POST data, response headers, and response body for a requestId from read_network_requests.',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    requestId: z.string(),
    maxChars: z.number().describe('Limit for the response body and for the POST data, each (default: 25000).').optional(),
  },
  hidden: {
    max_chars: z.number().optional(),
  },
});

export const network_intercept = defineTool({
  name: 'network_intercept',
  description:
    'Live CDP Fetch & Network header interceptor: mock API responses (fulfill), abort requests, modify per-route headers (of several routes for one request the last added one answers), or set persistent extra HTTP headers on all requests (set_extra_headers + optional W3C OpenTelemetry traceparent injection). Holds only for pages of the site the tab shows when you set it: open the page first.',
  scope: 'tab',
  risk: 'interact',
  harmless: ['list', 'remove', 'clear', 'clear_extra_headers'],
  params: {
    tabId: z.number(),
    action: z.enum([
      'add',
      'mock',
      'block',
      'list',
      'remove',
      'clear',
      'set_extra_headers',
      'clear_extra_headers',
    ]).optional(),
    urlPattern: z.string().describe('Glob URL pattern (e.g., "*api/users*").').optional(),
    method: z.string().optional(),
    routeAction: z.enum(['fulfill', 'abort', 'modify_headers']).optional(),
    status: z.number().optional(),
    headers: freeObject().optional(),
    extraHeaders: freeObject().describe('Alias for headers when action="set_extra_headers".').optional(),
    injectTraceparent: z.boolean().describe(
      'Auto-generate and attach a W3C OpenTelemetry traceparent header when action="set_extra_headers".'
    ).optional(),
    body: z.union([z.string(), freeObject()]).optional(),
    errorReason: z.enum(['Failed', 'Aborted', 'TimedOut', 'AccessDenied', 'BlockedByClient']).optional(),
    delayMs: z.number().describe('Wait this long before the answer, at most 10 seconds (10000).').optional(),
    routeId: z.string().optional(),
  },
  hidden: {
    body: z.unknown().optional(),
  },
});
