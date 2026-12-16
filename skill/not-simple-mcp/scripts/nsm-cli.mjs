#!/usr/bin/env node
// Not Simple MCP v2.3 — Portable CLI & Health Doctor for driving the user's real Google Chrome via Hub :18991
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HUB_URL = process.env.NSM_HUB_URL || 'http://127.0.0.1:18991';

function resolveMcpServerEntry() {
  if (process.env.NSM_MCP_ENTRY && fs.existsSync(process.env.NSM_MCP_ENTRY)) {
    return process.env.NSM_MCP_ENTRY;
  }
  const configPath = path.join(__dirname, 'nsm-config.json');
  if (fs.existsSync(configPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      if (cfg.mcpServerEntry && fs.existsSync(cfg.mcpServerEntry)) {
        return cfg.mcpServerEntry;
      }
    } catch {}
  }
  const candidate = path.resolve(__dirname, '../../../mcp-server/dist/index.js');
  return candidate;
}

async function getHubStatus() {
  try {
    const resp = await fetch(`${HUB_URL}/api/status`);
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

async function ensureHubRunning(waitForExtensionMs = 8000) {
  let status = await getHubStatus();
  if (!status) {
    const entry = resolveMcpServerEntry();
    if (!fs.existsSync(entry)) {
      throw new Error(`MCP server entry not found at ${entry}. Run 'npm run build' first.`);
    }
    const proc = spawn(process.execPath, [entry, '--hub-only'], {
      detached: true,
      stdio: 'ignore',
    });
    proc.unref();

    const start = Date.now();
    while (Date.now() - start < 4000) {
      status = await getHubStatus();
      if (status) break;
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  if (!status) {
    throw new Error(`Failed to start or reach Not Simple MCP Hub at ${HUB_URL}`);
  }

  if (!status.extensionConnected && waitForExtensionMs > 0) {
    const start = Date.now();
    while (Date.now() - start < waitForExtensionMs) {
      status = await getHubStatus();
      if (status?.extensionConnected) break;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  return status;
}

async function runDoctor(asJson = false) {
  const entry = resolveMcpServerEntry();
  const entryExists = fs.existsSync(entry);
  const tokenPath = path.join(os.homedir(), '.not-simple-mcp', 'bridge-token');
  const tokenFileExists = fs.existsSync(tokenPath);

  let status = null;
  let hubError = null;
  try {
    status = await ensureHubRunning(2500);
  } catch (err) {
    hubError = err && err.message ? err.message : String(err);
  }

  let pairOk = false;
  try {
    const pr = await fetch(`${HUB_URL}/api/pair-info`);
    if (pr.ok) {
      const pd = await pr.json();
      pairOk = Boolean(pd && pd.ok && typeof pd.token === 'string' && pd.token.length >= 16);
    }
  } catch {}

  let streamableHttp = {
    available: false,
    sessionId: null,
    serverVersion: null,
    toolsCount: 0,
    note: '',
  };
  try {
    const initResp = await fetch(`${HUB_URL}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'nsm-cli-doctor', version: '2.3.0' },
        },
      }),
    });
    if (initResp.status === 200) {
      const sid = initResp.headers.get('mcp-session-id') || '';
      const initJson = await initResp.json();
      const listResp = await fetch(`${HUB_URL}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(sid ? { 'Mcp-Session-Id': sid } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      });
      const listJson = listResp.ok ? await listResp.json() : null;
      const tools = listJson?.result?.tools || [];
      streamableHttp = {
        available: true,
        sessionId: sid || null,
        serverVersion: initJson?.result?.serverInfo?.version || null,
        toolsCount: Array.isArray(tools) ? tools.length : 0,
        note: 'Streamable HTTP /mcp active',
      };
      if (sid) {
        await fetch(`${HUB_URL}/mcp`, {
          method: 'DELETE',
          headers: { 'Mcp-Session-Id': sid },
        }).catch(() => {});
      }
    } else if (initResp.status === 404) {
      streamableHttp.note =
        'Running Hub PID predates v2.3 /mcp endpoint; it will activate automatically when the IDE/Hub restarts.';
    } else {
      streamableHttp.note = `HTTP ${initResp.status}`;
    }
  } catch (err) {
    streamableHttp.note = err && err.message ? err.message : String(err);
  }

  const report = {
    ok: Boolean(entryExists && status && pairOk),
    cliVersion: '2.3.0',
    nodeVersion: process.version,
    hubUrl: HUB_URL,
    mcpServerEntry: entry,
    mcpServerEntryExists: entryExists,
    bridgeTokenFileExists: tokenFileExists,
    pairEndpointOk: pairOk,
    hubRunning: Boolean(status),
    hubVersion: status?.version || null,
    hubPid: status?.hubPid || null,
    extensionConnected: Boolean(status?.extensionConnected),
    connectedBrowsersCount: status?.connectedBrowsersCount ?? 0,
    browsers: status?.browsers || [],
    streamableHttp,
    ...(hubError ? { hubError } : {}),
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Not Simple MCP Doctor v${report.cliVersion}`);
    console.log(`  Node.js            : ${report.nodeVersion}`);
    console.log(`  MCP Server Entry   : ${entryExists ? 'OK' : 'MISSING'} (${entry})`);
    console.log(`  Bridge Token       : ${pairOk ? 'OK' : 'FAILED'} (${tokenPath})`);
    console.log(
      `  Primary Hub        : ${
        status ? `ONLINE (v${status.version}, PID ${status.hubPid}) at ${HUB_URL}` : `OFFLINE (${hubError})`
      }`
    );
    console.log(
      `  Streamable /mcp    : ${
        streamableHttp.available
          ? `ONLINE (${streamableHttp.toolsCount} tools, v${streamableHttp.serverVersion})`
          : `INFO (${streamableHttp.note})`
      }`
    );
    console.log(
      `  Chrome Extension   : ${
        report.extensionConnected
          ? `CONNECTED (${report.connectedBrowsersCount} browser profile(s))`
          : 'DISCONNECTED (reload or enable Not Simple MCP in chrome://extensions)'
      }`
    );
  }
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] || 'status';

  if (cmd === 'status') {
    const status = await ensureHubRunning(3000);
    console.log(JSON.stringify(status, null, 2));
    process.exit(0);
  }

  if (cmd === 'doctor') {
    const asJson = args.includes('--json');
    const rep = await runDoctor(asJson);
    process.exit(rep.ok ? 0 : 1);
  }

  if (cmd === 'call') {
    const tool = args[1];
    if (!tool) {
      console.error(
        'Usage: nsm-cli.mjs call <toolName> [jsonArgs] [--session <id>] [--browser <idOrLabel>] [--save <path>] [--args-file <path>]'
      );
      process.exit(1);
    }

    let rawJson = '{}';
    let sessionId = process.env.NSM_SESSION_ID || 'nsm-default';
    let browserId = process.env.NSM_BROWSER_ID || '';
    let savePath = null;

    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--session' && args[i + 1]) {
        sessionId = args[++i];
      } else if (args[i] === '--browser' && args[i + 1]) {
        browserId = args[++i];
      } else if (args[i] === '--save' && args[i + 1]) {
        savePath = args[++i];
      } else if (args[i] === '--args-file' && args[i + 1]) {
        rawJson = fs.readFileSync(path.resolve(args[++i]), 'utf-8');
      } else if (!args[i].startsWith('--')) {
        rawJson = args[i];
      }
    }

    const toolArgs = JSON.parse(rawJson);
    if (browserId && !toolArgs.browserId) toolArgs.browserId = browserId;
    if (savePath && !toolArgs.savePath) toolArgs.savePath = savePath;

    await ensureHubRunning(8000);

    const resp = await fetch(`${HUB_URL}/api/tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, tool, arguments: toolArgs }),
    });

    const data = await resp.json();
    if (!data.ok) {
      console.error(`Error: ${data.error}`);
      process.exit(1);
    }

    const result = data.result;
    if (savePath && result && !result.savedTo) {
      const resolvedOut = path.resolve(savePath);
      if (typeof result.base64 === 'string') {
        fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
        fs.writeFileSync(resolvedOut, Buffer.from(result.base64, 'base64'));
        delete result.base64;
        result.savedTo = resolvedOut;
      } else if (typeof result.textContent === 'string') {
        fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
        fs.writeFileSync(resolvedOut, result.textContent, 'utf-8');
        delete result.textContent;
        result.savedTo = resolvedOut;
      } else if (typeof result.jsonl === 'string') {
        fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
        fs.writeFileSync(resolvedOut, result.jsonl, 'utf-8');
        delete result.jsonl;
        result.savedTo = resolvedOut;
      }
    }

    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  }

  console.error(`Unknown command: ${cmd}. Use 'status', 'doctor', or 'call'.`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err && err.message ? err.message : String(err));
  process.exit(1);
});
