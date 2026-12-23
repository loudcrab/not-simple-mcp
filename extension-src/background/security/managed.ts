// Rules of an administrator, see managed-schema.json. They can only make what the person chose stricter.
import type { LockedSettings, SecurityPreset, SecuritySettings } from '../../shared/messages.ts';
import { DEFAULT_SECURITY_SETTINGS } from './policy.ts';

export type ManagedRules = Partial<Omit<SecuritySettings, 'preset' | 'allowedDomains'>> & { minimumPreset?: SecurityPreset };

/** From loose to strict. */
const PRESETS: SecurityPreset[] = ['autopilot', 'smart_guard', 'strict_ask'];

export function lockedBy(rules: ManagedRules): LockedSettings {
  // The default of every switch is its strict side, so a rule for the other side changes nothing.
  const switches = Object.entries(DEFAULT_SECURITY_SETTINGS).filter(([key, strict]) => typeof strict === 'boolean' && rules[key as keyof ManagedRules] === strict);
  // Autopilot asks nothing, so it would switch off every question the rules keep on.
  const keepsQuestion = switches.some(([, strict]) => strict);
  const loosest = Math.max(PRESETS.indexOf(rules.minimumPreset ?? 'autopilot'), keepsQuestion ? 1 : 0);
  return {
    switches: switches.map(([key]) => key as keyof SecuritySettings),
    presets: PRESETS.slice(0, loosest),
    blockedDomains: rules.blockedDomains ?? [],
  };
}

/** `*.site.example` still names a site, `*` and `*.com` do not. */
const namesSite = (pattern: string) => !pattern.includes('*') || /^\*\.[^*]*[^*.]\.[^*]+$/.test(pattern);

export function tighten(own: SecuritySettings, locked: LockedSettings): SecuritySettings {
  const allowed = (...switches: (keyof SecuritySettings)[]) =>
    switches.some((key) => locked.switches.includes(key)) ? own.allowedDomains.filter(namesSite) : own.allowedDomains;
  return {
    ...own,
    ...Object.fromEntries(locked.switches.map((key) => [key, DEFAULT_SECURITY_SETTINGS[key]])),
    preset: locked.presets.includes(own.preset) ? PRESETS[locked.presets.length] : own.preset,
    allowedDomains: allowed('confirmNewDomains', 'confirmDomainTransition'),
    allowedProtected: allowed('protectSensitiveSites'),
    blockedDomains: [...new Set([...own.blockedDomains, ...locked.blockedDomains])],
  };
}
