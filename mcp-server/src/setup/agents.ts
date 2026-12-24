// The agents on this computer, and the one place that changes their configs.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isObject } from '../files.ts';
import { isThere } from '../state.ts';
import { hasOnlyProgram, withProgram, type Program } from './toml.ts';

type Server = Record<string, unknown>;
type Servers = Record<string, Server>;

export interface Agent {
  name: string;
  config: string;
  /** Where this agent looks for skills of the user. */
  skills: string;
  /** Throws when the config cannot be read. */
  read(): Servers;
  /** All of them or none: when it throws, the entries are as before. */
  write(changed: Servers, before: Servers): void;
  /** Only for an agent that goes by such a word in an entry. The others start the server all the same. */
  isOff?(server: Server): boolean;
}

const windows = process.platform === 'win32';
export const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
const home = (...parts: string[]) => path.join(os.homedir(), ...parts);
export const slashes = (file: string) => file.replaceAll('\\', '/');

// ─── configs in JSON ────────────────────────────────────────────────────────

const BOM = '\uFEFF';
/** In JSON. Codex takes one in its config.toml. */
const hasBom = (file: string) => file.endsWith('.json') && readText(file).startsWith(BOM);
const readText = (file: string) => (isThere(file) ? fs.readFileSync(file, 'utf8') : '');

function readJson(file: string): { all: Record<string, unknown>; servers: Servers } {
  const text = readText(file).replace(BOM, '');
  let all: unknown;
  try {
    all = text.trim() ? JSON.parse(text) : {};
  } catch (err) {
    throw new Error(`it is not plain JSON (${messageOf(err)}). Take out the comments and spare commas and run setup again, or add the entry that setup prints yourself`);
  }
  if (!isObject(all)) throw new Error('it is not a JSON object');
  const servers = all.mcpServers ?? {};
  if (!isObject(servers)) throw new Error('mcpServers is not an object');
  return { all, servers: servers as Servers };
}

/** An entry that is undefined goes away. */
function writeJson(config: string, changed: Record<string, Server | undefined>) {
  const { all, servers } = readJson(config);
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify({ ...all, mcpServers: { ...servers, ...changed } }, null, 2) + '\n');
}

const jsonAgent = (name: string, config: string, skills: string): Agent => ({
  name,
  config,
  skills,
  read: () => readJson(config).servers,
  write: (changed) => writeJson(config, changed),
});

// ─── agents with a command of their own ─────────────────────────────────────

function findCommand(name: string): string | undefined {
  const names = windows ? [`${name}.exe`, `${name}.cmd`] : [name];
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  return dirs.flatMap((dir) => names.map((file) => path.join(dir, file))).find((file) => fs.existsSync(file));
}

