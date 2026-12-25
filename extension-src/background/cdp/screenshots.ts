import { NsmError } from '../../../protocol/errors.ts';
import { dropIsolationStyle, measureElement, pixelRatio } from '../../page/measure-element.ts';
import { runInPage } from '../in-page.ts';
import { KeyedLock } from '../keyed-lock.ts';
import { holderOf, inTab, LONG_TIMEOUT_MS, putBack } from '../running-call.ts';
import { type Area, decodeImage, redraw } from './image.ts';
import type { CdpSession } from './session.ts';
import { takePicture } from './take-picture.ts';

interface ShotOptions {
  format?: 'png' | 'jpeg';
  quality?: number;
  /** A part of the visible page, in the coordinates of the screenshot. */
  clip?: Area;
  scale?: number;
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
  /** What the agent has to know about the picture. */
  note?: string;
  /** With a clip: the part of it that is on the page. */
  region?: Area;
  /** Full page only: what the picture shows of the page. */
  page?: { width: number; height: number; scrollX: number; scrollY: number; truncated?: true; pageWidth?: number; pageHeight?: number };
}
interface PdfOptions {
  landscape?: boolean;
  displayHeaderFooter?: boolean;
  printBackground?: boolean;
  scale?: number;
}
export interface LayoutMetrics {
  cssVisualViewport: { clientWidth: number; clientHeight: number; pageX: number; pageY: number; scale: number; zoom?: number };
  /** The same view in device pixels, without the density of an emulated device. */
  visualViewport: { clientWidth: number };
  cssContentSize: { width: number; height: number };
}
/** What is visible, as an area of the document in CSS pixels, and how Chrome turns it into image pixels. */
interface View extends Area {
  /** Browser zoom: a clip is measured in CSS pixels times this. */
  zoom: number;
  /** Image pixels per CSS pixel of a picture taken at scale 1, before pageScale. */
  ratio: number;
  /** Pinch zoom, or how much a page without a viewport tag is shrunk on a phone. A clip ignores it. */
  pageScale: number;
  content: { width: number; height: number };
}

/** Chrome draws at most this many pixels per side. */
const MAX_SIDE = 16_384;

/** The part of `clip` that is on a page of this size. */
function onPage(clip: Area, width: number, height: number): Area {
  const x = Math.max(0, clip.x);
  const y = Math.max(0, clip.y);
  const part = { x, y, width: Math.min(width, clip.x + clip.width) - x, height: Math.min(height, clip.y + clip.height) - y };
  if (part.width < 1 || part.height < 1) {
    throw new Error(`The region is outside the visible page, which is ${Math.round(width)}x${Math.round(height)}.`);
  }
  return part;
}

/**
 * Screenshots and PDF. There is one coordinate system: CSS pixels from the top left corner of the visible page, which is what
 * mouse events take. A picture of the visible page has exactly one pixel per CSS pixel at any display scale, zoom or emulated
 * density. An agent gets it through `forAgent`, which says how much smaller it had to be, and sends that number back with its
 * coordinates, so nothing has to be remembered between calls.
 */
export class Screenshots {
  private readonly session: CdpSession;
  /** captureVisibleTab needs its tab in front, so parallel agents take turns per window. */
  private readonly windowFocus = new KeyedLock();

  constructor(session: CdpSession) {
    this.session = session;
  }

  /** The page may have gone to a closed or a new site since the call was allowed. */
  private async take<T extends object>(tabId: number, take: () => Promise<T>, ms?: number) {
    const closed = this.session.closedSite(await chrome.tabs.get(tabId));
    if (closed) throw new NsmError('SECURITY_BLOCKED', `SecurityBlockedError: No picture was taken: ${closed}`);
    return takePicture(tabId, take, ms);
  }

  private async view(tabId: number): Promise<View> {
    await this.session.ensureAttached(tabId);
    const { cssVisualViewport: seen, visualViewport, cssContentSize } = await this.session.sendCommand<LayoutMetrics>(tabId, 'Page.getLayoutMetrics');
    const ratio = await runInPage(tabId, pixelRatio).catch(() => undefined);
    return {
      x: seen.pageX,
      y: seen.pageY,
      width: seen.clientWidth,
      height: seen.clientHeight,
      zoom: seen.zoom || 1,
      pageScale: seen.scale || 1,
      ratio: ratio || visualViewport.clientWidth / seen.clientWidth,
      content: cssContentSize,
    };
  }

