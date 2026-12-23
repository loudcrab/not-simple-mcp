import { dropIsolationStyle, measureElement } from '../../page/measure-element.ts';
import { runInPage } from '../in-page.ts';
import { KeyedLock } from '../keyed-lock.ts';
import { tellPage } from '../to-page.ts';
import type { CdpSession } from './session.ts';

interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
  scale?: number;
}
interface ShotOptions {
  format?: 'png' | 'jpeg';
  quality?: number;
  clip?: Clip;
  fullPage?: boolean;
}
interface ElementShotOptions {
  ref?: string;
  selector?: string;
  omitBackground?: boolean;
  isolateElement?: boolean;
  padding?: number;
  scale?: number;
}
export interface Screenshot {
  base64: string;
  dataUrl: string;
  viewportWidth: number;
  viewportHeight: number;
}
interface PdfOptions {
  landscape?: boolean;
  displayHeaderFooter?: boolean;
  printBackground?: boolean;
  scale?: number;
}
interface LayoutMetrics {
  cssVisualViewport?: { clientWidth?: number; clientHeight?: number; scale?: number };
  layoutViewport?: { clientWidth?: number; clientHeight?: number; pageScaleFactor?: number };
  cssContentSize?: { width: number; height: number };
}

/** Screenshots, PDF, and the scale that turns screenshot pixels into viewport coordinates. */
export class Screenshots {
  private readonly session: CdpSession;
  private readonly lastScreenshotScale = new Map<number, { scaleX: number; scaleY: number }>();
  /** captureVisibleTab needs its tab in front, so parallel agents take turns per window. */
  private readonly windowFocus = new KeyedLock();

  constructor(session: CdpSession) {
    this.session = session;
    session.onTabClosed((tabId) => this.lastScreenshotScale.delete(tabId));
  }

  scaleCoordinateToViewport(tabId: number, coordinate: number[] | undefined): [number, number] {
    if (!Array.isArray(coordinate) || coordinate.length < 2) {
      throw new Error('coordinate must be [x, y]');
    }
    const [rawX, rawY] = coordinate;
    const scale = this.lastScreenshotScale.get(tabId);
    if (!scale) {
      return [Math.round(rawX), Math.round(rawY)];
    }
    return [Math.round(rawX * scale.scaleX), Math.round(rawY * scale.scaleY)];
  }

