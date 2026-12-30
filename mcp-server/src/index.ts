#!/usr/bin/env node
// Not Simple MCP: MCP server over stdio, the hub, and the command line
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { isPairingCode } from '../../protocol/handshake.ts';
import { resolveCodeMode } from './code-mode.ts';
import { absolutePaths, type Args } from './files.ts';
import { api, browserStatus, withHub } from './hub-client.ts';
import { HUB_VERSION, NotSimpleMcpCoordinator, hubPort } from './hub.ts';
import { removeNativeHost, runNativeHost } from './native-host.ts';
import { RpcServer } from './rpc.ts';
import { doctor } from './setup/doctor.ts';
import { setup } from './setup/setup.ts';

const ENTRY = fileURLToPath(import.meta.url);

const USAGE = `Usage: not-simple-mcp [command]

  (no command)               the MCP server over stdio, this is what an agent runs [--code-mode]
  --hub-only                 only the hub, for clients of http://127.0.0.1:18991/mcp, until you stop it [--code-mode]
  setup [--pair <code>]      add the server and the skill to the agents here and pair the browser
  doctor [--json]            check every part and say what to fix
  status                     what the hub knows, as JSON
  call <tool> [json args]    call one tool: [--session <id>] [--browser <id or label>] [--save <file>] [--overwrite] [--args-file <file>]
  setup --native-host        also let the paired extension start the hub itself, through Chrome's native messaging
  native-host --remove       take that back`;

class UsageError extends Error {}

async function serve(hubOnly: boolean, codeMode: boolean) {
  const sessionId = process.env.NSM_SESSION_ID || `nsm_${process.pid}_${Math.random().toString(36).slice(2, 6)}`;
  // Shared HTTP /mcp enters Code Mode only when started explicitly via --hub-only --code-mode,
  // never because a --code-mode stdio agent happened to start first or win primary failover.
  const coordinator = new NotSimpleMcpCoordinator(hubPort(), { codeMode: hubOnly && codeMode });
  if (!hubOnly) coordinator.setClientIdentity(sessionId, process.env.NSM_AGENT_NAME || '');
  if (hubOnly) {
    const info = await coordinator.start();
    console.error(
      `[Not Simple MCP Hub v${HUB_VERSION}] Running in ${info.mode} mode on http://127.0.0.1:${info.port} (MCP HTTP: http://127.0.0.1:${info.port}/mcp${codeMode ? ', code-mode' : ''})`
    );
    return;
  }

  // An agent shows a server that ends as broken and does not say why, so this one stays and tells it in every answer.
  const refusal = await coordinator.start().then(
    () => null,
    (err: Error) => Object.assign(err, { message: `${err.message}\nWhen this is solved, restart the agent.` })
  );
  if (refusal) console.error(`[Not Simple MCP] ${refusal.message}`);
  const rpc = new RpcServer(refusal ? () => Promise.reject(refusal) : coordinator.callExtensionTool, { codeMode });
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
    rpc.endSession(sessionId);
    void coordinator.end(sessionId).finally(() => process.exit(0));
  });
}

type Values = Record<string, string | boolean | undefined>;

async function callTool([tool, json]: string[], values: Values): Promise<boolean> {
  const file = values['args-file'];
  const given = JSON.parse(typeof file === 'string' ? fs.readFileSync(path.resolve(file), 'utf8') : (json ?? '{}')) as Args;
  const browser = values.browser || process.env.NSM_BROWSER_ID;
  const args = { ...(browser ? { browserId: browser } : {}), ...(values.save ? { savePath: values.save } : {}), ...given, ...(values.overwrite ? { overwrite: true } : {}) };
  const body = { sessionId: values.session || process.env.NSM_SESSION_ID || 'nsm-default', tool, arguments: absolutePaths(tool, args, process.cwd()) };
  const { ok, error, result } = await withHub(async () => {
    await browserStatus();
    return (await (await api('/api/tool', body)).json()) as { ok: boolean; error?: string; result?: unknown };
  });
  if (!ok) console.error(`Error: ${error}`);
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
  return ok;
}

const text = { type: 'string' } as const;
const flag = { type: 'boolean' } as const;

interface Command {
  options?: ParseArgsConfig['options'];
  /** How many arguments without a name it takes. */
  takes?: [least: number, most: number];
  /** Resolves with false when it did not work. */
  run(values: Values, given: string[]): Promise<boolean | void>;
}

const COMMANDS: Record<string, Command> = {
  '': {
    options: { 'hub-only': flag, 'code-mode': flag },
    run: (values) => serve(Boolean(values['hub-only']), resolveCodeMode(values['code-mode'])),
  },
  setup: {
    options: { pair: text, 'native-host': flag },
    async run({ pair, 'native-host': nativeHost }) {
      const code = typeof pair === 'string' ? pair.trim().toLowerCase() : undefined;
      if (code !== undefined && !isPairingCode(code)) throw new UsageError('The pairing code is 32 characters 0-9 a-f, copy it from the extension');
      return setup(ENTRY, { code, nativeHost: Boolean(nativeHost) });
    },
  },
  doctor: { options: { json: flag }, run: ({ json }) => doctor(ENTRY, Boolean(json)) },
  status: {
    async run() {
      console.log(JSON.stringify(await withHub(browserStatus), null, 2));
    },
  },
  call: {
    options: { session: text, browser: text, save: text, overwrite: flag, 'args-file': text },
    takes: [1, 2],
    run: (values, given) => callTool(given, values),
  },
  // Chrome starts it with the address of the extension, and on Windows with the window of the extension too.
  'native-host': {
    options: { remove: flag, 'parent-window': text },
    takes: [0, 1],
    async run({ remove }, [origin]) {
      if (remove) {
        removeNativeHost();
        return console.log('The native host is not registered any more.');
      }
      if (!/^chrome-extension:\/\/[a-p]{32}\/$/.test(origin ?? '')) throw new UsageError('native-host is started by Chrome');
      await runNativeHost(origin);
    },
  },
};

async function main(argv: string[]) {
  const name = argv[0] && !argv[0].startsWith('-') ? argv[0] : '';
  try {
    if (argv.includes('--help') || argv.includes('-h')) return console.log(USAGE);
    if (!Object.hasOwn(COMMANDS, name)) throw new UsageError(`Unknown command: ${name}`);
    const { options = {}, takes: [least, most] = [0, 0], run } = COMMANDS[name];
    let parsed;
    try {
      parsed = parseArgs({ args: argv.slice(name ? 1 : 0), options, allowPositionals: true });
    } catch (err) {
      throw new UsageError((err as Error).message);
    }
    const { values, positionals } = parsed;
    if (positionals.length < least) throw new UsageError(`${name}: an argument is missing`);
    if (positionals.length > most) throw new UsageError(`Unknown argument: ${positionals[most]}`);
    // Not process.exit: it cuts off a long answer that a pipe has not taken yet.
    if ((await run(values as Values, positionals)) === false) process.exitCode = 1;
  } catch (err) {
    if (!(err instanceof UsageError)) {
      console.error(name ? (err as Error).message : ['[Not Simple MCP Fatal]', err].join(' '));
      process.exit(1);
    }
    console.error(`${err.message}\n\n${USAGE}`);
    process.exit(2);
  }
}

void main(process.argv.slice(2));
