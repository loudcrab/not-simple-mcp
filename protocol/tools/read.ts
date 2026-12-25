import * as z from 'zod';
import { defineTool, freeObject } from '../define.ts';

export const extract_markdown = defineTool({
  name: 'extract_markdown',
  description:
    'Extract clean Readability-style Markdown, metadata/JSON-LD, HTML tables, links, selection text, or CSS selector fields from an open page (reduces tokens vs raw HTML).',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    mode: z.enum(['markdown', 'text', 'links', 'tables', 'metadata', 'all']).optional(),
    max_chars: z.number().optional(),
    linkPattern: z.string().optional(),
    cssSelectors: freeObject().optional(),
  },
  hidden: {
    maxChars: z.number().optional(),
  },
});

export const semantic_tab_search = defineTool({
  name: 'semantic_tab_search',
  description:
    'Search across tabs (by title, URL, headings and the first 6000 characters of the page text) to quickly locate an already opened tab.',
  scope: 'session',
  risk: 'safe_read',
  params: {
    query: z.string(),
    scope: z.enum(['session', 'all_tabs']).describe('Search current session group (default) or all open Chrome tabs.').optional(),
    limit: z.number().optional(),
  },
});

export const read_page = defineTool({
  name: 'read_page',
  description:
    'Build an accessibility tree (piercing open Shadow DOM roots, closed ones of custom elements the page has defined, and <slot> elements) with stable [ref_N] identifiers, optional bounding boxes, and token-saving DOM Snapshot Diffing (diff=true returns only +added / ~changed / -removed elements since previous read). Redacts passwords/cards.',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    filter: z.enum(['all', 'interactive']).optional(),
    mode: z.enum(['full', 'diff']).describe('Return full tree or compact delta since previous read_page.').optional(),
    diff: z.boolean().describe(
      'Shortcut for mode="diff" (returns only changed/added/removed [ref_N] lines).'
    ).optional(),
    depth: z.number().optional(),
    max_chars: z.number().optional(),
    ref_id: z.string().optional(),
    boxes: z.boolean().describe('Include @(x,y,w,h) bounding box per element, in CSS pixels.').optional(),
  },
});

export const get_page_text = defineTool({
  name: 'get_page_text',
  description:
    'Extract clean visible article/main innerText from a page.',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    max_chars: z.number().optional(),
  },
});
