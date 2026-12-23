import type { LifecycleSettings, SecuritySettings, SoundSettings } from '../shared/messages.ts';
import type { PairingCode } from './bridge.ts';
import type { AuditItem } from './security-manager.ts';
import type { PageMarks } from './page-marks.ts';
import type { Grant } from './security/grants.ts';
import type { ManagedRules } from './security/managed.ts';
import type { StoredSession } from './tab-group-manager.ts';
import type { GmValues, Userscript } from './userscript-manager.ts';
import type { Schedule, Workflow } from './workflow-manager.ts';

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
  [gif: `nsmGif_${string}`]: { base64: string; filename: string; timestamp: number };
}

/** Kept until the browser closes, so a restarted service worker finds it again. */
interface SessionKeys {
  nsmSessions: Record<string, StoredSession>;
  nsmGrants: Grant[];
  nsmPageMarks: PageMarks;
  /** A version Chrome has downloaded and not installed yet. */
  nsmUpdateVersion: string;
  nsmPairingCode: PairingCode;
  [openedByAgent: `sessionOpenedTab.${number}`]: true;
}

function store<Keys extends object>(area: 'local' | 'session' | 'managed') {
  const target = () => (typeof chrome === 'undefined' ? undefined : chrome.storage?.[area]);
  return {
    async get<K extends keyof Keys & string>(...keys: K[]): Promise<Partial<Pick<Keys, K>>> {
      return ((await target()?.get(keys.length > 0 ? keys : null)) ?? {}) as Partial<Pick<Keys, K>>;
    },
    async set(values: Partial<Keys>): Promise<void> {
      await target()?.set(values);
    },
    async remove(...keys: (keyof Keys & string)[]): Promise<void> {
      await target()?.remove(keys);
    },
  };
}

export const localStore = store<LocalKeys>('local');
export const sessionStore = store<SessionKeys>('session');
/** Set by an administrator, read-only. */
export const managedRules = (): Promise<ManagedRules> => store<ManagedRules>('managed').get();
