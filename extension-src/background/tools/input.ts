import { NsmError } from '../../../protocol/errors.ts';
import type { ToolArgs } from '../../../protocol/tools/index.ts';
import {
  checkPoint,
  describeFocus,
  dispatchMouse,
  fillControl,
  hitTest,
  labelTargets,
  type PageFile,
  type PressKey,
  putFiles,
  readDrag,
  recenterRef,
  replayDrag,
  resolveRef,
  scrollAtPoint,
  type TargetPointer,
  visibleSize,
  watchDrag,
} from '../../page/input.ts';
import '../../shared/i18n.ts';
import { REDACTED } from '../../shared/sensitive.ts';
import { forAgent, timesTooLarge } from '../cdp/image.ts';
import type { SessionInfo } from '../dispatch.ts';
import { runInPage } from '../in-page.ts';
import { assertNoQuestion } from '../page-questions.ts';
import { assertPage, holderOf, inTab, type RunningCall } from '../running-call.ts';
import { hostOf } from '../security/address.ts';
import { tellPage } from '../to-page.ts';
import type { Userscript } from '../userscript-manager.ts';
import { onlyForFile, screenshotForAgent, type ToolContext } from './context.ts';
import { pickElement, TARGETS } from './find.ts';
import { type Instruction, parseInstruction, type Verb, verbOf } from './instruction.ts';
import { isCtrlShortcut, isKeyName, type KeyPress, keysBeforePress, macCommand, parseKeys, parseModifiers } from './keys.ts';
import { ensureAccessibilityScript, messageOf } from './page-scripts.ts';
import type { ReadTools } from './read.ts';

const { t } = globalThis.NsmI18n;

type ComputerArgs = Omit<ToolArgs<'computer'>, 'tabId'>;

type FormArgs = Omit<ToolArgs<'form_input'>, 'tabId'>;
type Field = NonNullable<FormArgs['fields']>[number];

/** What smart_act understood: a key, or an action on the element that carries every word of the instruction. */
type SmartAct = { act: Instruction['act']; value: Instruction['value'] } & ({ keys: string } | (ReturnType<typeof pickElement> & { keys?: undefined }));

/** What a call is going to act on. It is found before the permission check, so the question and the action mean the same elements. */
export interface Aim {
  /** With the found elements in place of the words that named them. */
  args: Record<string, unknown>;
  /** What the page calls them. */
  targetLabel?: string;
  isSensitiveField?: boolean;
  /** The whole names of what is pressed and of the fields that are written into, see `labelTargets`. */
  pressed?: ReturnType<typeof labelTargets>['pressed'];
  fields?: ReturnType<typeof labelTargets>['fields'];
  /** The button or link that lies on the one to be clicked and takes the click: `targetLabel` names it instead. */
  coveredBy?: string;
  /** The page or frame of a field the extension cannot see. */
  unseenIn?: string;
  smartAct?: SmartAct;
  /** The userscript to run. */
  script?: Userscript;
  /** Why they were not found. It names what is on the page, so the permission check comes first. */
  error?: unknown;
}

const POINTS_AT = new Set(['left_click', 'double_click', 'triple_click', 'middle_click', 'right_click', 'long_press', 'left_click_drag']);
/** The key among these that can press a button or send a form. */
const pressKey = (keys = ''): PressKey => (/\b(?:enter|return)\b/i.test(keys) ? 'Enter' : /\bspace(?:bar)?\b/i.test(keys) ? 'Space' : null);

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

const isMac = async () => (await chrome.runtime.getPlatformInfo()).os === 'mac';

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

const rolesFor = (act: Instruction['act']) => (act === 'fill' || act === 'check' || act === 'select' ? TARGETS[act] : undefined);
const notNamed = (err: unknown) => {
  if (err instanceof NsmError) throw err;
  return null;
};