  /** Photographs an area of the document, given in CSS pixels, with `scale` image pixels per CSS pixel. */
  private async shoot(tabId: number, view: View, area: Area, scale: number, params: { format: string; quality?: number }): Promise<string> {
    const visible =
      area.x >= view.x && area.y >= view.y && area.x + area.width <= view.x + view.width && area.y + area.height <= view.y + view.height;
    const shot = await this.session.sendCommand<{ data: string }>(tabId, 'Page.captureScreenshot', {
      ...params,
      fromSurface: true,
      // Resizes the page for a moment, so only when it is needed.
      captureBeyondViewport: !visible,
      clip: {
        x: area.x * view.zoom,
        y: area.y * view.zoom,
        width: area.width * view.zoom,
        height: area.height * view.zoom,
        scale: scale / view.ratio,
      },
    });
    return shot.data;
  }

  async captureScreenshot(tabId: number, options: ShotOptions = {}): Promise<Screenshot> {
    const { format = 'png', quality, clip, scale = 1, fullPage = false } = options;
    const params = { format, ...(typeof quality === 'number' ? { quality } : {}) };
    const giveUp = (err: unknown) => {
      holderOf(tabId)?.throwIfStopped();
      // The window shows only the visible part: that is not the picture that was asked for. And a page that does not answer
      // the debugger is not worth bringing its tab in front of the person.
      if (fullPage || (err instanceof NsmError && err.code === 'TIMEOUT')) throw err;
      return null;
    };
    return this.take(tabId, async () => {
      const view = await this.view(tabId).catch(giveUp);
      if (!view) return await this.captureWindow(tabId, options);
      const done = (base64: string, width = view.width, height = view.height): Screenshot => ({
        base64,
        dataUrl: `data:image/${format};base64,${base64}`,
        viewportWidth: Math.round(width),
        viewportHeight: Math.round(height),
      });

      if (fullPage) {
        const pageWidth = Math.ceil(view.content.width);
        const pageHeight = Math.ceil(view.content.height);
        const width = Math.min(MAX_SIDE, pageWidth);
        const height = Math.min(MAX_SIDE, pageHeight);
        const base64 = await this.shoot(tabId, view, { x: 0, y: 0, width, height }, 1, params);
        const cut = width < pageWidth || height < pageHeight;
        return {
          ...done(base64),
          page: { width, height, scrollX: Math.round(view.x), scrollY: Math.round(view.y), ...(cut ? { truncated: true, pageWidth, pageHeight } : {}) },
        };
      }

      if (clip) {
        const part = onPage(clip, view.width, view.height);
        const base64 = await this.shoot(tabId, view, { ...part, x: view.x + part.x, y: view.y + part.y }, scale, params).catch(giveUp);
        return base64 ? { ...done(base64), region: part } : await this.captureWindow(tabId, options);
      }

      // Without a clip: a clip makes the visible page jump on the user's screen.
      const shot = await this.session.sendCommand<{ data: string }>(tabId, 'Page.captureScreenshot', { ...params, fromSurface: true }).catch(giveUp);
      if (!shot) return await this.captureWindow(tabId, options);
      const image = await decodeImage(shot.data);
      const width = Math.round(image.width / view.ratio / view.pageScale);
      const height = Math.round(image.height / view.ratio / view.pageScale);
      if (width === image.width && height === image.height) return done(shot.data, width, height);
      const whole = { x: 0, y: 0, width: image.width, height: image.height };
      return done(await redraw(image, whole, width, height, format, quality), width, height);
    });
  }

