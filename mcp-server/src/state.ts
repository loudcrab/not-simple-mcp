// Keys and pairings in ~/.not-simple-mcp, read from disk each time: several hub processes share them.
import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Pairing {
  key: string;
  label: string;
  pairedAt: string;
  /** From the Origin header of the paired connection, for the native host's allowed_origins. */
  extensionId?: string;
}

export interface Pairings {
  browsers: Record<string, Pairing>;
  /** codeIdOf(code) → the browser it paired. A code never works twice, not even when setup is run again. */
  usedCodes: Record<string, string>;
}

// os.homedir() reads the environment on every call, so tests can move it.
export const stateDir = () => path.join(os.homedir(), '.not-simple-mcp');
const file = (name: string) => path.join(stateDir(), name);
const KEY = /^[0-9a-f]{64}$/;
/** Second line of hub-key until the first pairing, see loadHubKey. */
const OLD_EXTENSIONS = 'old extensions allowed';

function readText(name: string): string | null {
  try {
    return fs.readFileSync(file(name), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

const system32 = (name: string) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);
const icacls = (...args: string[]) => spawnSync(system32('icacls.exe'), args, { windowsHide: true }).status === 0;

/**
 * Whether every entry of the folder and its files is for one of `accounts`, and none comes from the parent.
 * undefined when Windows could not say: another process removed a file while it went through them.
 */
function isPrivate(dir: string, accounts: string[]): boolean | undefined {
  const saved = path.join(os.tmpdir(), `nsm-acl-${randomBytes(8).toString('hex')}`);
  try {
    if (!icacls(dir, '/save', saved, '/T')) return undefined;
    const lists = fs.readFileSync(saved, 'utf16le').split(/\r?\n/).filter((line) => line.startsWith('D:'));
    const holders = lists.flatMap((list) => [...list.matchAll(/;([^;)]*)\)/g)].map((entry) => entry[1]));
    return /^D:P/.test(lists[0]) && holders.length > 0 && holders.every((holder) => accounts.includes(holder));
  } finally {
    fs.rmSync(saved, { force: true });
  }
}

/**
 * Leaves the folder to the current user, and on Windows to SYSTEM and Administrators, as in the rest of the
 * profile. New files inherit that. Returns false when others had access until now.
 */
export function secureDir(): boolean {
  const dir = stateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    const wasPrivate = (fs.statSync(dir).mode & 0o077) === 0;
    if (!wasPrivate) fs.chmodSync(dir, 0o700);
    return wasPrivate;
  }
  const sid = spawnSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true })
    .stdout?.match(/S-1-[\d-]+/)?.[0];
  if (!sid) throw new Error('Windows did not name the current user');
  // Windows writes the built-in administrator as LA.
  const accounts = [sid, 'SY', 'BA', ...(sid.endsWith('-500') ? ['LA'] : [])];
  const grants = [sid, 'S-1-5-18', 'S-1-5-32-544'].map((who) => `*${who}:(OI)(CI)F`);
  let repairs = 0;
  for (let look = 0; look < 8; look++) {
    const answer = isPrivate(dir, accounts);
    if (answer) return repairs === 0;
    if (answer === undefined && look < 4) continue;
    // This alone is enough for a new folder, and does not disturb other hubs that start now. Entries set on
    // the folder itself or on its files survive it, so those are reset the next time.
    if (repairs++ > 0) icacls(dir, '/reset', '/T');
    icacls(dir, '/inheritance:r', '/grant:r', ...grants);
  }
  throw new Error(`Could not limit access to ${dir} to the current user`);
}

