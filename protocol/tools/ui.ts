import * as z from 'zod';
import { defineTool, freeObject, overwrite } from '../define.ts';

/** Published as required; the handler has a default. */
const overlayAction = z.enum(['ask', 'handoff', 'mock_switcher', 'progress', 'get_state', 'dismiss']);

const overlayField = (option: z.ZodType) =>
  z.looseObject({
    id: z.string(),
    type: z.enum(['buttons', 'radio', 'checkbox', 'select', 'text', 'textarea', 'number']),
    label: z.string().optional(),
    placeholder: z.string().optional(),
    defaultValue: z.unknown().optional(),
    required: z.boolean().optional(),
    options: z.array(option).optional(),
  });

export const tab_ui_overlay = defineTool({
  name: 'tab_ui_overlay',
  description:
    'Opt-in interactive in-tab UI overlays inside a closed Shadow DOM (must be enabled by user in extension settings; never auto-bypasses CAPTCHAs). Supports: ask (choice/form card to branch workflow), handoff (non-blocking Human Handoff bar for manual login/2FA/verification), mock_switcher (floating QA network_intercept preset dock), progress (step tracker with Pause/Skip/Cancel), get_state, and dismiss.',
  scope: 'tab',
  risk: 'safe_read',
  waitsForUser: () => true,
  params: {
    tabId: z.number(),
    action: overlayAction,
    title: z.string().optional(),
    description: z.string().optional(),
    instructions: z.string().optional(),
    fields: z.array(overlayField(z.union([z.string(), z.number(), freeObject()]))).optional(),
    submitLabel: z.string().optional(),
    cancelLabel: z.string().optional(),
    continueLabel: z.string().optional(),
    position: z.enum(['center', 'top-right', 'bottom-right']).optional(),
    focusTab: z.boolean().optional(),
    timeoutSec: z.number().describe('Wait timeout in seconds (10-600, default 300).').optional(),
    urlPattern: z.string().describe('Default URL glob for QA mock switcher presets.').optional(),
    presets: z.array(freeObject()).describe('Custom QA mock presets [{ id, label, description?, routes: [...] }].').optional(),
    applyPresetId: z.string().optional(),
    autoReload: z.boolean().optional(),
    blocking: z.boolean().optional(),
    resolveOnSelect: z.boolean().optional(),
    steps: z.array(freeObject()).optional(),
    message: z.string().optional(),
    allowPause: z.boolean().optional(),
    allowSkip: z.boolean().optional(),
    allowCancel: z.boolean().optional(),
    waitWhilePaused: z.boolean().optional(),
    target: z.enum(['ask', 'handoff', 'mock_switcher', 'progress', 'all']).optional(),
  },
  hidden: {
    action: overlayAction.optional(),
    fields: z.array(overlayField(z.unknown())).optional(),
  },
});

export const pick_from_page = defineTool({
  name: 'pick_from_page',
  description:
    'Interactive human-in-the-loop visual picker: let the user click a DOM element (mode="element", piercing Shadow DOM and returning [ref_N], CSS selector, styles & cropped PNG), drag-select a screenshot area (mode="region"), or fetch the latest user pick from Context Menu / Side Panel (mode="get_last").',
  scope: 'tab',
  risk: 'safe_read',
  waitsForUser: () => true,
  params: {
    mode: z.enum(['element', 'region', 'get_last']).describe('Picker mode (default: element).').optional(),
    tabId: z.number().describe(
      'Tab of the session; may be left out when it has only one. To let the user pick on a page of their own, get that tab with request_user_tab first.'
    ).optional(),
    prompt: z.string().describe('Instruction banner displayed at the top of the page during selection.').optional(),
    includeCrop: z.boolean().describe('Include 2x cropped PNG of the picked element (default: true).').optional(),
    timeoutSec: z.number().describe('Wait timeout in seconds (default: 180).').optional(),
    savePath: z.string().describe(
      'Optional local disk path to save the cropped PNG without keeping base64 in model context.'
    ).optional(),
    overwrite,
    includeBase64: z.boolean().optional(),
  },
});

export const protected_input = defineTool({
  name: 'protected_input',
  description:
    'Let the person type a password, a one-time code or another secret into a field of the page (ref or selector). A window of the browser shows the address of the site and puts the value straight into the field: you never see it, you only learn that the field is filled. Then press the sign-in button yourself. While the page holds the value, tools that run your code or read raw data do not work on that site, and it has to be a page where your code has not run: reload it first or afterwards.',
  scope: 'tab',
  risk: 'safe_read',
  waitsForUser: () => true,
  pageContent: false,
  params: {
    tabId: z.number(),
    ref: z.string().optional(),
    selector: z.string().optional(),
  },
});

export const execute_page_tool = defineTool({
  name: 'execute_page_tool',
  description:
    'Discover (action="list") or invoke (action="call") structured WebMCP tools exposed directly by a web application via navigator.modelContext, window.__webMcpTools, window.__mcpTools, or <script type="application/mcp+json">.',
  scope: 'tab',
  risk: 'acts_on_page',
  harmless: ['list'],
  params: {
    tabId: z.number(),
    action: z.enum(['list', 'call']).optional(),
    toolName: z.string().describe('Page-exposed tool name when action="call".').optional(),
    arguments: freeObject().describe('Arguments passed to the WebMCP page tool.').optional(),
  },
});

export const update_plan = defineTool({
  name: 'update_plan',
  description:
    'Present a multi-domain browsing plan (domains + approach) to the user for upfront approval, pre-authorizing those domains for the session and preventing Domain Transition pauses across them.',
  scope: 'session',
  risk: 'safe_read',
  pageContent: false,
  params: {
    domains: z.array(z.string()).describe('List of domains the session plans to visit.'),
    approach: z.string().describe('Concise summary of the planned browser actions.'),
    tabId: z.number().optional(),
  },
  hidden: {
    domains: z.array(z.string()).optional(),
    approach: z.string().optional(),
  },
});
