// MCP over JSON-RPC, the same for stdio and HTTP.
import { MCP_TOOLS } from '../../protocol/json-schema.ts';
import { VERSION } from '../../protocol/version.ts';
import { formatToolContent, formatToolError, resultError } from './content.ts';
import type { Args } from './files.ts';

export const MCP_PROTOCOL_VERSION = '2024-11-05';

type Id = string | number;
export type RpcResponse = { jsonrpc: '2.0'; id: Id | null } & (
  | { result: unknown }
  | { error: { code: number; message: string } }
);

export type CallTool = (sessionId: string, tool: string, args: Args, options: { signal: AbortSignal }) => Promise<unknown>;

export const rpcError = (id: Id | null, code: number, message: string): RpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });

export class RpcServer {
  private readonly running = new Map<string, AbortController>();

  constructor(private readonly callTool: CallTool) {}

  /** null for a notification. The session comes from the connection and never from the arguments. */
  async handle(msg: unknown, sessionId: string): Promise<RpcResponse | null> {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return rpcError(null, -32600, 'Invalid Request');
    const { id, method, params } = msg as { id?: Id | null; method?: string; params?: Record<string, unknown> };
    if (id === undefined || id === null) {
      if (method === 'notifications/cancelled') this.running.get(this.keyOf(sessionId, params?.requestId as Id))?.abort();
      return null;
    }
    const ok = (result: unknown): RpcResponse => ({ jsonrpc: '2.0', id, result });
    switch (method) {
      case 'initialize':
        return ok({
          protocolVersion: params?.protocolVersion || MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
          serverInfo: { name: 'not-simple-mcp', version: VERSION },
        });
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: MCP_TOOLS });
      case 'resources/list':
        return ok({ resources: [] });
      case 'prompts/list':
        return ok({ prompts: [] });
      case 'tools/call':
        return ok(await this.call(this.keyOf(sessionId, id), sessionId, String(params?.name), (params?.arguments ?? {}) as Args));
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  private keyOf = (sessionId: string, id: Id) => JSON.stringify([sessionId, id]);

  private async call(key: string, sessionId: string, tool: string, args: Args) {
    const controller = new AbortController();
    this.running.set(key, controller);
    try {
      const result = await this.callTool(sessionId, tool, args, { signal: controller.signal });
      return { content: formatToolContent(tool, result), isError: resultError(result) !== null };
    } catch (err) {
      return { content: formatToolError(tool, err instanceof Error ? err.message : String(err)), isError: true };
    } finally {
      if (this.running.get(key) === controller) this.running.delete(key);
    }
  }
}
