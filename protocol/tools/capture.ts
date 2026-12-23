import * as z from 'zod';
import { defineTool, freeObject, overwrite } from '../define.ts';

export const capture_page = defineTool({
  name: 'capture_page',
  description:
    'Capture full-page screenshots, PDF exports, isolated single-element PNGs with transparent background (mode="element", omitBackground=true), or smooth 25fps WebM tab video screencasts (mode="screencast_start" / "screencast_stop").',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    mode: z.enum(['fullpage_screenshot', 'pdf', 'element', 'screencast_start', 'screencast_stop']).optional(),
    ref: z.string().describe('Target [ref_N] when mode="element".').optional(),
    selector: z.string().describe('Target CSS selector when mode="element".').optional(),
    omitBackground: z.boolean().describe('Capture element PNG with transparent background.').optional(),
    isolateElement: z.boolean().describe('Temporarily make html/body transparent during omitBackground capture.').optional(),
    padding: z.number().describe('Optional padding in CSS pixels around element screenshot (0-200).').optional(),
    scale: z.number().describe('Element screenshot scale factor (1-4, default: 2).').optional(),
    fps: z.number().describe('Screencast frame rate (default: 25).').optional(),
    maxWidth: z.number().describe('Max screencast width (default: 1280).').optional(),
    maxHeight: z.number().describe('Max screencast height (default: 800).').optional(),
    format: z.enum(['png', 'jpeg']).optional(),
    quality: z.number().optional(),
    landscape: z.boolean().optional(),
    printBackground: z.boolean().optional(),
    savePath: z.string().describe(
      'Optional local path to save PNG/JPEG/PDF/WebM straight to disk without sending base64 into the model context.'
    ).optional(),
    overwrite,
    includeBase64: z.boolean().describe(
      'Keep base64 in the MCP response when savePath is set, or when a PDF or a video has more than 200 KB (default: false).'
    ).optional(),
  },
  hidden: {
    displayHeaderFooter: z.boolean().optional(),
    everyNthFrame: z.number().optional(),
  },
});

export const gif_creator = defineTool({
  name: 'gif_creator',
  description:
    'Record browser actions and export an annotated animated GIF with click ripples, drag arrows, and step labels.',
  scope: 'tab',
  risk: 'interact',
  savePathNeedsBase64: true,
  params: {
    tabId: z.number(),
    action: z.enum(['start_recording', 'stop_recording', 'export', 'clear']),
    filename: z.string().optional(),
    download: z.boolean().optional(),
    includeBase64: z.boolean().optional(),
    savePath: z.string().describe(
      'Optional local path to save the exported GIF straight to disk without sending base64 into the model context.'
    ).optional(),
    overwrite,
    options: freeObject().optional(),
  },
});
