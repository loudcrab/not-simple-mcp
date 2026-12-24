// Every export here runs inside the page through executeScript: it may use only its own arguments and page globals.

/** An input, select or textarea; each branch below checks which one it has. */
type FormControl = HTMLInputElement & Pick<HTMLSelectElement, 'options' | 'selectedIndex'>;

type FillResult =
  | { error: string }
  | {
      error?: undefined;
      success: true;
      ref: string | null | undefined;
      selector: string | undefined;
      tag: string;
      x: number;
      y: number;
      label: string;
      /** What the control holds now, when the page or the browser wrote it differently. */
      value?: string;
      /** Why the browser will not let the form be sent with this value. */
      invalid?: string;
      submitted?: boolean;
    };

/** Fills one control like a person would, and leaves the page as it was when the value cannot be taken. */
export async function fillControl(
  targetRef: string | null,
  targetSel: string | null,
  inputVal: unknown,
  expectedName: string | null = null
): Promise<FillResult> {
  let el: FormControl | null | undefined = null;
  let resolved: { x: number; y: number; label: string } | null = null;
  if (targetRef) {
    const found = window.__nsmResolveRef ? window.__nsmResolveRef(targetRef, true) : null;
    if (!found || found.error !== undefined) {
      return { error: found?.error || `Element ${targetRef} not found` };
    }
    resolved = found;
    el = window.__nsmElementMap?.[targetRef]?.deref() as FormControl | undefined;
  } else if (targetSel) {
    try {
      el = document.querySelector<FormControl>(targetSel);
    } catch {
      return { error: `'${targetSel}' is not a valid CSS selector.` };
    }
    if (el) {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      resolved = {
        x: Math.round(r.left + r.width / 2 - (window.visualViewport?.offsetLeft ?? 0)),
        y: Math.round(r.top + r.height / 2 - (window.visualViewport?.offsetTop ?? 0)),
        label: el.getAttribute('aria-label') || el.getAttribute('name') || targetSel,
      };
    }
  }
  if (!el || !el.isConnected) {
    return { error: `Element ${targetRef || targetSel} detached or not found` };
  }
  if (typeof expectedName === 'string' && window.__nsmElementName) {
    const currentName = window.__nsmElementName(el);
    if (currentName !== expectedName) {
      return { error: `smart_act filled nothing: ${targetRef || targetSel} was "${expectedName}" and changed to "${currentName}" before filling.` };
    }
  }

  if (el.tagName.toLowerCase() === 'label') {
    const label = el as unknown as HTMLLabelElement;
    const control =
      label.control ||
      (label.htmlFor ? document.getElementById(label.htmlFor) : null) ||
      label.querySelector('input, select, textarea');
    if (control) el = control as FormControl;
  }

  const control = el;
  const tag = control.tagName.toLowerCase();
  const type = tag === 'input' ? control.type : tag;
  // Some editors keep the "\r" of a line end of Windows as a character.
  const text = String(inputVal).replace(/\r\n?/g, '\n');
  const refuse = (why: string) => ({ error: `${targetRef || targetSel} (${tag === 'input' ? `input type=${type}` : tag}) was not filled: ${why}` });
  // A page that writes the value itself does it right after the event: look once it had its turn.
  const pageHadItsTurn = () =>
    new Promise<void>((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        resolve();
      };
      port2.postMessage(0);
    });
  const announce = () => {
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const done = (extra: { value?: string; invalid?: string } = {}): FillResult => ({
    success: true,
    ref: targetRef || (typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(control) : undefined),
    selector: targetSel || undefined,
    tag,
    x: resolved?.x ?? 0,
    y: resolved?.y ?? 0,
    label: resolved?.label || '',
    ...extra,
  });

  if (control.matches(':disabled') || control.getAttribute('aria-disabled') === 'true') return refuse('it is disabled.');

  const isNativeCheck = type === 'checkbox' || type === 'radio';
  const role = control.getAttribute('role') || '';
  if (isNativeCheck || (/^(?:checkbox|switch|radio|menuitemcheckbox|menuitemradio)$/.test(role) && control.hasAttribute('aria-checked'))) {
    const isOn = () => (isNativeCheck ? control.checked : control.getAttribute('aria-checked') === 'true');
    const word = text.trim().toLowerCase();
    const wanted = /^(?:true|on|yes|1|checked)$/.test(word) || (isNativeCheck && text === control.getAttribute('value'));
    if (!wanted && !/^(?:false|off|no|0|unchecked|)$/.test(word)) return refuse(`use true or false, not "${text}".`);
    if (isOn() === wanted) return done();
    if (!wanted && /radio$/.test(isNativeCheck ? type : role)) return refuse('a radio button goes off only when another one of its group is chosen.');
    control.focus();
    // A real click sends input and change itself.
    control.click();
    await pageHadItsTurn();
    if (control.isConnected && isOn() !== wanted) return refuse(`the page did not accept the click, it is still ${wanted ? 'off' : 'on'}.`);
    return done();
  }

  if (tag === 'select') {
    const nameOf = (option: HTMLOptionElement) => (option.textContent || '').replace(/\s+/g, ' ').trim();
    const options = [...control.options];
    const wanted = text.replace(/\s+/g, ' ').trim();
    const option =
      options.find((o) => o.value === text) ||
      options.find((o) => nameOf(o) === wanted) ||
      options.find((o) => nameOf(o).toLowerCase() === wanted.toLowerCase());
    if (!option) {
      const names = options.slice(0, 30).map((o) => `"${nameOf(o) || o.value}"`);
      return refuse(`there is no option "${text}". The options: ${names.join(', ')}${options.length > 30 ? ` and ${options.length - 30} more` : ''}.`);
    }
    if (option.disabled || option.closest('optgroup')?.disabled) return refuse(`the option "${nameOf(option)}" is disabled.`);
    control.focus();
    control.selectedIndex = options.indexOf(option);
    announce();
    await pageHadItsTurn();
    if (control.isConnected && control.options[control.selectedIndex]?.value !== option.value) {
      return refuse(`the page did not keep the choice, it shows "${control.options[control.selectedIndex] ? nameOf(control.options[control.selectedIndex]) : ''}".`);
    }
    return done();
  }

  if (control.isContentEditable) {
    control.focus();
    getSelection()?.selectAllChildren(control);
    // An editor with a model of its own takes the text from this event. Text that is only put into the page it draws over.
    const isTaken = !control.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, inputType: text ? 'insertText' : 'deleteContentBackward', data: text || null })
    );
    // execCommand writes where the focus is, and a page can move it.
    const hasFocus = (control.getRootNode() as Document).activeElement?.contains(control);
    if (!isTaken && !(hasFocus && document.execCommand?.(text ? 'insertText' : 'delete', false, text))) {
      control.textContent = text;
      control.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
    }
    control.dispatchEvent(new Event('change', { bubbles: true }));
    const wanted = text.replace(/\s+/g, '');
    /** Without a placeholder and what else the editor shows between the text. */
    const typed = () => {
      const copy = control.cloneNode(true) as HTMLElement;
      for (const own of copy.querySelectorAll('[contenteditable="false"]')) own.remove();
      return copy.textContent.replace(/[\s\u200b]+/g, '');
    };
    // Some draw the new text a little later.
    const until = performance.now() + 500;
    do await pageHadItsTurn();
    while (control.isConnected && typed() !== wanted && performance.now() < until);
    if (!control.isConnected || typed() === wanted) return done();
    if (!wanted || !typed().includes(wanted)) {
      return refuse(
        text
          ? 'the editor did not keep the text. Click into it and use computer with action="type".'
          : 'the editor is not empty. Click into it and use computer with action="key": ctrl+a, then Delete.'
      );
    }
    return done({ value: window.__nsmRedactText?.(control, control.innerText) ?? control.innerText });
  }

  if (type === 'file') return refuse('it takes files, use file_upload.');
  if (/^(?:button|submit|reset|image)$/.test(type)) return refuse('it is a button, click it.');
  if (tag !== 'input' && tag !== 'textarea') return refuse('it is not a form field. Pass the field itself, or click it.');
  if (control.readOnly) return refuse('it is read-only. If the page has its own picker for it, click the field.');
  if (control.maxLength >= 0 && text.length > control.maxLength) {
    return refuse(`it takes at most ${control.maxLength} characters, the value has ${text.length}.`);
  }
  // The browser drops or changes what does not fit the type: try it on a copy, not on the page.
  const copy = control.cloneNode() as HTMLInputElement;
  copy.value = text;
  const formats: Record<string, string> = {
    number: 'a number like 1.5',
    date: 'YYYY-MM-DD',
    time: 'HH:MM',
    'datetime-local': 'YYYY-MM-DDTHH:MM',
    month: 'YYYY-MM',
    week: 'YYYY-Www',
    color: '#rrggbb',
    range: `a number from ${control.min || 0} to ${control.max || 100} in steps of ${control.step || 1}`,
  };
  const isChanged = type === 'range' ? Number(copy.value) !== Number(text) || !text.trim() : type === 'color' ? copy.value !== text.toLowerCase() : text !== '' && copy.value === '';
  if (formats[type] && isChanged) return refuse(`"${text}" does not fit, it takes ${formats[type]}.`);

  const before = control.value;
  control.focus();
  const proto = tag === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  // Past the setter a framework puts on the element: otherwise it does not see that the value changed.
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(control, text);
  const written = control.value;
  announce();
  await pageHadItsTurn();
  if (!control.isConnected) return done();
  const isSecret = Boolean(window.__nsmIsSensitive?.(control));
  if (control.value !== written && (control.value === before || control.value === '')) {
    return refuse(`the page did not keep the value${isSecret ? '' : `, it shows "${control.value}"`}.`);
  }
  return done({
    ...(control.value !== text && !isSecret ? { value: control.value } : {}),
    ...(control.validity && !control.validity.valid ? { invalid: control.validationMessage || 'The browser does not accept this value.' } : {}),
  });
}

