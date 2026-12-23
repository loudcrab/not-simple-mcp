#!/usr/bin/env node
// Not Simple MCP v2.3 — Model Context Protocol (MCP) Server over Stdio + Hardened Auto-Failover Hub
import readline from 'node:readline';
import { MCP_TOOLS } from '../../protocol/json-schema.ts';
import {
  NotSimpleMcpCoordinator,
  DEFAULT_HUB_PORT,
  HUB_VERSION,
  formatMcpToolCallContent,
} from './hub.js';

const SERVER_NAME = 'not-simple-mcp';
const SERVER_VERSION = HUB_VERSION;
const PROTOCOL_VERSION = '2024-11-05';

const sessionId =
  process.env.NSM_SESSION_ID ||
  `nsm_${process.pid}_${Math.random().toString(36).slice(2, 6)}`;
const agentName = process.env.NSM_AGENT_NAME || '';

const coordinator = new NotSimpleMcpCoordinator(DEFAULT_HUB_PORT);
coordinator.setClientIdentity(sessionId, agentName);

function sendJsonRpc(message: Record<string, any>) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

async function handleJsonRpcMessage(msg: any) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === 'initialize') {
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION,
          },
        },
      });
      return;
    }

    if (method === 'ping') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } });
      return;
    }

    if (method === 'resources/list') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: { resources: [] } });
      return;
    }

    if (method === 'prompts/list') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: { prompts: [] } });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      const activeSessionId = toolArgs.sessionId || sessionId;

      try {
        const result = await coordinator.callExtensionTool(activeSessionId, toolName, toolArgs);
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: formatMcpToolCallContent(toolName, result),
            isError: false,
          },
        });
      } catch (toolErr: any) {
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: `Error executing ${toolName}: ${toolErr?.message || String(toolErr)}`,
              },
            ],
            isError: true,
          },
        });
      }
      return;
    }

    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err: any) {
    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err?.message || 'Internal error' },
    });
  }
}

async function main() {
  const info = await coordinator.start();
  const isHubOnly = process.argv.includes('--hub-only');

  if (isHubOnly) {
    console.error(
      `[Not Simple MCP Hub v${SERVER_VERSION}] Running in ${info.mode} mode on http://127.0.0.1:${info.port} (MCP HTTP: http://127.0.0.1:${info.port}/mcp)`
    );
    return;
  }

  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      handleJsonRpcMessage(parsed).catch(() => {});
    } catch {}
  });

  rl.on('close', () => {
    coordinator.notifySessionDisconnected(sessionId);
    coordinator.close().finally(() => process.exit(0));
  });
}

main().catch((err) => {
  console.error('[Not Simple MCP Fatal]', err);
  process.exit(1);
});
