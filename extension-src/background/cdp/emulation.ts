import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import type { LayoutMetrics } from './screenshots.ts';
import type { CdpSession } from './session.ts';

const NETWORK_PRESETS = {
  none: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
  slow_3g: { offline: false, latency: 400, downloadThroughput: (500 * 1024) / 8, uploadThroughput: (500 * 1024) / 8 },
  fast_3g: { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 },
  '4g': { offline: false, latency: 40, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (1.5 * 1024 * 1024) / 8 },
};

const VIEWPORT_PRESETS: Record<
  string,
  { width: number; height: number; deviceScaleFactor: number; mobile: boolean; touch: boolean } | undefined
> = {
  mobile: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, touch: true },
  tablet: { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true, touch: true },
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false, touch: false },
  desktop_hd: { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false, touch: false },
};

const wrongArgument = (message: string) => new NsmError('INVALID_ARGS', message);
const RESTRICTED_IN_CHROME = new Set(['Emulation.setTimezoneOverride', 'Emulation.setLocaleOverride']);
const isTrustedClientOnly = (err: unknown) =>
  /only available to trusted clients/i.test(err instanceof Error ? err.message : String(err));

/** Chrome may accept an override that the page does not show, so the page is asked. */
async function confirm(session: CdpSession, tabId: number, setting: string, expression: string, wanted: string) {
  const seen = await session.sendCommand<{ result?: { value?: unknown } }>(tabId, 'Runtime.evaluate', { expression, returnByValue: true });
  if (seen?.result?.value !== wanted) {
    throw new Error(`Chrome accepted ${setting}, but the page still answers ${JSON.stringify(seen?.result?.value)} instead of ${JSON.stringify(wanted)}`);
  }
}

async function setTimezone(session: CdpSession, tabId: number, timezoneId: string) {
  // The clock of a winter and of a summer day; Chrome has several names for one zone, so names are not compared.
  const days = [Date.UTC(2024, 0, 1), Date.UTC(2024, 6, 1)];
  let wanted: string;
  try {
    wanted = days.map((day) => new Date(day).toLocaleString('en-US', { timeZone: timezoneId })).join();
  } catch {
    throw wrongArgument(`timezone '${timezoneId}' is not known; use a name like Europe/Berlin`);
  }
  try {
    await session.sendCommand(tabId, 'Emulation.setTimezoneOverride', { timezoneId });
  } catch (err) {
    if (isTrustedClientOnly(err)) {
      throw new Error(
        'This Chrome does not allow extensions to override timezone (Emulation.setTimezoneOverride is restricted to trusted clients)'
      );
    }
    throw err;
  }
  await confirm(session, tabId, `timezone '${timezoneId}'`, `[${days}].map((day) => new Date(day).toLocaleString('en-US')).join()`, wanted);
}

async function setLocale(session: CdpSession, tabId: number, locale: string) {
  let known: string[] = [];
  try {
    known = Intl.DateTimeFormat.supportedLocalesOf(locale);
  } catch {}
  if (!known.length) throw wrongArgument(`locale '${locale}' is not known; use a name like de-DE`);
  try {
    await session.sendCommand(tabId, 'Emulation.setLocaleOverride', { locale });
  } catch (err) {
    if (isTrustedClientOnly(err)) {
      throw new Error(
        'This Chrome does not allow extensions to override locale (Emulation.setLocaleOverride is restricted to trusted clients)'
      );
    }
    throw err;
  }
  const { locale: wanted } = new Intl.DateTimeFormat(locale).resolvedOptions();
  await confirm(session, tabId, `locale '${locale}'`, 'Intl.DateTimeFormat().resolvedOptions().locale', wanted);
}

/** Chrome replaces these as a whole, so a later call has to repeat what an earlier one has set. */
export interface Emulated {
  userAgent?: string;
  acceptLanguage?: string;
  media?: Record<string, string>;
}

/** `emulated` has an entry for a tab while anything is emulated on it. */
export async function emulateEnvironment(session: CdpSession, tabId: number, opts: Partial<ToolArgs<'emulate_environment'>>, emulated: Map<number, Emulated>) {
  await session.ensureAttached(tabId);
  const isReset = opts.preset === 'reset';
  if (isReset) await reset(session, tabId, emulated);
  const applied: string[] = [];
  try {
    await emulate(session, tabId, opts, emulated, applied);
  } catch (err) {
    if (isReset) (err as Error).message += '. What was set before this call was reset';
    // Without an entry the debugger has left, and everything has gone with it.
    if (applied.length && emulated.has(tabId)) (err as Error).message += `. Already set: ${applied.join(', ')}.`;
    throw err;
  }
  if (!applied.length && !isReset) throw wrongArgument('Nothing to emulate: pass a preset or at least one setting');
  return { tabId, ...(isReset ? { reset: true } : {}), ...(applied.length ? { applied } : {}) };
}

