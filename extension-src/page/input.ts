// Every export here runs inside the page through executeScript: it may use only its own arguments and page globals.

/** An input, select or textarea; each branch below checks which one it has. */
type FormControl = HTMLInputElement & Pick<HTMLSelectElement, 'options'>;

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
      submitted?: boolean;
    };

export function fillControl(
  targetRef: string | null,
  targetSel: string | null,
  inputVal: unknown
): FillResult {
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
    el = document.querySelector<FormControl>(targetSel);
    if (el) {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      resolved = {
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
        label: el.getAttribute('aria-label') || el.getAttribute('name') || targetSel,
      };
    }
  }
  if (!el || !el.isConnected) {
    return { error: `Element ${targetRef || targetSel} detached or not found` };
  }

  if (el.tagName.toLowerCase() === 'label') {
    const label = el as unknown as HTMLLabelElement;
    const control =
      label.control ||
      (label.htmlFor ? document.getElementById(label.htmlFor) : null) ||
      label.querySelector('input, select, textarea');
    if (control) el = control as FormControl;
  }

  el.focus();
  const tag = el.tagName.toLowerCase();

  if (tag === 'select') {
    const strVal = String(inputVal);
    let matched = false;
    for (const opt of el.options) {
      if (opt.value === strVal || (opt.textContent || '').trim() === strVal) {
        el.value = opt.value;
        matched = true;
        break;
      }
    }
    if (!matched) el.value = strVal;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (tag === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
    const shouldCheck = Boolean(inputVal) && String(inputVal).toLowerCase() !== 'false';
    if (el.checked !== shouldCheck) {
      el.click();
    }
    el.checked = shouldCheck;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (el.getAttribute('contenteditable') === 'true') {
    el.textContent = String(inputVal);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: String(inputVal) }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    const proto =
      tag === 'textarea'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (nativeSetter) {
      nativeSetter.call(el, String(inputVal));
    } else {
      el.value = String(inputVal);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  return {
    success: true,
    ref: targetRef || (typeof window.__nsmGetOrAssignRef === 'function' ? window.__nsmGetOrAssignRef(el) : undefined),
    selector: targetSel || undefined,
    tag,
    x: resolved?.x ?? 0,
    y: resolved?.y ?? 0,
    label: resolved?.label || '',
  };
}

/** What a click or a fill is about to touch, for the dangerous-action guard. */
export function labelTargets(refList: string[], selList: string[], pt: number[] | null) {
  const candidates: HTMLInputElement[] = [];
  for (const r of refList || []) {
    const el = window.__nsmElementMap?.[r]?.deref() as HTMLInputElement | undefined;
    if (el) candidates.push(el);
  }
  for (const s of selList || []) {
    try {
      const el = document.querySelector<HTMLInputElement>(s);
      if (el) candidates.push(el);
    } catch {}
  }
  if (Array.isArray(pt) && pt.length >= 2) {
    const el = document.elementFromPoint(pt[0], pt[1]) as HTMLInputElement | null;
    if (el) candidates.push(el);
  }
  if (candidates.length === 0) return { targetLabel: '' };
  const labels: string[] = [];
  let isSensitiveField = false;
  for (const el of candidates) {
    const secret = Boolean(window.__nsmIsSensitive?.(el));
    const shown = el.innerText || '';
    const text = (
      (!secret && ((window.__nsmRedactText?.(el, shown) ?? shown) || el.value)) ||
      el.getAttribute('aria-label') ||
      el.getAttribute('name') ||
      el.getAttribute('placeholder') ||
      ''
    )
      .trim()
      .slice(0, 100);
    if (text) labels.push(text);
    if (
      secret ||
      (el.tagName?.toLowerCase() === 'input' &&
        (el.type === 'password' || /cc-|card|cvv/i.test(el.autocomplete || el.name || '')))
    ) {
      isSensitiveField = true;
    }
  }
  return { targetLabel: labels.join(' | ').slice(0, 240), isSensitiveField };
}

export function resolveRef(ref: string) {
  return window.__nsmResolveRef(ref, true);
}

export function hitTest(ref: string, x: number, y: number) {
  return typeof window.__nsmCheckHitTest === 'function' ? window.__nsmCheckHitTest(ref, x, y) : null;
}

export function recenterRef(targetRef: string) {
  const el = window.__nsmElementMap?.[targetRef]?.deref();
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
}

/** Mouse events without the debugger, for pages where CDP input fails. */
export function dispatchMouse(cx: number, cy: number, targetRef: string | null, act: string) {
  const weak = targetRef && window.__nsmElementMap ? window.__nsmElementMap[targetRef] : null;
  const el = ((weak && weak.deref()) || document.elementFromPoint(cx, cy)) as HTMLElement | null;
  if (!el) return;
  for (const ev of ['pointerover', 'mouseover', 'pointermove', 'mousemove']) {
    el.dispatchEvent(new MouseEvent(ev, { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
  }
  if (act !== 'hover') {
    for (const ev of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      el.dispatchEvent(new MouseEvent(ev, { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
    }
    if (typeof el.click === 'function') el.click();
  }
}

/** CDP mouse moves do not start HTML5 drag and drop: replay it for draggable sources. */
export function dispatchDragDrop(
  sRef: string,
  eRef: string | null,
  x0: number,
  y0: number,
  x1: number,
  y1: number
) {
  const src = window.__nsmElementMap?.[sRef]?.deref() as HTMLElement | undefined;
  const dst = eRef ? window.__nsmElementMap?.[eRef]?.deref() : document.elementFromPoint(x1, y1);
  if (!src || !dst || !src.draggable) return;
  const dt = new DataTransfer();
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, clientX: x0, clientY: y0, dataTransfer: dt }));
  dst.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, clientX: x1, clientY: y1, dataTransfer: dt }));
  dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x1, clientY: y1, dataTransfer: dt }));
  dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x1, clientY: y1, dataTransfer: dt }));
  src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, clientX: x1, clientY: y1, dataTransfer: dt }));
}

