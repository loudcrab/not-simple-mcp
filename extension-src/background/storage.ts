import type { LifecycleSettings, SecuritySettings, SoundSettings, Sticker } from '../shared/messages.ts';
import type { PairingCode } from './bridge.ts';
import type { AuditItem } from './security-manager.ts';
import type { PageMarks } from './page-marks.ts';
import type { Grant } from './security/grants.ts';
import type { ManagedRules } from './security/managed.ts';
import type { StoredSession } from './tab-group-manager.ts';
import type { UserPick } from './tools/picker.ts';
import type { GmValues, Userscript } from './userscript-manager.ts';
import type { Recording, Schedule, Workflow } from './workflow-manager.ts';

/** Every key kept across browser restarts. Names and shapes are what users already have on disk. */
interface LocalKeys {
  nsmSecuritySettings: Partial<SecuritySettings>;
  nsmAuditLog: AuditItem[];
  nsmLifecycleSettings: Partial<LifecycleSettings>;
  nsmSoundSettings: Partial<SoundSettings>;
  nsmWorkflows: Workflow[];
  nsmWorkflowSchedules: Schedule[];
  nsmUserscripts: Userscript[];
  nsmUserscriptValues: GmValues;
  nsmBridgeUrl: string;
  /** Before protocol 2. Removed at the first pairing. */
  nsmBridgeToken: string;
  /** Shared with the hub at pairing, see protocol/handshake.ts. */
  nsmHubKey: string;
  nsmBrowserId: string;
  nsmBrowserLabel: string;
}

/** Kept until the browser closes: without a connected agent Chrome ends the service worker after 30 quiet seconds. */
interface SessionKeys {
  nsmSessions: Record<string, StoredSession>;
  nsmGrants: Grant[];
  nsmPageMarks: PageMarks;
  /** A version Chrome has downloaded and not installed yet. */
  nsmUpdateVersion: string;
  nsmPairingCode: PairingCode;
  nsmRecordings: Recording[];
  /** The notes of the person, by tab. */
  nsmStickers: [number, Sticker[]][];
  nsmLastPick: UserPick;
  [openedByAgent: `sessionOpenedTab.${number}`]: true;
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

function store<Keys extends object>(area: 'local' | 'session' | 'managed') {
  const target = () => (typeof chrome === 'undefined' ? undefined : chrome.storage?.[area]);
  return {
    async get<K extends keyof Keys & string>(...keys: K[]): Promise<Partial<Pick<Keys, K>>> {
      const found = await target()?.get(keys.length > 0 ? keys : null).catch((err: unknown) => {
        throw new Error(`Chrome could not read what the extension has saved: ${messageOf(err)}. Nothing was changed, try again.`);
      });
      return (found ?? {}) as Partial<Pick<Keys, K>>;
    },
    async set(values: Partial<Keys>): Promise<void> {
      await target()?.set(values).catch((err: unknown) => {
        const full = /quota/i.test(messageOf(err)) ? ' The extension has 10 MB: delete workflows or userscripts nobody needs.' : '';
        throw new Error(`Chrome did not save this: ${messageOf(err)}.${full}`);
      });
    },
    async remove(...keys: (keyof Keys & string)[]): Promise<void> {
      await target()?.remove(keys);
    },
  };
}

/** Reads once. A failed read is an error for everyone who waits for it, not an empty storage to write back, and the next call reads again. */
export function once(read: () => Promise<void>): () => Promise<void> {
  let reading: Promise<void> | undefined;
  return () =>
    (reading ??= read().catch((err) => {
      reading = undefined;
      throw err;
    }));
}

export const localStore = store<LocalKeys>('local');
export const sessionStore = store<SessionKeys>('session');
/** Set by an administrator, read-only. A browser that has no such storage says so; any other error is no answer. */
export const managedRules = (): Promise<ManagedRules> =>
  store<ManagedRules>('managed').get().catch((err: unknown) => {
    if (/not available in this instance/.test(messageOf(err))) return {};
    throw err;
  });
