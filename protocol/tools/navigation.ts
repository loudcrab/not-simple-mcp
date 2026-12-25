import * as z from 'zod';
import { defineTool } from '../define.ts';

export const navigate = defineTool({
  name: 'navigate',
  description:
    'Navigate a session tab to a URL, "back", "forward", or "reload" (supports ignoreCache hard reload, pre-SPA initScript injection via CDP addScriptToEvaluateOnNewDocument, beforeunload protection, download detection, and COOP relaxation).',
  scope: 'tab',
  risk: 'interact',
  params: {
    tabId: z.number().describe(
      "Default: the session's only tab, or a new one. Required when the session has several tabs."
    ).optional(),
    url: z.string().describe('Destination URL, "back", "forward", or "reload".').optional(),
    reload: z.boolean().describe('Reload current page when url is omitted or "reload".').optional(),
    ignoreCache: z.boolean().describe('Hard reload bypassing browser HTTP cache.').optional(),
    initScript: z.string().describe(
      'JavaScript executed before any page script on new document loads of the site you navigate to, and of no other (e.g. feature flags, localStorage, mock Date). Put globals on window: top-level const and let stay inside it.'
    ).optional(),
    clearInitScripts: z.boolean().describe('Remove previously registered initScripts on this tab.').optional(),
    force: z.boolean().optional(),
    relaxCoop: z.boolean().describe(
      'Relax Cross-Origin-Opener-Policy via session DNR rules to preserve window.opener across SSO popups.'
    ).optional(),
  },
});

export const wait_for = defineTool({
  name: 'wait_for',
  description:
    'Wait deterministically until a CSS selector reaches a state, text appears, URL matches, or CDP network becomes idle.',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    selector: z.string().optional(),
    state: z.enum(['visible', 'attached', 'hidden']).optional(),
    text: z.string().optional(),
    urlPattern: z.string().describe('Part of the address, found anywhere in it and in any case; * stands for any characters.').optional(),
    networkIdle: z.boolean().optional(),
    idleMs: z.number().optional(),
    timeoutMs: z.number().optional(),
  },
});
