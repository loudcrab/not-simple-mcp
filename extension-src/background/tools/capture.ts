import type { ToolArgs } from '../../../protocol/tools/index.ts';
import { forAgent } from '../cdp/image.ts';
import { checkFileSize, onlyForFile, type ToolContext } from './context.ts';
import { ensureAccessibilityScript } from './page-scripts.ts';

export class CaptureTools {
  constructor(private readonly ctx: ToolContext) {}

  async handleCapturePage(tabId: number, args: ToolArgs<'capture_page'>, sessionId = 'default') {
    const mode = args.mode || 'fullpage_screenshot';
    if (mode === 'pdf') {
      const pdf = await this.ctx.cdp.printToPdf(tabId, args);
      checkFileSize('PDF', pdf, args);
      return pdf;
    }
    if (mode === 'screencast_start') {
      return this.ctx.cdp.startScreencast(tabId, args, this.ctx.ensureOffscreen, sessionId);
    }
    if (mode === 'screencast_stop') {
      return this.ctx.cdp.stopScreencast(tabId, (video) => checkFileSize('video', video, args), sessionId);
    }
    const fullSize = onlyForFile(args);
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
      const picture = await forAgent(elShot.base64, { scale: elShot.scale, fullSize });
      const notes = [
        elShot.note,
        elShot.truncated && `Only ${elShot.shownWidth}x${elShot.shownHeight} of the element fits in one picture. Lower scale, or use zoom.`,
        picture.cssPerPixel > 1 && `The element is shown ${picture.cssPerPixel} times smaller than it is. Zoom into a region of the page to read small details.`,
      ].filter(Boolean);
      return {
        mode: 'element',
        imageId,
        width: elShot.width,
        height: elShot.height,
        ...(elShot.truncated ? { truncated: true } : {}),
        ...(notes.length ? { note: notes.join(' ') } : {}),
        omitBackground: elShot.omitBackground,
        ...picture,
      };
    }
    const format = args.format === 'jpeg' ? 'jpeg' : 'png';
    const shot = await this.ctx.cdp.captureScreenshot(tabId, {
      format,
      quality: args.quality,
      fullPage: mode === 'fullpage_screenshot',
    });
    const imageId = this.ctx.images.add(shot);
    const picture = await forAgent(shot.base64, { format, quality: args.quality, fullSize });
    const times = picture.cssPerPixel;
    return {
      mode,
      imageId,
      viewportWidth: shot.viewportWidth,
      viewportHeight: shot.viewportHeight,
      ...(shot.page
        ? {
            ...shot.page,
            coordinates: `Pixel (x, y) of this picture is (x * ${times}, y * ${times}) in CSS pixels from the top of the page. To act on something in it, scroll it into view, subtract the scroll position and send cssPerPixel: 1, or use find or read_page for a ref.${times > 1 ? ' To read small details, scroll there and take a screenshot, or save this picture in full size with savePath.' : ''}`,
          }
        : {}),
      ...(shot.note ? { note: shot.note } : {}),
      ...picture,
    };
  }
}