  async captureScreenshot(tabId: number, { format = 'png', quality, clip, fullPage = false }: ShotOptions = {}): Promise<Screenshot> {
    await tellPage(tabId, { type: 'HIDE_FOR_TOOL_USE' });

    try {
      await this.session.ensureAttached(tabId);
      const metrics = await this.session
        .sendCommand<LayoutMetrics>(tabId, 'Page.getLayoutMetrics')
        .catch(() => null);
      const viewportWidth =
        metrics?.cssVisualViewport?.clientWidth ||
        metrics?.layoutViewport?.clientWidth ||
        1280;
      const viewportHeight =
        metrics?.cssVisualViewport?.clientHeight ||
        metrics?.layoutViewport?.clientHeight ||
        800;

      const captureParams: ShotOptions & { fromSurface: boolean; captureBeyondViewport?: boolean } = {
        format,
        fromSurface: true,
      };
      if (typeof quality === 'number') captureParams.quality = quality;
      if (fullPage) {
        captureParams.captureBeyondViewport = true;
        if (metrics?.cssContentSize) {
          captureParams.clip = {
            x: 0,
            y: 0,
            width: Math.min(16384, Math.ceil(metrics.cssContentSize.width || viewportWidth)),
            height: Math.min(16384, Math.ceil(metrics.cssContentSize.height || viewportHeight)),
            scale: 1,
          };
        }
      } else if (clip) {
        captureParams.clip = {
          x: clip.x,
          y: clip.y,
          width: clip.width,
          height: clip.height,
          scale: clip.scale || 1,
        };
      }

      const shot = await this.session.sendCommand<{ data: string }>(tabId, 'Page.captureScreenshot', { ...captureParams });
      const base64 = shot.data;

      const dpr =
        metrics?.cssVisualViewport?.scale ||
        metrics?.layoutViewport?.pageScaleFactor ||
        1;
      this.lastScreenshotScale.set(tabId, {
        scaleX: 1 / dpr,
        scaleY: 1 / dpr,
      });

      return {
        base64,
        dataUrl: `data:image/${format};base64,${base64}`,
        viewportWidth,
        viewportHeight,
      };
    } catch {
      const tab = await chrome.tabs.get(tabId);
      return this.windowFocus.run(tab.windowId, async () => {
        const [prevActive] = await chrome.tabs.query({ active: true, windowId: tab.windowId }).catch(() => []);
        try {
          if (!tab.active) {
            await chrome.tabs.update(tabId, { active: true });
            await new Promise((r) => setTimeout(r, 120));
          }
          const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
            format: format === 'jpeg' ? 'jpeg' : 'png',
            quality,
          });
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          return {
            base64,
            dataUrl,
            viewportWidth: tab.width || 1280,
            viewportHeight: tab.height || 800,
          };
        } finally {
          if (prevActive && prevActive.id && prevActive.id !== tabId) {
            await chrome.tabs.update(prevActive.id, { active: true }).catch(() => {});
          }
        }
      });
    } finally {
      await tellPage(tabId, { type: 'SHOW_AFTER_TOOL_USE' });
    }
  }

  async captureElementScreenshot(
    tabId: number,
    { ref, selector, omitBackground = false, isolateElement = false, padding = 0, scale = 2 }: ElementShotOptions = {}
  ) {
    if (!ref && !selector) {
      throw new Error('Provide ref or selector for element screenshot');
    }
    await tellPage(tabId, { type: 'HIDE_FOR_TOOL_USE' });
    await this.session.ensureAttached(tabId);

    let isolatedApplied = false;
    try {
      const rect = await runInPage(
        tabId,
        measureElement,
        ref || null,
        selector || null,
        Boolean(omitBackground && isolateElement)
      );
      if (!rect || rect.error !== undefined) throw new Error(rect?.error || 'Failed to measure element');
      isolatedApplied = Boolean(omitBackground && isolateElement);

      if (omitBackground) {
        await this.session.sendCommand(tabId, 'Emulation.setDefaultBackgroundColorOverride', {
          color: { r: 0, g: 0, b: 0, a: 0 },
        });
      }

      const pad = Math.max(0, Math.min(200, Number(padding || 0)));
      const clipX = Math.max(0, rect.x - pad);
      const clipY = Math.max(0, rect.y - pad);
      const clipW = Math.min(8192, rect.width + pad * 2);
      const clipH = Math.min(8192, rect.height + pad * 2);

      const shot = await this.session.sendCommand<{ data: string }>(tabId, 'Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: true,
        clip: {
          x: clipX,
          y: clipY,
          width: clipW,
          height: clipH,
          scale: Math.min(4, Math.max(1, Number(scale || 2))),
        },
      });

      return {
        base64: shot.data,
        dataUrl: `data:image/png;base64,${shot.data}`,
        width: rect.width,
        height: rect.height,
        omitBackground: Boolean(omitBackground),
        mimeType: 'image/png',
      };
    } finally {
      if (omitBackground) {
        await this.session.sendCommand(tabId, 'Emulation.setDefaultBackgroundColorOverride', {}).catch(() => {});
      }
      if (isolatedApplied) {
        await runInPage(tabId, dropIsolationStyle).catch(() => {});
      }
      await tellPage(tabId, { type: 'SHOW_AFTER_TOOL_USE' });
    }
  }

  async printToPdf(tabId: number, options: PdfOptions = {}) {
    await this.session.ensureAttached(tabId);
    const pdf = await this.session.sendCommand<{ data: string }>(tabId, 'Page.printToPDF', {
      landscape: Boolean(options.landscape),
      displayHeaderFooter: Boolean(options.displayHeaderFooter),
      printBackground: options.printBackground !== false,
      scale: typeof options.scale === 'number' ? options.scale : 1,
      preferCSSPageSize: true,
    }, 60_000);
    return {
      base64: pdf.data,
      mimeType: 'application/pdf',
      byteLength: Math.floor((pdf.data.length * 3) / 4),
    };
  }
}
