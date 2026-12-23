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

  // 1. W3C WebMCP navigator.modelContext / registered tools
  const mc = (navigator as { modelContext?: ModelContext }).modelContext;
  if (mc) {
    const list = Array.isArray(mc.tools)
      ? mc.tools
      : typeof mc.getTools === 'function'
        ? await mc.getTools()
        : [];
    for (const t of list || []) {
      if (t && t.name) {
        discovered.push({
          name: t.name,
          description: t.description || '',
          inputSchema: t.inputSchema || t.parameters || { type: 'object' },
          source: 'navigator.modelContext',
        });
        if (typeof t.execute === 'function') handlers.set(t.name, t.execute.bind(t));
        else if (typeof mc.callTool === 'function') {
          handlers.set(t.name, (a) => mc.callTool?.(t.name, a));
        }
      }
    }
  }

  // 2. Global window.__webMcpTools / window.__mcpTools registry
  for (const key of ['__webMcpTools', '__mcpTools', '__nsmPageTools']) {
    const reg = (window as unknown as Record<string, unknown>)[key];
    if (Array.isArray(reg)) {
      for (const t of reg as PageTool[]) {
        if (t && t.name && !handlers.has(t.name)) {
          discovered.push({
            name: t.name,
            description: t.description || '',
            inputSchema: t.inputSchema || t.parameters || { type: 'object' },
            source: `window.${key}`,
          });
          if (typeof t.execute === 'function') handlers.set(t.name, t.execute.bind(t));
          else if (typeof t.handler === 'function') handlers.set(t.name, t.handler.bind(t));
        }
      }
    } else if (reg && typeof reg === 'object') {
      for (const [k, v] of Object.entries(reg as Record<string, PageTool | ((args: unknown) => unknown) | undefined>)) {
        if (typeof v === 'function' && !handlers.has(k)) {
          discovered.push({ name: k, description: '', inputSchema: { type: 'object' }, source: `window.${key}` });
          handlers.set(k, v);
        } else if (v && typeof v === 'object' && typeof v.execute === 'function' && !handlers.has(k)) {
          discovered.push({
            name: k,
            description: v.description || '',
            inputSchema: v.inputSchema || { type: 'object' },
            source: `window.${key}`,
          });
          handlers.set(k, v.execute.bind(v));
        }
      }
    }
  }

  // 3. Declarative <script type="application/mcp+json"> manifests
  document.querySelectorAll('script[type="application/mcp+json"]').forEach((sc) => {
    try {
      const parsed = JSON.parse(sc.textContent || '{}');
      const list: PageTool[] = Array.isArray(parsed.tools) ? parsed.tools : [];
      for (const t of list) {
        if (t && t.name && !discovered.some((d) => d.name === t.name)) {
          discovered.push({
            name: t.name,
            description: t.description || '',
            inputSchema: t.inputSchema || { type: 'object' },
            source: 'script[application/mcp+json]',
          });
          if (typeof mc?.callTool === 'function') handlers.set(t.name, (a) => mc.callTool?.(t.name, a));
        }
      }
    } catch {}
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
