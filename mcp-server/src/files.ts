// Which local files a tool call may read (file_upload) and write (savePath).
import fs from 'node:fs';
import path from 'node:path';
import type { ToolDef } from '../../protocol/define.ts';
import { NsmError } from '../../protocol/errors.ts';
import type { PageFile } from '../../protocol/messages.ts';
import { TOOLS, isToolName } from '../../protocol/tools/index.ts';

export type Args = Record<string, unknown>;

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.webm': 'video/webm',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.ts': 'text/typescript',
  '.js': 'text/javascript',
  '.zip': 'application/zip',
};

const PICTURES = new Set(['.png', '.jpg', '.jpeg', '.pdf', '.webm', '.gif']);
const SAVE_EXTENSIONS = new Set([...PICTURES, '.json', '.jsonl', '.txt', '.md', '.js', '.ts']);
// These lists are a help and not a border: they name the places that are known.
const PRIVATE_DIRS =
  /\/(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.git|\.not-simple-mcp|\.sandbox-secrets|\.config\/gh|github cli|github-copilot|gcloud|user data|library\/(keychains|launchagents)|microsoft\/(credentials|protect|vault)|programs\/startup|autostart)\//i;
const PRIVATE_FILES =
  /^(\.env(\..*)?|id_(rsa|dsa|ecdsa|ed25519)[^.]*|.*\.(pem|key|pfx|p12|ppk|jks|keystore|kdbx)|\.npmrc|\.pypirc|\.pgpass|\.htpasswd|[._]netrc|\.git-credentials|credentials(\.json)?|\.claude\.json)$/i;
/** A sign-in only in a folder where programs keep theirs. Elsewhere it is an ordinary file, a translation for example. */
const SIGN_IN_FILES =
  /\/(\.(?![^/]+\/worktrees\/)[^/]+|appdata\/(roaming|local(?!\/temp\/))|application support)\/(.*\/)?([^/]*credentials(\.json)?|[^/]*oauth[\w-]*(\.json)?|auth\.json)$/i;
/** Folders with what an agent or an editor reads or runs at its start. Those for work inside are not meant. */
const START_FOLDERS = [
  /\/(\.(claude|codex|cursor|agents|vscode|clinerules)|\.windsurf\/rules|\.github\/instructions|(roaming|\.config|application support)\/[^/]+\/user)\/(?!worktrees\/)/i,
  /\/\.gemini\/(?!worktrees\/|(?!(skills|commands|agents|hooks|extensions|policies)\/)[^/]+\/(scratch|brain|playground)\/)/i,
];
/** The same for a file they know by its name, wherever it is. */
const START_NAMES = /^((\.mcp|claude_desktop_config|mcp_config|opencode)\.json|(claude(\.local)?|agents(\.override)?|gemini|copilot-instructions)\.md)$/i;

export const HOW_TO_PAIR = 'Update the extension and pair it: not-simple-mcp setup --pair <code from the extension>';

const deny = (message: string) => new NsmError('FILE_ACCESS', message);

const withSlashes = (file: string) => file.split(path.sep).join('/');

/** Follows links in the part of the path that exists. */
function realPath(target: string): string {
  try {
    return fs.realpathSync.native(target);
  } catch (err) {
    const parent = path.dirname(target);
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || parent === target) throw deny(`Cannot resolve ${target}`);
    // The file would be made where the link leads, and nobody has checked that place.
    if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw deny(`${target} is a link to something that does not exist`);
    return path.join(realPath(parent), path.basename(target));
  }
}

