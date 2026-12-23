import * as z from 'zod';
import type { ToolDef } from './define.ts';
import { TOOLS } from './tools/index.ts';

export interface McpToolSchema {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

type Json = Record<string, unknown>;

/** Reduces zod's output to the plain JSON Schema the tools have always published, key order included. */
function plain(node: Json): Json {
  if (Array.isArray(node.anyOf)) return { type: (node.anyOf as Json[]).map((s) => s.type) };
  const { $schema: _dialect, additionalProperties: _extra, propertyNames: _names, items, description, ...out } = node;
  if (out.properties) {
    out.properties = Object.fromEntries(
      Object.entries(out.properties as Record<string, Json>).map(([key, value]) => [key, plain(value)])
    );
  }
  const describe = () => {
    if (description !== undefined) out.description = description;
  };
  const item = items ? plain(items as Json) : undefined;
  const ofObjects = item?.type === 'object';
  if (ofObjects) describe();
  if (item && Object.keys(item).length > 0) out.items = item;
  if (!ofObjects) describe();
  return out;
}

export const MCP_TOOLS: McpToolSchema[] = Object.values(TOOLS).map((def: ToolDef) => ({
  name: def.name,
  description: def.description,
  inputSchema: plain(z.toJSONSchema(z.object(def.params), { io: 'input' })) as unknown as McpToolSchema['inputSchema'],
}));