/** smart_act has chosen the element by itself, so it does not press when the click would get to something else or its name changed. */
function assertReached({ role, name, ref }: { role: string; name: string; ref: string }, check: NsmHitTest | null | undefined) {
  if (check && !check.occluded) return;
  const chosen = `${role} "${name}" [${ref}]`;
  if (check?.changedTo !== undefined) {
    throw new NsmError('ELEMENT_OCCLUDED', `smart_act pressed nothing: ${chosen} changed to "${check.changedTo}" before the press. Look at the page and try again.`);
  }
  const over = check?.occludedBy;
  const why = over
    ? `<${over.tagName}${over.id && `#${over.id}`}>${over.text && ` "${over.text}"`} [${over.ref}] lies on top of ${chosen} and would get the click. Close it or scroll first.`
    : `the page did not say whether a click gets to ${chosen}. Try again.`;
  throw new NsmError('ELEMENT_OCCLUDED', `smart_act pressed nothing: ${why}`);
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

  /**
   * What an agent read from a picture, as CSS pixels of the visible page: the tools and mouse events know no others. The picture
   * may have been smaller than the page, and only the agent knows which one it looked at, so it says so with cssPerPixel. The
   * size of the picture would not do: windows of 1920x1080 and 3840x2160 give the same one.
   */
  private async inCssPixels(tabId: number, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const points = ['coordinate', 'start_coordinate', 'region'].filter((name) => Array.isArray(args[name]));
    if (points.length === 0) return args;
    let size = await runInPage(tabId, visibleSize).catch(() => null);
    if (!size) {
      const [tab, zoom] = await Promise.all([chrome.tabs.get(tabId), chrome.tabs.getZoom(tabId)]);
      size = [(tab.width || 1280) / zoom, (tab.height || 800) / zoom];
    }
    const now = timesTooLarge(size[0], size[1]);
    if (args.cssPerPixel == null && now > 1) {
      throw new NsmError('INVALID_ARGS',
        `InvalidArgsError: cssPerPixel is required here: this page is ${size.map(Math.round).join('x')} CSS pixels, and its screenshot is ${now} times smaller. Send cssPerPixel: ${now} with what you read from a screenshot, or cssPerPixel: 1 with CSS pixels (boxes of read_page, x and y of other results).`
      );
    }
    const given = Number(args.cssPerPixel ?? 1);
    // The page and the picture round their size separately, which can move the number by one hundredth.
    if (given !== 1 && !(Math.abs(given - now) < 0.015)) {
      throw new NsmError('INVALID_ARGS',
        `InvalidArgsError: cssPerPixel ${given} does not belong to a screenshot of this page as it is now: that has ${now}. The page has another size than before, or the picture shows something else. Take a new screenshot and read the point from it.`
      );
    }
    return { ...args, ...Object.fromEntries(points.map((name) => [name, (args[name] as number[]).map((n) => Math.round(Number(n) * given))])) };
  }

  async aim(name: string, tabId: number, rawArgs: Record<string, unknown>): Promise<Aim> {
    // Before anybody is asked for permission: a call without a known target is not worth a question.
    const args = ['computer', 'upload_image', 'file_upload'].includes(name) ? await this.inCssPixels(tabId, rawArgs) : rawArgs;
    try {
      if (name === 'smart_act') {
        const smartAct = await this.understand(tabId, args as ToolArgs<'smart_act'>);
        const { keys } = smartAct;
        if (keys !== undefined) return { args, smartAct, ...(await this.labelOf(tabId, [], pressKey(keys))) };
        const { act, match: { ref } } = smartAct;
        if (act === 'hover') return { args, smartAct, ...(await this.labelOf(tabId, [{ ref }])), pressed: undefined };
        return { args, smartAct, ...(await this.labelOf(tabId, [rolesFor(act) ? { ref, typed: true } : await this.landing(tabId, { ref }, true)])) };
      }
      if (name === 'handle_dialog') {
        const dialog = args.action === 'respond' && args.accept !== false ? this.ctx.cdp.getOpenDialog(tabId) : null;
        // The words may be hidden because the page holds a secret.
        return { args, ...(dialog && dialog.type !== 'alert' && { targetLabel: dialog.message, isSensitiveField: dialog.isRisky && dialog.message === REDACTED }) };
      }
      if (name === 'form_input') {
        const form = args as FormArgs;
        const fields = form.fields?.length ? await this.findFields(tabId, form.fields) : undefined;
        const targets: TargetPointer[] = (fields ?? [form]).map(({ ref, selector }) => ({ ref, selector, typed: true }));
        if (form.submitRef) targets.push(await this.landing(tabId, { ref: form.submitRef }));
        else if (form.submitKey) await this.assertFocusStays(tabId, parseKeys(form.submitKey), true);
        return { args: fields ? { ...args, fields } : args, ...(await this.labelOf(tabId, targets, form.submitRef ? null : pressKey(form.submitKey))) };
      }
      if (name === 'computer') {
        const { action, ref, coordinate, start_ref, start_coordinate, text, modifiers, repeat } = args as ComputerArgs;
        if (action === 'left_click_drag') {
          const ends = [{ ref, coordinate }, { ref: start_ref, coordinate: start_coordinate }];
          return { args, ...(await this.labelOf(tabId, ends.map((end) => (end.ref ? { ref: end.ref } : { point: end.coordinate })))) };
        }
        if (POINTS_AT.has(action)) return { args, ...(await this.labelOf(tabId, [ref ? await this.landing(tabId, args as ComputerArgs) : { point: coordinate }])) };
        if (action === 'type') {
          // The words on a field say nothing about typing in it, a password does.
          const label = await this.labelOf(tabId, [{ focused: true, typed: true }]);
          return label.isSensitiveField ? { args, ...label } : { args, fields: label.fields };
        }
        if (action === 'key') {
          const keys = parseKeys(text ?? '', modifiers);
          await this.assertFocusStays(tabId, Number(repeat) > 1 ? [...keys, ...keys] : keys);
          return { args, ...(await this.labelOf(tabId, [], pressKey(text))) };
        }
      }
      return { args };
    } catch (error) {
      if (error instanceof NsmError) throw error;
      return { args, error };
    }
  }

  /** Enter and Space press what has the focus, and the permission is for what has it before the first key. */
  private async assertFocusStays(tabId: number, keys: KeyPress[], isField = false) {
    const before = keysBeforePress(keys);
    if (before.length === 0) return;
    await ensureAccessibilityScript(tabId);
    const isText = isField || (await runInPage(tabId, describeFocus).catch(() => null))?.hasEditableFocus !== false;
    // Typing and moving in a text field leave the focus there.
    if (isText && !before.some(({ code }) => code === 'Tab' || code === 'Escape')) return;
    throw new NsmError('INVALID_ARGS', 'InvalidArgsError: Enter and Space press what has the focus, and a key before them may move it. Nothing was pressed. Send the keys before in one call, look where the focus is, and send Enter or Space in a call of its own.');
  }

  /** A page that cannot be asked has no labels, and that alone does not stop the call. */
  private async labelOf(tabId: number, targets: TargetPointer[], key: PressKey = null): Promise<Pick<Aim, 'targetLabel' | 'isSensitiveField' | 'pressed' | 'fields' | 'unseenIn' | 'coveredBy'>> {
    const named = targets.filter(({ ref, selector, point, focused, typed }) => ref || selector || point || focused || typed);
    if (named.length === 0 && !key) return {};
    await ensureAccessibilityScript(tabId);
    const label = await runInPage(tabId, labelTargets, named, key).catch(notNamed);
    if (!label?.unseenIn) return label || {};
    return { targetLabel: t('ask_unseen_field', { site: hostOf(label.unseenIn) || label.unseenIn }), isSensitiveField: true, unseenIn: label.unseenIn };
  }

  /** A field that is not there yet may appear when the ones before it are filled: it stays a query. */
  private async findFields(tabId: number, fields: Field[]): Promise<Field[]> {
    const found: Field[] = [];
    for (const field of fields) {
      const query = field.query || field.label;
      const match = field.ref || field.selector || !query ? null : await this.pick('form_input', tabId, query, TARGETS.fill).catch(notNamed);
      found.push(match ? { ...field, ref: match.match.ref } : field);
    }
    return found;
  }

  /** The one element that carries every word of `target`; an error otherwise. */
  private async pick(tool: string, tabId: number, target: string, roles?: string[], verb?: Verb) {
    const { items, notShown } = await this.read.listElements(tabId);
    try {
      return pickElement(items, target, roles, verb);
    } catch (err) {
      throw new Error(`${tool} ${messageOf(err)} ${notShown ?? ''}`.trim());
    }
  }

  private async understand(tabId: number, args: ToolArgs<'smart_act'>): Promise<SmartAct> {
    const instruction = String(args.instruction || '').trim();
    if (!instruction) throw new Error('instruction is required for smart_act');
    const { act, target, value } = parseInstruction(instruction, args.value);
    const keys = act === 'press' ? await this.keysMeant(tabId, target) : null;
    if (keys) return { act, value, keys };
    // On and off is said about a checkbox as well.
    const verb = typeof value === 'boolean' ? undefined : verbOf(instruction);
    const picked = await this.pick('smart_act', tabId, target, rolesFor(act), verb);
    const { item, match } = picked;
    if (act === 'select' && item.tag !== 'select') {
      throw new Error(`smart_act: ${match.role} "${match.name}" [${match.ref}] is the page's own list. Click it, then click the option in it.`);
    }
    return { act, value, ...picked };
  }

  async handleSmartAct(session: SessionInfo, tabId: number, args: ToolArgs<'smart_act'>, aim: Aim) {
    const { smartAct, error } = aim;
    if (!smartAct) throw error;
    const { includeSnapshot } = args;
    const instruction = args.instruction.trim();
    if (smartAct.keys !== undefined) {
      const result = await this.handleComputer(session, tabId, { action: 'key', text: smartAct.keys });
      return { instruction, action: 'key', result: await this.read.maybeAttachActionSnapshot(tabId, includeSnapshot, result) };
    }

    const { act, value, match } = smartAct;
    const out = { instruction, matched: match };
    if (rolesFor(act)) {
      return { ...out, action: 'form_input', result: await this.handleFormInput(session, tabId, { ref: match.ref, value, includeSnapshot }, aim) };
    }
    const action = act === 'press' || act === 'click' ? 'left_click' : (act as Exclude<Instruction['act'], 'press' | 'click' | 'fill' | 'check' | 'select'>);
    return { ...out, action, result: await this.handleComputer(session, tabId, { action, ref: match.ref, includeSnapshot }, aim) };
  }

  /** "press Escape" means the key, "press Save" the button; "press Delete" can be both when there is such a button. */
  private async keysMeant(tabId: number, target: string): Promise<string | null> {
    const name = target.replace(/^the\s+/i, '').replace(/\s+key$/i, '');
    if (!isKeyName(name) && !/^(?:ctrl|control|alt|option|shift|meta|cmd|command|win)\+\S+$/i.test(name)) return null;
    if (!/\s+key$/i.test(target)) {
      const { items } = await this.read.listElements(tabId);
      const same = items.find((item) => item.name.trim().toLowerCase() === name.toLowerCase());
      if (same) {
        throw new Error(`smart_act: "press ${target}" can mean the ${name} key or ${same.role} "${same.name}" [${same.ref}]. Say "press ${name} key" or "click ${name}".`);
      }
    }
    return name;
  }

  private async fillSingleFormControl(
    session: SessionInfo,
    tabId: number,
    { ref, selector, value, expectedName }: { ref?: string | null; selector?: string | null; value: unknown; expectedName?: string }
  ) {
    if (value === undefined || value === null) throw new Error('value is required for form_input');
    await assertPage(tabId);
    const res = await runInPage(tabId, fillControl, ref || null, selector || null, value, expectedName ?? null);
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
    }, session.sessionId);

    return res;
  }

  async handleFormInput(session: SessionInfo, tabId: number, args: Omit<ToolArgs<'form_input'>, 'tabId'>, aim: Partial<Aim> = {}) {
    if (args.fields?.length && (args.ref || args.selector || (args.value ?? '') !== '')) {
      throw new NsmError('INVALID_ARGS', 'form_input takes fields, or ref / selector with value, not both. Nothing was filled: put every field into fields.');
    }
    const submitKeys = args.submitKey ? parseKeys(args.submitKey) : [];
    await ensureAccessibilityScript(tabId);
    /** Says what is done already, so that the agent does not fill the form again. */
    const submit = async () => {
      try {
        if (args.submitRef) await this.handleComputer(session, tabId, { action: 'left_click', ref: args.submitRef }, aim);
        else if (args.submitKey) await this.pressKeys(tabId, submitKeys);
      } catch (err) {
        const told = `The value is filled in, but the form was not submitted: ${messageOf(err)}`;
        if (err instanceof NsmError) throw err.code === 'ELEMENT_OCCLUDED' ? new NsmError(err.code, told) : err;
        throw new Error(told);
      }
    };
    const submitted = Boolean(args.submitRef || args.submitKey);

    // Batch multi-field fill mode (fields: [{ ref?, selector?, query?, value }])
    if (Array.isArray(args.fields) && args.fields.length > 0) {
      const { fields } = args;
      const filled: object[] = [];
      for (const item of fields) {
        const query = item.query || item.label || '';
        try {
          let { ref } = item;
          if (!ref && !item.selector && query) {
            ref = (await this.pick('form_input', tabId, query, TARGETS.fill)).match.ref;
            // Not there when the permission was checked.
            if ((await this.labelOf(tabId, [{ ref }])).isSensitiveField) throw new Error('is a password or card field that has just appeared. Fill it with a call of its own.');
          }
          filled.push(await this.fillSingleFormControl(session, tabId, { ref, selector: item.selector, value: item.value }));
        } catch (err) {
          if (err instanceof NsmError) throw err;
          // The error may name what is on the page now.
          await assertPage(tabId);
          throw new Error(`Field ${filled.length + 1} of ${fields.length} (${item.ref || item.selector || query || 'no target'}): ${messageOf(err)} Fields filled before it: ${filled.length}. Nothing was submitted.`);
        }
      }
      await submit();
      return this.read.maybeAttachActionSnapshot(tabId, args.includeSnapshot, {
        success: true,
        filledCount: filled.length,
        fields: filled,
        submitted,
      });
    }

    const { ref, selector, value } = args;
    if (!ref && !selector) {
      throw new Error('Provide ref (e.g. "ref_5"), selector, or fields[] array for form_input');
    }
    const expectedName = aim.smartAct && 'item' in aim.smartAct && aim.smartAct.match.ref === ref ? aim.smartAct.item.name : undefined;
    const singleOut = await this.fillSingleFormControl(session, tabId, { ref, selector, value, expectedName });
    await submit();
    if (submitted) singleOut.submitted = true;
    return this.read.maybeAttachActionSnapshot(tabId, args.includeSnapshot, singleOut);
  }

  private async resolveActionCoordinates(tabId: number, args: Pick<ComputerArgs, 'ref' | 'coordinate'>): Promise<[number, number, string]> {
    if (args.ref) {
      await ensureAccessibilityScript(tabId);
      const data = await runInPage(tabId, resolveRef, args.ref, true);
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

  /** Throws when the point is not on the screen or a click there cannot do anything. A page that cannot be asked is not a reason to stop. */
  private async assertUsable(tabId: number, x: number, y: number, ref?: string, isClick = false): Promise<string | undefined> {
    const found = await runInPage(tabId, checkPoint, x, y, ref || null, isClick).catch(() => null);
    if (found?.error) throw new Error(found.error);
    return found?.warning;
  }

  private async verifyHitTestForRef(tabId: number, ref: string, x: number, y: number, isStrict: boolean, expectedName?: string) {
    if (typeof chrome === 'undefined' || !chrome.scripting) return null;
    const runCheck = (cx: number, cy: number) => runInPage(tabId, hitTest, ref, cx, cy, isStrict, expectedName ?? null).catch(() => null);

    const check: (NsmHitTest & { recenteredPoint?: number[] }) | null | undefined = await runCheck(x, y);
    if (check?.occluded && check.changedTo === undefined) {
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

  /** Where a click on an element will land, scrolled there as the click does it. */
  private async landing(tabId: number, args: Pick<ComputerArgs, 'ref' | 'coordinate' | 'skipHitTest' | 'checkOcclusion'>, isStrict = false, expectedName?: string) {
    const [x, y, label] = await this.resolveActionCoordinates(tabId, args);
    const hit = args.ref && args.skipHitTest !== true && args.checkOcclusion !== false ? await this.verifyHitTestForRef(tabId, args.ref, x, y, isStrict, expectedName) : null;
    return { ref: args.ref, point: hit?.recenteredPoint ?? [x, y], label, hit, occludedBy: hit?.occluded ? hit.occludedBy : undefined };
  }

  async handleComputer(session: SessionInfo, tabId: number, args: ComputerArgs, aim: Partial<Aim> = {}) {
    const action = args.action;
    if (!action) throw new Error('action is required for computer tool');

    if (action === 'wait') {
      const sec = Math.min(30, Math.max(0.1, Number(args.duration || 1)));
      await pause(tabId, sec);
      return { action: 'wait', duration: sec };
    }

    const fullSize = onlyForFile(args);
    if (action === 'screenshot') {
      const shot = await this.ctx.cdp.captureScreenshot(tabId, { format: 'png' });
      const imageId = this.ctx.images.add(shot);
      return {
        action: 'screenshot',
        imageId,
        viewportWidth: shot.viewportWidth,
        viewportHeight: shot.viewportHeight,
        ...(shot.note ? { note: shot.note } : {}),
        ...(await screenshotForAgent(shot, fullSize)),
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
      const picture = await forAgent(shot.base64, { scale: 2, fullSize });
      const more = picture.cssPerPixel > 0.5 ? ' Zoom into a smaller region to see more detail.' : '';
      return {
        action: 'zoom',
        region: [shown.x, shown.y, shown.x + shown.width, shown.y + shown.height],
        coordinates: `To click something at (x, y) in this picture, send coordinate [${shown.x} + x * ${picture.cssPerPixel}, ${shown.y} + y * ${picture.cssPerPixel}] and cssPerPixel: 1.${more}`,
        ...(shot.note ? { note: shot.note } : {}),
        ...picture,
      };
    }

    if (action === 'scroll_to') {
      if (!args.ref) throw new Error('ref is required for scroll_to');
      const [x, y, label] = await this.resolveActionCoordinates(tabId, args);
      await this.ctx.gif.record(tabId, {
        coordinate: [x, y],
        label: `Scroll to ${label}`,
      }, session.sessionId);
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
      // What smart_act has chosen by itself is pressed only when the click gets to it and its name has not changed.
      const chosen = action !== 'hover' && aim.smartAct && 'match' in aim.smartAct ? aim.smartAct : null;
      const landing = await this.landing(tabId, action === 'hover' ? { ...args, skipHitTest: true } : args, Boolean(chosen), chosen?.item.name);
      const { point: [x, y], label, occludedBy: occlusionInfo } = landing;
      if (occlusionInfo && args.failOnOccluded) {
        throw new NsmError('ELEMENT_OCCLUDED',
          `ElementOccludedError: Target [${args.ref}] at (${x},${y}) is covered by <${occlusionInfo.tagName}${occlusionInfo.id ? '#' + occlusionInfo.id : ''}> [${occlusionInfo.ref || '?'}] (z-index=${occlusionInfo.zIndex}). Dismiss the overlay/modal first or pass skipHitTest=true.`
        );
      }
      if (args.ref && action !== 'hover') {
        const { coveredBy } = await this.labelOf(tabId, [landing]);
        if (coveredBy !== aim.coveredBy) {
          throw new NsmError('ELEMENT_OCCLUDED', `ElementOccludedError: The page has changed: a click on [${args.ref}] would press "${coveredBy ?? label}" now, and the permission was for "${aim.coveredBy ?? label}". Nothing was clicked. Look at the page and repeat the call.`);
        }
      }

      // If the element changed its name, stop before anything else; a disabled button with the same name still says it is disabled.
      if (chosen && landing.hit?.changedTo !== undefined) assertReached(chosen.match, landing.hit);
      // A switched off button can let the click through: that it is off says more than what lies behind it.
      const warning = await this.assertUsable(tabId, x, y, args.ref, action !== 'hover');
      if (chosen) assertReached(chosen.match, landing.hit);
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

        // The page had time to change, and may answer to the pointer.
        if (chosen) assertReached(chosen.match, await runInPage(tabId, hitTest, chosen.match.ref, x, y, true, chosen.item.name).catch(() => null));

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
        if (pressed || holdSec || err instanceof NsmError) throw err;
        await assertPage(tabId);
        if (!(await runInPage(tabId, dispatchMouse, x, y, args.ref || null, action))) throw err;
      } finally {
        if (action !== 'hover') await tellPage(tabId, { type: 'RESTORE_STOP_PILL' });
      }

      await this.ctx.gif.record(tabId, {
        coordinate: [x, y],
        label: `${action.replace('_', ' ')} (${label})`,
      }, session.sessionId);

      const clickOut: {
        action: string;
        x: number;
        y: number;
        ref: string | undefined;
        occlusionWarning?: string;
        occludedBy?: object;
        warning?: string;
        duration?: number;
      } = { action, x, y, ref: args.ref, ...(warning ? { warning } : {}), ...(holdSec ? { duration: holdSec } : {}) };
      if (occlusionInfo) {
        clickOut.occlusionWarning = `Target [${args.ref}] at (${x},${y}) appeared covered by <${occlusionInfo.tagName}${occlusionInfo.id ? '#' + occlusionInfo.id : ''}> [${occlusionInfo.ref || ''}] (z-index=${occlusionInfo.zIndex}).`;
        clickOut.occludedBy = occlusionInfo;
      }
      return this.read.maybeAttachActionSnapshot(tabId, args.includeSnapshot, clickOut);
    }

    if (action === 'left_click_drag') {
      if (!args.start_ref && !args.start_coordinate) throw new Error('Provide start_ref or start_coordinate for left_click_drag');
      if (!args.ref && !args.coordinate) throw new Error('Provide ref or coordinate for left_click_drag destination');
      let [ex, ey] = await this.resolveActionCoordinates(tabId, args);
      const [sx, sy] = await this.resolveActionCoordinates(tabId, { ref: args.start_ref, coordinate: args.start_coordinate });
      if (args.ref && args.start_ref) {
        // Bringing the source into view may have moved the target.
        const again = await runInPage(tabId, resolveRef, args.ref, false);
        if (again && again.error === undefined) [ex, ey] = [again.x, again.y];
      }
      await this.assertUsable(tabId, sx, sy, args.start_ref);
      await this.assertUsable(tabId, ex, ey, args.ref);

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

      await runInPage(tabId, watchDrag).catch(() => {});
      try {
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
      } finally {
        await tellPage(tabId, { type: 'RESTORE_STOP_PILL' });
      }

      const dropped = await this.finishDrag(tabId, args, [sx, sy, ex, ey]);

      await this.ctx.gif.record(tabId, {
        startCoordinate: [sx, sy],
        coordinate: [ex, ey],
        label: `Drag [${sx},${sy}] → [${ex},${ey}]`,
      }, session.sessionId);

      return this.read.maybeAttachActionSnapshot(tabId, args.includeSnapshot, {
        action,
        start: [sx, sy],
        end: [ex, ey],
        start_ref: args.start_ref,
        ref: args.ref,
        ...(dropped === null ? {} : { dropped }),
        ...(dropped === false ? { warning: 'The element was dragged, but nothing at the destination took the drop.' } : {}),
      });
    }

    if (action === 'scroll') {
      const [x, y] = args.coordinate ? pointOf(args.coordinate) : ((await runInPage(tabId, visibleSize).catch(() => null))?.map((side) => Math.round(side / 2)) ?? [100, 100]);
      await this.assertUsable(tabId, x, y);
      const dir = args.scroll_direction || 'down';
      const ticks = Number(args.scroll_amount ?? 3);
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
      }, session.sessionId);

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
      // A field that cannot be seen may be a password.
      const shown = focusCheck?.hasEditableFocus && !focusCheck.isSecret;
      await this.ctx.gif.record(tabId, { label: shown ? `Type "${text.slice(0, 28)}"` : `Type ${text.length} characters` }, session.sessionId);

      const out: { action: string; length: number; noFocusWarning?: string; note?: string; focusedElement?: string } = {
        action: 'type',
        length: text.length,
      };
      if (focusCheck?.isHidden) {
        out.note = 'The focus is inside a frame of another site or a closed part of the page, whose fields cannot be seen from here. A screenshot shows what was typed.';
        out.focusedElement = focusCheck.tag;
      } else if (focusCheck?.hasEditableFocus === false) {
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

      await this.ctx.gif.record(tabId, { label: `Key: ${rawText}` }, session.sessionId);
      const note = (await isMac()) && keys.some(isCtrlShortcut) ? 'This is macOS: select all, copy, cut, paste and undo are cmd+a, cmd+c, cmd+x, cmd+v and cmd+z here.' : undefined;
      return { action: 'key', keys: rawText, repeat, ...(note ? { note } : {}) };
    }

    throw new Error(`Unsupported computer action: ${action}`);
  }

  /** Whether the target took the dragged element; null when nothing HTML5-draggable was moved. */
  private async finishDrag(tabId: number, { start_ref, ref }: ComputerArgs, points: [number, number, number, number]): Promise<boolean | null> {
    let drag = await runInPage(tabId, readDrag).catch(() => null);
    // The browser delivers the drop a moment after the button is up.
    for (let i = 0; i < 20 && drag?.started && !drag.ended; i++) {
      await pause(tabId, 0.05);
      drag = await runInPage(tabId, readDrag).catch(() => null);
    }
    if (drag?.started) return drag.dropped;
    return (await runInPage(tabId, replayDrag, start_ref || null, ref || null, ...points).catch(() => null)) ?? null;
  }

  private async pressKeys(tabId: number, keys: KeyPress[]) {
    const method = 'Input.dispatchKeyEvent';
    const onMac = await isMac();
    for (const { text, ...key } of keys) {
      await assertPage(tabId);
      assertNoQuestion(tabId);
      const command = onMac && macCommand(key);
      try {
        await this.ctx.cdp.sendCommand(tabId, method, { type: text ? 'keyDown' : 'rawKeyDown', ...key, text, ...(command ? { commands: [command] } : {}) });
        await this.ctx.cdp.sendCommand(tabId, method, { type: 'keyUp', ...key });
      } catch (err) {
        // A stopped call can send nothing more, but the key must not stay down in the page.
        await this.ctx.cdp.undo(tabId, method, { type: 'keyUp', ...key });
        throw err;
      }
    }
  }

  async handleUploadImage(tabId: number, args: ToolArgs<'upload_image'>) {
    const { imageId, base64Data, ref, coordinate } = args;
    let base64 = base64Data;
    if (!base64 && imageId) {
      const saved = this.ctx.images.get(imageId);
      if (!saved) throw new Error(`Image with imageId '${imageId}' not found`);
      base64 = saved.base64;
    }
    if (!base64) throw new Error('Either imageId or base64Data is required for upload_image');

    // A capture can be a JPEG: a field that takes only one kind looks at the type.
    const type = base64.startsWith('/9j/') ? 'jpeg' : 'png';
    return this.injectFilesIntoPage(tabId, [{ name: args.filename || `image.${type}`, mimeType: `image/${type}`, base64 }], {
      ref,
      coordinate,
    });
  }

  /** The contents come only now, when the user has allowed the call. */
  async handleFileUpload(tabId: number, args: ToolArgs<'file_upload'>, call?: RunningCall) {
    const files = args.files ?? (args.paths?.length && call?.readFiles ? await call.race(call.readFiles(args.paths)) : []);
    if (files.length === 0) throw new NsmError('INVALID_ARGS', 'InvalidArgsError: file_upload: paths is required');
    return this.injectFilesIntoPage(tabId, files, { ref: args.ref, coordinate: args.coordinate });
  }

  private async injectFilesIntoPage(tabId: number, files: PageFile[], { ref, coordinate }: { ref?: string; coordinate?: number[] }) {
    await ensureAccessibilityScript(tabId);
    await assertPage(tabId);
    const out = await runInPage(tabId, putFiles, files, ref || null, coordinate || null);
    if (!out || out.error !== undefined) throw new Error(out?.error || 'Failed to upload file');
    return out;
  }
}
