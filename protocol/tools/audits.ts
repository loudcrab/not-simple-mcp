import * as z from 'zod';
import { defineTool } from '../define.ts';

export const a11y_seo_audit = defineTool({
  name: 'a11y_seo_audit',
  description:
    'Run a comprehensive WCAG 2.1 Accessibility (contrast, alt text, ARIA/labels, headings, tap targets, duplicate IDs) + SEO audit, returning scored issues mapped to [ref_N].',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    maxIssues: z.number().optional(),
  },
});

export const performance_audit = defineTool({
  name: 'performance_audit',
  description:
    'Capture Web Vitals & automated Performance Insights (exact LCP culprit element & phase delays, CLS shifting elements, Long Animation Frames / Long Tasks >50ms, render-blocking resources, custom performance.measure tracks), or record CDP Tracing (start_trace / stop_trace).',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    action: z.enum(['snapshot', 'insights', 'start_trace', 'stop_trace']).optional(),
    includeInsights: z.boolean().describe('Include LCP/CLS/LoAF culprit breakdown (default: true).').optional(),
    categories: z.array(z.string()).optional(),
  },
});

export const inspect_element = defineTool({
  name: 'inspect_element',
  description:
    'Inspect an element by ref_N, CSS selector, or currently selected $0 node in F12 DevTools Elements (fromDevTools=true): returns React/Vue/Svelte component stack + source file (with line:col when the page has it, sourceNote says why not) + props/MobX stores, full CDP CSS cascade with [overloaded] rules & resolved var(--token) values, box model, and attributes.',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    ref: z.string().optional(),
    selector: z.string().optional(),
    fromDevTools: z.boolean().describe(
      'Inspect the $0 element currently selected by the developer in F12 Elements.'
    ).optional(),
    includeFramework: z.boolean().describe(
      'Include React/Vue/Svelte component source & props/MobX (default: true).'
    ).optional(),
    includeCascade: z.boolean().describe(
      'Include CDP CSS cascade, overloaded rules & resolved CSS variables (default: true).'
    ).optional(),
    includeCssCascade: z.boolean().describe('Alias for includeCascade.').optional(),
  },
});

export const page_annotate = defineTool({
  name: 'page_annotate',
  description:
    'Render Set-of-Mark [1][2] badges (show / clear), launch interactive Multi-Sticker Visual Feedback mode where the user pins multiple UI notes mapped to [ref_N] & React files (start_stickers / list_stickers / resolve_sticker / clear_stickers), or freeze/unfreeze CSS & Web Animations for deterministic screenshots.',
  scope: 'tab',
  risk: 'safe_read',
  waitsForUser: ({ action, waitForDone }) => action === 'start_stickers' && waitForDone !== false,
  params: {
    tabId: z.number(),
    action: z.enum([
      'show',
      'clear',
      'start_stickers',
      'list_stickers',
      'resolve_sticker',
      'clear_stickers',
      'freeze_animations',
      'unfreeze_animations',
    ]).optional(),
    maxBadges: z.number().optional(),
    prompt: z.string().describe('Toolbar prompt when action="start_stickers".').optional(),
    waitForDone: z.boolean().describe('Wait until user clicks Done in sticker mode (default: true).').optional(),
    freezeAnimations: z.boolean().describe('Freeze animations while placing stickers.').optional(),
    timeoutSec: z.number().optional(),
    stickerId: z.string().describe('Sticker ID or 1-based index for resolve_sticker.').optional(),
    resolutionNote: z.string().describe('Resolution summary attached when resolving a sticker.').optional(),
    status: z.enum(['open', 'resolved']).optional(),
  },
  hidden: {
    index: z.number().optional(),
    note: z.string().optional(),
  },
});
