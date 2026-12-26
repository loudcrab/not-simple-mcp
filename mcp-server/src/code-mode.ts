// Opt-in compact Code Mode (--code-mode / NSM_CODE_MODE=1):
// exposes three MCP tools (search_tools, run_script, screenshot) with compact TypeScript signatures,
// verified return shapes, a runnable loop example, and isolated QuickJS WASM execution over all 48 browser tools.
import { MCP_TOOLS, type McpToolSchema } from '../../protocol/json-schema.ts';
import type { ToolName } from '../../protocol/tools/index.ts';
import { formatToolContent, formatToolError, markUntrusted, UNTRUSTED_NOTE } from './content.ts';
import { isObject, resultError, type Args } from './files.ts';
import { runSandboxedScript, type ScriptCallTool, type ScriptLimits } from './sandbox.ts';

/** Verified return shapes matching extension/hub tool handlers. All 24 entries are verified live in code-mode-contract.test.ts. */
export const TOOL_RETURN_TYPES: Partial<Record<ToolName, string>> = {
  tabs_context_mcp: '{sessionId:string, groupId:number, windowId:number, tabCount:number, tabs:{tabId:number, title:string, url:string, active:boolean}[]}',
  tabs_create_mcp: '{createdTabId:number, tab:{tabId:number, title:string, url:string}, tabs:{tabId:number, title:string, url:string}[]}',
  tabs_manage_mcp: '{sessionId:string, status?:string, closedTabs?:number, ungroupedTabs?:number, tabs?:{tabId:number, title:string, url:string}[]}',
  navigate: '{status:"navigated"|"reloaded"|"http_error"|"navigate_beforeunload_blocked"|"download_started", tabId:number, url:string, title:string, httpStatus?:number}',
  wait_for: '{matched:boolean, elapsedMs:number}',
  read_page: '{pageContent:string, title:string, url:string, viewport:{width:number, height:number}, mode?:string, diffText?:string, added?:string[], changed?:string[], removed?:string[], notShown?:string}',
  find: '{query:string, matchCount:number, matches:{ref:string, role:string, name:string, value?:string, score:number, reason:string}[], hint?:string}',
  smart_act: '{instruction:string, action:string, matched?:{ref:string, role:string, name:string}, result:object}',
  form_input: '{success?:boolean, filledCount?:number, fields?:object[], submitted?:boolean, snapshot?:{pageContent?:string, diffText?:string}}',
  computer: '{action:string, ref?:string, x?:number, y?:number, imageId?:string, cssPerPixel?:number, snapshot?:{pageContent?:string, diffText?:string}, occlusionWarning?:string}',
  get_page_text: '{title:string, url:string, text:string, length:number, notShown?:string}',
  extract_markdown: '{title:string, url:string, markdown?:string, text?:string, links?:object[], tables?:object[], metadata?:object}',
  parallel_extract: '{totalRequested:number, succeeded:number, failed:number, durationMs:number, pages:{url:string, status:"ok"|"error"|"blocked", title?:string, markdown?:string, error?:string}[]}',
  web_search: '{engine:string, query:string, searchUrl:string, resultCount:number, results:{title:string, url:string, snippet?:string}[], extractedPages?:object[]}',
  handle_dialog: '{tabId:number, handled?:boolean, dialog?:{type:string, message:string, defaultPrompt?:string}|null}',
  capture_page: '{mode:string, imageId?:string, mimeType?:string, savedTo?:string, byteLength?:number, width?:number, height?:number, viewportWidth?:number, viewportHeight?:number, cssPerPixel?:number, truncated?:boolean}',
  javascript_tool: '{result:unknown, totalLength?:number, truncatedItems?:number}',
  read_console_messages: '{tabId:number, messages:{level:string, text:string, url?:string, ts?:number}[]}',
  read_network_requests: '{tabId:number, requests:{requestId:string, method:string, url:string, status?:number, type?:string}[]}',
  read_network_body: '{requestId:string, url:string, method:string, status:number|null, mimeType:string, requestHeaders:object, responseHeaders:object, truncated:boolean, body:string, postData?:string, bodyNote?:string}',
  a11y_seo_audit: '{url:string, a11yScore:number, summary:object, seo:object, issues:object[]}',
  inspect_element: '{tagName:string, ref?:string, framework?:object, cssCascade?:object, attributes?:object}',
  browser_batch: '{tabId:number, results:{step:number, tool:string, status:"ok"|"error", result?:unknown, error?:string}[]}',
  browser_targets: '{connectedCount?:number, selectedBrowserId?:string|null, browsers?:{browserId:string, label:string, selected:boolean}[]}',
};

