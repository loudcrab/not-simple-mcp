// MCP over JSON-RPC, the same for stdio and HTTP.
import { MCP_TOOLS } from '../../protocol/json-schema.ts';
import { VERSION } from '../../protocol/version.ts';
import { AGENT_LEFT } from './browsers.ts';
import { handleCompactTool, toolsForMode } from './code-mode.ts';
import { formatToolContent, formatToolError } from './content.ts';
import { resultError, type Args } from './files.ts';
import type { ScriptLimits } from './sandbox.ts';

/** Newest first. A client of 2026-07-28, which has no `initialize`, falls back to these when it knows them. */
export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

type Id = string | number;
export type RpcResponse = { jsonrpc: '2.0'; id: Id | null } & (
  | { result: unknown }
  | { error: { code: number; message: string } }
);

export type CallTool = (sessionId: string, tool: string, args: Args, options: { signal: AbortSignal }) => Promise<unknown>;

export interface RpcServerOptions {
  codeMode?: boolean;
  scriptLimits?: Partial<ScriptLimits>;
}

export const rpcError = (id: Id | null, code: number, message: string): RpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });

export class RpcServer {
  /** By session and by the id of the request. */
  private readonly running = new Map<string, Map<Id, AbortController>>();
  private readonly codeMode: boolean;
  private readonly scriptLimits?: Partial<ScriptLimits>;

  constructor(private readonly callTool: CallTool, options: RpcServerOptions = {}) {
    this.codeMode = Boolean(options.codeMode);
    this.scriptLimits = options.scriptLimits;
  }

  /** null for a notification. The session comes from the connection and never from the arguments. */
  async handle(msg: unknown, sessionId: string): Promise<RpcResponse | null> {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return rpcError(null, -32600, 'Invalid Request');
    const { id, method, params } = msg as { id?: Id | null; method?: string; params?: Record<string, unknown> };
    if (id === undefined || id === null) {
      if (method === 'notifications/cancelled') this.running.get(sessionId)?.get(params?.requestId as Id)?.abort();
      return null;
    }
    const ok = (result: unknown): RpcResponse => ({ jsonrpc: '2.0', id, result });
    switch (method) {
      case 'initialize':
        return ok({
          protocolVersion: MCP_VERSIONS.find((version) => version === params?.protocolVersion) ?? MCP_VERSIONS[0],
          capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
          serverInfo: { name: 'not-simple-mcp', version: VERSION },
        });
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: this.codeMode ? toolsForMode(true) : MCP_TOOLS });
      case 'resources/list':
        return ok({ resources: [] });
      case 'prompts/list':
        return ok({ prompts: [] });
      case 'tools/call':
        return ok(await this.call(id, sessionId, String(params?.name), (params?.arguments ?? {}) as Args));
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  endSession(sessionId: string) {
    for (const controller of this.running.get(sessionId)?.values() ?? []) controller.abort(AGENT_LEFT);
  }

  private async call(id: Id, sessionId: string, tool: string, args: Args) {
    const controller = new AbortController();
    const own = this.running.get(sessionId) ?? new Map<Id, AbortController>();
    this.running.set(sessionId, own.set(id, controller));
    try {
      if (this.codeMode) {
        const compact = await handleCompactTool(tool, sessionId, args, this.callTool, {
          signal: controller.signal,
          scriptLimits: this.scriptLimits,
        });
        if (compact.handled) return { content: compact.content, isError: compact.isError };
      }
      const result = await this.callTool(sessionId, tool, args, { signal: controller.signal });
      return { content: formatToolContent(tool, result), isError: resultError(result) !== null };
    } catch (err) {
      return { content: formatToolError(tool, err instanceof Error ? err.message : String(err)), isError: true };
    } finally {
      if (own.get(id) === controller) own.delete(id);
      if (own.size === 0) this.running.delete(sessionId);
    }
  }
}
