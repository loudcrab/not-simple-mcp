import * as z from 'zod';
import { defineTool, freeObject } from '../define.ts';

export const web_search = defineTool({
  name: 'web_search',
  description:
    'Turbo web search across 11 engines (google, duckduckgo, bing, yandex, github, npm, stackoverflow, youtube, reddit, wikipedia, custom) inside the user Chrome. Optionally auto-opens and extracts Markdown from the top N results (openTopN) in parallel and cleans up temporary search tabs.',
  scope: 'session',
  risk: 'safe_read',
  params: {
    query: z.string().describe('Search query string.'),
    engine: z.enum([
      'duckduckgo',
      'google',
      'bing',
      'yandex',
      'github',
      'npm',
      'stackoverflow',
      'youtube',
      'reddit',
      'wikipedia',
      'custom',
    ]).optional(),
    customUrlTemplate: z.string().describe('Custom URL template containing {query} when engine="custom".').optional(),
    maxResults: z.number().describe('Max SERP links to return (default: 10, max: 20).').optional(),
    openTopN: z.number().describe(
      'Automatically open top N results in parallel and extract Markdown (0-5).'
    ).optional(),
    extractMode: z.enum(['markdown', 'text', 'links', 'tables', 'metadata', 'all']).optional(),
    closeAfter: z.boolean().describe('Close temporary search tab after parsing (default: true).').optional(),
    tabId: z.number().describe('Optional existing session tabId to reuse.').optional(),
  },
  hidden: {
    engine: z.string().optional(),
    displayName: z.string().optional(),
    lifecycle: z.enum(['auto', 'ephemeral', 'keep']).optional(),
    active: z.boolean().optional(),
    maxCharsPerPage: z.number().optional(),
  },
});

export const parallel_extract = defineTool({
  name: 'parallel_extract',
  description:
    'Open 2-8 URLs concurrently in background tabs (with bounded concurrency) and extract clean Markdown, metadata, links, tables, or CSS selector fields, then auto-close temporary tabs.',
  scope: 'session',
  risk: 'safe_read',
  params: {
    urls: z.array(z.string()).describe('1-8 URLs to fetch in parallel.'),
    mode: z.enum(['markdown', 'text', 'links', 'tables', 'metadata', 'all']).optional(),
    concurrency: z.number().describe('Parallel workers (1-5, default: 3).').optional(),
    maxCharsPerPage: z.number().optional(),
    timeoutMs: z.number().optional(),
    closeAfter: z.boolean().describe('Close temporary tabs after extraction (default: true).').optional(),
    cssSelectors: freeObject().describe('Optional { fieldName: "css selector" } extraction map.').optional(),
  },
  hidden: {
    max_chars: z.number().optional(),
    displayName: z.string().optional(),
    lifecycle: z.enum(['auto', 'ephemeral', 'keep']).optional(),
    linkPattern: z.string().optional(),
  },
});
