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

/** null only when the file is not there. A read that failed says nothing about it, so the error goes to the caller. */
function readText(name: string): string | null {
  try {
    return fs.readFileSync(file(name), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** existsSync says no after every error, and then somebody writes over what is there. */
export const isThere = (at: string) => fs.statSync(at, { throwIfNoEntry: false }) !== undefined;
const exists = (name: string) => isThere(file(name));

const system32 = (name: string) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);
const ASK_COMPANY = 'If a rule of your company blocks this program, ask for it to be allowed.';

const NO_RIGHTS =
  'This is so on a disk that keeps none, such as FAT32, exFAT and some network folders. The keys are closed to other accounts only in a user folder on a disk that keeps rights, such as NTFS.';
/** Nobody can say who has access. That is no reason to stop, only to say so. */
class NotKnown extends Error {}
/** The hub does not start then: a key that others can read is worse than none. */
const staysOpen = (dir: string, why: string) =>
  new Error(`Not Simple MCP does not start, because other accounts could read the keys of your browser in ${dir}. ${why}. If the folder belongs to another account, delete it and pair the browser again.`);

function icacls(...args: string[]): number | null {
  const { error, status } = spawnSync(system32('icacls.exe'), args, { windowsHide: true });
  if (error) throw new NotKnown(`Windows did not run icacls.exe (${(error as NodeJS.ErrnoException).code}). ${ASK_COMPANY}`);
  return status;
}

const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);

/** Tries again while Windows refuses: an antivirus holds a file it has just seen written, another hub holds the lock. */
function retried<T>(act: () => T, forMs = 1000): T {
  for (const end = Date.now() + forMs; ; ) {
    try {
      return act();
    } catch (err) {
      if (Date.now() > end || !['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      pause();
    }
  }
}

/** Two flags of libuv for Windows, EXLOCK and TEMPORARY: nobody else can open the file, and it is gone with its holder, even a killed one. */
const LOCK = fs.constants.O_CREAT | fs.constants.O_RDWR | 0x10000000 | 0x40;

/** A number is the exit code of icacls when it does not tell the rights. It also stops at a file that another process has just removed. */
type Access = 'closed' | 'open' | 'no rights' | number | null;

/** 'closed' when every entry of the folder and its files is for one of `accounts`, and none comes from the parent. */
function accessTo(dir: string, accounts: string[]): Access {
  const saved = path.join(os.tmpdir(), `nsm-acl-${randomBytes(8).toString('hex')}`);
  try {
    const status = icacls(dir, '/save', saved, '/T');
    if (status !== 0) return status;
    const lists = fs.readFileSync(saved, 'utf16le').split(/\r?\n/).filter((line) => line.startsWith('D:'));
    if (lists[0] === 'D:NO_ACCESS_CONTROL') return 'no rights';
    const holders = lists.flatMap((list) => [...list.matchAll(/;([^;)]*)\)/g)].map((entry) => entry[1]));
    return /^D:P/.test(lists[0]) && holders.length > 0 && holders.every((holder) => accounts.includes(holder)) ? 'closed' : 'open';
  } finally {
    fs.rmSync(saved, { force: true });
  }
}

/**
 * Leaves the folder to the current user, and on Windows to SYSTEM and Administrators, as in the rest of the
 * profile. New files inherit that. Returns what the person has to know, '' when the folder was closed already.
 * Throws when others have access and that cannot be changed.
 */
export function secureDir(): string {
  const dir = stateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    if (process.platform === 'win32' ? closeOnWindows(dir) : closeOnPosix(dir)) return '';
    return `Other accounts had access to ${dir} until now. If you do not trust them, close the agents, delete the folder and pair again.`;
  } catch (err) {
    if (!(err instanceof NotKnown)) throw err;
    return `Other accounts may be able to read the keys of your browser in ${dir}, its access rights cannot be read or set. ${err.message}`;
  }
}

/** Like closeOnWindows, returns whether there was nothing to do. */
function closeOnPosix(dir: string): boolean {
  const closed = () => (fs.statSync(dir).mode & 0o077) === 0;
  if (closed()) return true;
  try {
    fs.chmodSync(dir, 0o700);
  } catch (err) {
    // A disk without rights refuses it for an own folder too.
    if (fs.statSync(dir).uid !== process.getuid?.()) throw staysOpen(dir, (err as Error).message);
  }
  // Or it accepts the change and keeps nothing of it.
  if (!closed()) throw new NotKnown(NO_RIGHTS);
  return false;
}

