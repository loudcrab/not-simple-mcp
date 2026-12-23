// One look at every part a call goes through, for a person and for the agent that asked.
import fs from 'node:fs';
import { VERSION } from '../../../protocol/version.ts';
import { api, browserStatus, withHub } from '../hub-client.ts';
import { hubPort, type HubStatus } from '../hub.ts';
import { isNativeHostRegistered } from '../native-host.ts';
import { findAgents, messageOf, offIn, ourServers, programMissing, skillFile, slashes, type Agent } from './agents.ts';

const PAIR_AGAIN = 'copy the prompt from the extension, it runs: not-simple-mcp setup --pair <code>';

function pairingOf(status: HubStatus): { ok: boolean; text: string } {
  if (!status.pairedBrowsers) return { ok: false, text: `UNKNOWN, the list of paired browsers cannot be read now (${status.pairingFileUnreadable}). Browsers paired before stay paired: run doctor again` };
  const labels = status.pairedBrowsers.map((b) => b.label).join(', ');
  const old = status.browsers.filter((b) => !b.paired).map((b) => b.label);
  if (status.pairingFileDamaged) return { ok: false, text: `DAMAGED (pair again: ${PAIR_AGAIN})` };
  if (old.length) return { ok: false, text: `NOT DONE, connected the old way: ${old.join(', ')} (update the extension, then ${PAIR_AGAIN})` };
  if (status.oldExtensionRefused) return { ok: false, text: `NOT DONE, an extension of version 2 was refused (update it, then ${PAIR_AGAIN})` };
  return labels ? { ok: true, text: `OK (${labels})` } : { ok: false, text: `NOT DONE (${PAIR_AGAIN})` };
}

/** Speaks to /mcp as a client would. */
async function checkHttp(): Promise<{ available: boolean; toolsCount: number; note: string }> {
  const ask = (method: string, headers = {}) => api('/mcp', { jsonrpc: '2.0', id: 1, method, params: {} }, { headers });
  try {
    const opened = await ask('initialize');
    const session = { 'Mcp-Session-Id': opened.headers.get('mcp-session-id') ?? '' };
    const { result } = (await (await ask('tools/list', session)).json()) as { result?: { tools?: unknown[] } };
    await api('/mcp', undefined, { method: 'DELETE', headers: session });
    return { available: Boolean(result?.tools), toolsCount: result?.tools?.length ?? 0, note: '' };
  } catch (err) {
    return { available: false, toolsCount: 0, note: messageOf(err) };
  }
}

function agentState(agent: Agent) {
  const skill = fs.existsSync(skillFile(agent));
  try {
    const servers = ourServers(agent.read());
    const broken = servers.filter(([, server]) => programMissing(server)).map(([name]) => name);
    // Not an error: a person has switched it off.
    const off = offIn(agent, servers);
    const state = !servers.length
      ? 'NOT SET UP'
      : broken.length
        ? `BROKEN, the program of ${broken.join(', ')} is gone`
        : off.length === servers.length
          ? `SWITCHED OFF, ${agent.name} does not start ${off.join(', ')}`
          : `OK${off.length ? `, ${off.join(', ')} is switched off` : ''}`;
    return { name: agent.name, config: agent.config, ok: !broken.length, state, skill };
  } catch (err) {
    return { name: agent.name, config: agent.config, ok: false, state: `UNREADABLE, ${messageOf(err)}`, skill };
  }
}

function nativeHostState(): { registered: boolean | null; text: string } {
  try {
    const registered = isNativeHostRegistered();
    return { registered, text: registered ? 'REGISTERED' : '' };
  } catch (err) {
    return { registered: null, text: `UNKNOWN, ${messageOf(err)}` };
  }
}

interface Hub {
  status: HubStatus;
  http: Awaited<ReturnType<typeof checkHttp>>;
  /** It runs only for this command. */
  own: boolean;
}

export const checkHub = async (own: boolean): Promise<Hub> => ({ status: await browserStatus(), http: await checkHttp(), own });

/** Prints what works and what does not. Returns whether the browser can be used now, by every agent that has the server. */
export function report(entry: string, hub: Hub | Error, json = false): boolean {
  const { status, http, own } = hub instanceof Error ? { status: null, http: null, own: false } : hub;
  const pairing = status ? pairingOf(status) : { ok: false, text: 'UNKNOWN (no hub)' };
  const agents = findAgents().map(agentState);
  const nativeHost = nativeHostState();
  const found = {
    ok: Boolean(status?.extensionConnected && http?.available && pairing.ok) && agents.every((agent) => agent.ok),
    version: VERSION,
    nodeVersion: process.version,
    mcpServerEntry: slashes(entry),
    hubUrl: `http://127.0.0.1:${hubPort()}`,
    hubRunning: status !== null && !own,
    hubVersion: status?.version ?? null,
    hubPid: status?.hubPid ?? null,
    ...(hub instanceof Error ? { hubError: hub.message } : {}),
    streamableHttp: http,
    pairing: pairing.text,
    extensionConnected: Boolean(status?.extensionConnected),
    browsers: status?.browsers ?? [],
    nativeHost: nativeHost.registered,
    agents,
  };
  if (json) {
    console.log(JSON.stringify(found, null, 2));
    return found.ok;
  }

  const line = (name: string, text: string) => console.log(`  ${name.padEnd(18)} : ${text}`);
  console.log(`Not Simple MCP Doctor v${VERSION}`);
  line('Node.js', found.nodeVersion);
  line('MCP Server Entry', found.mcpServerEntry);
  if (hub instanceof Error) line('Primary Hub', `OFFLINE (${hub.message})`);
  else if (own) line('Primary Hub', 'OK, none runs now: the first agent that starts brings it');
  else {
    const other = hub.status.version === VERSION ? '' : `, this program is v${VERSION}: restart the agents that are open`;
    line('Primary Hub', `ONLINE (v${hub.status.version}, PID ${hub.status.hubPid}${other}) at ${found.hubUrl}`);
  }
  if (http) line('Streamable /mcp', http.available ? `ONLINE (${http.toolsCount} tools)` : `OFFLINE (${http.note})`);
  line('Pairing', pairing.text);
  if (status?.folderWarning) line('Keys', status.folderWarning);
  line(
    'Chrome Extension',
    found.extensionConnected
      ? `CONNECTED (${found.browsers.map((b) => b.label).join(', ')})`
      : 'DISCONNECTED (is Chrome open, and Not Simple MCP on in chrome://extensions?)'
  );
  if (nativeHost.text) line('Native host', nativeHost.text);
  for (const { name, state, skill } of found.agents) line(name, `${state}${skill ? '' : ', no skill'}`);
  if (!found.agents.length) line('Agents', 'none found');
  return found.ok;
}

export const doctor = async (entry: string, json = false) => report(entry, await withHub(checkHub).catch((err: Error) => err), json);