/** One of the ways a call points at an element. With both, `ref` is what was named and `point` is where the click lands. */
export interface TargetPointer {
  ref?: string;
  selector?: string;
  point?: number[];
  focused?: true;
  /** The call writes into it. */
  typed?: true;
}
export type PressKey = 'Enter' | 'Space' | null;

/**
 * What the page calls the elements a call acts on, and whether one of them holds a secret. `key` is pressed on the last
 * of them, or on the focused one: on a button it is a click, and Enter in a field sends its form. An answer of the person
 * holds for the names in `pressed` and `fields`, so they are whole there, and `at` tells several under one name apart. Each
 * field that is written into has its place in `fields`: null when it is not there, and a box that is ticked is pressed.
 */
export function labelTargets(targets: TargetPointer[], key: PressKey) {
  const BUTTONS = 'button, a[href], summary, input[type="submit"], input[type="button"], input[type="reset"], input[type="image"], [role="button"], [role="link"], [role="menuitem"], [role="tab"]';
  const SUBMITS = 'button:not([type="button"], [type="reset"]), input[type="submit"], input[type="image"]';
  let unseenIn = '' as string;
  const focused = () => {
    const { el, isHidden } = window.__nsmFocused?.() ?? { el: null, isHidden: true };
    if (!isHidden) return el;
    const src = (el as HTMLIFrameElement | null)?.src || '';
    unseenIn = (/^https?:/.test(src) ? src : location.href).split(/[?#]/)[0];
    return null;
  };
  /** Title of a dialog from its label, labelledby or heading, so two dialogs with a "Delete" button ask separately. */
  const dialogTitle = (dialog: Element) => {
    const tidy = (src: Element, raw: string | null | undefined) =>
      (window.__nsmRedactText?.(src, raw || '') ?? raw ?? '').replace(/\s+/g, ' ').trim();
    const byLabel = tidy(dialog, dialog.getAttribute('aria-label'));
    if (byLabel) return byLabel;
    const ids = (dialog.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
    const byIds = ids
      .map((id) => document.getElementById(id))
      .filter((node): node is HTMLElement => Boolean(node))
      .map((node) => tidy(node, node.textContent))
      .filter(Boolean)
      .join(' ');
    if (byIds) return byIds;
    const heading = dialog.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]');
    return heading ? tidy(heading, heading.textContent) : '';
  };
  /** What kind of thing it is, and the parts of the page it stands in. */
  const at = (el: Element) => {
    const parts = {
      dialog: 'dialog, [role="dialog"], [role="alertdialog"]',
      menu: 'nav, [role="navigation"], [role="menu"], [role="menubar"]',
      form: 'form, [role="form"], [role="search"]',
      header: 'header, [role="banner"]',
      footer: 'footer, [role="contentinfo"]',
    };
    const kind = el.getAttribute('role') || (el.matches('a[href]') ? 'link' : el.matches(BUTTONS) ? 'button' : el.tagName.toLowerCase());
    return [
      kind,
      ...Object.entries(parts).flatMap(([part, selector]) => {
        const found = el.closest(selector);
        if (!found) return [];
        if (part !== 'dialog') return [part];
        const title = dialogTitle(found).slice(0, 80);
        return [title ? `dialog "${title}"` : 'dialog'];
      }),
    ].join(', ');
  };
  const elementAt = (x: number, y: number) => {
    window.__nsmClearStopPill?.(x, y);
    return (window.__nsmElementAt ?? document.elementFromPoint.bind(document))(x, y);
  };
  const find = ({ ref, selector, point, focused: isFocused }: TargetPointer): Element | null | undefined => {
    if (ref) return window.__nsmElementMap?.[ref]?.deref();
    if (point) return elementAt(point[0], point[1]);
    if (isFocused) return focused();
    try {
      return document.querySelector(selector as string);
    } catch {
      return null;
    }
  };

  // An icon says nothing, the button around it does.
  let cover: Element | null | undefined;
  const taker = (target: TargetPointer) => {
    const el = find(target);
    const button = el?.closest(BUTTONS) ?? el;
    const { ref, point } = target;
    const onTop = ref && point && elementAt(point[0], point[1])?.closest(BUTTONS);
    if (!onTop || onTop === button) return button;
    return (cover = onTop);
  };
  const pressed: Element[] = [];
  const fields: ({ name: string; at: string; isSecret: boolean; isTicked?: true } | null)[] = [];
  const found = targets.flatMap((target) => {
    const el = target.typed ? find(target) : taker(target);
    if (!target.typed) pressed.push(...(el ? [el] : []));
    else if (!el) fields.push(null);
    else {
      const inner = (el as HTMLLabelElement).control ?? el;
      const field = inner.closest('input, textarea, select, [contenteditable]') ?? inner;
      const isTicked = field.matches('input[type="checkbox"], input[type="radio"], [aria-checked]');
      if (isTicked) pressed.push(field);
      fields.push({ name: window.__nsmFieldName?.(field) ?? '', at: at(field), isSecret: Boolean(window.__nsmIsSensitive?.(field)), ...(isTicked && { isTicked }) });
    }
    return el ? [el] : [];
  });
  const last = key && ((found.at(-1) ?? focused()) as HTMLInputElement | null);
  const sent = last?.matches(BUTTONS)
    ? last
    : last?.tagName === 'INPUT' && key === 'Enter' && last.form
      ? [...last.form.elements, ...last.form.querySelectorAll('input[type="image"]')].find((el) => el.matches(SUBMITS))
      : null;
  if (sent) {
    found.push(sent);
    pressed.push(sent);
  }

  let isSensitiveField = false;
  const nameOf = (el: HTMLInputElement, tidy = (text: string) => text.slice(0, 100)): string => {
    const isSecret = Boolean(window.__nsmIsSensitive?.(el));
    isSensitiveField ||= isSecret;
    const attr = (name: string, from: Element | null = el) => from?.getAttribute(name);
    const icon = el.querySelector('[alt], [aria-label], svg title');
    const shown = window.__nsmRedactText?.(el, el.innerText || '') ?? el.innerText;
    const said = [!isSecret && (shown || (el.matches(BUTTONS) && el.value)), attr('aria-label'), attr('title'), attr('alt'), attr('alt', icon) || attr('aria-label', icon) || icon?.textContent];
    const clean = (raw: string) => window.__nsmHideProtected?.(raw) ?? raw;
    const words = said.map((text) => tidy(clean(String(text || '').trim()))).filter(Boolean);
    if (words.length) return [...new Set(words)].join(', ');
    // The text of a web component is in its host.
    const { host } = el.getRootNode() as ShadowRoot;
    const label = isSecret && el.labels?.[0];
    return (label && window.__nsmRedactText?.(label, label.textContent || '').trim()) || clean(attr('name') || attr('placeholder') || '') || (host ? nameOf(host as HTMLInputElement, tidy) : '');
  };
  const labels = [...new Set(found)].map((el) => nameOf(el as HTMLInputElement)).filter(Boolean);
  const flat = (text: string) => text.replace(/\s+/g, ' ');
  const wholeName = (el: Element) => {
    if (el.matches(BUTTONS)) return nameOf(el as HTMLInputElement, flat);
    return (el.matches('input, textarea, select') && window.__nsmFieldName?.(el)) || nameOf(el as HTMLInputElement, flat);
  };
  const joined = labels.join(' | ');
  return {
    targetLabel: (window.__nsmHideProtected?.(joined) ?? joined).slice(0, 240),
    isSensitiveField,
    pressed: [...new Set(pressed)].map((el) => ({ name: wholeName(el), at: at(el) })),
    fields,
    ...(unseenIn && { unseenIn }),
    ...(cover && { coveredBy: wholeName(cover) }),
  };
}

export function resolveRef(ref: string, scroll: boolean) {
  return window.__nsmResolveRef(ref, scroll);
}

/** Why a click at this point, or on this element, would do nothing. */
export function checkPoint(x: number, y: number, ref: string | null, isClick: boolean): { error?: string; warning?: string } {
  const scale = Math.max(1, window.visualViewport?.scale ?? 1);
  const width = Math.round(window.innerWidth / scale);
  const height = Math.round(window.innerHeight / scale);
  const what = ref ? `${ref} at (${x}, ${y})` : `(${x}, ${y})`;
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return { error: `${what} is outside the visible page, which is ${width}x${height} CSS pixels. Scroll first.` };
  }
  if (!isClick) return {};
  if (!ref) window.__nsmClearStopPill?.(x, y);
  const el = ref ? window.__nsmElementMap?.[ref]?.deref() : window.__nsmElementAt?.(x, y);
  const name = (found: Element) => {
    const raw = ((found as HTMLElement).innerText || found.getAttribute('aria-label') || '').trim();
    const shown = window.__nsmRedactText?.(found, raw) ?? window.__nsmHideProtected?.(raw) ?? raw;
    return `<${found.tagName.toLowerCase()}> "${shown.slice(0, 60)}"`;
  };
  const control = el?.closest('button, input, select, textarea, option');
  if (control?.matches(':disabled')) return { error: `${ref ?? what} is ${name(control)}, which is disabled: a click does nothing.` };
  const marked = el?.closest('[aria-disabled="true"]');
  return marked ? { warning: `${name(marked)} is marked as disabled (aria-disabled), the page may ignore the click.` } : {};
}

/** Width and height of the visible page in CSS pixels, scrollbars included, as on a screenshot. */
export function visibleSize() {
  const scale = Math.max(1, window.visualViewport?.scale ?? 1);
  return [Math.round(window.innerWidth / scale), Math.round(window.innerHeight / scale)];
}

export function hitTest(ref: string, x: number, y: number, isStrict: boolean, expectedName: string | null = null) {
  window.__nsmClearStopPill?.(x, y);
  return typeof window.__nsmCheckHitTest === 'function' ? window.__nsmCheckHitTest(ref, x, y, isStrict, expectedName) : null;
}

export function recenterRef(targetRef: string) {
  const el = window.__nsmElementMap?.[targetRef]?.deref();
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const { x, y } = window.__nsmResolveRef(targetRef, false) as NsmResolvedRef;
  return { x, y };
}

/** Mouse events without the debugger, for pages where CDP input fails. */
export function dispatchMouse(x: number, y: number, targetRef: string | null, act: string) {
  window.__nsmClearStopPill?.(x, y);
  const el = (window.__nsmElementMap?.[targetRef ?? '']?.deref() || window.__nsmElementAt?.(x, y)) as HTMLElement | null | undefined;
  if (!el) return false;
  const at = { clientX: x + (window.visualViewport?.offsetLeft ?? 0), clientY: y + (window.visualViewport?.offsetTop ?? 0) };
  for (const ev of ['pointerover', 'mouseover', 'pointermove', 'mousemove']) {
    el.dispatchEvent(new MouseEvent(ev, { bubbles: true, cancelable: true, ...at }));
  }
  if (act !== 'hover') {
    for (const ev of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      el.dispatchEvent(new MouseEvent(ev, { bubbles: true, cancelable: true, ...at }));
    }
    if (typeof el.click === 'function') el.click();
  }
  return true;
}

/** Notes whether the browser itself starts a drag and drops, which it does for mouse input in a visible window. */
export function watchDrag() {
  const seen = { started: false, dropped: false, ended: false };
  window.__nsmDrag = seen;
  const listen = (type: string, note: () => void) => window.addEventListener(type, note, { capture: true, once: true });
  listen('dragstart', () => { seen.started = true; });
  listen('drop', () => { seen.dropped = true; });
  listen('dragend', () => { seen.ended = true; });
}

export function readDrag() {
  return window.__nsmDrag ?? null;
}

/** For a draggable source whose drag the browser did not start: the same events, sent by hand. Returns whether something took the drop. */
export function replayDrag(sRef: string | null, eRef: string | null, x0: number, y0: number, x1: number, y1: number): boolean | null {
  const at = (ref: string | null, x: number, y: number) => (ref ? window.__nsmElementMap?.[ref]?.deref() : window.__nsmElementAt?.(x, y));
  const src = at(sRef, x0, y0)?.closest<HTMLElement>('[draggable="true"], a[href], img');
  const dst = at(eRef, x1, y1);
  if (!src || !dst || !src.draggable) return null;
  const left = window.visualViewport?.offsetLeft ?? 0;
  const top = window.visualViewport?.offsetTop ?? 0;
  const dataTransfer = new DataTransfer();
  const send = (el: Element, type: string, x: number, y: number) =>
    !el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x + left, clientY: y + top, dataTransfer }));
  const refused = send(src, 'dragstart', x0, y0);
  if (refused) return null;
  send(dst, 'dragenter', x1, y1);
  // As in the browser: only a target that cancels dragover gets the drop.
  const accepts = send(dst, 'dragover', x1, y1);
  if (accepts) send(dst, 'drop', x1, y1);
  else send(dst, 'dragleave', x1, y1);
  send(src, 'dragend', x1, y1);
  return accepts;
}