function writeTemp(name: string, text: string): string {
  const temp = file(`${name}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(temp, text, { mode: 0o600, flush: true });
  return temp;
}
/** An antivirus holds a file it has just seen written, and Windows refuses to move it for that moment. */
function retried(act: () => void) {
  for (let left = 40; ; left--) {
    try {
      return act();
    } catch (err) {
      if (!left || !['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}
const move = (from: string, to: string) => retried(() => fs.renameSync(from, to));
const writeAtomic = (name: string, text: string) => move(writeTemp(name, text), file(name));

const keyIn = (text: string | null) => {
  const key = text?.split('\n')[0].trim() ?? '';
  return KEY.test(key) ? key : null;
};

/** Key file → the key this process saw in it last. */
const seen = new Map<string, string>();

/**
 * The key that agents, the CLI and second hub processes present. Created when there is none, and only then
 * can extensions of 2.4 be let in: their token is there and nothing says that a key was ever here before.
 */
export function loadHubKey(): string {
  const known = seen.get(file('hub-key'));
  try {
    const text = readText('hub-key');
    const key = keyIn(text) ?? createKey(text === null && !known);
    seen.set(file('hub-key'), key);
    return key;
  } catch (err) {
    // A disk problem must not stop a hub that is already running.
    if (!known) throw err;
    return known;
  }
}

function createKey(isNew: boolean): string {
  secureDir();
  const pairedBefore = ['pairings.json', 'bridge-token.retired'].some((name) => fs.existsSync(file(name)));
  const old = isNew && !pairedBefore && fs.existsSync(file('bridge-token'));
  const temp = writeTemp('hub-key', `${randomBytes(32).toString('hex')}\n${old ? OLD_EXTENSIONS : ''}\n`);
  try {
    if (!isNew) fs.rmSync(file('hub-key'), { force: true });
    // Unlike a rename, a link never replaces the key another process has just made.
    retried(() => fs.linkSync(temp, file('hub-key')));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  } finally {
    fs.rmSync(temp, { force: true });
  }
  const key = keyIn(readText('hub-key'));
  if (!key) throw new Error(`${file('hub-key')} is not readable`);
  return key;
}

/** null when the file is there but cannot be read as pairings. */
export function loadPairings(): Pairings | null {
  try {
    const text = readText('pairings.json');
    if (text === null) return { browsers: {}, usedCodes: {} };
    const { browsers, usedCodes } = JSON.parse(text) as Pairings;
    const readable = browsers && usedCodes && Object.values(browsers).every((p) => KEY.test(p?.key));
    return readable ? { browsers, usedCodes } : null;
  } catch {
    return null;
  }
}

export function savePairing(browserId: string, pairing: Pairing, codeId: string) {
  writeAtomic('hub-key', `${loadHubKey()}\n`);
  const known = loadPairings();
  if (known === null) move(file('pairings.json'), file(`pairings.damaged-${Date.now()}.json`));
  const next: Pairings = {
    browsers: { ...known?.browsers, [browserId]: pairing },
    usedCodes: { ...known?.usedCodes, [codeId]: browserId },
  };
  writeAtomic('pairings.json', JSON.stringify(next, null, 2) + '\n');
  if (fs.existsSync(file('bridge-token'))) move(file('bridge-token'), file('bridge-token.retired'));
}

/** The token of hubs up to 2.4, or null when extensions of 2.4 may not connect. */
export function legacyToken(): string | null {
  try {
    if (readText('hub-key')?.split('\n')[1]?.trim() !== OLD_EXTENSIONS || readText('pairings.json') !== null) return null;
    return readText('bridge-token')?.trim() || null;
  } catch {
    return null;
  }
}

/** The port is the one the hub listens on and the one the asker dialled, so nobody can pass a proof on. */
export const statusProof = (key: string, port: number, nonce: string) =>
  createHmac('sha256', key).update(JSON.stringify(['nsm-status-proof', port, nonce])).digest('hex');
export const hubIdOf = (key: string) => createHmac('sha256', key).update('nsm-hub-id').digest('hex').slice(0, 16);

export function isBearer(header: string | undefined, key: string): boolean {
  const given = Buffer.from(header ?? '');
  const expected = Buffer.from(`Bearer ${key}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
