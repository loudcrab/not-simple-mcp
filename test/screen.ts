/**
 * The geometry of a Chrome tab, as page_handler.cc, input_handler.cc and inspector_page_agent.cc compute it. The formulas
 * were checked in Chrome 159 at 175% zoom, with an emulated density of 2 and with the mobile preset.
 */
export interface ScreenOptions {
  /** The view and its scrollbar, in device independent pixels. */
  width?: number;
  height?: number;
  scrollbar?: number;
  /** Display scale: 1.5 for 150% in Windows. */
  display?: number;
  /** Browser zoom, Ctrl and +. */
  zoom?: number;
  /** deviceScaleFactor of an emulated device. */
  emulated?: number;
  /** Pinch zoom, or how a mobile page without a viewport tag is shrunk. */
  pageScale?: number;
  /** How far the visible part of a pinch-zoomed page is moved inside the window. */
  pan?: [number, number];
  /** Scroll position and size of the document, in CSS pixels. */
  scroll?: [number, number];
  page?: [number, number];
}

/** Which part of the document an image shows: its corner and how many CSS pixels one image pixel is wide. */
export interface Shown {
  width: number;
  height: number;
  x: number;
  y: number;
  perPixel: number;
  /** The clip left the visible area without captureBeyondViewport: Chrome leaves that part blank. */
  blank?: boolean;
}

/** A PNG with a real header; what it shows is written behind it. */
function drawn(shown: Shown): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(33);
  header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(header.buffer);
  view.setUint32(16, shown.width);
  view.setUint32(20, shown.height);
  return new Uint8Array(Buffer.concat([header, Buffer.from(JSON.stringify(shown))]));
}

export function imageOf(base64: string): Shown {
  const bytes = Buffer.from(base64, 'base64');
  return { ...JSON.parse(bytes.subarray(33).toString()), width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

export class Screen {
  private readonly o: Required<ScreenOptions>;
  /** A page that can scroll itself replaces this. */
  scrolled: () => [number, number];

  constructor(options: ScreenOptions = {}) {
    this.o = { width: 1000, height: 700, scrollbar: 0, display: 1, zoom: 1, emulated: 0, pageScale: 1, pan: [0, 0], scroll: [0, 0], page: [1000, 3000], ...options };
    this.scrolled = () => this.o.scroll;
  }

  /** Top left corner of what is visible, in the document. */
  private get corner(): [number, number] {
    const [x, y] = this.scrolled();
    return [x + this.o.pan[0], y + this.o.pan[1]];
  }

  /** Image pixels per device independent pixel. */
  private get density() {
    return this.o.emulated || this.o.display;
  }
  get devicePixelRatio() {
    return this.density * this.o.zoom;
  }
  /** What window.innerWidth and innerHeight say: a page made smaller to fit counts whole, a pinch-zoomed one as before. */
  get inner(): [number, number] {
    const fitted = Math.min(1, this.o.pageScale) * this.o.zoom;
    return [Math.round(this.o.width / fitted), Math.round(this.o.height / fitted)];
  }
  get visualViewport() {
    const { clientWidth: width, clientHeight: height, scale } = this.layoutMetrics().cssVisualViewport;
    return { width, height, scale, offsetLeft: this.o.pan[0], offsetTop: this.o.pan[1] };
  }
  get zoom() {
    return this.o.zoom;
  }
  get view() {
    return { width: this.o.width, height: this.o.height };
  }

  layoutMetrics() {
    const { width, height, scrollbar, zoom, pageScale, pan, page, display } = this.o;
    const css = { clientWidth: (width - scrollbar) / zoom / pageScale, clientHeight: height / zoom / pageScale };
    const at = { offsetX: pan[0], offsetY: pan[1], pageX: this.corner[0], pageY: this.corner[1], scale: pageScale, zoom };
    // The deprecated fields do not know about an emulated density.
    const physical = display * zoom;
    return {
      cssVisualViewport: { ...at, ...css },
      visualViewport: { ...at, clientWidth: css.clientWidth * physical, clientHeight: css.clientHeight * physical },
      cssContentSize: { x: 0, y: 0, width: page[0], height: page[1] },
    };
  }

  capture({ clip, captureBeyondViewport = false }: { clip?: Record<'x' | 'y' | 'width' | 'height' | 'scale', number>; captureBeyondViewport?: boolean }): Uint8Array<ArrayBuffer> {
    const { width, height, zoom, pageScale } = this.o;
    const scroll = this.corner;
    if (!clip) {
      const size = { width: Math.round(width * this.density), height: Math.round(height * this.density) };
      return drawn({ ...size, x: scroll[0], y: scroll[1], perPixel: 1 / (this.density * zoom * pageScale) });
    }
    const scale = this.density * clip.scale;
    const [x, y] = [clip.x / zoom, clip.y / zoom];
    const seen = { right: scroll[0] + width / zoom / pageScale, bottom: scroll[1] + height / zoom / pageScale };
    const inside = x >= scroll[0] - 0.01 && y >= scroll[1] - 0.01 && x + clip.width / zoom <= seen.right + 0.01 && y + clip.height / zoom <= seen.bottom + 0.01;
    const size = { width: Math.round(clip.width * scale), height: Math.round(clip.height * scale) };
    return drawn({ ...size, x, y, perPixel: 1 / (scale * zoom), blank: !inside && !captureBeyondViewport });
  }

  /** chrome.tabs.captureVisibleTab: the surface of the window, which no emulation changes. */
  captureWindow() {
    const { width, height, display, zoom, pageScale } = this.o;
    const scroll = this.corner;
    return drawn({ width: Math.round(width * display), height: Math.round(height * display), x: scroll[0], y: scroll[1], perPixel: 1 / (display * zoom * pageScale) });
  }

  /** The point of the document a mouse event lands on. */
  pointAt(x: number, y: number): [number, number] {
    return [this.corner[0] + x, this.corner[1] + y];
  }

  /** The size is taken before browser zoom, and mobile mode has no browser zoom. */
  override({ width, height, deviceScaleFactor, mobile }: { width: number; height: number; deviceScaleFactor: number; mobile: boolean }) {
    Object.assign(this.o, { width, height, emulated: deviceScaleFactor, scrollbar: 0 }, mobile ? { zoom: 1 } : {});
  }
}

/** The canvas of a service worker, keeping track of what the picture shows. */
export function installCanvas() {
  class OffscreenCanvas {
    private shown: Shown | null = null;
    constructor(readonly width: number, readonly height: number) {}
    getContext() {
      return {
        drawImage: (image: Shown, sx: number, sy: number, sw: number, _sh: number, dx: number, dy: number, dw: number) => {
          const perPixel = (image.perPixel * sw) / dw;
          this.shown = { width: this.width, height: this.height, x: image.x + sx * image.perPixel - dx * perPixel, y: image.y + sy * image.perPixel - dy * perPixel, perPixel };
        },
      };
    }
    async convertToBlob() {
      if (!this.shown) throw new Error('nothing was drawn');
      return new Blob([drawn(this.shown)]);
    }
  }
  const createImageBitmap = async (blob: Blob) => imageOf(Buffer.from(await blob.arrayBuffer()).toString('base64'));
  Object.assign(globalThis, { OffscreenCanvas, createImageBitmap });
}
