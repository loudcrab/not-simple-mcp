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
const PAIRED_MARK = 'paired';

function readText(name: string): string | null {
  try {
    return fs.readFileSync(file(name), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Only the current user may read the folder. New files inherit that. */
function secureDir() {
  const dir = stateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    fs.chmodSync(dir, 0o700);
    return;
  }
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const sid = spawnSync(path.join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true })
    .stdout?.match(/S-1-[\d-]+/)?.[0];
  // /inheritance:r leaves the entries set on the folder itself, so those are reset first.
  const steps = [['/reset', '/T'], ['/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`]];
  const icacls = path.join(system, 'icacls.exe');
  if (!sid || steps.some((args) => spawnSync(icacls, [dir, ...args], { windowsHide: true }).status !== 0)) throw new Error(`Could not limit access to ${dir} to the current user`);
}

function writeAtomic(name: string, text: string) {
  const temp = file(`${name}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(temp, text, { mode: 0o600 });
  fs.renameSync(temp, file(name));
}

/** The key that agents, the CLI and second hub processes present. Created once. */
export function loadHubKey(): string {
  const current = readText('hub-key');
  const key = current?.split('\n')[0].trim() ?? '';
  if (KEY.test(key)) return key;
  secureDir();
  const created = randomBytes(32).toString('hex');
  if (current !== null) {
    // A damaged key says nothing about pairing any more, so the old way in stays shut.
    writeAtomic('hub-key', `${created}\n${PAIRED_MARK}\n`);
    return created;
  }
  try {
    fs.writeFileSync(file('hub-key'), `${created}\n`, { mode: 0o600, flag: 'wx' });
    return created;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    // Another process is creating it right now.
    for (let i = 0; i < 50; i++) {
      const theirs = readText('hub-key')?.split('\n')[0].trim() ?? '';
      if (KEY.test(theirs)) return theirs;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    throw new Error(`${file('hub-key')} is not readable`);
  }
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
  const key = loadHubKey();
  writeAtomic('hub-key', `${key}\n${PAIRED_MARK}\n`);
  const known = loadPairings();
  if (known === null) fs.renameSync(file('pairings.json'), file(`pairings.damaged-${Date.now()}.json`));
  const next: Pairings = {
    browsers: { ...known?.browsers, [browserId]: pairing },
    usedCodes: { ...known?.usedCodes, [codeId]: browserId },
  };
  writeAtomic('pairings.json', JSON.stringify(next, null, 2) + '\n');
  if (fs.existsSync(file('bridge-token'))) fs.renameSync(file('bridge-token'), file('bridge-token.retired'));
}

/**
 * The token of hubs up to 2.4, or null when old extensions may not connect any more. It takes this file
 * and no trace of a pairing, so losing or damaging the state shuts the old way in and never opens it.
 */
export function legacyToken(): string | null {
  if (readText('pairings.json') !== null) return null;
  if (readText('hub-key')?.split('\n')[1]?.trim() === PAIRED_MARK) return null;
  return readText('bridge-token')?.trim() || null;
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