function checkedPath(raw: string): string {
  if (!path.isAbsolute(raw)) throw deny(`Use an absolute path: '${raw}' is relative to the hub's folder, not to yours`);
  const target = path.resolve(raw);
  if (process.platform === 'win32') {
    // Network and device paths, alternate streams, and names Windows would silently shorten.
    if (!/^[a-z]:\\/i.test(target) || target.slice(2).includes(':') || /[. ](\\|$)/.test(target)) {
      throw deny(`Not a plain local path: ${raw}`);
    }
  }
  const real = realPath(target);
  if (process.platform === 'win32' && !/^[a-z]:\\/i.test(real)) throw deny(`Not a local path: ${raw}`);
  if (PRIVATE_DIRS.test(withSlashes(real)) || SIGN_IN_FILES.test(withSlashes(real))) {
    throw deny(`${raw} is a place for keys, credentials or autostart entries, tools may not use it`);
  }
  if (PRIVATE_FILES.test(path.basename(real))) throw deny(`${real} has the name of a file with keys, credentials or a sign-in, tools may not use it`);
  return real;
}

function sizeOf(raw: string): number {
  const real = checkedPath(raw);
  const stat = fs.statSync(real, { throwIfNoEntry: false });
  if (!stat) throw deny(`Local file not found: ${real}`);
  if (!stat.isFile()) throw deny(`Not a file: ${real}`);
  return stat.size;
}

export function checkUpload(paths: string[]) {
  const total = paths.reduce((sum, p) => sum + sizeOf(p), 0);
  if (total > MAX_UPLOAD_BYTES) {
    throw new NsmError('TOO_LARGE', `The files take ${total} bytes together, the limit is ${MAX_UPLOAD_BYTES}`);
  }
}

export function readUpload(paths: string[]): PageFile[] {
  checkUpload(paths);
  return paths.map((p) => ({
    name: path.basename(p),
    mimeType: MIME_MAP[path.extname(p).toLowerCase()] || 'application/octet-stream',
    base64: fs.readFileSync(checkedPath(p)).toString('base64'),
  }));
}

export function checkSave(raw: string, overwrite: boolean): string {
  const target = checkedPath(raw);
  const extension = path.extname(target).toLowerCase();
  if (!SAVE_EXTENSIONS.has(extension)) throw deny(`savePath must end in ${[...SAVE_EXTENSIONS].join(', ')}`);
  if (!PICTURES.has(extension)) {
    if (START_NAMES.test(path.basename(target))) throw deny(`${target} has a name that an agent or an editor reads or runs at its start, in any folder. Choose another name`);
    if (START_FOLDERS.some((rule) => rule.test(withSlashes(target)))) throw deny(`${raw} is what an agent or an editor reads or runs at its start. Choose another folder`);
  }
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw deny(`Not a file: ${target}`);
  if (stat && !overwrite) throw deny(`${target} already exists. Choose another savePath or pass overwrite: true`);
  return target;
}

// ─── a call and the calls inside browser_batch ──────────────────────────────

interface Step extends Args {
  tool?: string;
  name?: string;
  arguments?: Args;
  args?: Args;
}
const stepsOf = (tool: string, args: Args) => (tool === 'browser_batch' && Array.isArray(args.steps) ? (args.steps as Step[]) : []);
const stepTool = (step: Step) => String(step?.tool || step?.name || '');
const stepArgs = (step: Step): Args => step?.arguments || step?.args || {};
export const toolDef = (name: string): ToolDef | undefined => (isToolName(name) ? TOOLS[name] : undefined);

/** Applies `change` to the arguments of the call and of every nested step. */
export function mapCalls(tool: string, args: Args, change: (tool: string, args: Args) => Args): Args {
  const own = change(tool, args);
  const steps = stepsOf(tool, own);
  if (steps.length === 0) return own;
  return {
    ...own,
    steps: steps.map((step) => {
      if (!step || typeof step !== 'object') return step;
      const { args: _alias, ...rest } = step;
      return { ...rest, arguments: mapCalls(stepTool(step), stepArgs(step), change) };
    }),
  };
}

const savePathOf = (args: Args) => (typeof args.savePath === 'string' ? args.savePath.trim() : '');
export const uploadPathsOf = (tool: string, args: Args) =>
  tool === 'file_upload' && !args.files && Array.isArray(args.paths) ? args.paths.map(String) : [];