function closeOnWindows(dir: string): boolean {
  const sid = spawnSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true })
    .stdout?.match(/S-1-[\d-]+/)?.[0];
  if (!sid) throw new NotKnown(`whoami.exe did not name the current user. ${ASK_COMPANY}`);
  // Windows writes the built-in administrator as LA.
  const accounts = [sid, 'SY', 'BA', ...(sid.endsWith('-500') ? ['LA'] : [])];
  while (accessTo(dir, accounts) !== 'closed') {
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

/** Only a folder in use or one that cannot be closed takes so long. An agent waits about 10 seconds for a start, and the first start does this twice. */
const CLOSE_MS = 3000;
/** The least on a computer where one look takes that long. */
const CLOSE_LOOKS = 8;

/**
 * One process at a time. A reset opens the folder for a moment, and hubs that start together would see that
 * and go on opening it for each other. Returns true when there was nothing to do.
 */
function closeDir(dir: string, sid: string, accounts: string[]): boolean {
  const grants = [sid, 'S-1-5-18', 'S-1-5-32-544'].map((who) => `*${who}:(OI)(CI)F`);
  const start = Date.now();
  let repairs = 0;
  let status: number | null = null;
  for (let look = 1; ; look++) {
    const access = accessTo(dir, accounts);
    const spent = Math.min((Date.now() - start) / CLOSE_MS, look / CLOSE_LOOKS);
    if (access === 'closed') return repairs === 0;
    if (access === 'no rights' && repairs > 0) throw new NotKnown(NO_RIGHTS);
    if (access === 'open' && repairs > 1 && (status !== 0 || spent > 1)) throw staysOpen(dir, `icacls.exe ended with code ${status}`);
    if (typeof access !== 'string') {
      if (spent > 1) throw new NotKnown(`Windows does not tell them, icacls.exe ended with code ${access}. If the folder belongs to another account, delete it and pair the browser again.`);
      if (spent < 0.5) continue;
    }
    // Entries for others that were set on the folder itself survive the next line. Only when they are seen it is reset.
    if (repairs++ > 0 && access === 'open') icacls(dir, '/reset');
    status = icacls(dir, '/inheritance:r', '/grant:r', ...grants);
    // Without /C it stops at a file that is gone and leaves the others as they are.
    icacls(path.join(dir, '*'), '/reset', '/T', '/C');
  }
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

/** On a disk without links, FAT32 for example, another process shows the file for a moment without its text, see createKey. */
function readKeyFile(): string | null {
  // shortcut: a process that needs longer than this loses its key to the next one, and extensions of 2.4 have to be paired then. A lock if that ever happens.
  for (const end = Date.now() + 2000; ; pause()) {
    const text = readText('hub-key');
    if (text !== '' || Date.now() > end) return text;
  }
}

/** Key file → the key this process saw in it last. */
const seen = new Map<string, string>();

/**
 * The key that agents, the CLI and second hub processes present. Created when there is none, and only then
 * can extensions of 2.4 be let in: their token is there and nothing says that a key was ever here before.
 */
export function loadHubKey(): string {
  const known = seen.get(file('hub-key'));
  try {
    const text = readKeyFile();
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
  const pairedBefore = ['pairings.json', 'bridge-token.retired'].some(exists);
  const old = isNew && !pairedBefore && exists('bridge-token');
  const text = `${randomBytes(32).toString('hex')}\n${old ? OLD_EXTENSIONS : ''}\n`;
  const temp = writeTemp('hub-key', text);
  try {
    if (!isNew) fs.rmSync(file('hub-key'), { force: true });
    try {
      // Unlike a rename, a link never replaces the key another process has just made.
      retried(() => fs.linkSync(temp, file('hub-key')));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
      // On a disk without links. Whoever comes now sees the file without its text, and waits for it: readKeyFile.
      fs.writeFileSync(file('hub-key'), text, { mode: 0o600, flag: 'wx' });
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  } finally {
    fs.rmSync(temp, { force: true });
  }
  const key = keyIn(readKeyFile());
  if (!key) throw new Error(`${file('hub-key')} is not readable`);
  return key;
}

/** null when the text of the file is damaged. Throws when the file cannot be read now: those browsers are still paired. */
export function loadPairings(): Pairings | null {
  const text = readText('pairings.json');
  if (text === null) return { browsers: {}, usedCodes: {} };
  try {
    const { browsers, usedCodes } = JSON.parse(text) as Pairings;
    const readable = browsers && usedCodes && Object.values(browsers).every((p) => KEY.test(p?.key));
    return readable ? { browsers, usedCodes } : null;
  } catch {
    return null;
  }
}

/** The new pairings.json comes last and whole: when anything here fails, the browsers paired before stay paired. */
export function savePairing(browserId: string, pairing: Pairing, codeId: string) {
  const known = loadPairings();
  // Cut in place. Windows can refuse for minutes to replace this file: it was made by a link, and a driver may still hold the first name.
  const [key, ...rest] = (readText('hub-key') ?? '').split('\n');
  if (rest.length) retried(() => fs.truncateSync(file('hub-key'), Buffer.byteLength(`${key}\n`)));
  if (exists('bridge-token')) move(file('bridge-token'), file('bridge-token.retired'));
  if (known === null) move(file('pairings.json'), file(`pairings.damaged-${Date.now()}.json`));
  writePairings({
    browsers: { ...known?.browsers, [browserId]: pairing },
    usedCodes: { ...known?.usedCodes, [codeId]: browserId },
  });
}

/** The name that a paired browser has now. Does nothing for any other browser. */
export function saveLabel(browserId: string, label: string) {
  const known = loadPairings();
  if (!known || !Object.hasOwn(known.browsers, browserId) || known.browsers[browserId].label === label) return;
  known.browsers[browserId].label = label;
  writePairings(known);
}

function writePairings(next: Pairings) {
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
