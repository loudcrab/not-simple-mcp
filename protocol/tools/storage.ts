import * as z from 'zod';
import { defineTool, freeObject } from '../define.ts';

export const storage_manager = defineTool({
  name: 'storage_manager',
  description:
    'Read, set, delete, export or import cookies, localStorage, and sessionStorage (redacts auth secrets unless includeSecrets=true).',
  scope: 'tab',
  risk: 'interact',
  params: {
    tabId: z.number(),
    action: z.enum([
      'get_cookies',
      'set_cookie',
      'delete_cookie',
      'get_storage',
      'set_storage',
      'remove_storage',
      'clear_storage',
      'export_state',
      'import_state',
    ]),
    storageType: z.enum(['local', 'session']).optional(),
    url: z.string().optional(),
    name: z.string().optional(),
    key: z.string().describe('For get_storage: this key alone, up to 100000 characters of it. Without it every value is cut at 4000; "truncated" has the full length of each cut one.').optional(),
    value: z.string().optional(),
    includeSecrets: z.boolean().optional(),
    cookies: z.array(freeObject()).optional(),
    localStorage: z.array(z.array(z.string())).optional(),
  },
  hidden: {
    localStorage: z.array(z.array(z.unknown())).optional(),
    value: z.union([z.string(), z.number(), z.boolean()]).optional(),
    domain: z.string().optional(),
    path: z.string().optional(),
    secure: z.boolean().optional(),
    httpOnly: z.boolean().optional(),
    expirationDate: z.number().optional(),
  },
});

/** Published as required; the handler has a default. */
const contextAction = z.enum([
  'list_all_tabs',
  'search_history',
  'search_bookmarks',
  'add_bookmark',
  'delete_bookmark',
  'search_downloads',
  'list_extensions',
  'reload_extension',
]);

export const chrome_context = defineTool({
  name: 'chrome_context',
  description:
    'Inspect browser-wide workspace context: list all open tabs, search browsing history, search/add/delete bookmarks, check downloads, or list/reload unpacked dev Chrome extensions.',
  scope: 'session',
  risk: 'interact',
  harmless: ['list_all_tabs', 'search_history', 'search_bookmarks', 'search_downloads', 'list_extensions'],
  params: {
    action: contextAction,
    query: z.string().optional(),
    title: z.string().optional(),
    url: z.string().optional(),
    bookmarkId: z.string().optional(),
    extensionId: z.string().describe('Extension ID or "self" for reload_extension.').optional(),
    unpackedOnly: z.boolean().optional(),
    limit: z.number().optional(),
    startTime: z.number().describe('search_history: visits since this moment, in ms since 1970 (default: the last 7 days).').optional(),
  },
  hidden: {
    action: contextAction.optional(),
    parentId: z.string().optional(),
  },
});