export function scrollAtPoint(cx: number, cy: number, dx: number, dy: number) {
  let el = document.elementFromPoint(cx, cy);
  while (el && el !== document.body && el !== document.documentElement) {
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

export function describeFocus() {
  const el = document.activeElement as HTMLInputElement | null;
  const designOn = document.designMode === 'on' || Boolean(document.body?.isContentEditable);
  if (designOn) return { hasEditableFocus: true, tag: 'body[designMode]' };
  if (!el || el === document.body || el === document.documentElement) {
    return { hasEditableFocus: false, tag: el ? el.tagName.toLowerCase() : 'none' };
  }
  const tag = el.tagName.toLowerCase();
  if (el.isContentEditable) return { hasEditableFocus: true, tag };
  if (tag === 'textarea') return { hasEditableFocus: !el.disabled && !el.readOnly, tag };
  if (tag === 'input') {
    const nonText = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);
    const t = (el.type || 'text').toLowerCase();
    return { hasEditableFocus: !nonText.has(t) && !el.disabled && !el.readOnly, tag: `input[${t}]` };
  }
  return { hasEditableFocus: false, tag };
}

export interface PageFile {
  name: string;
  mimeType?: string;
  base64: string;
}

export function putFiles(
  items: PageFile[],
  targetRef: string | null,
  coord: number[] | null
): { error: string } | { error?: undefined; success: true; mode: string; count: number } {
  const dt = new DataTransfer();
  for (const f of items) {
    const bin = atob(f.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const fileObj = new File([bytes], f.name, {
      type: f.mimeType || 'application/octet-stream',
      lastModified: Date.now(),
    });
    dt.items.add(fileObj);
  }

  if (targetRef) {
    const weak = window.__nsmElementMap && window.__nsmElementMap[targetRef];
    const el = weak?.deref() as HTMLInputElement | undefined;
    if (!el) return { error: `Element ${targetRef} not found` };
    if (el.tagName.toLowerCase() === 'input' && el.type === 'file') {
      el.files = dt.files;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { success: true, mode: 'input_files', count: dt.files.length };
    }
    for (const evType of ['dragenter', 'dragover', 'drop']) {
      el.dispatchEvent(new DragEvent(evType, { bubbles: true, cancelable: true, dataTransfer: dt }));
    }
    return { success: true, mode: 'drop_on_ref', count: dt.files.length };
  }

  if (Array.isArray(coord) && coord.length >= 2) {
    const targetEl = document.elementFromPoint(coord[0], coord[1]) || document.body;
    for (const evType of ['dragenter', 'dragover', 'drop']) {
      targetEl.dispatchEvent(
        new DragEvent(evType, {
          bubbles: true,
          cancelable: true,
          clientX: coord[0],
          clientY: coord[1],
          dataTransfer: dt,
        })
      );
    }
    return { success: true, mode: 'drop_at_coordinate', count: dt.files.length };
  }

  return { error: 'Provide either ref or coordinate for file upload' };
}