export function scrollAtPoint(cx: number, cy: number, dx: number, dy: number) {
  let el: Element | null = window.__nsmElementAt?.(cx, cy) ?? null;
  // A page can turn the way up into a circle.
  for (let depth = 0; el && depth < 512 && el !== document.body && el !== document.documentElement; depth++) {
    const st = window.getComputedStyle(el);
    const canY = (st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight;
    const canX = (st.overflowX === 'auto' || st.overflowX === 'scroll') && el.scrollWidth > el.clientWidth;
    if ((dy !== 0 && canY) || (dx !== 0 && canX)) {
      el.scrollBy({ left: dx, top: dy, behavior: 'instant' });
      return;
    }
    el = el.parentElement;
  }
  window.scrollBy({ left: dx, top: dy, behavior: 'instant' });
}

export function describeFocus(): { hasEditableFocus: boolean; tag: string; isHidden?: true; isSecret?: boolean } | null {
  const focus = window.__nsmFocused?.();
  if (!focus) return null;
  const el = focus.el as HTMLInputElement | null;
  if (el && focus.isHidden) return { hasEditableFocus: false, tag: el.tagName.toLowerCase(), isHidden: true };
  const { designMode, body, documentElement } = el?.ownerDocument ?? document;
  const designOn = designMode === 'on' || Boolean(body?.isContentEditable);
  if (designOn) return { hasEditableFocus: true, tag: 'body[designMode]' };
  if (!el || el === body || el === documentElement) {
    return { hasEditableFocus: false, tag: el ? el.tagName.toLowerCase() : 'none' };
  }
  const tag = el.tagName.toLowerCase();
  const isSecret = window.__nsmIsSensitive?.(el) ?? true;
  if (el.isContentEditable) return { hasEditableFocus: true, tag, isSecret };
  if (tag === 'textarea') return { hasEditableFocus: !el.disabled && !el.readOnly, tag, isSecret };
  if (tag === 'input') {
    const nonText = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);
    const t = (el.type || 'text').toLowerCase();
    return { hasEditableFocus: !nonText.has(t) && !el.disabled && !el.readOnly, tag: `input[${t}]`, isSecret };
  }
  return { hasEditableFocus: false, tag };
}