/** Subset of core tool parameters published in run_script's description; generated directly from MCP_TOOLS so params cannot drift. */
export const CORE_SIGNATURE_SPECS: readonly { name: ToolName; params: readonly string[] }[] = [
  { name: 'tabs_context_mcp', params: ['createIfEmpty', 'isolatedWindow', 'lifecycle', 'displayName'] },
  { name: 'tabs_manage_mcp', params: ['action', 'tabId'] },
  { name: 'navigate', params: ['tabId', 'url', 'ignoreCache', 'force'] },
  { name: 'read_page', params: ['tabId', 'filter', 'diff', 'depth', 'ref_id', 'boxes'] },
  { name: 'find', params: ['tabId', 'query'] },
  { name: 'get_page_text', params: ['tabId', 'max_chars'] },
  { name: 'form_input', params: ['tabId', 'ref', 'selector', 'value', 'fields', 'submitRef', 'submitKey', 'includeSnapshot'] },
  { name: 'computer', params: ['tabId', 'action', 'ref', 'coordinate', 'text', 'includeSnapshot'] },
  { name: 'wait_for', params: ['tabId', 'selector', 'text', 'state', 'timeoutMs'] },
];

export const EXAMPLE_SCRIPT = [
  'const {tabs} = await nsm.tabs_context_mcp({createIfEmpty:true, isolatedWindow:true, lifecycle:"ephemeral"});',
  'const tabId = tabs[0].tabId;',
  'await nsm.navigate({tabId, url:"https://example.com/"});',
  'const btn = (await nsm.find({tabId, query:"Click Me"})).matches[0];',
  'let text = "";',
  'for (let i = 0; i < 5 && !text.includes("Clicks: 3"); i++) {',
  '  await nsm.computer({tabId, action:"left_click", ref:btn.ref});',
  '  text = (await nsm.get_page_text({tabId})).text;',
  '}',
  'await nsm.tabs_manage_mcp({action:"close_group"});',
  'return {reached: text.includes("Clicks: 3")};',
].join('\n');

const TOOLS_BY_NAME = new Map<string, McpToolSchema>(MCP_TOOLS.map((t) => [t.name, t]));
const paramNamesOf = (tool: McpToolSchema) => Object.keys(tool.inputSchema.properties ?? {});

function tsTypeOf(prop: Record<string, unknown>, depth = 0): string {
  if (Array.isArray(prop.enum)) {
    const vals = prop.enum as unknown[];
    return vals.slice(0, 16).map((v) => JSON.stringify(v)).join('|') + (vals.length > 16 ? '|...' : '');
  }
  if (Array.isArray(prop.type)) return (prop.type as string[]).join('|');
  if (prop.type === 'array') {
    const items = prop.items as Record<string, unknown> | undefined;
    return `${items ? tsTypeOf(items, depth + 1) : 'unknown'}[]`;
  }
  if (prop.type === 'object' && depth < 2 && prop.properties && typeof prop.properties === 'object') {
    const req = new Set((prop.required as string[] | undefined) ?? []);
    const fields = Object.entries(prop.properties as Record<string, unknown>).map(([k, v]) => {
      const opt = req.has(k) ? '' : '?';
      return `${k}${opt}:${v && typeof v === 'object' ? tsTypeOf(v as Record<string, unknown>, depth + 1) : 'unknown'}`;
    });
    return `{${fields.join(', ')}}`;
  }
  return typeof prop.type === 'string' ? prop.type : 'unknown';
}

export function formatToolSignature(tool: McpToolSchema, onlyParams?: readonly string[]): string {
  const req = new Set(tool.inputSchema.required ?? []);
  const allProps = tool.inputSchema.properties ?? {};
  const keys = onlyParams ?? Object.keys(allProps);
  const props = keys.map((k) => {
    const v = allProps[k];
    if (v === undefined) throw new Error(`Unknown param '${k}' in signature spec for '${tool.name}'`);
    const opt = req.has(k) ? '' : '?';
    const t = v && typeof v === 'object' ? tsTypeOf(v as Record<string, unknown>) : 'unknown';
    return `${k}${opt}:${t}`;
  });
  const ret = TOOL_RETURN_TYPES[tool.name as ToolName] ?? 'object';
  return `${tool.name}({${props.join(', ')}}): ${ret}`;
}

