import * as z from 'zod';
import { defineTool } from '../define.ts';

export const tabs_context_mcp = defineTool({
  name: 'tabs_context_mcp',
  description:
    'Get tabs in the current MCP session tab group, or create an isolated color-coded Tab Group (or isolated window). Always call this or tabs_create_mcp first.',
  scope: 'session',
  risk: 'safe_read',
  params: {
    createIfEmpty: z.boolean().describe('Create a new tab group if none exists (default: true).').optional(),
    displayName: z.string().describe('Title for the Chrome tab group / agent name.').optional(),
    color: z.enum(['blue', 'cyan', 'purple', 'green', 'orange', 'red', 'pink', 'grey']).optional(),
    lifecycle: z.enum(['auto', 'ephemeral', 'keep']).describe(
      'auto (collapse/timeout cleanup), ephemeral (auto-close immediately on finish), keep (pin with 📌).'
    ).optional(),
    isolatedWindow: z.boolean().describe('Spawn a dedicated background Chrome window for this agent.').optional(),
  },
});

export const tabs_create_mcp = defineTool({
  name: 'tabs_create_mcp',
  description:
    'Create a new tab inside the current isolated session Tab Group.',
  scope: 'session',
  risk: 'safe_read',
  params: {
    url: z.string().describe('Initial URL (default: about:blank).').optional(),
    active: z.boolean().describe('Focus tab in window (default: false).').optional(),
    displayName: z.string().optional(),
    color: z.enum(['blue', 'cyan', 'purple', 'green', 'orange', 'red', 'pink', 'grey']).optional(),
    lifecycle: z.enum(['auto', 'ephemeral', 'keep']).optional(),
    isolatedWindow: z.boolean().optional(),
  },
});

/** Published as required; the handler has a default. */
const groupAction = z.enum([
  'update_group',
  'adopt_tab',
  'close_tabs',
  'complete',
  'close_group',
  'present_result',
  'set_lifecycle',
  'cleanup_completed',
]);

export const tabs_manage_mcp = defineTool({
  name: 'tabs_manage_mcp',
  description:
    'Manage the session Tab Group: rename, recolor, collapse/expand, adopt a user tab, close tabs, close the entire group (close_group), pin & show result to user (present_result 📌), change lifecycle, or cleanup all non-pinned completed groups (cleanup_completed).',
  scope: 'session',
  risk: 'safe_read',
  params: {
    action: groupAction,
    title: z.string().optional(),
    color: z.enum(['blue', 'cyan', 'purple', 'green', 'orange', 'red', 'pink', 'grey']).optional(),
    collapsed: z.boolean().optional(),
    lifecycle: z.enum(['auto', 'ephemeral', 'keep']).optional(),
    status: z.enum(['idle', 'running', 'waiting', 'completed']).optional(),
    tabId: z.number().optional(),
    tabIds: z.array(z.number()).optional(),
    forceCloseShared: z.boolean().describe(
      'Explicitly allow closing a user-shared tab granted via request_user_tab (default: false).'
    ).optional(),
    focusWindow: z.boolean().describe('Bring Chrome window forward during present_result.').optional(),
  },
  hidden: {
    action: groupAction.optional(),
  },
});

export const request_user_tab = defineTool({
  name: 'request_user_tab',
  description:
    'Ask the user via an in-page Top/Bottom banner ("Share Tab / Decline") to share an already-open tab outside the agent Tab Group. Granted tabs are marked shared=true and protected from automatic closing.',
  scope: 'session',
  risk: 'safe_read',
  waitsForUser: () => true,
  params: {
    tabId: z.number().describe(
      'Optional specific tabId to request (default: the tab that matches the hint, else the one the user has in front).'
    ).optional(),
    hint: z.string().describe('Reason or URL/title keyword shown to the user in the share prompt.').optional(),
    position: z.enum(['top', 'bottom']).describe('Initial banner position (default: top).').optional(),
    adoptIntoGroup: z.boolean().describe('Also move tab into the visual session Tab Group (default: false).').optional(),
    timeoutSec: z.number().describe('Prompt timeout in seconds (default: 120).').optional(),
  },
});

export const resize_window = defineTool({
  name: 'resize_window',
  description:
    'Resize the Chrome window containing tabId.',
  scope: 'tab',
  risk: 'interact',
  pageContent: false,
  params: {
    tabId: z.number(),
    width: z.number(),
    height: z.number(),
  },
});

export const browser_targets = defineTool({
  name: 'browser_targets',
  description:
    'Manage multiple simultaneously connected Chrome/Edge/Brave browser profiles on Hub :18991: list connected browsers, select the target browser profile for this session, or rename a browser label (e.g. "Work Chrome", "Personal"). Any tool also accepts an optional browserId argument.',
  scope: 'hub',
  risk: 'safe_read',
  pageContent: false,
  params: {
    action: z.enum(['list', 'select', 'rename']).optional(),
    browserId: z.string().describe('Target browserId or label substring.').optional(),
    label: z.string().describe(
      'New human-readable browser label (for rename) or search query (for select).'
    ).optional(),
    setDefault: z.boolean().describe('Also make the selected browser the Hub default.').optional(),
  },
});
