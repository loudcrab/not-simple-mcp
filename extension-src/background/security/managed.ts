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

/** Second-level public labels under two-letter country TLDs (co.uk, com.br, org.uk, etc.). */
const PUBLIC_SECOND = new Set([
  'ac', 'ad', 'asso', 'biz', 'co', 'com', 'ed', 'edu', 'firm', 'gen', 'go', 'gob', 'gouv', 'gov', 'gr',
  'id', 'in', 'ind', 'inf', 'info', 'lg', 'ltd', 'me', 'mil', 'ne', 'net', 'nom', 'or', 'org', 'plc', 'pp', 'pro', 'res', 'sch', 'tm', 'web',
]);

/** `*.site.example` and `*.site.co.uk` still name a site; `*`, `*.com`, `*.co.uk` and `*.com.br` do not. */
const namesSite = (pattern: string) => {
  if (!pattern.includes('*')) return true;
  const host = pattern.toLowerCase().replace(/^[^/]*:\/\//, '').split('/')[0].replace(/\.$/, '');
  if (!host.startsWith('*.') || host.slice(2).includes('*')) return false;
  const labels = host.slice(2).split('.');
  if (labels.length < 2 || labels.some((label) => !label)) return false;
  return !(labels.length === 2 && labels[1].length === 2 && PUBLIC_SECOND.has(labels[0]));
};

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