export const CORE_TS_SIGNATURES = CORE_SIGNATURE_SPECS.map(({ name, params }) => {
  const schema = TOOLS_BY_NAME.get(name);
  if (!schema) throw new Error(`Unknown core tool '${name}'`);
  return formatToolSignature(schema, params);
}).join('\n');

export const COMPACT_MCP_TOOLS: McpToolSchema[] = [
  {
    name: 'search_tools',
    description:
      'Search Not Simple MCP tools (48 total) and get compact TypeScript signatures with return types. Pass detail="schema" only when you need full JSON Schema.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword(s) to match tool names, descriptions, and params.' },
        names: { type: 'array', items: { type: 'string' }, description: 'Exact tool names to inspect.' },
        detail: {
          type: 'string',
          enum: ['signature', 'schema'],
          description: 'Default: signature (compact TS with return type). Use schema only when full JSON Schema is needed.',
        },
      },
    },
  },
  {
    name: 'run_script',
    description: [
      'Run async JavaScript in a sandboxed QuickJS WASM worker with `nsm.<tool>(args)` bound to all 48 browser tools, plus `sleep(ms)` and `console.log()`. Every `nsm.<tool>()` returns a parsed JS object (not a string) and goes through normal extension security checks, tab confinement, and permission prompts for this session. Use `return ...` to return ONLY the compact final data needed; call `search_tools` for any tool not listed below.',
      'CORE SIGNATURES:\n' + CORE_TS_SIGNATURES,
      'EXAMPLE:\n' + EXAMPLE_SCRIPT,
    ].join('\n'),
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'Async JS body (top-level await supported, end with `return <compact JSON-serializable value>`).',
        },
        timeoutMs: {
          type: 'number',
          description: 'Active JS CPU limit in ms (default 10000, max 30000; tool calls and user permission waits excluded).',
        },
        maxCalls: {
          type: 'number',
          description: 'Max nsm.<tool>() calls allowed in this script (default 40, max 100).',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'screenshot',
    description:
      'Capture a PNG screenshot (viewport, zoom region, or full page) of a tab and return it as an image block with cssPerPixel.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Target tab ID (uses your session tab if omitted).' },
        region: {
          type: 'array',
          items: { type: 'number' },
          description: 'Optional [x1, y1, x2, y2] crop region for a zoomed screenshot.',
        },
        cssPerPixel: {
          type: 'number',
          description: 'Scale factor from a previous screenshot when passing region.',
        },
        fullPage: { type: 'boolean', description: 'Capture full scrollable page instead of viewport.' },
        savePath: { type: 'string', description: 'Optional path to save full-resolution PNG to disk.' },
        overwrite: { type: 'boolean', description: 'Replace existing file at savePath (default false).' },
      },
    },
  },
];

export const toolsForMode = (codeMode: boolean): McpToolSchema[] => (codeMode ? COMPACT_MCP_TOOLS : MCP_TOOLS);

export function searchTools(args: Args): Record<string, unknown> {
  const names = Array.isArray(args.names) ? args.names.map((n) => String(n).trim()).filter(Boolean) : [];
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const wantSchema = args.detail === 'schema';
  const formatEntry = (t: McpToolSchema) => (wantSchema ? t : { name: t.name, sig: formatToolSignature(t) });

  if (names.length > 0) {
    const found: McpToolSchema[] = [];
    const notFound: string[] = [];
    for (const name of names) {
      const schema = TOOLS_BY_NAME.get(name);
      if (schema) found.push(schema);
      else notFound.push(name);
    }
    return {
      tools: found.map(formatEntry),
      ...(notFound.length > 0 ? { notFound } : {}),
    };
  }

  if (!query) {
    return {
      total: MCP_TOOLS.length,
      tools: MCP_TOOLS.map((t) => `${t.name}(${paramNamesOf(t).join(',')}): ${TOOL_RETURN_TYPES[t.name as ToolName] ?? 'object'}`),
    };
  }

  const tokens = query
    .toLowerCase()
    .split(/[\s,._/-]+/)
    .filter(Boolean);
  const scored = MCP_TOOLS.map((tool) => {
    const nameLow = tool.name.toLowerCase();
    const descLow = tool.description.toLowerCase();
    const propsText = JSON.stringify(tool.inputSchema.properties ?? {}).toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (nameLow === tok) score += 20;
      else if (nameLow.includes(tok)) score += 8;
      if (descLow.includes(tok)) score += 3;
      if (propsText.includes(tok)) score += 1;
    }
    return { tool, score };
  })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));

  const limited = scored.slice(0, wantSchema ? 4 : 10).map(({ tool }) => formatEntry(tool));
  return { query, matched: scored.length, tools: limited };
}