async function reset(session: CdpSession, tabId: number, emulated: Map<number, Emulated>) {
  const steps: [method: string, params: Record<string, unknown>][] = [
    ['Emulation.clearDeviceMetricsOverride', {}],
    ['Emulation.setTouchEmulationEnabled', { enabled: false }],
    ['Network.emulateNetworkConditions', NETWORK_PRESETS.none],
    ['Emulation.setCPUThrottlingRate', { rate: 1 }],
    ['Emulation.setEmulatedMedia', { features: [] }],
    ['Emulation.clearGeolocationOverride', {}],
    ['Emulation.setTimezoneOverride', { timezoneId: '' }],
    ['Emulation.setLocaleOverride', { locale: '' }],
    ['Emulation.setUserAgentOverride', { userAgent: '' }],
  ];
  // Also when Chrome refuses a part: a later call must not bring anything back.
  if (emulated.has(tabId)) emulated.set(tabId, {});
  const failed: string[] = [];
  await Promise.all(
    steps.map(([method, params]) =>
      session.sendCommand(tabId, method, params).catch((err: Error) => {
        if (RESTRICTED_IN_CHROME.has(method) && isTrustedClientOnly(err)) return;
        failed.push(`${method}: ${err.message}`);
      })
    )
  );
  if (failed.length) throw new Error(`Not everything was reset: ${failed.join('; ')}`);
  emulated.delete(tabId);
}

async function emulate(session: CdpSession, tabId: number, opts: Partial<ToolArgs<'emulate_environment'>>, emulated: Map<number, Emulated>, applied: string[]) {
  // Asked at the moment of use: the debugger may leave in the middle of a call, and Chrome then drops everything.
  const kept = () => emulated.get(tabId) ?? {};
  const add = (setting: string, values: Emulated = {}) => {
    if (!emulated.has(tabId)) applied.length = 0;
    applied.push(setting);
    emulated.set(tabId, { ...kept(), ...values });
  };

  const vp = opts.preset ? VIEWPORT_PRESETS[opts.preset] : undefined;
  if (vp || opts.width || opts.height || opts.deviceScaleFactor || opts.mobile != null || opts.touch != null) {
    // 0 leaves that side of the window as it is.
    const width = Number(opts.width || vp?.width || 0);
    const height = Number(opts.height || vp?.height || 0);
    const dsf = Number(opts.deviceScaleFactor || vp?.deviceScaleFactor || 1);
    const mobile = opts.mobile != null ? Boolean(opts.mobile) : Boolean(vp?.mobile);
    await session.sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dsf, mobile });
    add(`viewport=${width || 'auto'}x${height || 'auto'}@${dsf}x`);
    const zoom = (await session.sendCommand<LayoutMetrics>(tabId, 'Page.getLayoutMetrics')).cssVisualViewport.zoom || 1;
    if (zoom !== 1) {
      // Browser zoom shrinks the emulated screen as it does a real one: take it out, so the page gets the size asked for.
      await session.sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
        width: Math.round(width * zoom),
        height: Math.round(height * zoom),
        deviceScaleFactor: dsf / zoom,
        mobile,
      });
    }
    await session.sendCommand(tabId, 'Emulation.setTouchEmulationEnabled', {
      enabled: opts.touch != null ? Boolean(opts.touch) : Boolean(vp?.touch || mobile),
    });
  }

  if (opts.network) {
    await session.sendCommand(tabId, 'Network.emulateNetworkConditions', NETWORK_PRESETS[opts.network]);
    add(`network=${opts.network}`);
  }

  if (opts.cpuThrottlingRate != null) {
    const rate = Number(opts.cpuThrottlingRate);
    if (!(rate >= 1)) throw wrongArgument('cpuThrottlingRate must be 1 (no slowdown) or more');
    await session.sendCommand(tabId, 'Emulation.setCPUThrottlingRate', { rate });
    add(`cpu=${rate}x`);
  }

  if (opts.colorScheme || opts.reducedMotion != null) {
    const media = { ...kept().media };
    if (opts.colorScheme) media['prefers-color-scheme'] = opts.colorScheme;
    if (opts.reducedMotion != null) media['prefers-reduced-motion'] = opts.reducedMotion ? 'reduce' : 'no-preference';
    const features = Object.entries(media).map(([name, value]) => ({ name, value }));
    await session.sendCommand(tabId, 'Emulation.setEmulatedMedia', { features });
    add(`media=${JSON.stringify(features)}`, { media });
  }

  if (opts.geolocation) {
    const { latitude, longitude, accuracy } = opts.geolocation;
    // Chrome takes half a position for "no position" and says nothing.
    if (latitude == null || longitude == null) throw wrongArgument('geolocation needs latitude and longitude');
    await session.sendCommand(tabId, 'Emulation.setGeolocationOverride', {
      latitude: Number(latitude),
      longitude: Number(longitude),
      accuracy: Number(accuracy || 50),
    });
    add(`geo=${latitude},${longitude}`);
  }

  if (opts.timezone) {
    await setTimezone(session, tabId, opts.timezone);
    add(`tz=${opts.timezone}`);
  }

  const locale = opts.locale?.replace(/_/g, '-');
  if (locale) {
    await setLocale(session, tabId, locale);
    add(`locale=${locale}`);
  }

  if (opts.userAgent || locale) {
    const userAgent = opts.userAgent || kept().userAgent || '';
    const acceptLanguage = locale || kept().acceptLanguage;
    await session.sendCommand(tabId, 'Emulation.setUserAgentOverride', { userAgent, ...(acceptLanguage ? { acceptLanguage } : {}) });
    const set = [...(opts.userAgent ? ['userAgent=custom'] : []), ...(locale ? [`navigator.language and Accept-Language=${locale} from the next page load`] : [])];
    add(set.join(', '), { userAgent, acceptLanguage });
  }
}
