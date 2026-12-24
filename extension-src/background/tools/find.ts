import type { Verb } from './instruction.ts';

export interface FindMatch {
  ref: string;
  role: string;
  name: string;
  value: string | undefined;
  score: number;
  reason: string;
  /** Words of the query that are not on this element. */
  missing?: string[];
  offscreen?: true;
}

export const MAX_MATCHES = 20;

const CLICKABLE = ['button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch'];
const TEXT_FIELDS = ['textbox', 'searchbox', 'combobox', 'spinbutton'];
const CHECKABLE = ['checkbox', 'switch', 'radio', 'menuitemcheckbox', 'menuitemradio'];
const LISTS = ['combobox', 'listbox'];

/** What each action can work on. */
export const TARGETS = {
  check: CHECKABLE,
  fill: [...TEXT_FIELDS, ...CHECKABLE, 'listbox', 'slider'],
  select: LISTS,
};

const isControl = ({ role, clickable }: NsmFindItem) => Boolean(clickable) || CLICKABLE.includes(role) || TARGETS.fill.includes(role);
const isPressed = ({ item }: Ranked) => Boolean(item.clickable) || CLICKABLE.includes(item.role);
/** A list of choices is opened like a button, unless it is a field with suggestions. */
const isTypedInto = ({ item: { role, tag = '' } }: Ranked) => TEXT_FIELDS.includes(role) && (role !== 'combobox' || ['input', 'textarea'].includes(tag));

/** Words that name a kind of element: the roles they mean, and the roles that merely look like it on the screen. */
const ROLE_WORDS = new Map<string, { means: string[]; looksLike: string[] }>();
for (const [text, means, looksLike] of [
  ['button btn кнопка кнопку кнопке', ['button'], CLICKABLE],
  ['link ссылка ссылку ссылке', ['link'], CLICKABLE],
  ['tab вкладка вкладку вкладке', ['tab'], CLICKABLE],
  ['icon иконка иконку', ['img'], CLICKABLE],
  ['input field textbox поле', TEXT_FIELDS, []],
  ['search поиск', ['searchbox'], []],
  ['checkbox toggle switch чекбокс флажок галочка галочку переключатель', ['checkbox', 'switch', 'menuitemcheckbox'], []],
  ['radio', ['radio', 'menuitemradio'], []],
  ['dropdown select combobox список списке', LISTS, []],
  ['menu меню', ['menu', 'menubar'], []],
  ['slider', ['slider'], []],
  ['heading заголовок', ['heading'], []],
  ['image picture картинка картинку', ['img'], []],
] as [string, string[], string[]][]) {
  for (const word of text.split(' ')) ROLE_WORDS.set(word, { means, looksLike });
}