export interface PageFile {
  name: string;
  mimeType?: string;
  base64: string;
}

type PutResult = { error: string } | { error?: undefined; success: true; mode: string; count: number };

export function putFiles(items: PageFile[], targetRef: string | null, coord: number[] | null): PutResult {
  const refuse = (why: string) => {
    const inputs = [...document.querySelectorAll<HTMLInputElement>('input[type="file"]')].slice(0, 5);
    const listed = inputs.map((input) => `[${window.__nsmGetOrAssignRef?.(input)}]${input.accept ? ` accept="${input.accept}"` : ''}${input.multiple ? ' multiple' : ''}`);
    return { error: `Nothing was uploaded: ${why}${listed.length ? ` File inputs on the page: ${listed.join(', ')}.` : ' There is no file input on the page.'}` };
  };

  let target: Element | null | undefined;
  if (targetRef) {
    const found = window.__nsmResolveRef(targetRef, false);
    if (found.error !== undefined) return { error: found.error };
    target = window.__nsmElementMap[targetRef]?.deref();
  } else if (Array.isArray(coord) && coord.length >= 2) {
    window.__nsmClearStopPill?.(coord[0], coord[1]);
    target = window.__nsmElementAt?.(coord[0], coord[1]);
    if (!target) return refuse(`(${coord[0]}, ${coord[1]}) is outside the visible page.`);
  } else {
    return { error: 'Provide either ref or coordinate for file upload' };
  }
  if (!target) return refuse(`${targetRef} is gone.`);

  const dt = new DataTransfer();
  for (const f of items) {
    let bin: string;
    try {
      bin = atob(f.base64);
    } catch {
      return { error: `Nothing was uploaded: the contents of ${f.name} are not valid base64.` };
    }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const fileObj = new File([bytes], f.name, {
      type: f.mimeType || 'application/octet-stream',
      lastModified: Date.now(),
    });
    dt.items.add(fileObj);
  }

  // The file input itself is often hidden behind its label.
  const input = (target.closest('label')?.control ?? target) as HTMLInputElement;
  if (input.tagName.toLowerCase() === 'input' && input.type === 'file') {
    if (input.matches(':disabled')) return refuse('the file input is disabled.');
    if (items.length > 1 && !input.multiple) return refuse(`this input takes one file, ${items.length} were given.`);
    const kinds = input.accept.toLowerCase().split(',').map((kind) => kind.trim()).filter(Boolean);
    const isAccepted = ({ name, mimeType = '' }: PageFile) =>
      kinds.length === 0 ||
      kinds.some((kind) =>
        kind.startsWith('.')
          ? name.toLowerCase().endsWith(kind)
          : !mimeType || mimeType === 'application/octet-stream' || kind === '*/*' || (kind.endsWith('/*') ? mimeType.toLowerCase().startsWith(kind.slice(0, -1)) : mimeType.toLowerCase() === kind)
      );
    const wrong = items.filter((file) => !isAccepted(file)).map((file) => `${file.name} (${file.mimeType || 'unknown type'})`);
    if (wrong.length) return refuse(`this input takes ${input.accept}, not ${wrong.join(', ')}.`);
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { success: true, mode: 'input_files', count: dt.files.length };
  }

  const at = coord ? { clientX: coord[0] + (window.visualViewport?.offsetLeft ?? 0), clientY: coord[1] + (window.visualViewport?.offsetTop ?? 0) } : {};
  const zone = target;
  const send = (type: string) => !zone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, ...at }));
  send('dragenter');
  // As in the browser: only an element that cancels dragover gets the drop.
  if (!send('dragover')) {
    send('dragleave');
    return refuse(`<${zone.tagName.toLowerCase()}> does not take dropped files.`);
  }
  send('drop');
  return { success: true, mode: targetRef ? 'drop_on_ref' : 'drop_at_coordinate', count: dt.files.length };
}
