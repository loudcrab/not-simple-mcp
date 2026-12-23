import * as z from 'zod';
import { defineTool, freeObject, overwrite } from '../define.ts';

const cssPerPixel = z.number().describe(
  'cssPerPixel from the result of the screenshot the coordinates were read from: how many CSS pixels one of its pixels is. Required when a screenshot of the page is smaller than the page, and refused when it does not match. Send 1 with CSS pixels: boxes of read_page, x and y in other results.'
).optional();

export const find = defineTool({
  name: 'find',
  description:
    'Find elements matching natural language or keywords using local fuzzy+role scoring. No match → call read_page and pick the ref.',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    query: z.string(),
  },
});

export const smart_act = defineTool({
  name: 'smart_act',
  description:
    'Act on an element by its name in 1 step: "click Submit", "fill Search with mcp tools", "hover Profile". Every word of the name has to be on the element, and only one element may fit: otherwise nothing is done and the error lists the nearest ones. Supports includeSnapshot="diff" to return resulting DOM delta immediately.',
  scope: 'tab',
  risk: 'interact',
  params: {
    tabId: z.number(),
    instruction: z.string(),
    value: z.union([z.string(), z.boolean(), z.number()]).optional(),
    includeSnapshot: z.enum(['none', 'diff', 'interactive', 'all']).optional(),
  },
});

export const form_input = defineTool({
  name: 'form_input',
  description:
    'Fill a single form control (ref or selector + value) OR batch-fill an entire form in one call via fields: [{ ref?, selector?, query?, value }], with optional submitKey (e.g. "Enter"), submitRef, and includeSnapshot="diff".',
  scope: 'tab',
  risk: 'interact',
  params: {
    tabId: z.number(),
    ref: z.string().describe('Target [ref_N] for single-field input.').optional(),
    selector: z.string().describe('CSS selector alternative for single-field input.').optional(),
    value: z.union([z.string(), z.boolean(), z.number()]).optional(),
    fields: z.array(z.looseObject({
      ref: z.string().optional(),
      selector: z.string().optional(),
      query: z.string().optional(),
      value: z.union([z.string(), z.boolean(), z.number()]),
    })).describe(
      'Batch form fill array: [{ ref?: "ref_3", selector?: "#email", query?: "Email", value: "..." }].'
    ).optional(),
    submitRef: z.string().describe('Optional submit button [ref_N] to click after filling.').optional(),
    submitKey: z.string().describe('Optional key to press after filling (e.g. "Enter").').optional(),
    includeSnapshot: z.enum(['none', 'diff', 'interactive', 'all']).describe('Attach post-action DOM snapshot or diff directly in the response.').optional(),
  },
  hidden: {
    fields: z.array(z.looseObject({
    ref: z.string().optional(),
    selector: z.string().optional(),
    query: z.string().optional(),
    label: z.string().optional(),
    value: z.union([z.string(), z.boolean(), z.number()]),
    })).optional(),
  },
});

