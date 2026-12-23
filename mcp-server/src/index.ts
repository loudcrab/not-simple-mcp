#!/usr/bin/env node
// Not Simple MCP: MCP server over stdio, and the hub
import readline from 'node:readline';
import { DEFAULT_HUB_PORT, HUB_VERSION, NotSimpleMcpCoordinator } from './hub.ts';
import { RpcServer } from './rpc.ts';

async function serve(hubOnly: boolean) {
  const sessionId = process.env.NSM_SESSION_ID || `nsm_${process.pid}_${Math.random().toString(36).slice(2, 6)}`;
  const coordinator = new NotSimpleMcpCoordinator(DEFAULT_HUB_PORT);
  if (!hubOnly) coordinator.setClientIdentity(sessionId, process.env.NSM_AGENT_NAME || '');
  const info = await coordinator.start();

  if (hubOnly) {
    console.error(
      `[Not Simple MCP Hub v${HUB_VERSION}] Running in ${info.mode} mode on http://127.0.0.1:${info.port} (MCP HTTP: http://127.0.0.1:${info.port}/mcp)`
    );
    return;
  }

  const rpc = new RpcServer(coordinator.callExtensionTool);
  const lines = readline.createInterface({ input: process.stdin, terminal: false });
  lines.on('line', async (line) => {
    if (!line.trim()) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const response = await rpc.handle(message, sessionId);
    if (response) process.stdout.write(JSON.stringify(response) + '\n');
  });
  lines.on('close', () => {
    void coordinator.end(sessionId).finally(() => process.exit(0));
  });
}

serve(process.argv.includes('--hub-only')).catch((err) => {
  console.error('[Not Simple MCP Fatal]', err);
  process.exit(1);
});
