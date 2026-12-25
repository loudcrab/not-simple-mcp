/** Turns what an agent writes ("Enter", "ctrl+a", "(") into CDP key events of a US keyboard. */
export interface KeyPress {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
  modifiers: number;
}

const ALT = 1;
const CTRL = 2;
const META = 4;
const SHIFT = 8;

const MODIFIERS = new Map([
  ['alt', ALT], ['option', ALT],
  ['ctrl', CTRL], ['control', CTRL],
  ['meta', META], ['cmd', META], ['command', META], ['win', META],
  ['shift', SHIFT],
]);

const NAMED = new Map<string, [key: string, vk: number, text?: string]>([
  ['Enter', 13, '\r'], ['Tab', 9], ['Escape', 27], ['Backspace', 8], ['Delete', 46], ['Insert', 45], ['Space', 32, ' '],
  ['ArrowUp', 38], ['ArrowDown', 40], ['ArrowLeft', 37], ['ArrowRight', 39],
  ['Home', 36], ['End', 35], ['PageUp', 33], ['PageDown', 34], ['ContextMenu', 93],
  ...Array.from({ length: 12 }, (_, i): [string, number] => [`F${i + 1}`, 112 + i]),
].map(([key, vk, text]) => [String(key).toLowerCase(), [String(key), Number(vk), text as string | undefined]]));

const ALIASES = new Map([
  ['return', 'enter'], ['esc', 'escape'], ['del', 'delete'], ['ins', 'insert'], ['spacebar', 'space'],
  ['up', 'arrowup'], ['down', 'arrowdown'], ['left', 'arrowleft'], ['right', 'arrowright'],
  ['pgup', 'pageup'], ['pgdn', 'pagedown'], ['page_up', 'pageup'], ['page_down', 'pagedown'], ['menu', 'contextmenu'],
]);

/** Every printable key that is not a letter: code, virtual key, plain and shifted character. */
const SYMBOLS: [code: string, vk: number, plain: string, shifted: string][] = [
  ...[...')!@#$%^&*('].map((shifted, d): [string, number, string, string] => [`Digit${d}`, 48 + d, String(d), shifted]),
  ['Semicolon', 186, ';', ':'], ['Equal', 187, '=', '+'], ['Comma', 188, ',', '<'], ['Minus', 189, '-', '_'],
  ['Period', 190, '.', '>'], ['Slash', 191, '/', '?'], ['Backquote', 192, '`', '~'], ['BracketLeft', 219, '[', '{'],
  ['Backslash', 220, '\\', '|'], ['BracketRight', 221, ']', '}'], ['Quote', 222, "'", '"'],
];

export function parseModifiers(text = ''): number {
  let mask = 0;
  for (const part of String(text).toLowerCase().split('+').map((s) => s.trim()).filter(Boolean)) {
    const bit = MODIFIERS.get(part);
    if (!bit) throw new Error(`Unknown modifier '${part}'. Use Ctrl, Shift, Alt or Meta.`);
    mask |= bit;
  }
  return mask;
}

function printable(char: string, modifiers: number): Omit<KeyPress, 'text' | 'modifiers'> & { shift: boolean } {
  if (/^[a-z]$/i.test(char)) {
    const upper = char.toUpperCase();
    const shift = Boolean(modifiers & SHIFT);
    return { key: shift ? upper : char, code: `Key${upper}`, windowsVirtualKeyCode: upper.charCodeAt(0), shift: char === upper };
  }
  for (const [code, vk, plain, shifted] of SYMBOLS) {
    if (char === shifted) return { key: shifted, code, windowsVirtualKeyCode: vk, shift: true };
    if (char === plain) return { key: modifiers & SHIFT ? shifted : plain, code, windowsVirtualKeyCode: vk, shift: false };
  }
  return { key: char, code: '', windowsVirtualKeyCode: 0, shift: false };
}

export function isKeyName(name: string): boolean {
  const low = name.toLowerCase();
  return NAMED.has(ALIASES.get(low) ?? low);
}

function parseKey(combo: string, extraModifiers: number): KeyPress {
  // "Ctrl++" and "+" both end in the plus key itself.
  const cut = combo.length > 1 ? combo.lastIndexOf('+', combo.length - 2) : -1;
  const name = combo.slice(cut + 1);
  let modifiers = (cut > 0 ? parseModifiers(combo.slice(0, cut)) : 0) | extraModifiers;
  const bare = (modifiers & ~SHIFT) === 0;

  const low = name.toLowerCase();
  const named = NAMED.get(ALIASES.get(low) ?? low);
  if (named) {
    const [key, windowsVirtualKeyCode, text] = named;
    return { key: key === 'Space' ? ' ' : key, code: key, windowsVirtualKeyCode, modifiers, ...(text && bare ? { text } : {}) };
  }
  if ([...name].length !== 1) {
    throw new Error(`Unknown key '${name}'. Use names like Enter, Tab, Escape, ArrowUp, F5, or one character; use action="type" for text.`);
  }
  const { shift, ...key } = printable(name, modifiers);
  if (shift && bare) modifiers |= SHIFT;
  return { ...key, modifiers, ...(bare ? { text: key.key } : {}) };
}

/** The keys up to the last Enter or Space, which press what has the focus. Empty when nothing goes before them. */
export function keysBeforePress(keys: KeyPress[]): KeyPress[] {
  const last = keys.findLastIndex(({ code }) => code === 'Enter' || code === 'Space');
  return keys.slice(0, Math.max(0, last));
}

const MAC_COMMANDS = new Map([
  ['KeyA', 'selectAll'], ['KeyC', 'copy'], ['KeyX', 'cut'], ['KeyV', 'paste'], ['KeyZ', 'undo'],
  ['ArrowLeft', 'moveToLeftEndOfLine'], ['ArrowRight', 'moveToRightEndOfLine'],
  ['ArrowUp', 'moveToBeginningOfDocument'], ['ArrowDown', 'moveToEndOfDocument'], ['Backspace', 'deleteToBeginningOfLine'],
]);

/** On macOS these come from the menu and the text system, which a key event of the debugger never reaches. */
export function macCommand({ code, modifiers }: KeyPress): string | undefined {
  const command = MAC_COMMANDS.get(code);
  if (modifiers === META) return command;
  if (modifiers !== (META | SHIFT)) return undefined;
  if (code === 'KeyZ') return 'redo';
  return code.startsWith('Arrow') ? `${command}AndModifySelection` : undefined;
}

/** Ctrl+A and its like, which mean something else on macOS. */
export const isCtrlShortcut = ({ code, modifiers }: KeyPress) => modifiers === CTRL && /^Key[ACVXZ]$/.test(code);

/** "ctrl+a Delete" → two presses. Throws before anything is sent when one of them is unknown. */
export function parseKeys(text: string, modifiers = ''): KeyPress[] {
  const extra = parseModifiers(modifiers);
  const keys = String(text).trim().split(/\s+/).filter(Boolean).map((k) => parseKey(k, extra));
  if (keys.length === 0) throw new Error('text is required for action="key", e.g. "Enter" or "ctrl+a"');
  return keys;
}