export const computer = defineTool({
  name: 'computer',
  description:
    'Execute CDP mouse clicks and long presses (with Shadow-piercing occlusion/hit-test verification), element-to-element Drag & Drop (start_ref -> ref), wheel scrolls, keyboard shortcuts, text typing, viewport screenshots, or 2x region zoom.',
  scope: 'tab',
  risk: ({ action }) =>
    ['screenshot', 'zoom', 'wait', 'scroll_to'].includes(String(action)) ? 'safe_read' : 'interact',
  params: {
    tabId: z.number(),
    action: z.enum([
      'left_click',
      'right_click',
      'double_click',
      'triple_click',
      'middle_click',
      'long_press',
      'hover',
      'left_click_drag',
      'scroll',
      'scroll_to',
      'type',
      'key',
      'wait',
      'screenshot',
      'zoom',
    ]),
    ref: z.string().describe('Target [ref_N] for clicks, hover, scroll_to, or drag drop target.').optional(),
    start_ref: z.string().describe('Source [ref_N] when action="left_click_drag" (ref-to-ref Drag & Drop).').optional(),
    coordinate: z.array(z.number()).describe('[x, y] in pixels of the screenshot, from the top left of the visible page. See cssPerPixel.').optional(),
    start_coordinate: z.array(z.number()).describe('Where a drag starts, as coordinate.').optional(),
    cssPerPixel,
    text: z.string().optional(),
    modifiers: z.string().optional(),
    scroll_direction: z.enum(['up', 'down', 'left', 'right']).optional(),
    scroll_amount: z.number().optional(),
    duration: z.number().describe('Seconds for wait (default: 1) or for holding long_press (default: 1, max: 10).').optional(),
    repeat: z.number().optional(),
    region: z.array(z.number()).describe('[x0, y0, x1, y1] for zoom, in pixels of the screenshot.').optional(),
    failOnOccluded: z.boolean().describe(
      'Throw ElementOccludedError instead of warning when target [ref_N] is covered by a modal/sticky layer.'
    ).optional(),
    skipHitTest: z.boolean().optional(),
    checkOcclusion: z.boolean().describe('Check for modal/overlay occlusion before clicking (default: true).').optional(),
    includeSnapshot: z.enum(['none', 'diff', 'interactive', 'all']).describe('Attach post-action DOM snapshot or diff directly in the response.').optional(),
    savePath: z.string().describe(
      'Optional local path to save screenshot/zoom PNG straight to disk without sending base64 into the model context.'
    ).optional(),
    overwrite,
    includeBase64: z.boolean().describe(
      'When savePath is set, also keep the base64 image block in the MCP response (default: false).'
    ).optional(),
  },
});

export const javascript_tool = defineTool({
  name: 'javascript_tool',
  description:
    'Execute JavaScript in page context via CDP Runtime.evaluate (supports await & top-level return, redacts sensitive keys/JWTs).',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    text: z.string(),
    maxChars: z.number().describe(
      'Max string chars returned before truncation (default: 120000, max: 500000).'
    ).optional(),
    maxItems: z.number().describe('Max elements returned per array (default: 1000, max: 10000).').optional(),
  },
});

export const upload_image = defineTool({
  name: 'upload_image',
  description:
    'Upload a previously captured screenshot (imageId) or base64 PNG to a file input or drop zone.',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    imageId: z.string().optional(),
    base64Data: z.string().optional(),
    ref: z.string().optional(),
    coordinate: z.array(z.number()).describe('[x, y] of the drop zone, in pixels of the screenshot.').optional(),
    cssPerPixel,
    filename: z.string().optional(),
  },
});

export const file_upload = defineTool({
  name: 'file_upload',
  description:
    'Read local files from disk and inject them via DataTransfer into <input type="file"> or a drop zone.',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    paths: z.array(z.string()),
    ref: z.string().optional(),
    coordinate: z.array(z.number()).describe('[x, y] of the drop zone, in pixels of the screenshot.').optional(),
    cssPerPixel,
  },
  hidden: {
    paths: z.array(z.string()).optional(),
    files: z.array(z.looseObject({ name: z.string(), mimeType: z.string().optional(), base64: z.string() })).optional(),
  },
});

export const browser_batch = defineTool({
  name: 'browser_batch',
  description:
    'Execute multiple tool steps sequentially in a single round-trip on tabId, waiting for loads between steps. A step may name another tab of the session.',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    steps: z.array(z.looseObject({
      tool: z.string(),
      tabId: z.number().describe('Another tab of the session for this step (default: the batch tabId).').optional(),
      arguments: freeObject().optional(),
    })),
    stopOnError: z.boolean().optional(),
    screenshotOnFailure: z.boolean().describe(
      'Automatically capture and attach a diagnostic screenshot when a batch step fails (default: true).'
    ).optional(),
  },
  hidden: {
    steps: z.array(z.looseObject({
    tool: z.string().optional(),
    name: z.string().optional(),
    tabId: z.number().optional(),
    arguments: freeObject().optional(),
    args: freeObject().optional(),
    })),
  },
});

export const handle_dialog = defineTool({
  name: 'handle_dialog',
  description:
    'Set auto-handling policy or inspect/respond to native alert(), confirm(), prompt(), or beforeunload dialogs.',
  scope: 'tab',
  risk: 'interact',
  params: {
    tabId: z.number(),
    action: z.enum(['set_policy', 'respond', 'get_last']).optional(),
    accept: z.boolean().optional(),
    promptText: z.string().optional(),
  },
});
