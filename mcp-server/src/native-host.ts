// Native Messaging: Chrome starts this program for the extension and talks to it through stdin and stdout.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { EXTENSION_PATH, MAX_MESSAGE_BYTES, PROTOCOL_VERSION } from '../../protocol/messages.ts';
import { ChunkJoiner, NATIVE_HOST_NAME, NativeMessage, chunksOf } from '../../protocol/native.ts';
import { hubPort, NotSimpleMcpCoordinator } from './hub.ts';
import { noHub, openHub } from './primary-link.ts';
import { stateDir } from './state.ts';

const windows = process.platform === 'win32';

// ─── the process ────────────────────────────────────────────────────────────

/** Each message is JSON with its length in 4 bytes before it. */
function writeMessage(message: NativeMessage) {
  const body = Buffer.from(JSON.stringify(message));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([length, body]));
}

function onMessages(use: (message: NativeMessage) => void) {
  let rest = Buffer.alloc(0);
  process.stdin.on('data', (data: Buffer) => {
    rest = Buffer.concat([rest, data]);
    while (rest.length >= 4 && rest.length >= 4 + rest.readUInt32LE()) {
      const end = 4 + rest.readUInt32LE();
      use(NativeMessage.parse(JSON.parse(rest.toString('utf8', 4, end))));
      rest = rest.subarray(end);
    }
  });
}

/** Passes frames between the extension and the hub, and is the hub itself when none runs. */
export async function runNativeHost(origin: string) {
  const hub = new NotSimpleMcpCoordinator();
  // The last message may say why the hub closed the connection, so it goes out first.
  const leave = (code: number) => void hub.close().finally(() => process.stdout.write('', () => process.exit(code)));
  const { port } = await hub.start();
  const socket = await openHub(port);
  if (!socket) throw noHub(port);
  const ws = new WebSocket(`ws://127.0.0.1:${port}${EXTENSION_PATH}?v=${PROTOCOL_VERSION}`, {
    createConnection: () => socket,
    // Chrome names the extension with a slash at the end, and an Origin header has none.
    origin: origin.replace(/\/$/, ''),
    maxPayload: MAX_MESSAGE_BYTES * 2,
  });
  ws.on('open', () => writeMessage({ type: 'NATIVE_OPEN', port }));
  ws.on('message', (frame) => {
    for (const chunk of chunksOf(String(frame))) writeMessage(chunk);
  });
  ws.on('error', (err) => console.error(`[Not Simple MCP Host] ${err.message}`));
  ws.on('close', () => leave(1));

  const joiner = new ChunkJoiner(MAX_MESSAGE_BYTES);
  process.stdin.on('end', () => leave(0));
  onMessages((message) => {
    const frame = message.type === 'NATIVE_CHUNK' ? joiner.add(message) : null;
    if (frame !== null) ws.send(frame);
  });
}

// ─── its registration for the current user ──────────────────────────────────

/** Chromium, Edge and other browsers built on it look here too when their own key has no such host. */
export const CHROME_HOSTS_KEY = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts';
/** Throws when it did not run: that is no answer, and most of all not "there is no such key". */
function reg(...args: string[]) {
  const result = spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), args, { encoding: 'utf8', windowsHide: true });
  if (result.error) throw new Error(`Windows did not run reg.exe (${(result.error as NodeJS.ErrnoException).code}), nobody can say whether the native host is registered`);
  return result;
}

const hostDir = () => path.join(stateDir(), 'native-host');
const launcher = () => path.join(hostDir(), windows ? 'host.cmd' : 'host.sh');

/** The manifests of all browsers here. On Windows there is one, and the registry points to it. */
function manifests(): string[] {
  const name = `${NATIVE_HOST_NAME}.json`;
  if (windows) return [path.join(hostDir(), name)];
  const [base, browsers] = process.platform === 'darwin'
    ? ['Library/Application Support', ['Google/Chrome', 'Chromium', 'Microsoft Edge', 'BraveSoftware/Brave-Browser']]
    : ['.config', ['google-chrome', 'chromium', 'microsoft-edge', 'BraveSoftware/Brave-Browser']];
  return (browsers as string[])
    .map((browser) => path.join(os.homedir(), base as string, browser))
    .filter((dir) => fs.existsSync(dir))
    .map((dir) => path.join(dir, 'NativeMessagingHosts', name));
}

/** Chrome starts one file, without arguments and variables of ours, so this one names the port, Node and the program. */
export function launcherText(node: string, entry: string, forWindows = windows): string {
  if (!forWindows) {
    const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
    return `#!/bin/sh\nexport NSM_PORT=${hubPort()}\nexec ${quote(node)} ${quote(entry)} native-host "$@"\n`;
  }
  const quote = (text: string) => `"${text.replaceAll('%', '%%')}"`;
  // cmd.exe reads this file line by line, in UTF-8 after the first one.
  return `@chcp 65001 >nul\r\n@set "NSM_PORT=${hubPort()}"\r\n@${quote(node)} ${quote(entry)} native-host %*\r\n`;
}

/** Lets these extensions start the host. Only when asked for: the WebSocket is the usual way, and an antivirus may question this one. */
export function registerNativeHost(entry: string, extensionIds: string[], hostsKey = CHROME_HOSTS_KEY) {
  fs.mkdirSync(hostDir(), { recursive: true });
  // The path a version manager gives to a terminal may be gone when Chrome starts the host.
  fs.writeFileSync(launcher(), launcherText(fs.realpathSync(process.execPath), entry), { mode: 0o700 });
  const manifest = {
    name: NATIVE_HOST_NAME,
    description: 'Not Simple MCP hub',
    path: launcher(),
    type: 'stdio',
    allowed_origins: extensionIds.map((id) => `chrome-extension://${id}/`),
  };
  for (const file of manifests()) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
  }
  if (!windows) return;
  const { status, stderr } = reg('add', `${hostsKey}\\${NATIVE_HOST_NAME}`, '/ve', '/t', 'REG_SZ', '/d', manifests()[0], '/f');
  if (status !== 0) throw new Error(`The native host is not registered: ${stderr.trim()}`);
}

export function isNativeHostRegistered(hostsKey = CHROME_HOSTS_KEY): boolean {
  const known = !windows || reg('query', `${hostsKey}\\${NATIVE_HOST_NAME}`, '/ve').status === 0;
  return known && fs.existsSync(launcher()) && manifests().some((file) => fs.existsSync(file));
}

export function removeNativeHost(hostsKey = CHROME_HOSTS_KEY) {
  if (windows && reg('query', `${hostsKey}\\${NATIVE_HOST_NAME}`).status === 0) {
    const { status, stderr } = reg('delete', `${hostsKey}\\${NATIVE_HOST_NAME}`, '/f');
    if (status !== 0) throw new Error(`The native host is still registered: ${stderr.trim()}`);
  }
  for (const file of manifests()) fs.rmSync(file, { force: true });
  fs.rmSync(hostDir(), { recursive: true, force: true });
}
