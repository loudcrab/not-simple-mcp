#!/usr/bin/env node
// Not Simple MCP — Portable CLI & Health Doctor for driving the user's real Google Chrome via Hub :18991
import { createHmac, randomBytes } from 'node:crypto';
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

const STATE_DIR = path.join(os.homedir(), '.not-simple-mcp');

function hubKey() {
  try {
    return fs.readFileSync(path.join(STATE_DIR, 'hub-key'), 'utf-8').split('\n')[0].trim();
  } catch {
    return '';
  }
}
const authorization = () => ({ Authorization: `Bearer ${hubKey()}` });

/** null when nothing answers. The key goes only to a hub that has proved it knows the key. */
async function getHubStatus() {
  const nonce = randomBytes(32).toString('hex');
  const port = Number(new URL(HUB_URL).port);
  const read = async (headers) => (await fetch(`${HUB_URL}/api/status`, { headers })).json();
  try {
    const status = await read({ 'x-nsm-nonce': nonce });
    const proof = createHmac('sha256', hubKey()).update(JSON.stringify(['nsm-status-proof', port, nonce])).digest('hex');
    if (status.proof !== proof) return { ...status, stranger: true };
    return await read(authorization());
  } catch {
    return null;
  }
}

function assertGenuine(status) {
  if (!status?.stranger) return;
  throw new Error(
    `The program at ${HUB_URL} does not know this hub's key` +
      (status.version ? ` (Not Simple MCP ${status.version}, process ${status.hubPid}).` : '.') +
      ' Restart the agents that were open before the update; the newest hub then takes over.'
  );
}

async function ensureHubRunning(waitForExtensionMs = 8000) {
  let status = await getHubStatus();
  if (!status) {
    const entry = resolveMcpServerEntry();
    if (!fs.existsSync(entry)) {
      throw new Error(`MCP server entry not found at ${entry}. Run 'npm run build' first.`);
    }
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    const log = fs.openSync(path.join(STATE_DIR, 'hub.log'), 'a', 0o600);
    const proc = spawn(process.execPath, [entry, '--hub-only'], {
      detached: true,
      stdio: ['ignore', 'ignore', log],
      windowsHide: true,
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

  assertGenuine(status);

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

  let status = null;
  let hubError = null;
  try {
    status = await ensureHubRunning(2500);
  } catch (err) {
    hubError = err && err.message ? err.message : String(err);
  }

  const oldConnections = (status?.browsers || []).filter((b) => !b.paired).map((b) => b.label);
  const paired = (status?.pairedBrowsers || []).map((b) => b.label);
  const pairing = status?.pairingFileDamaged
    ? 'DAMAGED (pair again: not-simple-mcp setup --pair <code>)'
    : oldConnections.length > 0
      ? `NOT DONE, connected the old way: ${oldConnections.join(', ')} (update the extension, then: not-simple-mcp setup --pair <code>)`
      : paired.length > 0
        ? `OK (${paired.join(', ')})`
        : 'NOT DONE (not-simple-mcp setup --pair <code from the extension>)';

  let streamableHttp = {
    available: false,
    sessionId: null,
    serverVersion: null,
    toolsCount: 0,
    note: '',
  };
  if (status) try {
    const initResp = await fetch(`${HUB_URL}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authorization() },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'nsm-cli-doctor', version: '2.4.0' },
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
          ...authorization(),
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
          headers: { ...authorization(), 'Mcp-Session-Id': sid },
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
    ok: Boolean(entryExists && status && !status.pairingFileDamaged && oldConnections.length === 0 && paired.length > 0),
    cliVersion: '2.4.0',
    nodeVersion: process.version,
    hubUrl: HUB_URL,
    mcpServerEntry: entry,
    mcpServerEntryExists: entryExists,
    pairing,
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
    console.log(`  Pairing            : ${pairing}`);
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

function makeAbsolute(toolArgs) {
  if (typeof toolArgs?.savePath === 'string') toolArgs.savePath = path.resolve(toolArgs.savePath);
  if (Array.isArray(toolArgs?.paths)) toolArgs.paths = toolArgs.paths.map((p) => path.resolve(String(p)));
  for (const step of Array.isArray(toolArgs?.steps) ? toolArgs.steps : []) makeAbsolute(step?.arguments || step?.args);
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
        'Usage: nsm-cli.mjs call <toolName> [jsonArgs] [--session <id>] [--browser <idOrLabel>] [--save <path>] [--overwrite] [--args-file <path>]'
      );
      process.exit(1);
    }

    let rawJson = '{}';
    let sessionId = process.env.NSM_SESSION_ID || 'nsm-default';
    let browserId = process.env.NSM_BROWSER_ID || '';
    let savePath = null;
    let overwrite = false;

    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--session' && args[i + 1]) {
        sessionId = args[++i];
      } else if (args[i] === '--browser' && args[i + 1]) {
        browserId = args[++i];
      } else if (args[i] === '--save' && args[i + 1]) {
        savePath = args[++i];
      } else if (args[i] === '--overwrite') {
        overwrite = true;
      } else if (args[i] === '--args-file' && args[i + 1]) {
        rawJson = fs.readFileSync(path.resolve(args[++i]), 'utf-8');
      } else if (!args[i].startsWith('--')) {
        rawJson = args[i];
      }
    }

    const toolArgs = JSON.parse(rawJson);
    if (browserId && !toolArgs.browserId) toolArgs.browserId = browserId;
    if (savePath && !toolArgs.savePath) toolArgs.savePath = savePath;
    if (overwrite) toolArgs.overwrite = true;
    // The hub runs in another folder, so relative paths are made absolute here.
    makeAbsolute(toolArgs);

    await ensureHubRunning(8000);

    const resp = await fetch(`${HUB_URL}/api/tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authorization() },
      body: JSON.stringify({ sessionId, tool, arguments: toolArgs }),
    });

    const data = await resp.json();
    if (!data.ok) {
      console.error(`Error: ${data.error}`);
      if (data.result) console.log(JSON.stringify(data.result, null, 2));
      process.exit(1);
    }

    const result = data.result;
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
