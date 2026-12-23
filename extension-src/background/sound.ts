import type { SoundKind, SoundSettings } from '../shared/messages.ts';
import { ensureOffscreenDocument } from './offscreen.ts';
import { localStore } from './storage.ts';
import { askOffscreen } from './to-page.ts';

const DEFAULT_SOUND_SETTINGS: SoundSettings = {
  enabled: true,
  volume: 0.65,
  tone: 'chime',
  onActionRequired: true,
  onComplete: true,
  onError: true,
  systemNotifications: true,
};

let settings: SoundSettings = { ...DEFAULT_SOUND_SETTINGS };
let loaded = false;

async function load() {
  if (loaded) return;
  const { nsmSoundSettings: saved } = await localStore.get('nsmSoundSettings');
  if (saved && typeof saved === 'object') settings = { ...DEFAULT_SOUND_SETTINGS, ...saved };
  loaded = true;
}

/** After a failed read the defaults do for now, and the next call reads again. */
export async function loadSoundSettings(): Promise<SoundSettings> {
  await load().catch(console.error);
  return settings;
}

export async function saveSoundSettings(partial: Partial<SoundSettings> = {}): Promise<SoundSettings> {
  await load();
  const before = settings;
  settings = {
    ...settings,
    ...partial,
    volume: partial.volume !== undefined ? Math.max(0, Math.min(1, Number(partial.volume))) : settings.volume,
  };
  await localStore.set({ nsmSoundSettings: settings }).catch((err) => {
    settings = before;
    throw err;
  });
  return settings;
}

const MUTED_BY = {
  action_required: 'onActionRequired',
  complete: 'onComplete',
  error: 'onError',
} as const satisfies Record<SoundKind, keyof SoundSettings>;

/** `preview` plays even when sounds are off: the user is choosing one in the settings. */
export async function playSound(kind: SoundKind, preview?: { tone?: string; volume?: number }) {
  await loadSoundSettings();
  if (!preview && (!settings.enabled || !settings[MUTED_BY[kind]])) return;

  await ensureOffscreenDocument();
  askOffscreen({
    type: 'PLAY_NOTIFICATION_SOUND',
    kind,
    tone: preview?.tone || settings.tone || 'chime',
    volume: preview?.volume ?? settings.volume ?? 0.65,
  }).catch(() => {});
}
