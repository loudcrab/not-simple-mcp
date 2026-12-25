/** A tool the page itself offers to agents (WebMCP); the page decides what is really in it. */
interface PageTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  parameters?: unknown;
  execute?: (args: unknown) => unknown;
  handler?: (args: unknown) => unknown;
}
interface ModelContext {
  tools?: PageTool[];
  getTools?: () => PageTool[] | Promise<PageTool[]>;
  callTool?: (name: string, args: unknown) => unknown;
}
interface DiscoveredTool {
  name: string;
  description: string;
  inputSchema: unknown;
  source: string;
  callable?: false;
}
type PageToolReply =
  | { error: string }
  | { error?: undefined; toolCount: number; tools: DiscoveredTool[] }
  | { error?: undefined; ok: true; toolName: string; output: unknown };

export async function runPageTool(act: string, name: string, callArgs: unknown): Promise<PageToolReply> {
  const discovered: DiscoveredTool[] = [];
  const handlers = new Map<string, (args: unknown) => unknown>();

  const MAX_TOOLS_PER_LIST = 200;
  const MAX_DESCRIPTION_CHARS = 2000;
  const MAX_SCHEMA_CHARS = 20_000;

  /** What a page offers may be broken or endless: a tool that cannot be read is left out, the others stay. */
  function add(tools: () => Iterable<PageTool> | undefined, source: string, handlerOf: (tool: PageTool) => ((args: unknown) => unknown) | false | undefined) {
    try {
      let seen = 0;
      for (const tool of tools() ?? []) {
        if (++seen > MAX_TOOLS_PER_LIST) break;
        try {
          const name = tool?.name;
          if (!name || typeof name !== 'string' || handlers.has(name)) continue;
          const description = String(tool.description || '').slice(0, MAX_DESCRIPTION_CHARS);
          const handler = handlerOf(tool);
          if (!handler && discovered.some((d) => d.name === name)) continue;
          discovered.push({ name, description, inputSchema: schemaOf(tool.inputSchema || tool.parameters), source });
          if (handler) handlers.set(name, handler);
        } catch {}
      }
    } catch {}
  }
  function schemaOf(schema: unknown): unknown {
    try {
      const text = JSON.stringify(schema);
      if (text.length <= MAX_SCHEMA_CHARS) return JSON.parse(text);
    } catch {}
    return { type: 'object' };
  }
  const ownCode = (t: PageTool) => (typeof t.execute === 'function' && t.execute.bind(t)) || (typeof t.handler === 'function' && t.handler.bind(t));

  // 1. W3C WebMCP navigator.modelContext / registered tools
  const mc = (navigator as { modelContext?: ModelContext }).modelContext;
  const throughPage = ({ name: toolName }: PageTool) => typeof mc?.callTool === 'function' && ((a: unknown) => mc.callTool?.(toolName, a));
  let registered: PageTool[] | undefined;
  try {
    registered = Array.isArray(mc?.tools) ? mc.tools : await mc?.getTools?.();
  } catch {}
  add(() => registered, 'navigator.modelContext', (t) => ownCode(t) || throughPage(t));

  // 2. Global window.__webMcpTools / window.__mcpTools registry
  for (const key of ['__webMcpTools', '__mcpTools', '__nsmPageTools']) {
    const tools = () => {
      const reg = (window as unknown as Record<string, unknown>)[key];
      if (Array.isArray(reg)) return reg as PageTool[];
      return Object.entries((reg || {}) as Record<string, PageTool | PageTool['execute']>).flatMap(([toolName, v]) => {
        if (typeof v === 'function') return [{ name: toolName, execute: v }];
        return typeof v?.execute === 'function' ? [{ name: toolName, description: v.description, inputSchema: v.inputSchema, execute: v.execute.bind(v) }] : [];
      });
    };
    add(tools, `window.${key}`, ownCode);
  }

  // 3. Declarative <script type="application/mcp+json"> manifests
  document.querySelectorAll('script[type="application/mcp+json"]').forEach((sc) => {
    add(() => JSON.parse(sc.textContent || '{}').tools, 'script[application/mcp+json]', throughPage);
  });

  if (act === 'list') {
    const tools = discovered.map((t) => (handlers.has(t.name) ? t : { ...t, callable: false as const }));
    return { toolCount: tools.length, tools };
  }

  const fn = handlers.get(name);
  if (!fn) {
    if (discovered.some((d) => d.name === name)) {
      return { error: `Page tool '${name}' is only declared: the page offers no code to run it` };
    }
    return {
      error: `Page tool '${name}' not found. Discovered tools: ${discovered.map((d) => d.name).join(', ') || '(none)'}`,
    };
  }
  try {
    return { ok: true, toolName: name, output: await fn(callArgs) };
  } catch (err) {
    // Chrome drops what an injected function throws.
    return { error: `Page tool '${name}' failed: ${String((err as Error | null)?.message || err).slice(0, 1000)}` };
  }
}
