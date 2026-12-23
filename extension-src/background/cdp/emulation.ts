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

export async function emulateEnvironment(session: CdpSession, tabId: number, opts: Partial<ToolArgs<'emulate_environment'>> = {}) {
  await session.ensureAttached(tabId);
  const applied: string[] = [];

  if (opts.preset === 'reset') {
    await Promise.allSettled([
      session.sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride', {}),
      session.sendCommand(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: false }),
      session.sendCommand(tabId, 'Network.emulateNetworkConditions', NETWORK_PRESETS.none),
      session.sendCommand(tabId, 'Emulation.setCPUThrottlingRate', { rate: 1 }),
      session.sendCommand(tabId, 'Emulation.setEmulatedMedia', { features: [] }),
      session.sendCommand(tabId, 'Emulation.clearGeolocationOverride', {}),
    ]);
    return { reset: true, tabId };
  }

  const vp = opts.preset ? VIEWPORT_PRESETS[opts.preset] : undefined;
  if (vp || (typeof opts.width === 'number' && typeof opts.height === 'number')) {
    const width = Number(opts.width || vp?.width || 1280);
    const height = Number(opts.height || vp?.height || 800);
    const dsf = Number(opts.deviceScaleFactor || vp?.deviceScaleFactor || 1);
    const mobile = opts.mobile !== undefined ? Boolean(opts.mobile) : Boolean(vp?.mobile);
    await session.sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dsf, mobile });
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
      enabled: opts.touch !== undefined ? Boolean(opts.touch) : Boolean(vp?.touch || mobile),
    });
    applied.push(`viewport=${width}x${height}@${dsf}x`);
  }

  if (opts.network && NETWORK_PRESETS[opts.network]) {
    await session.sendCommand(tabId, 'Network.emulateNetworkConditions', NETWORK_PRESETS[opts.network]);
    applied.push(`network=${opts.network}`);
  }

  if (typeof opts.cpuThrottlingRate === 'number' && opts.cpuThrottlingRate >= 1) {
    await session.sendCommand(tabId, 'Emulation.setCPUThrottlingRate', {
      rate: opts.cpuThrottlingRate,
    });
    applied.push(`cpu=${opts.cpuThrottlingRate}x`);
  }

  if (opts.colorScheme || opts.reducedMotion) {
    const features: { name: string; value: string }[] = [];
    if (opts.colorScheme) features.push({ name: 'prefers-color-scheme', value: opts.colorScheme });
    if (opts.reducedMotion) features.push({ name: 'prefers-reduced-motion', value: 'reduce' });
    await session.sendCommand(tabId, 'Emulation.setEmulatedMedia', { features });
    applied.push(`media=${JSON.stringify(features)}`);
  }

  if (opts.geolocation && typeof opts.geolocation.latitude === 'number') {
    await session.sendCommand(tabId, 'Emulation.setGeolocationOverride', {
      latitude: opts.geolocation.latitude,
      longitude: opts.geolocation.longitude,
      accuracy: opts.geolocation.accuracy || 50,
    });
    applied.push(`geo=${opts.geolocation.latitude},${opts.geolocation.longitude}`);
  }

  if (opts.timezone) {
    await session.sendCommand(tabId, 'Emulation.setTimezoneOverride', { timezoneId: opts.timezone }).catch(() => {});
    applied.push(`tz=${opts.timezone}`);
  }

  if (opts.locale) {
    await session.sendCommand(tabId, 'Emulation.setLocaleOverride', { locale: opts.locale }).catch(() => {});
    applied.push(`locale=${opts.locale}`);
  }

  if (opts.userAgent) {
    await session.sendCommand(tabId, 'Emulation.setUserAgentOverride', { userAgent: opts.userAgent });
    applied.push('userAgent=custom');
  }

  return { tabId, applied };
}
