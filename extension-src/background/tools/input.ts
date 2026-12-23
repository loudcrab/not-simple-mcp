import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import {
  describeFocus,
  dispatchDragDrop,
  dispatchMouse,
  fillControl,
  hitTest,
  labelTargets,
  type PageFile,
  putFiles,
  recenterRef,
  resolveRef,
  scrollAtPoint,
} from '../../page/input.ts';
import type { SessionInfo } from '../dispatch.ts';
import { runInPage } from '../in-page.ts';
import { holderOf, inTab } from '../running-call.ts';
import { tellPage } from '../to-page.ts';
import type { ToolContext } from './context.ts';
import { type KeyPress, parseKeys, parseModifiers } from './keys.ts';
import { ensureAccessibilityScript } from './page-scripts.ts';
import type { ReadTools } from './read.ts';

type ComputerArgs = Omit<ToolArgs<'computer'>, 'tabId'>;

/** The arguments that point at an element, whichever tool they came with. */
interface TargetArgs {
  ref?: string;
  submitRef?: string;
  selector?: string;
  coordinate?: number[];
  fields?: { ref?: string; selector?: string }[];
}

/** Pixels of a screenshot are CSS pixels of the visible page, and so are the coordinates of mouse events. */
function pointOf(coordinate: number[] | undefined): [number, number] {
  if (!Array.isArray(coordinate) || coordinate.length < 2) throw new Error('coordinate must be [x, y]');
  return [Math.round(coordinate[0]), Math.round(coordinate[1])];
}

interface MouseButton {
  x: number;
  y: number;
  button: string;
  clickCount: number;
  modifiers?: number;
}

/** Waits, but no longer than the call that holds the tab lives. */
async function pause(tabId: number, sec: number) {
  const { promise: over, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, sec * 1000);
  try {
    await (holderOf(tabId)?.race(over) ?? over);
  } finally {
    clearTimeout(timer);
  }
}

export class InputTools {
  constructor(
    private readonly ctx: ToolContext,
    private readonly read: ReadTools
  ) {}

  /**
   * Presses the button, waits for `during` and lets go at the point it returns. A stopped call can send
   * nothing more, but the button must not stay down in the page: it is let go where it was pressed.
   */
  private async holdButton(tabId: number, at: MouseButton, during?: () => Promise<Partial<MouseButton> | void>) {
    const method = 'Input.dispatchMouseEvent';
    let released: Promise<unknown> | undefined;
    const release = (to: object = {}) =>
      (released ??= this.ctx.cdp.sendRaw(tabId, method, { type: 'mouseReleased', ...at, ...to }));
    try {
      await this.ctx.cdp.sendCommand(tabId, method, { type: 'mousePressed', ...at });
      const to = await during?.();
      await inTab(tabId, method, () => release(to || {}));
    } catch (err) {
      // Not when the person has taken the debugger away: sending would attach it again.
      if (this.ctx.cdp.attachedTabs.has(tabId)) release().catch(() => {});
      throw err;
    }
  }

  async resolveTargetLabelForSecurity(tabId: number, args: TargetArgs) {
    const refs: string[] = [];
    const selectors: string[] = [];
    if (args.ref) refs.push(args.ref);
    if (args.submitRef) refs.push(args.submitRef);
    if (args.selector) selectors.push(args.selector);
    if (Array.isArray(args.fields)) {
      for (const f of args.fields) {
        if (f?.ref) refs.push(f.ref);
        if (f?.selector) selectors.push(f.selector);
      }
    }
    const coord = Array.isArray(args.coordinate) ? args.coordinate : null;
    if (refs.length === 0 && selectors.length === 0 && !coord) return { targetLabel: '' };

    try {
      return (await runInPage(tabId, labelTargets, refs, selectors, coord)) || { targetLabel: '' };
    } catch {
      return { targetLabel: '' };
    }
  }