/** Relative paths belong to the process that received the call, so it makes them absolute. */
export const absolutePaths = (tool: string, args: Args, cwd: string) =>
  mapCalls(tool, args, (name, own) => {
    const paths = uploadPathsOf(name, own);
    return {
      ...own,
      ...(savePathOf(own) ? { savePath: path.resolve(cwd, savePathOf(own)) } : {}),
      ...(paths.length > 0 ? { paths: paths.map((p) => path.resolve(cwd, p)) } : {}),
    };
  });

/** Checks every path before the call leaves the hub and asks for the data savePath needs. */
export const prepareCall = (tool: string, args: Args, { legacy = false } = {}) =>
  mapCalls(tool, args, (name, own) => {
    let next = own;
    const savePath = savePathOf(own);
    if (savePath) {
      checkSave(savePath, own.overwrite === true);
      const { savePath: _path, overwrite, ...rest } = own;
      next = {
        ...rest,
        ...(toolDef(name)?.savePathNeedsBase64 ? { includeBase64: true } : {}),
        ...(legacy ? {} : { savePath, ...(overwrite === undefined ? {} : { overwrite }) }),
      };
    }
    const paths = uploadPathsOf(name, own);
    if (paths.length > 0 && legacy) {
      throw deny(`This browser is connected without pairing, so it gets no files from disk. ${HOW_TO_PAIR}`);
    }
    checkUpload(paths);
    return next;
  });

export const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** A handler that answers { error } has failed, whatever the envelope says. */
export const resultError = (result: unknown): string | null =>
  isObject(result) && typeof result.error === 'string' && result.error ? result.error : null;

function save(args: Args, result: Record<string, unknown>): Record<string, unknown> {
  const { base64, textContent, jsonl } = result;
  let data: Buffer;
  if (typeof base64 === 'string') data = Buffer.from(base64, 'base64');
  else if (typeof textContent === 'string') data = Buffer.from(textContent, 'utf8');
  else if (typeof jsonl === 'string') data = Buffer.from(jsonl, 'utf8');
  else return { ...result, saveError: 'This result has nothing to save, savePath was not written' };

  let savedTo: string;
  try {
    savedTo = checkSave(savePathOf(args), args.overwrite === true);
    fs.mkdirSync(path.dirname(savedTo), { recursive: true });
    fs.writeFileSync(savedTo, data, { flag: args.overwrite === true ? 'w' : 'wx' });
  } catch (err) {
    // The action itself is done, so it must not look failed.
    return { ...result, saveError: `Done, but not saved: ${err instanceof Error ? err.message : String(err)}` };
  }
  const out: Record<string, unknown> = { ...result, savedTo, byteLength: data.length };
  if (args.includeBase64 === true) return out;
  delete out.base64;
  if (typeof jsonl === 'string' && jsonl.length > 4000) {
    out.jsonlPreview = jsonl.slice(0, 1500) + '\n...[saved to disk]';
    delete out.jsonl;
  }
  if (typeof textContent === 'string' && textContent.length > 4000) {
    out.textPreview = textContent.slice(0, 1500) + '\n...[saved to disk]';
    delete out.textContent;
  }
  return out;
}

/** Writes savePath files, those of batch steps included. `args` are the ones the agent sent. */
export function finishCall(tool: string, args: Args, result: unknown): unknown {
  if (!isObject(result)) return result;
  if (savePathOf(args)) return save(args, result);
  const steps = stepsOf(tool, args);
  if (steps.length === 0 || !Array.isArray(result.results)) return result;
  return {
    ...result,
    results: result.results.map((entry: unknown) => {
      if (!isObject(entry) || entry.status !== 'ok') return entry;
      const error = resultError(entry.result);
      if (error !== null) return { ...entry, status: 'error', error };
      const step = steps[Number(entry.step) - 1];
      return step ? { ...entry, result: finishCall(stepTool(step), stepArgs(step), entry.result) } : entry;
    }),
  };
}
