// Addresses and site rules. Pure: the settings come in as arguments.
import { NsmError } from '../../../protocol/errors.ts';

const LOOPBACK = /^(?:localhost|127(?:\.\d+){3}|\[::1\])(?=[:/?#]|$)/i;

/**
 * The address written out in full, the way Chrome will read it. Every address of an agent goes through here
 * before the permission check, and the tool opens the result, so both mean the same page.
 */
export function fullAddress(raw: string): string {
  const typed = raw.trim().replace(/^\/\//, '');
  // `localhost:3000` and `example.com:8443/x` start like a scheme, but a port follows.
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(typed) && !/^[^/?#:]+:\d+(?:[/?#]|$)/.test(typed);
  const url = hasScheme ? typed : `${LOOPBACK.test(typed) ? 'http' : 'https'}://${typed}`;
  if (!URL.canParse(url)) throw new NsmError('INVALID_ARGS', `InvalidArgsError: '${raw}' is not an address. Pass a full one, like https://example.com/page.`);
  return new URL(url).href;
}

/** What `navigate` does: a step in the history, a reload or a full address. */
export function navigationTarget({ url = '', reload }: { url?: string; reload?: boolean }): string {
  const word = url.trim().toLowerCase();
  if (word === 'back' || word === 'forward') return word;
  if (word === 'reload' || reload) return 'reload';
  if (!word) throw new NsmError('INVALID_ARGS', 'InvalidArgsError: url is required for navigate');
  return fullAddress(url);
}
export const isHistoryStep = (target: string) => ['back', 'forward', 'reload'].includes(target);

/** The host, or '' for addresses without one. `example.com.` is the same site as `example.com`. */
export function hostOf(url?: string | null): string {
  return url && URL.canParse(url) ? new URL(url).hostname.toLowerCase().replace(/\.$/, '') : '';
}

/** `www.example.com` is the same site as `example.com`. */
export const withoutWww = (host: string) => host.replace(/^www\.(?=[^.]+\.)/, '');
/** What a permission holds for. */
export const siteOf = (url?: string | null) => withoutWww(hostOf(url));

/** Whether the page comes from this computer. */
export const isLocalPage = (url: string) => LOOPBACK.test(hostOf(url)) || hostOf(url).endsWith('.localhost');

/** The scheme, when tools may not open it: only the web, blank pages and, if allowed, files are open to them. */
export function closedScheme(url: string, allowFileUrls: boolean): string | null {
  const address = url.trim();
  if (!address) return null;
  if (!URL.canParse(address)) return 'unknown';
  const { protocol, pathname } = new URL(address);
  const open =
    protocol === 'https:' ||
    protocol === 'http:' ||
    (protocol === 'about:' && pathname === 'blank') ||
    (protocol === 'file:' && allowFileUrls);
  return open ? null : protocol;
}

export function matchDomainPattern(domain: string, pattern: string) {
  const cleanDomain = withoutWww(String(domain || '').toLowerCase().trim());
  const cleanPattern = withoutWww(asciiHost(String(pattern || '').toLowerCase().trim()));
  if (!cleanDomain || !cleanPattern) return false;
  if (cleanDomain === cleanPattern) return true;
  if (cleanPattern.startsWith('*.')) {
    const suffix = cleanPattern.slice(2);
    return cleanDomain === suffix || cleanDomain.endsWith('.' + suffix);
  }
  const escaped = cleanPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(cleanDomain);
}

/** A rule typed as `пример.рф` has to match the xn-- form that addresses carry. */
const asciiHost = (host: string) => hostOf(`http://${host}`) || host;

/** The path as the server reads it: `/%61dmin` and `//admin` open the same page as `/admin`. */
function readablePath(path: string): string {
  try {
    path = decodeURIComponent(path);
  } catch {}
  return path.replace(/\/{2,}/g, '/');
}

/** `example.com/admin*` → its host and path patterns; a scheme and the slash at the end mean nothing. */
export function splitSitePattern(pattern: string): { host: string; path: string } {
  const [, host, path] = /^([^/]*)(.*)$/s.exec(String(pattern || '').trim().replace(/^[a-z*]+:\/\//i, '')) || [];
  return { host: asciiHost((host || '').toLowerCase().replace(/:\d+$/, '')), path: path === '/*' ? '' : readablePath(path || '').replace(/\/$/, '') };
}

/** `example.com/admin` covers that page and everything below it, on every port. */
export function matchSitePattern(url: string, pattern: string): boolean {
  const { host, path } = splitSitePattern(pattern);
  if (!matchDomainPattern(hostOf(url), host)) return false;
  if (!path) return true;
  const wanted = path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  const { pathname, search, hash } = new URL(url);
  return new RegExp(`^${wanted}(?:[/?#;].*)?$`, 'is').test(readablePath(pathname + search + hash));
}