function run(command: string, args: string[]): string {
  const options = { cwd: os.homedir(), encoding: 'utf8', timeout: 60_000, windowsHide: true } as const;
  // A .cmd file runs only in cmd.exe, which has no way to pass a quote or a percent sign as they are.
  const unsafe = windows && args.find((arg) => /["%\r\n]/.test(arg));
  if (unsafe) throw new Error(`${path.basename(command)} cannot be given ${unsafe}`);
  const { status, stdout, stderr, error } = windows
    ? spawnSync([command, ...args].map((part) => `"${part}"`).join(' '), { ...options, shell: true })
    : spawnSync(command, args, options);
  if (status !== 0) {
    // Codex puts long warnings before the reason.
    const said = (stderr.trim() || stdout.trim()).replace(/^([^]+?)\r?\n(error\b[^]*)$/i, '$2\n$1');
    throw new Error(`"${[path.basename(command), ...args].join(' ')}" failed: ${error?.message ?? said}`);
  }
  return stdout;
}

const envArgs = (flag: string, server: Server) =>
  Object.entries(isObject(server.env) ? server.env : {}).flatMap(([key, value]) => [flag, `${key}=${String(value)}`]);
const commandOf = (server: Server) => [String(server.command), ...(server.args as string[])];

function claudeCode(command: string): Agent {
  const own = process.env.CLAUDE_CONFIG_DIR;
  const config = path.join(own || os.homedir(), '.claude.json');
  return {
    name: 'Claude Code',
    config,
    skills: path.join(own || home('.claude'), 'skills'),
    read: () => readJson(config).servers,
    write(changed, before) {
      try {
        for (const [name, server] of Object.entries(changed)) {
          if (before[name]) run(command, ['mcp', 'remove', '--scope', 'user', name]);
          run(command, ['mcp', 'add', '--scope', 'user', name, ...envArgs('-e', server), '--', ...commandOf(server)]);
        }
        // The command has no option for the other settings of an entry, a time limit for example.
        const { servers } = readJson(config);
        const whole = Object.fromEntries(Object.entries(changed).map(([name, server]) => [name, { ...server, ...servers[name] }]));
        if (hasBom(config) || !isDeepStrictEqual({ ...servers, ...whole }, servers)) writeJson(config, whole);
      } catch (err) {
        // Not with the command: it has just refused, and it does not take every value the file may hold.
        if (!isAsBefore(this, before)) writeJson(config, Object.fromEntries(Object.keys(changed).map((name) => [name, before[name]])));
        throw err;
      }
    },
  };
}

const codex = (command: string, config = path.join(process.env.CODEX_HOME || home('.codex'), 'config.toml')): Agent => ({
  name: 'Codex',
  config,
  skills: home('.agents', 'skills'),
  read() {
    const list = JSON.parse(run(command, ['mcp', 'list', '--json'])) as { name: string; enabled?: boolean; transport: Server }[];
    return Object.fromEntries(list.map(({ name, enabled, transport: { command, args, env } }) => [name, { command, args, env: env ?? {}, ...(enabled === false ? { enabled } : {}) }]));
  },
  isOff: ({ enabled }) => enabled === false,
  write(changed, before) {
    const old = readText(config);
    const has = (name: string, server: Server) => {
      try {
        return isDeepStrictEqual(this.read()[name], server);
      } catch {
        return false;
      }
    };
    try {
      for (const [name, server] of Object.entries(changed)) {
        const text = readText(config);
        const program = server as unknown as Program;
        // The command writes an entry anew, without anything else that a person has set in it.
        const inPlace = before[name] && withProgram(text, name, program);
        if (inPlace) {
          fs.writeFileSync(config, inPlace);
          if (has(name, server)) continue;
          fs.writeFileSync(config, text);
        }
        if (before[name] && !hasOnlyProgram(text, name)) throw new Error(`[mcp_servers.${name}] has settings of yours and a form that setup cannot change without losing them. ${byHand(program)}`);
        run(command, ['mcp', 'add', name, ...envArgs('--env', server), '--', ...commandOf(server)]);
      }
    } catch (err) {
      if (readText(config) !== old) fs.writeFileSync(config, old);
      throw err;
    }
  },
});

const byHand = ({ command, args, env }: Program) =>
  `Change it yourself: command = ${JSON.stringify(command)}, args = ${JSON.stringify(args)}, and in env NSM_PORT = ${JSON.stringify(env.NSM_PORT)}. An entry with a url loses the url and its headers`;

/** Cursor reads the skills of ~/.agents too. */
export function findAgents(): Agent[] {
  const claude = findCommand('claude');
  const codexCommand = findCommand('codex');
  return [
    ...(claude ? [claudeCode(claude)] : []),
    ...(codexCommand ? [codex(codexCommand)] : []),
    ...(fs.existsSync(home('.cursor')) ? [jsonAgent('Cursor', home('.cursor', 'mcp.json'), home('.agents', 'skills'))] : []),
    ...(fs.existsSync(home('.gemini')) ? [{ ...jsonAgent('Gemini', home('.gemini', 'config', 'mcp_config.json'), home('.gemini', 'config', 'skills')), isOff: ({ disabled }: Server) => disabled === true }] : []),
  ];
}

// ─── one entry in every config ──────────────────────────────────────────────

const NAME = 'not-simple-mcp';

/** The file a server entry starts, if it is a file. */
const programOf = (server: unknown): string | undefined =>
  isObject(server) && Array.isArray(server.args) ? server.args.map(String).find((arg) => path.isAbsolute(arg)) : undefined;

function startsThisProgram(server: unknown): boolean {
  if (!isObject(server)) return false;
  if ([server.command, server.args].flat().some((part) => /^not-simple-mcp(@|$)/.test(String(part)))) return true;
  try {
    const { name } = JSON.parse(fs.readFileSync(path.join(path.dirname(programOf(server) ?? ''), '../package.json'), 'utf8')) as { name?: unknown };
    return name === NAME;
  } catch {
    return false;
  }
}

/** People gave the server other names too. A second entry would show an agent every tool twice. */
export const ourServers = (servers: Servers) =>
  Object.entries(servers).filter(([name, server]) => /^not[-_]simple[-_]mcp$/.test(name) || startsThisProgram(server));

/** The entry works when its program is there, or when npx brings it. */
export const programMissing = (server: Server) => {
  const program = programOf(server);
  return program !== undefined && !fs.existsSync(program);
};

export const offIn = (agent: Agent, servers: [string, Server][]) => servers.filter(([, server]) => agent.isOff?.(server)).map(([name]) => name);

export function serverEntry(entry: string, old: Server = {}): Server {
  // An address, under the name each agent has for it, does not know the hub key. The other settings stay.
  const { type, url, httpUrl, serverUrl, ...rest } = old;
  const kept = typeof old.command === 'string' ? old : rest;
  const env = (kept.env ?? {}) as Record<string, string>;
  return { ...kept, command: 'node', args: [slashes(entry)], env: { ...env, NSM_PORT: process.env.NSM_PORT || env.NSM_PORT || '18991' } };
}

/** Copies the file next to itself. Returns the copy, or null when there is nothing to copy. */
function backup(file: string): string | null {
  if (!isThere(file)) return null;
  const copy = `${file}.${new Date().toISOString().replace(/\D/g, '')}.bak`;
  fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
  return copy;
}

export interface Change {
  changed: boolean;
  copy: string | null;
  /** Entries of ours that a person has switched off. They stay so. */
  off: string[];
}

/** Throws, and has not written anything, when the config cannot be read. */
export function register(agent: Agent, entry: string): Change {
  let before: Servers;
  try {
    before = agent.read();
  } catch (err) {
    throw new Error(`${agent.config} is not changed: ${messageOf(err)}`);
  }
  const names = ourServers(before).map(([name]) => name);
  const wanted = Object.fromEntries((names.length ? names : [NAME]).map((name) => [name, serverEntry(entry, before[name])]));
  const changed = Object.fromEntries(Object.entries(wanted).filter(([name, server]) => !isDeepStrictEqual(before[name], server)));
  const off = offIn(agent, Object.entries(wanted));
  // A BOM left by an older installer is worth a rewrite: many clients cannot parse it.
  if (Object.keys(changed).length === 0 && !hasBom(agent.config)) return { changed: false, copy: null, off };
  const copy = backup(agent.config);
  try {
    agent.write(changed, before);
    return { changed: true, copy, off };
  } catch (err) {
    const state = isAsBefore(agent, before) ? 'is not changed' : 'is changed and has no entry that works';
    throw new Error(`${agent.config} ${state}: ${messageOf(err).replace(/\.$/, '')}${copy ? `. The file as it was: ${copy}` : ''}`);
  }
}

function isAsBefore(agent: Agent, before: Servers): boolean {
  try {
    return isDeepStrictEqual(agent.read(), before);
  } catch {
    return false;
  }
}

// ─── the skill ──────────────────────────────────────────────────────────────

function writeIfChanged(file: string, text: string): boolean {
  if (isThere(file) && fs.readFileSync(file, 'utf8') === text) return false;
  backup(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return true;
}

export const skillFile = (agent: Agent) => path.join(agent.skills, NAME, 'SKILL.md');

/** Changed files keep a copy: people edit the description to say when an agent takes the skill. */
export function installSkill(agent: Agent, entry: string): boolean {
  const sources = ['skill', `../../skill/${NAME}`].map((dir) => path.resolve(path.dirname(entry), dir));
  const source = sources.find((dir) => fs.existsSync(dir));
  if (!source) throw new Error(`The skill is not at ${sources.join(' or ')}`);
  const target = path.dirname(skillFile(agent));
  const configFile = path.join(target, 'scripts', 'nsm-config.json');
  const texts = ['SKILL.md', 'scripts/nsm-cli.mjs'].map((name) => [path.join(target, name), fs.readFileSync(path.join(source, name), 'utf8')]);
  const config = { ...readJson(configFile).all, mcpServerEntry: slashes(entry) };
  return [...texts, [configFile, JSON.stringify(config, null, 2) + '\n']].map(([file, text]) => writeIfChanged(file, text)).some(Boolean);
}
