/** What an instruction of smart_act says: `press` may still turn out to be a key. */
export interface Instruction {
  act: 'click' | 'double_click' | 'right_click' | 'hover' | 'press' | 'check' | 'fill' | 'select';
  target: string;
  value?: string | number | boolean;
}

const VERBS: [RegExp, Instruction['act'] | 'uncheck' | 'type' | 'open'][] = [
  [/^(?:double[- ]click|дважды (?:кликни|нажми))(?:те)?(?: on| на| по)?\s+/i, 'double_click'],
  [/^right[- ]click(?: on)?\s+/i, 'right_click'],
  [/^(?:click|tap|кликни)(?:те)?(?: on| на| по)?\s+/i, 'click'],
  [/^(?:open|открой)(?:те)?(?: on| на| по)?\s+/i, 'open'],
  [/^(?:press|нажми)(?:те)?(?: on| на)?\s+/i, 'press'],
  [/^(?:hover|наведи)(?:те)?(?: over| on| на)?\s+/i, 'hover'],
  [/^(?:uncheck|untick|сними)(?:те)?(?: галочку| флажок)?(?: с)?\s+/i, 'uncheck'],
  [/^(?:check|tick|отметь|поставь галочку)(?:те)?(?: на| у)?\s+/i, 'check'],
  [/^(?:select|choose|выбери)(?:те)?\s+/i, 'select'],
  [/^(?:type|enter|input|введи)(?:те)?\s+/i, 'type'],
  [/^(?:fill(?: in)?|заполни)(?:те)?\s+/i, 'fill'],
];

const QUOTED = `(?:"[^"]*"|'[^']*'|«[^»]*»|“[^”]*”)`;
const INTO = '\\s+(?:in|into|from|в|во|из)(?=\\s)';
const AS = '(?:\\s+(?:with|as)\\s+|\\s*[=:]\\s*)';
const unquoted = (text: string) => (new RegExp(`^${QUOTED}$`).test(text) ? text.slice(1, -1) : text);

/** `"X" in Y` or `Y with X`. Without quotes a value that contains "in" itself cannot be told from the target. */
function valueAndTarget(text: string, intoFirst: boolean): { value: string; target: string } | null {
  const quotedInto = new RegExp(`^(${QUOTED})${INTO}(.+)$`, 'i').exec(text);
  if (quotedInto) return { value: unquoted(quotedInto[1]), target: quotedInto[2].trim() };
  const as = new RegExp(`^(.+?)${AS}(.+)$`, 'is').exec(text);
  if (as && (!intoFirst || new RegExp(`^${QUOTED}$`).test(as[2]))) return { value: unquoted(as[2]), target: as[1] };
  const parts = text.split(new RegExp(INTO, 'i'));
  if (parts.length === 2) return { value: unquoted(parts[0]), target: parts[1].trim() };
  if (parts.length > 2) throw new Error(`It is not clear what to enter and where in "${text}". Put the value in quotes: "value" in Field.`);
  return as ? { value: unquoted(as[2]), target: as[1] } : null;
}

const verbIn = (text: string) => VERBS.find(([pattern]) => pattern.test(text));

/** Which of two things with one name a person means: what is pressed, or what is typed into. */
export type Verb = 'press' | 'type';
export function verbOf(text: string): Verb | undefined {
  const act = verbIn(text)?.[1] ?? '';
  return /^(?:click|double_click|right_click|press)$/.test(act) ? 'press' : /^(?:type|fill)$/.test(act) ? 'type' : undefined;
}

export function parseInstruction(text: string, given?: Instruction['value']): Instruction {
  const [verb, act] = verbIn(text) ?? [/^/, 'click' as const];
  const rest = text.replace(verb, '').trim();

  if (given !== undefined) {
    // The value may be in the instruction as well: it is not a part of the target then.
    let written: ReturnType<typeof valueAndTarget> = null;
    try {
      written = valueAndTarget(rest, act !== 'fill');
    } catch {}
    return { act: act === 'select' ? 'select' : 'fill', target: written?.value === String(given) ? written.target : rest, value: given };
  }
  if (act === 'check' || act === 'uncheck') return { act: 'check', target: rest, value: act === 'check' };
  if (act === 'type' || act === 'fill') {
    const both = valueAndTarget(rest, act === 'type');
    if (!both) throw new Error(`Say what to type and where: type "value" in Field, or fill Field with value. Got: "${text}".`);
    return { act: 'fill', ...both };
  }
  if (act === 'select') {
    const both = valueAndTarget(rest, true);
    // "select Monthly" names a tab or a radio button.
    return both ? { act, ...both } : { act: 'click', target: rest };
  }
  return { act: act === 'open' ? 'click' : act, target: rest };
}
