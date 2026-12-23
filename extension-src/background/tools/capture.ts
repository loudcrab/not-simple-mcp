import type { ToolArgs } from '../../../protocol/tools/index.ts';
import type { ToolContext } from './context.ts';
import { ensureAccessibilityScript } from './page-scripts.ts';

export class CaptureTools {
  constructor(private readonly ctx: ToolContext) {}

  async handleCapturePage(tabId: number, args: ToolArgs<'capture_page'>) {
    const mode = args.mode || 'fullpage_screenshot';
    if (mode === 'pdf') {
      return this.ctx.cdp.printToPdf(tabId, args);
    }
    if (mode === 'screencast_start') {
      return this.ctx.cdp.startScreencast(tabId, args, this.ctx.ensureOffscreen);
    }
    if (mode === 'screencast_stop') {
      return this.ctx.cdp.stopScreencast(tabId);
    }
    if (mode === 'element') {
      await ensureAccessibilityScript(tabId);
      const elShot = await this.ctx.cdp.captureElementScreenshot(tabId, {
        ref: args.ref,
        selector: args.selector,
        omitBackground: Boolean(args.omitBackground),
        isolateElement: Boolean(args.isolateElement),
        padding: args.padding || 0,
        scale: args.scale || 2,
      });
      const imageId = this.ctx.images.add(elShot);
      return {
        mode: 'element',
        imageId,
        width: elShot.width,
        height: elShot.height,
        ...(elShot.truncated ? { truncated: true, note: `Only ${elShot.shownWidth}x${elShot.shownHeight} of the element fits in one picture. Lower scale, or use zoom.` } : {}),
        omitBackground: elShot.omitBackground,
        base64: elShot.base64,
        mimeType: 'image/png',
      };
    }
    const shot = await this.ctx.cdp.captureScreenshot(tabId, {
      format: args.format === 'jpeg' ? 'jpeg' : 'png',
      quality: args.quality,
      fullPage: mode === 'fullpage_screenshot',
    });
    const imageId = this.ctx.images.add(shot);
    return {
      mode,
      imageId,
      viewportWidth: shot.viewportWidth,
      viewportHeight: shot.viewportHeight,
      ...(shot.page
        ? {
            ...shot.page,
            coordinates:
              'Pixels of the page from its top. To act on something in this picture, scroll it into view and subtract the scroll position, or use find or read_page for a ref.',
          }
        : {}),
      base64: shot.base64,
      mimeType: args.format === 'jpeg' ? 'image/jpeg' : 'image/png',
    };
  }
}