  /** Without the debugger: the window as the user sees it, at the same scale. */
  private async captureWindow(tabId: number, { format = 'png', quality, clip, scale = 1 }: ShotOptions): Promise<Screenshot> {
    const tab = await chrome.tabs.get(tabId);
    const zoom = await chrome.tabs.getZoom(tabId);
    const width = Math.round((tab.width || 1280) / zoom);
    const height = Math.round((tab.height || 800) / zoom);
    const part = clip ? onPage(clip, width, height) : { x: 0, y: 0, width, height };
    return this.windowFocus.run(tab.windowId, async () => {
      holderOf(tabId)?.throwIfStopped();
      const [prevActive] = await chrome.tabs.query({ active: true, windowId: tab.windowId }).catch(() => []);
      try {
        if (!tab.active) {
          await chrome.tabs.update(tabId, { active: true });
          await new Promise((r) => setTimeout(r, 120));
        }
        const dataUrl = await inTab(tabId, 'captureVisibleTab', () => chrome.tabs.captureVisibleTab(tab.windowId, { format, quality }));
        // The person may have switched tabs in between, and what they look at is not for the agent.
        if (!(await chrome.tabs.get(tabId)).active) throw new Error('Another tab came to the front while the picture was taken. Try again.');
        const image = await decodeImage(dataUrl.slice(dataUrl.indexOf(',') + 1));
        const x = image.width / width;
        const y = image.height / height;
        const base64 = await redraw(
          image,
          { x: part.x * x, y: part.y * y, width: part.width * x, height: part.height * y },
          Math.round(part.width * scale),
          Math.round(part.height * scale),
          format,
          quality
        );
        return { base64, dataUrl: `data:image/${format};base64,${base64}`, viewportWidth: width, viewportHeight: height, ...(clip ? { region: part } : {}) };
      } finally {
        if (prevActive?.id && prevActive.id !== tabId) {
          await chrome.tabs.update(prevActive.id, { active: true }).catch(() => {});
        }
      }
    });
  }

  async captureElementScreenshot(
    tabId: number,
    { ref, selector, omitBackground = false, isolateElement = false, padding = 0, scale = 2 }: ElementShotOptions = {}
  ) {
    if (!ref && !selector) {
      throw new Error('Provide ref or selector for element screenshot');
    }
    return this.take(tabId, async () => {
      await this.session.ensureAttached(tabId);
      const isolate = Boolean(omitBackground && isolateElement);
      try {
        const rect = await runInPage(tabId, measureElement, ref || null, selector || null, isolate);
        if (!rect || rect.error !== undefined) throw new Error(rect?.error || 'Failed to measure element');

        if (omitBackground) {
          await this.session.sendCommand(tabId, 'Emulation.setDefaultBackgroundColorOverride', {
            color: { r: 0, g: 0, b: 0, a: 0 },
          });
        }

        // Measuring scrolled the element into view: only now is it known what is visible.
        const view = await this.view(tabId);
        const pad = Math.max(0, Math.min(200, Number(padding || 0)));
        const perPixel = Math.min(4, Math.max(1, Number(scale || 2)));
        const x = Math.max(0, rect.x - pad);
        const y = Math.max(0, rect.y - pad);
        const full = { width: rect.x + rect.width + pad - x, height: rect.y + rect.height + pad - y };
        const area = { x, y, width: Math.min(MAX_SIDE / perPixel, full.width), height: Math.min(MAX_SIDE / perPixel, full.height) };
        const base64 = await this.shoot(tabId, view, area, perPixel, { format: 'png' });

        return {
          base64,
          dataUrl: `data:image/png;base64,${base64}`,
          width: rect.width,
          height: rect.height,
          scale: perPixel,
          ...(area.width < full.width || area.height < full.height ? { truncated: true, shownWidth: area.width, shownHeight: area.height } : {}),
          omitBackground: Boolean(omitBackground),
          mimeType: 'image/png',
        };
      } finally {
        if (omitBackground) {
          await this.session.undo(tabId, 'Emulation.setDefaultBackgroundColorOverride');
        }
        if (isolate) {
          await putBack(tabId, chrome.scripting.executeScript({ target: { tabId }, func: dropIsolationStyle }));
        }
      }
    });
  }

  async printToPdf(tabId: number, options: PdfOptions = {}) {
    return this.take(tabId, async () => {
      await this.session.ensureAttached(tabId);
      const pdf = await this.session.sendCommand<{ data: string }>(tabId, 'Page.printToPDF', {
        landscape: Boolean(options.landscape),
        displayHeaderFooter: Boolean(options.displayHeaderFooter),
        printBackground: options.printBackground !== false,
        scale: typeof options.scale === 'number' ? options.scale : 1,
        preferCSSPageSize: true,
      }, LONG_TIMEOUT_MS);
      return {
        base64: pdf.data,
        mimeType: 'application/pdf',
        byteLength: Math.floor((pdf.data.length * 3) / 4),
      };
    }, LONG_TIMEOUT_MS + 10_000);
  }
}
