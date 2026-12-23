// Which sites tools may touch. Pure: the settings come in as arguments.
import type { SecuritySettings } from '../../shared/messages.ts';
import { closedScheme, hostOf, matchDomainPattern, matchSitePattern, splitSitePattern, withoutWww } from './address.ts';

export const DEFAULT_SECURITY_SETTINGS: SecuritySettings = {
  preset: 'smart_guard',
  protectSensitiveSites: true,
  allowFileUrls: false,
  confirmNewDomains: true,
  confirmJsExecution: true,
  confirmFileUpload: true,
  confirmNetworkBody: true,
  confirmNetworkMock: true,
  confirmStorageAccess: true,
  confirmWorkspaceRead: true,
  confirmAdoptTab: true,
  confirmDangerousClicks: true,
  confirmDomainTransition: true,
  enableInteractiveTabUi: false,
  allowedDomains: ['localhost', '127.0.0.1'],
  blockedDomains: [],
};

export const SENSITIVE_SITES = [
  '*.chase.com',
  '*.bankofamerica.com',
  '*.sberbank.ru',
  '*.tbank.ru',
  'accounts.google.com',
  'mail.google.com',
  'outlook.live.com',
  'web.telegram.org',
  '*.binance.com',
  '*.coinbase.com',
  '*.1password.com',
  '*.bitwarden.com',
];

export const isAllowedSite = ({ allowedDomains }: Pick<SecuritySettings, 'allowedDomains'>, domain: string) =>
  allowedDomains.some((pattern) => matchDomainPattern(domain, pattern));
const isOpenedByPerson = ({ allowedDomains, allowedProtected = allowedDomains }: SecuritySettings, domain: string) =>
  isAllowedSite({ allowedDomains: allowedProtected }, domain);

/** The person's own rule that covers this address. */
export function blockRule(settings: SecuritySettings, url: string): string | null {
  const rule = settings.blockedDomains.find((pattern) => matchSitePattern(url, pattern));
  return rule === undefined ? null : `blockedDomains (${rule})`;
}

/** Banks, mail and password managers are closed unless the person allowed them or runs on autopilot. */
function sensitiveRule(settings: SecuritySettings, url: string): string | null {
  if (!settings.protectSensitiveSites || settings.preset === 'autopilot') return null;
  const domain = hostOf(url);
  const rule = SENSITIVE_SITES.find((pattern) => matchDomainPattern(domain, pattern));
  return rule === undefined || isOpenedByPerson(settings, domain) ? null : `sensitiveSitePreset (${rule})`;
}

export const siteRule = (settings: SecuritySettings, url: string) => blockRule(settings, url) ?? sensitiveRule(settings, url);

/** Why no tool may touch this address, or null. The one check for every address, whether typed in or found in a tab. */
export function blockedBy(settings: SecuritySettings, url: string): string | null {
  const scheme = closedScheme(url, settings.allowFileUrls);
  if (scheme) return `Protected scheme '${scheme}' is blocked by security policy.`;
  const rule = siteRule(settings, url);
  return rule && `Domain '${hostOf(url)}' is blocked (${rule}).`;
}

/** The person turned the cards of agents on for every site but the ones they block. */
export const closedFor = (settings: SecuritySettings, toolName: string, url: string) =>
  blockedBy(toolName === 'tab_ui_overlay' ? { ...settings, protectSensitiveSites: false } : settings, url);

/** The hosts and pages of the rules, as Chrome compares them. */
function blockedPages(settings: SecuritySettings): { host: string; path: string }[] {
  const rules = [...settings.blockedDomains];
  if (settings.protectSensitiveSites && settings.preset !== 'autopilot') {
    rules.push(...SENSITIVE_SITES.filter((pattern) => !isOpenedByPerson(settings, pattern.replace(/^\*\./, ''))));
  }
  return rules.flatMap((rule) => {
    const { host, path } = splitSitePattern(rule);
    const hosts = !host ? [] : host === '*' ? [host] : host.startsWith('*.') ? [host.slice(2), host] : [withoutWww(host), `www.${withoutWww(host)}`];
    // Chrome compares with the encoded address and minds the case.
    return hosts.map((h) => ({ host: h, path: encodeURI(path) }));
  });
}

const starInside = (host: string) => host !== '*' && host.replace(/^\*\./, '').includes('*');

/** The same sites as match patterns, for userscripts that Chrome injects by itself. One that Chrome cannot take would stop them all. */
export function blockedMatchPatterns(settings: SecuritySettings): string[] {
  const patterns = blockedPages(settings)
    .filter(({ host }) => host === '*' || (!starInside(host) && URL.canParse(`http://${host.replace(/^\*\./, '')}`)))
    // A match pattern ends where it ends, so the page itself and what is below it are two patterns.
    .flatMap(({ host, path }) => (path ? ['', '/*', '?*', ';*'] : ['/*']).map((end) => `*://${host}${path}${end}`));
  return [...new Set(patterns)];
}

/**
 * A star inside a name fits into no match pattern, only into a glob over the whole address.
 * shortcut: a star covers slashes too, so `*bank*` also keeps userscripts off example.com/bank/. Check the host in the script itself if that is ever in the way.
 */
export function blockedGlobs(settings: SecuritySettings): string[] {
  const globs = blockedPages(settings)
    .filter(({ host }) => starInside(host))
    .flatMap(({ host, path }) => [host, `${host}:*`].flatMap((h) => (path ? ['', '/*', '\\?*', ';*'] : ['/*']).map((end) => `http*://${h}${path}${end}`)));
  return [...new Set(globs)];
}