/** Say nothing about the element. */
const EMPTY_WORDS = new Set('the a an please this that element пожалуйста этот эта эту это элемент'.split(' '));
/** Part of many names ("Sign in"), but finding only these is finding nothing. */
const SMALL_WORDS = new Set('in on at to of for with and or by from в во на с со по и к из от для у'.split(' '));
/** Written without spaces between words. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

const plain = (text: string) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase();
/** `C++` and `C#` are different words. */
const wordsOf = (text = ''): string[] => (text.trim() && plain(text).match(/[\p{L}\p{M}\p{N}]+[+#]*/gu)) || [];
/** The words of a text one after another, where "42EUR" is the same as "42 EUR". */
const wordsApart = (text: string) => ` ${(plain(text).match(/(?:\p{N}+|[\p{L}\p{M}]+)[+#]*/gu) ?? []).join(' ')} `;
/** `searchInput` is "search input" as well. */
const idWordsOf = (text: string): string[] => [...wordsOf(text), ...wordsOf(text.replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2'))];

function oneTypo(a: string, b: string) {
  if (a.length < 4 || Math.abs(a.length - b.length) > 1 || !/^\p{L}+$/u.test(a + b)) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const rest = (word: string, skip: number) => word.slice(i + skip);
  return rest(a, 1) === rest(b, 1) || rest(a, 1) === rest(b, 0) || rest(a, 0) === rest(b, 1);
}

type Spot = 'label' | 'id' | 'value' | 'begins' | 'typo' | 'context';
const SPOT_SCORE: Record<Spot, number> = { label: 22, id: 16, value: 14, begins: 12, typo: 10, context: 6 };

/** What is on the screen comes first, but fits no better. */
const OFFSCREEN = 3;
/** After what works, wherever that is on the page. */
const OUT_OF_REACH = OFFSCREEN + 1;

interface Ranked {
  match: FindMatch;
  item: NsmFindItem;
  /** The score by the words alone, wherever the element stands. */
  fit: number;
  /** Every word of the query stands on the element itself, as a whole word. */
  whole: boolean;
  /** The query is its whole name. */
  exact: boolean;
}

function rank(items: NsmFindItem[], query: string): Ranked[] {
  const all = wordsOf(query);
  const asked = all.filter((word) => !EMPTY_WORDS.has(word));
  const words = asked.length ? asked : all;
  const naming = words.filter((word) => !ROLE_WORDS.has(word));
  const significant = naming.some((word) => !SMALL_WORDS.has(word)) ? naming.filter((word) => !SMALL_WORDS.has(word)) : naming;
  const phrases = [words.join(' '), naming.join(' ')].filter(Boolean);

  /** All elements of a row have the same text around them. */
  const known = new Map<string, string>();
  const wordsIn = (text = '') => known.get(text) ?? known.set(text, wordsApart(text)).get(text)!;

  const ranked: Ranked[] = [];
  for (const item of items) {
    const texts = [item.name, item.ariaLabel, item.labelText, item.placeholder, item.title, item.alt].filter(Boolean);
    const labels = texts.map((text) => wordsOf(text).join(' '));
    const label = labels.flatMap((text) => text.split(' '));
    const ids = idWordsOf(`${item.testId} ${item.idAttr}`);
    const value = wordsOf(item.value);

    const spotOf = (word: string): Spot | null => {
      if (label.includes(word) || (NO_SPACES.test(word) && labels.some((text) => text.includes(word)))) return 'label';
      if (ids.includes(word)) return 'id';
      if (value.includes(word)) return 'value';
      if (word.length >= 3 && label.some((other) => other.startsWith(word))) return 'begins';
      if (label.some((other) => oneTypo(word, other))) return 'typo';
      return [item.containerText, item.containerMarkup].some((text) => wordsIn(text).includes(wordsIn(word))) ? 'context' : null;
    };

    // Nothing but signs ("×", "+"): only the very same name counts.
    // "Search" and "menu" are names as well: a word that is on the label does not name the kind.
    const name = words.filter((word) => !ROLE_WORDS.has(word) || label.includes(word)).join(' ');
    const said = name ? [...phrases, name] : phrases;
    const mainTexts = item.name ? [item.name] : [item.ariaLabel, item.labelText, item.alt].filter(Boolean);
    const mainLabels = mainTexts.map((text) => wordsOf(text).join(' '));
    const exact = words.length ? said.some((phrase) => mainLabels.includes(phrase)) : mainTexts.some((text) => text.trim() === query.trim());
    let score = exact ? 100 : 0;
    if (!exact && said.some((phrase) => labels.some((text) => ` ${text} `.includes(` ${phrase} `)))) score += 40;
    if (isControl(item)) score += 12;

    let whole = exact || words.length > 0;
    let found = exact ? 1 : 0;
    const reasons: string[] = exact ? ['same name'] : [];
    const missing: string[] = [];
    for (const word of words) {
      const spot = spotOf(word);
      const role = ROLE_WORDS.get(word);
      if (role && spot !== 'label' && spot !== 'id') {
        if (role.means.includes(item.role)) {
          score += 35;
          reasons.push(`role=${item.role}`);
          if (significant.length === 0) found++;
        } else if (role.looksLike.includes(item.role)) {
          score += 5;
        } else {
          whole = false;
          score -= 25;
          missing.push(word);
        }
        continue;
      }
      if (!spot) {
        whole = false;
        score -= SMALL_WORDS.has(word) ? 0 : 10;
        missing.push(word);
        continue;
      }
      if (spot !== 'label' && spot !== 'id') whole = false;
      if (role ? significant.length === 0 : significant.includes(word)) found++;
      score += SPOT_SCORE[spot];
      reasons.push(`${spot}: ${word}`);
    }
    // Words that only name a kind of element all have to fit; of the others at least one has to be there.
    if (found === 0 || (significant.length === 0 && missing.length > 0)) continue;

    ranked.push({
      match: {
        ref: item.ref,
        role: item.role,
        name: item.name || item.ariaLabel || item.labelText || item.placeholder || item.testId || '',
        value: item.value || undefined,
        score: score - (item.offscreen ? OFFSCREEN : 0) - (item.outOfReach ? OUT_OF_REACH : 0),
        reason: reasons.slice(0, 3).join(', '),
        ...(missing.length ? { missing } : {}),
        ...(item.offscreen ? { offscreen: true } : {}),
      },
      item,
      fit: score,
      whole,
      exact,
    });
  }
  return ranked.sort((a, b) => b.match.score - a.match.score);
}

/** What `find` returns, best first: elements with at least one meaningful word of the query on them. */
export function scoreFindItems(items: NsmFindItem[], query: string): FindMatch[] {
  return rank(items, query).map(({ match }) => match);
}

const listed = ({ match, item: { containerText: around, place } }: Ranked) =>
  `${match.role} "${match.name.slice(0, 60)}" [${match.ref}]${place ? ` (${place})` : ''}${around && around !== match.name ? ` in "${around.slice(0, 100)}"` : ''}${match.missing ? `, not on it: ${match.missing.join(', ')}` : ''}`;

/** One element, or one inside the other under the same name, or a transparent field with its drawing. */
function distinct(all: Ranked[], preferField = false): Ranked[] {
  const refs = new Set(all.map(({ item }) => item.ref));
  const skip = new Set<string>();
  const kidsOf = new Map<string, NsmFindItem[]>();
  for (const { item } of all) {
    if (item.drawnBy && refs.has(item.drawnBy)) skip.add(preferField ? item.drawnBy : item.ref);
    for (const outer of item.within ?? []) (kidsOf.get(outer) ?? kidsOf.set(outer, []).get(outer)!).push(item);
  }
  const multi = new Set<string>();
  for (const [outer, kids] of kidsOf) {
    if (kids.some((a, i) => kids.slice(i + 1).some((b) => !a.within?.includes(b.ref) && !b.within?.includes(a.ref)))) {
      multi.add(outer);
    }
  }
  const seen = new Set<string>();
  return all.filter(({ item: { ref, within = [] } }) => {
    if (skip.has(ref)) return false;
    const own = within.filter((outer) => !multi.has(outer));
    const isSeen = [ref, `around ${ref}`, ...own].some((key) => seen.has(key));
    for (const key of [ref, ...own.map((outer) => `around ${outer}`)]) seen.add(key);
    return !isSeen;
  });
}

/**
 * Of elements that fit equally well under one name those that are meant all the same: what can be pressed now, and of these
 * what the verb is about. Under different names nothing says which one is meant.
 */
function narrowed(equal: Ranked[], verb?: Verb): Ranked[] {
  if (!equal[0].exact && equal.some(({ match }) => match.name !== equal[0].match.name)) return equal;
  const tests = [({ item }: Ranked) => !item.outOfReach];
  if (verb === 'type') tests.push(isTypedInto);
  if (verb === 'press' && equal.every((one) => isPressed(one) || isTypedInto(one))) tests.push(isPressed);
  return tests.reduce((left, test) => (left.some(test) ? left.filter(test) : left), equal);
}

/**
 * The element an instruction means. An action on a wrong element cannot be taken back, so every word has to stand on the
 * element itself, and no other may fit equally well; otherwise the error names the nearest candidates.
 */
export function pickElement(items: NsmFindItem[], target: string, roles?: string[], verb?: Verb): { item: NsmFindItem; match: FindMatch } {
  const fits = roles ? items.filter((item) => roles.includes(item.role)) : items;
  const ranked = rank(fits, target);
  const whole = ranked.filter((one) => one.whole);
  const best = whole[0];
  if (best) {
    const rivals = whole.filter((one) => isControl(one.item) === isControl(best.item) && (one.fit === best.fit || (!best.exact && one.match.name !== best.match.name)));
    const [meant, ...others] = distinct(narrowed(rivals, verb), Boolean(roles));
    if (!others.length) return { item: meant.item, match: meant.match };
    const equal = distinct(rivals, Boolean(roles));
    const more = equal.length > 5 ? `; and ${equal.length - 5} more` : '';
    throw new Error(`"${target}" fits ${equal.length} elements, name the one you mean: ${equal.slice(0, 5).map(listed).join('; ')}${more}. Use a longer phrase if their names differ, or a ref with computer or form_input.`);
  }
  const near = ranked.length ? ranked : rank(items, target);
  const candidates = near.length
    ? `The nearest: ${near.slice(0, 5).map(listed).join('; ')}.`
    : 'Nothing on the page is similar.';
  throw new Error(
    `could not find "${target}"${roles ? ` among the elements this action works on (${roles.join(', ')})` : ''}: every word has to be on the element. ${candidates} Use the exact words, or a ref with computer or form_input.`
  );
}
