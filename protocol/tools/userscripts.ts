import * as z from 'zod';
import { defineTool, freeObject, overwrite } from '../define.ts';

/** Published as required; the handler has a default. */
const userscriptAction = z.enum([
  'create',
  'update',
  'list',
  'get',
  'toggle',
  'delete',
  'run_now',
  'export_userjs',
  'check_api',
]);

export const userscript_manager = defineTool({
  name: 'userscript_manager',
  description:
    'Persistent MCP & QA Automation Userscripts manager (.user.js / GM_* API): create, update, toggle (enable/disable), list, test-run (run_now), export (.user.js), or delete persistent developer automation scripts (with // ==UserScript== header & GM_* APIs), Custom CSS overrides, and Declarative DOM test rules that automatically execute on matching URLs.',
  scope: 'session',
  risk: 'interact',
  harmless: ['list', 'get', 'export_userjs', 'check_api'],
  params: {
    action: userscriptAction,
    scriptId: z.string().describe('Userscript ID (us_...) or exact name.').optional(),
    name: z.string().describe('Human-readable script name.').optional(),
    description: z.string().optional(),
    matches: z.array(z.string()).describe(
      'Chrome match patterns (e.g. ["*://*.example.com/*", "https://portal.local/*"]).'
    ).optional(),
    excludes: z.array(z.string()).optional(),
    excludeMatches: z.array(z.string()).describe('Alias for excludes (@exclude patterns).').optional(),
    runAt: z.enum(['document_start', 'document_end', 'document_idle']).optional(),
    world: z.enum(['USER_SCRIPT', 'MAIN']).describe(
      'USER_SCRIPT (isolated world with full GM_* APIs) or MAIN (direct page window access).'
    ).optional(),
    code: z.string().describe('Full JavaScript or standard // ==UserScript== (.user.js) source code.').optional(),
    js: z.string().describe('Alias for code (JavaScript body).').optional(),
    css: z.string().describe('Persistent Custom CSS injected automatically on matching pages.').optional(),
    rules: z.array(freeObject()).describe(
      'Declarative DOM/Storage rules [{ type: "hide"|"remove"|"click"|"fill"|"setText"|"setAttr"|"addClass"|"setStorage", selector?, value?, attr?, key?, persist? }].'
    ).optional(),
    enabled: z.boolean().describe('Enable or disable the userscript.').optional(),
    applyToOpenTabs: z.boolean().describe(
      'Immediately apply CSS & DOM rules to already-open matching tabs (default: true).'
    ).optional(),
    tabId: z.number().describe(
      'Required for action="run_now"; optional for action="list" to check current tab matches.'
    ).optional(),
    url: z.string().describe('Optional URL to test match patterns against during action="list".').optional(),
    savePath: z.string().describe('Optional local path to save exported .user.js file.').optional(),
    overwrite,
  },
  hidden: {
    action: userscriptAction.optional(),
    runAt: z.string().optional(),
    world: z.string().optional(),
    id: z.string().optional(),
    namespace: z.string().optional(),
    version: z.string().optional(),
    allFrames: z.boolean().optional(),
  },
});
