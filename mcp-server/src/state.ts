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
const ASK_COMPANY = 'If a rule of your company blocks this program, ask for it to be allowed.';

/** '' when it worked, otherwise why not, for the person who has to put it right. */
function icacls(...args: string[]): string {
  const { error, status } = spawnSync(system32('icacls.exe'), args, { windowsHide: true });
  if (error) return `Windows did not run icacls.exe (${(error as NodeJS.ErrnoException).code}). ${ASK_COMPANY}`;
  return status === 0 ? '' : `icacls.exe ended with code ${status}. If the folder belongs to another account, delete it and pair the browser again. ${ASK_COMPANY}`;
}

const NO_RIGHTS =
  'Its disk keeps no access rights, as FAT32, exFAT and some network folders do not. Not Simple MCP needs a user folder on a disk that keeps them, such as NTFS.';
/** The hub does not start then: a key that others can read is worse than none. */
const notClosed = (dir: string, why: string) =>
  new Error(`Not Simple MCP does not start, because other accounts could read the keys of your browser in ${dir}. ${why}`);

/** Tries again while Windows refuses: an antivirus holds a file it has just seen written, another hub holds the lock. */
function retried<T>(act: () => T, forMs = 1000): T {
  for (const end = Date.now() + forMs; ; ) {
    try {
      return act();
    } catch (err) {
      if (Date.now() > end || !['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

/** Two flags of libuv for Windows, EXLOCK and TEMPORARY: nobody else can open the file, and it is gone with its holder, even a killed one. */
const LOCK = fs.constants.O_CREAT | fs.constants.O_RDWR | 0x10000000 | 0x40;

/**
 * Whether every entry of the folder and its files is for one of `accounts`, and none comes from the parent.
 * undefined when Windows could not say: another process removed a file while it went through them.
 */
function isPrivate(dir: string, accounts: string[]): boolean | undefined {
  const saved = path.join(os.tmpdir(), `nsm-acl-${randomBytes(8).toString('hex')}`);
  try {
    if (icacls(dir, '/save', saved, '/T')) return undefined;
    const lists = fs.readFileSync(saved, 'utf16le').split(/\r?\n/).filter((line) => line.startsWith('D:'));
    const holders = lists.flatMap((list) => [...list.matchAll(/;([^;)]*)\)/g)].map((entry) => entry[1]));
    return /^D:P/.test(lists[0]) && holders.length > 0 && holders.every((holder) => accounts.includes(holder));
  } finally {
    fs.rmSync(saved, { force: true });
  }
}

/**
 * Leaves the folder to the current user, and on Windows to SYSTEM and Administrators, as in the rest of the
 * profile. New files inherit that. Returns false when others had access until now and this call has ended it.
 */
export function secureDir(): boolean {
  const dir = stateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    const closed = () => (fs.statSync(dir).mode & 0o077) === 0;
    if (closed()) return true;
    try {
      fs.chmodSync(dir, 0o700);
    } catch (err) {
      throw notClosed(dir, `${(err as Error).message}. If the folder belongs to another account, delete it and pair the browser again.`);
    }
    // Some disks accept the change and keep nothing of it.
    if (!closed()) throw notClosed(dir, NO_RIGHTS);
    return false;
  }
  const sid = spawnSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true })
    .stdout?.match(/S-1-[\d-]+/)?.[0];
  if (!sid) throw notClosed(dir, `whoami.exe did not name the current user. ${ASK_COMPANY}`);
  // Windows writes the built-in administrator as LA.
  const accounts = [sid, 'SY', 'BA', ...(sid.endsWith('-500') ? ['LA'] : [])];
  while (!isPrivate(dir, accounts)) {
    let waited = false;
    const lock = retried(() => {
      try {
        return fs.openSync(`${dir}.lock`, LOCK, 0o600);
      } catch (err) {
        waited = true;
        throw err;
      }
    }, 30_000);
    try {
      // After a wait another hub has closed the folder, and all who waited can look at the same time.
      if (!waited) return closeDir(dir, sid, accounts);
    } finally {
      fs.closeSync(lock);
    }
  }
  return true;
}

/**
 * One process at a time. A reset opens the folder for a moment, and hubs that start together would see that
 * and go on opening it for each other. Returns true when there was nothing to do.
 */
function closeDir(dir: string, sid: string, accounts: string[]): boolean {
  const grants = [sid, 'S-1-5-18', 'S-1-5-32-544'].map((who) => `*${who}:(OI)(CI)F`);
  let repairs = 0;
  let refusal = '';
  let answer: boolean | undefined;
  for (let look = 0; look < 8; look++) {
    answer = isPrivate(dir, accounts);
    if (answer) return repairs === 0;
    if (answer === undefined && look < 4) continue;
    // Entries for others that were set on the folder itself survive the next line. Only when they are seen it is reset.
    if (repairs++ > 0 && answer === false) icacls(dir, '/reset');
    refusal = icacls(dir, '/inheritance:r', '/grant:r', ...grants);
    icacls(path.join(dir, '*'), '/reset', '/T');
  }
  throw notClosed(dir, refusal || (answer === undefined ? 'icacls.exe could not read its access rights.' : NO_RIGHTS));
}

function writeTemp(name: string, text: string): string {
  const temp = file(`${name}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(temp, text, { mode: 0o600, flush: true });
  return temp;
}
const move = (from: string, to: string) => retried(() => fs.renameSync(from, to));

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

/** The new pairings.json comes last and whole: when anything here fails, the browsers paired before stay paired. */
export function savePairing(browserId: string, pairing: Pairing, codeId: string) {
  // Cut in place. Windows can refuse for minutes to replace this file: it was made by a link, and a driver may still hold the first name.
  const [key, ...rest] = (readText('hub-key') ?? '').split('\n');
  if (rest.length) retried(() => fs.truncateSync(file('hub-key'), Buffer.byteLength(`${key}\n`)));
  if (fs.existsSync(file('bridge-token'))) move(file('bridge-token'), file('bridge-token.retired'));
  const known = loadPairings();
  if (known === null) move(file('pairings.json'), file(`pairings.damaged-${Date.now()}.json`));
  const next: Pairings = {
    browsers: { ...known?.browsers, [browserId]: pairing },
    usedCodes: { ...known?.usedCodes, [codeId]: browserId },
  };
  const temp = writeTemp('pairings.json', JSON.stringify(next, null, 2) + '\n');
  try {
    move(temp, file('pairings.json'));
  } finally {
    fs.rmSync(temp, { force: true });
  }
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

/** The port is the one the hub listens on and the one the asker dialled. The listener: HelloChallenge in messages.ts. */
export const statusProof = (key: string, port: number, listenId: string, nonce: string) =>
  createHmac('sha256', key).update(JSON.stringify(['nsm-status-proof', port, listenId, nonce])).digest('hex');
export const hubIdOf = (key: string) => createHmac('sha256', key).update('nsm-hub-id').digest('hex').slice(0, 16);

export function isBearer(header: string | undefined, key: string): boolean {
  const given = Buffer.from(header ?? '');
  const expected = Buffer.from(`Bearer ${key}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