export interface CompactCallResult {
  handled: true;
  content: ReturnType<typeof formatToolContent>;
  isError: boolean;
}

async function resolveSessionTabId(
  sessionId: string,
  callTool: ScriptCallTool,
  signal: AbortSignal
): Promise<number> {
  const ctx = await callTool(sessionId, 'tabs_context_mcp', { createIfEmpty: false }, { signal });
  if (isObject(ctx) && Array.isArray(ctx.tabs)) {
    const tabs = ctx.tabs.filter((t): t is { tabId: number; active?: boolean } => isObject(t) && typeof t.tabId === 'number');
    const picked = tabs.find((t) => t.active) ?? tabs[0];
    if (picked) return picked.tabId;
  }
  throw new Error('No open tab in this session. Pass tabId or open a tab first.');
}

export async function handleCompactTool(
  tool: string,
  sessionId: string,
  args: Args,
  callTool: ScriptCallTool,
  options: { signal: AbortSignal; scriptLimits?: Partial<ScriptLimits> }
): Promise<CompactCallResult | { handled: false }> {
  if (tool === 'search_tools') {
    return {
      handled: true,
      content: [{ type: 'text', text: JSON.stringify(searchTools(args)) }],
      isError: false,
    };
  }

  if (tool === 'run_script') {
    if (typeof args.code !== 'string') {
      return {
        handled: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: false,
              errorName: 'InvalidArgsError',
              error: 'InvalidArgsError: run_script requires a non-empty JavaScript string in "code".',
              completedSteps: [],
              calls: 0,
              jsMs: 0,
              wallMs: 0,
            }),
          },
          { type: 'text', text: `Page text in the error above: ${UNTRUSTED_NOTE}` },
        ],
        isError: true,
      };
    }
    try {
      const outcome = await runSandboxedScript(sessionId, args.code, callTool, {
        signal: options.signal,
        timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
        maxCalls: typeof args.maxCalls === 'number' ? args.maxCalls : undefined,
        limits: options.scriptLimits,
      });
      if (outcome.ok) {
        const marked = markUntrusted('run_script', outcome as unknown as Record<string, unknown>);
        return {
          handled: true,
          content: formatToolContent('run_script', marked),
          isError: false,
        };
      }
      return {
        handled: true,
        content: [
          { type: 'text', text: JSON.stringify(outcome) },
          { type: 'text', text: `Page text in the error above: ${UNTRUSTED_NOTE}` },
        ],
        isError: true,
      };
    } catch (err) {
      return {
        handled: true,
        content: [
          { type: 'text', text: `Error executing run_script: ${err instanceof Error ? err.message : String(err)}` },
          { type: 'text', text: `Page text in the error above: ${UNTRUSTED_NOTE}` },
        ],
        isError: true,
      };
    }
  }

  if (tool === 'screenshot') {
    const clean = (obj: Args) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
    const isFull = args.fullPage === true;
    const isZoom = !isFull && Array.isArray(args.region);
    const targetTool = isFull ? 'capture_page' : 'computer';
    try {
      const tabId =
        args.tabId !== undefined && args.tabId !== null
          ? args.tabId
          : await resolveSessionTabId(sessionId, callTool, options.signal);
      const mappedArgs = isFull
        ? clean({ mode: 'fullpage_screenshot', tabId, savePath: args.savePath, overwrite: args.overwrite })
        : isZoom
          ? clean({
              action: 'zoom',
              tabId,
              region: args.region,
              cssPerPixel: args.cssPerPixel,
              savePath: args.savePath,
              overwrite: args.overwrite,
            })
          : clean({ action: 'screenshot', tabId, savePath: args.savePath, overwrite: args.overwrite });
      const res = await callTool(sessionId, targetTool, mappedArgs, { signal: options.signal });
      return {
        handled: true,
        content: formatToolContent(targetTool, res),
        isError: resultError(res) !== null,
      };
    } catch (err) {
      return {
        handled: true,
        content: formatToolError(targetTool, err instanceof Error ? err.message : String(err)),
        isError: true,
      };
    }
  }

  return { handled: false };
}

export function resolveCodeMode(flag?: unknown): boolean {
  if (flag) return true;
  const env = (process.env.NSM_CODE_MODE ?? '').trim().toLowerCase();
  return env === '1' || env === 'true' || env === 'yes';
}