  async handleSmartAct(session: SessionInfo, tabId: number, args: ToolArgs<'smart_act'>) {
    const instruction = String(args.instruction || '').trim();
    if (!instruction) throw new Error('instruction is required for smart_act');

    // Parse simple action intent: fill / type / select / check / hover / click
    const fillMatch = instruction.match(/^(?:fill|type|enter|input|введи|заполни)\s+(.+?)\s+(?:with|as|=|:)\s+(.+)$/i);
    const query = fillMatch ? fillMatch[1] : instruction.replace(/^(?:click|press|tap|hover|open|select|нажми|кликни)\s+/i, '');

    const found = await this.read.handleFind(tabId, { query });

    if (!found.matches || found.matches.length === 0) {
      throw new Error(`smart_act could not find any element matching "${query}"`);
    }

    const best = found.matches[0];
    if (fillMatch || args.value !== undefined) {
      const val = args.value !== undefined ? args.value : (fillMatch?.[2] || '').replace(/^["']|["']$/g, '');
      const res = await this.handleFormInput(session, tabId, {
        ref: best.ref,
        value: val,
        includeSnapshot: args.includeSnapshot,
      });
      return { instruction, matched: best, action: 'form_input', result: res };
    }

    const actionType = /^hover/i.test(instruction) ? 'hover' : 'left_click';
    const res = await this.handleComputer(session, tabId, {
      action: actionType,
      ref: best.ref,
      includeSnapshot: args.includeSnapshot,
    });
    return { instruction, matched: best, action: actionType, result: res };
  }

  private async fillSingleFormControl(session: SessionInfo, tabId: number, { ref, selector, value }: { ref?: string | null; selector?: string | null; value: unknown }) {
    const res = await runInPage(tabId, fillControl, ref || null, selector || null, value);
    if (!res || res.error !== undefined) throw new Error(res?.error || 'form_input failed');

    await tellPage(tabId, {
      type: 'CURSOR_ACTION',
      action: 'click',
      x: res.x,
      y: res.y,
      label: `Input: ${String(value).slice(0, 18)}`,
      accentColor: session.accentColor || '#38bdf8',
      agentName: session.agentName || session.baseTitle,
    });

    await this.ctx.gif.record(tabId, {
      coordinate: [res.x, res.y],
      label: `Fill ${res.label || ref || selector}: "${String(value).slice(0, 25)}"`,
    });

    return res;
  }

  async handleFormInput(session: SessionInfo, tabId: number, args: Omit<ToolArgs<'form_input'>, 'tabId'>) {
    const submitKeys = args.submitKey ? parseKeys(args.submitKey) : [];
    await ensureAccessibilityScript(tabId);

    // Batch multi-field fill mode (fields: [{ ref?, selector?, query?, value }])
    if (Array.isArray(args.fields) && args.fields.length > 0) {
      const filled: object[] = [];
      for (const item of args.fields) {
        let targetRef = item.ref || null;
        const targetSel = item.selector || null;
        if (!targetRef && !targetSel && (item.query || item.label)) {
          const found = await this.read.handleFind(tabId, { query: item.query || item.label || '' });
          if (!found.matches?.length) {
            throw new Error(`Batch form_input could not find field matching "${item.query || item.label}"`);
          }
          targetRef = found.matches[0].ref;
        }
        const single = await this.fillSingleFormControl(session, tabId, {
          ref: targetRef,
          selector: targetSel,
          value: item.value,
        });
        filled.push(single);
      }

      if (args.submitRef) {
        await this.handleComputer(session, tabId, { action: 'left_click', ref: args.submitRef });
      } else if (args.submitKey) {
        await this.pressKeys(tabId, submitKeys);
      }

      const batchOut = {
        success: true,
        filledCount: filled.length,
        fields: filled,
        submitted: Boolean(args.submitRef || args.submitKey),
      };
      return this.read.maybeAttachActionSnapshot(tabId, args.includeSnapshot, batchOut);
    }

    const { ref, selector, value } = args;
    if (!ref && !selector) {
      throw new Error('Provide ref (e.g. "ref_5"), selector, or fields[] array for form_input');
    }
    const singleOut = await this.fillSingleFormControl(session, tabId, { ref, selector, value });
    if (args.submitRef) {
      await this.handleComputer(session, tabId, { action: 'left_click', ref: args.submitRef });
      singleOut.submitted = true;
    } else if (args.submitKey) {
      await this.pressKeys(tabId, submitKeys);
      singleOut.submitted = true;
    }
    return this.read.maybeAttachActionSnapshot(tabId, args.includeSnapshot, singleOut);
  }

  private async resolveActionCoordinates(tabId: number, args: Pick<ComputerArgs, 'ref' | 'coordinate'>): Promise<[number, number, string]> {
    if (args.ref) {
      await ensureAccessibilityScript(tabId);
      const data = await runInPage(tabId, resolveRef, args.ref);
      if (!data || data.error !== undefined) {
        throw new Error(data?.error || `Failed to resolve ref '${args.ref}'`);
      }
      return [data.x, data.y, data.label || args.ref];
    }
    if (Array.isArray(args.coordinate) && args.coordinate.length >= 2) {
      const [x, y] = pointOf(args.coordinate);
      return [x, y, `${x},${y}`];
    }
    throw new Error('Either coordinate: [x, y] or ref: "ref_N" is required for this action');
  }

  private async verifyHitTestForRef(tabId: number, ref: string, x: number, y: number) {
    if (typeof chrome === 'undefined' || !chrome.scripting) return null;
    const runCheck = (cx: number, cy: number) => runInPage(tabId, hitTest, ref, cx, cy).catch(() => null);

    const check: (NsmHitTest & { recenteredPoint?: number[] }) | null | undefined = await runCheck(x, y);
    if (check?.occluded) {
      // Auto-recenter once in case a sticky header/footer covered the edge of the element
      const recentered = await runInPage(tabId, recenterRef, ref).catch(() => null);
      if (recentered) {
        const again = await runCheck(recentered.x, recentered.y);
        if (!again) return null;
        return { ...again, recenteredPoint: [recentered.x, recentered.y] };
      }
    }
    return check;
  }

  async handleComputer(session: SessionInfo, tabId: number, args: ComputerArgs) {
    const action = args.action;
    if (!action) throw new Error('action is required for computer tool');

    if (action === 'wait') {
      const sec = Math.min(30, Math.max(0.1, Number(args.duration || 1)));
      await pause(tabId, sec);
      return { action: 'wait', duration: sec };
    }

    if (action === 'screenshot') {
      const shot = await this.ctx.cdp.captureScreenshot(tabId, { format: 'png' });
      const imageId = this.ctx.images.add(shot);
      return {
        action: 'screenshot',
        imageId,
        viewportWidth: shot.viewportWidth,
        viewportHeight: shot.viewportHeight,
        base64: shot.base64,
        mimeType: 'image/png',
      };
    }

    if (action === 'zoom') {
      const region = args.region;
      if (!Array.isArray(region) || region.length < 4) {
        throw new Error('region: [x0, y0, x1, y1] is required for zoom');
      }
      const [x0, y0] = pointOf([region[0], region[1]]);
      const [x1, y1] = pointOf([region[2], region[3]]);
      const clip = {
        x: Math.min(x0, x1),
        y: Math.min(y0, y1),
        width: Math.max(10, Math.abs(x1 - x0)),
        height: Math.max(10, Math.abs(y1 - y0)),
      };
      const shot = await this.ctx.cdp.captureScreenshot(tabId, { format: 'png', clip, scale: 2 });
      const shown = shot.region ?? clip;
      return {
        action: 'zoom',
        region: [shown.x, shown.y, shown.x + shown.width, shown.y + shown.height],
        coordinates: `To click something at (x, y) in this picture, send [${shown.x} + x / 2, ${shown.y} + y / 2].`,
        base64: shot.base64,
        mimeType: 'image/png',
      };
    }

    if (action === 'scroll_to') {
      if (!args.ref) throw new Error('ref is required for scroll_to');
      const [x, y, label] = await this.resolveActionCoordinates(tabId, args);
      await this.ctx.gif.record(tabId, {
        coordinate: [x, y],
        label: `Scroll to ${label}`,
      });
      return { action: 'scroll_to', ref: args.ref, x, y };
    }

    if (
      [
        'left_click',
        'right_click',
        'double_click',
        'triple_click',
        'middle_click',
        'long_press',
        'hover',
      ].includes(action)
    ) {
      let [x, y, label] = await this.resolveActionCoordinates(tabId, args);
      let occlusionInfo: NsmHitTest['occludedBy'];

      if (args.ref && action !== 'hover' && args.skipHitTest !== true && args.checkOcclusion !== false) {
        const hitCheck = await this.verifyHitTestForRef(tabId, args.ref, x, y);
        if (hitCheck?.recenteredPoint) {
          [x, y] = hitCheck.recenteredPoint;
        }
        if (hitCheck?.occluded && hitCheck.occludedBy) {
          const ob = hitCheck.occludedBy;
          occlusionInfo = ob;
          if (args.failOnOccluded) {
            throw new NsmError('ELEMENT_OCCLUDED',
              `ElementOccludedError: Target [${args.ref}] at (${x},${y}) is covered by <${ob.tagName}${ob.id ? '#' + ob.id : ''}> [${ob.ref || '?'}] (z-index=${ob.zIndex}). Dismiss the overlay/modal first or pass skipHitTest=true.`
            );
          }
        }
      }

      const modifiers = parseModifiers(args.modifiers);
      const holdSec = action === 'long_press' ? Math.min(10, Math.max(0.1, Number(args.duration || 1))) : 0;

      await tellPage(tabId, {
        type: 'CURSOR_ACTION',
        action,
        x,
        y,
        label: action === 'hover' ? 'Hover' : action === 'long_press' ? 'Hold' : 'Click',
        accentColor: session.accentColor || '#38bdf8',
        agentName: session.agentName || session.baseTitle,
      });

      let pressed = false;
      try {
        await this.ctx.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x,
          y,
          modifiers,
        });

        if (action !== 'hover') {
          const button =
            action === 'right_click'
              ? 'right'
              : action === 'middle_click'
                ? 'middle'
                : 'left';
          const clickCount =
            action === 'triple_click' ? 3 : action === 'double_click' ? 2 : 1;

          for (let c = 1; c <= clickCount; c++) {
            pressed = true;
            await this.holdButton(tabId, { x, y, button, clickCount: c, modifiers }, async () => {
              if (holdSec) await pause(tabId, holdSec);
            });
          }
        }
      } catch (err) {
        // Once the button went down the page may have acted on it: a second click would repeat the action.
        // The page-side fallback presses and releases at once, which is not a long press.
        if (pressed || holdSec) throw err;
        await runInPage(tabId, dispatchMouse, x, y, args.ref || null, action);
      }

      await this.ctx.gif.record(tabId, {
        coordinate: [x, y],
        label: `${action.replace('_', ' ')} (${label})`,
      });

      const clickOut: {
        action: string;
        x: number;
        y: number;
        ref: string | undefined;
        occlusionWarning?: string;
        occludedBy?: object;
        duration?: number;
      } = { action, x, y, ref: args.ref, ...(holdSec ? { duration: holdSec } : {}) };
      if (occlusionInfo) {
        clickOut.occlusionWarning = `Target [${args.ref}] at (${x},${y}) appeared covered by <${occlusionInfo.tagName}${occlusionInfo.id ? '#' + occlusionInfo.id : ''}> [${occlusionInfo.ref || ''}] (z-index=${occlusionInfo.zIndex}).`;
        clickOut.occludedBy = occlusionInfo;
      }
      return this.read.maybeAttachActionSnapshot(tabId, args.includeSnapshot, clickOut);
    }

    if (action === 'left_click_drag') {
      let sx: number;
      let sy: number;
      let ex: number;
      let ey: number;
      if (args.start_ref) {
        [sx, sy] = await this.resolveActionCoordinates(tabId, { ref: args.start_ref });
      } else if (Array.isArray(args.start_coordinate)) {
        [sx, sy] = pointOf(args.start_coordinate);
      } else {
        throw new Error('Provide start_ref or start_coordinate for left_click_drag');
      }

      if (args.ref) {
        [ex, ey] = await this.resolveActionCoordinates(tabId, { ref: args.ref });
      } else if (Array.isArray(args.coordinate)) {
        [ex, ey] = pointOf(args.coordinate);
      } else {
        throw new Error('Provide ref or coordinate for left_click_drag destination');
      }

      await tellPage(tabId, {
        type: 'CURSOR_ACTION',
        action: 'drag',
        startX: sx,
        startY: sy,
        x: ex,
        y: ey,
        accentColor: session.accentColor || '#38bdf8',
        agentName: session.agentName || session.baseTitle,
      });

      await this.ctx.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy });
      await this.holdButton(tabId, { x: sx, y: sy, button: 'left', clickCount: 1 }, async () => {
        const steps = 10;
        for (let i = 1; i <= steps; i++) {
          const ix = Math.round(sx + ((ex - sx) * i) / steps);
          const iy = Math.round(sy + ((ey - sy) * i) / steps);
          await this.ctx.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: ix,
            y: iy,
            button: 'left',
          });
        }
        return { x: ex, y: ey };
      });

      if (args.start_ref && typeof chrome !== 'undefined' && chrome.scripting) {
        await runInPage(tabId, dispatchDragDrop, args.start_ref, args.ref || null, sx, sy, ex, ey).catch(() => {});
      }

      await this.ctx.gif.record(tabId, {
        startCoordinate: [sx, sy],
        coordinate: [ex, ey],
        label: `Drag [${sx},${sy}] → [${ex},${ey}]`,
      });

      return this.read.maybeAttachActionSnapshot(tabId, args.includeSnapshot, {
        action,
        start: [sx, sy],
        end: [ex, ey],
        start_ref: args.start_ref,
        ref: args.ref,
      });
    }

    if (action === 'scroll') {
      const [x, y] = args.coordinate
        ? pointOf(args.coordinate)
        : [640, 400];
      const dir = args.scroll_direction || 'down';
      const ticks = Number(args.scroll_amount || 3);
      const px = ticks * 120;
      const deltaX = dir === 'left' ? -px : dir === 'right' ? px : 0;
      const deltaY = dir === 'up' ? -px : dir === 'down' ? px : 0;

      const tab = await chrome.tabs.get(tabId);
      const win = tab ? await chrome.windows.get(tab.windowId).catch(() => null) : null;

      if (win && win.state === 'minimized') {
        await runInPage(tabId, scrollAtPoint, x, y, deltaX, deltaY);
      } else {
        await this.ctx.cdp.sendCommand(tabId, 'Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x,
          y,
          deltaX,
          deltaY,
        });
      }

      await this.ctx.gif.record(tabId, {
        coordinate: [x, y],
        label: `Scroll ${dir} (${ticks})`,
      });

      return { action: 'scroll', direction: dir, amount: ticks, x, y };
    }

    if (action === 'type') {
      const text = String(args.text || '');
      if (!text) throw new Error('text is required for action="type"');
      const focusCheck =
        typeof chrome !== 'undefined' && chrome.scripting
          ? await runInPage(tabId, describeFocus).catch(() => null)
          : null;

      await this.ctx.cdp.sendCommand(tabId, 'Input.insertText', { text });
      await this.ctx.gif.record(tabId, { label: `Type "${text.slice(0, 28)}"` });

      const out: { action: string; length: number; noFocusWarning?: string; focusedElement?: string } = {
        action: 'type',
        length: text.length,
      };
      if (focusCheck && focusCheck.hasEditableFocus === false) {
        out.noFocusWarning = `No editable field was focused before typing (activeElement=${focusCheck.tag}). Typed characters may have been ignored; click a target [ref_N] or use form_input.`;
        out.focusedElement = focusCheck.tag;
      }
      return out;
    }

    if (action === 'key') {
      const rawText = String(args.text || '').trim();
      const repeat = Math.min(100, Math.max(1, Number(args.repeat || 1)));
      const keys = parseKeys(rawText, args.modifiers);
      for (let r = 0; r < repeat; r++) await this.pressKeys(tabId, keys);

      await this.ctx.gif.record(tabId, { label: `Key: ${rawText}` });
      return { action: 'key', keys: rawText, repeat };
    }

    throw new Error(`Unsupported computer action: ${action}`);
  }

  private async pressKeys(tabId: number, keys: KeyPress[]) {
    const method = 'Input.dispatchKeyEvent';
    for (const { text, ...key } of keys) {
      try {
        await this.ctx.cdp.sendCommand(tabId, method, { type: text ? 'keyDown' : 'rawKeyDown', ...key, text });
        await this.ctx.cdp.sendCommand(tabId, method, { type: 'keyUp', ...key });
      } catch (err) {
        // A stopped call can send nothing more, but the key must not stay down in the page.
        await this.ctx.cdp.undo(tabId, method, { type: 'keyUp', ...key });
        throw err;
      }
    }
  }

  async handleUploadImage(tabId: number, args: ToolArgs<'upload_image'>) {
    const { imageId, base64Data, ref, coordinate, filename = 'image.png' } = args;
    let base64 = base64Data;
    if (!base64 && imageId) {
      const saved = this.ctx.images.get(imageId);
      if (!saved) throw new Error(`Image with imageId '${imageId}' not found`);
      base64 = saved.base64;
    }
    if (!base64) throw new Error('Either imageId or base64Data is required for upload_image');

    return this.injectFilesIntoPage(tabId, [{ name: filename, mimeType: 'image/png', base64 }], {
      ref,
      coordinate,
    });
  }

  async handleFileUpload(tabId: number, args: ToolArgs<'file_upload'>) {
    const files = args.files;
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('files array ([{ name, mimeType, base64 }]) is required for file_upload');
    }
    return this.injectFilesIntoPage(tabId, files, { ref: args.ref, coordinate: args.coordinate });
  }

  private async injectFilesIntoPage(tabId: number, files: PageFile[], { ref, coordinate }: { ref?: string; coordinate?: number[] }) {
    await ensureAccessibilityScript(tabId);
    const out = await runInPage(tabId, putFiles, files, ref || null, coordinate || null);
    if (!out || out.error !== undefined) throw new Error(out?.error || 'Failed to upload file');
    return out;
  }
}
