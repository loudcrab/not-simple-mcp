export interface FindMatch {
  ref: string;
  role: string;
  name: string;
  value: string | undefined;
  score: number;
  reason: string;
}

const ROLE_SYNONYMS: Record<string, string[] | undefined> = {
  button: ['button', 'submit', 'tab', 'switch', 'menuitem'],
  btn: ['button', 'submit'],
  link: ['link'],
  input: ['textbox', 'searchbox', 'combobox', 'spinbutton'],
  field: ['textbox', 'searchbox', 'combobox'],
  textbox: ['textbox', 'searchbox'],
  search: ['searchbox', 'textbox'],
  checkbox: ['checkbox', 'switch'],
  radio: ['radio'],
  dropdown: ['combobox', 'listbox'],
  select: ['combobox', 'listbox', 'option'],
  menu: ['menu', 'menubar', 'menuitem'],
  tab: ['tab'],
  slider: ['slider'],
  heading: ['heading'],
  image: ['img'],
  icon: ['img', 'button'],
};

function editDistanceAtMostOne(a: string, b: string) {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      diffs++;
      if (diffs > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else {
        i++;
        j++;
      }
    }
  }
  return true;
}

export function scoreFindItems(items: NsmFindItem[], query: string): FindMatch[] {
  const cleanQuery = String(query || '').toLowerCase().trim();
  if (!cleanQuery) return [];

  const tokens = cleanQuery
    .split(/[\s,._\-/]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  const targetRoles = new Set<string>();
  for (const tok of tokens) {
    for (const r of ROLE_SYNONYMS[tok] || []) targetRoles.add(r);
  }

  const scored: FindMatch[] = [];
  for (const item of items) {
    let score = 0;
    const reasons: string[] = [];

    const name = (item.name || '').toLowerCase();
    const aria = (item.ariaLabel || '').toLowerCase();
    const label = (item.labelText || '').toLowerCase();
    const placeholder = (item.placeholder || '').toLowerCase();
    const title = (item.title || '').toLowerCase();
    const alt = (item.alt || '').toLowerCase();
    const testId = (item.testId || '').toLowerCase();
    const idAttr = (item.idAttr || '').toLowerCase();
    const value = (item.value || '').toLowerCase();
    const container = (item.containerText || '').toLowerCase();
    const role = (item.role || '').toLowerCase();

    const primaryText = `${name} ${aria} ${label} ${placeholder} ${title} ${alt}`.trim();

    if (primaryText.includes(cleanQuery)) {
      score += 65;
      reasons.push('exact phrase in label/name');
    } else if (testId.includes(cleanQuery) || idAttr.includes(cleanQuery)) {
      score += 55;
      reasons.push('exact match in testId/id');
    }

    if (targetRoles.size > 0) {
      if (targetRoles.has(role)) {
        score += 35;
        reasons.push(`role=${role}`);
      } else {
        score -= 25;
      }
    } else if (
      ['button', 'link', 'textbox', 'combobox', 'checkbox', 'radio', 'searchbox', 'switch'].includes(role)
    ) {
      score += 12;
    }

    let matchedTokens = 0;
    const primaryWords = primaryText.split(/[\s,._\-/]+/).filter(Boolean);

    for (const tok of tokens) {
      if (ROLE_SYNONYMS[tok]?.includes(role)) {
        matchedTokens++;
        continue;
      }
      if (name === tok || aria === tok || label === tok || testId === tok) {
        score += 35;
        matchedTokens++;
        reasons.push(`exact="${tok}"`);
      } else if (primaryText.includes(tok)) {
        score += 22;
        matchedTokens++;
        reasons.push(`label~"${tok}"`);
      } else if (testId.includes(tok) || idAttr.includes(tok)) {
        score += 18;
        matchedTokens++;
        reasons.push(`id~"${tok}"`);
      } else if (value.includes(tok)) {
        score += 14;
        matchedTokens++;
        reasons.push(`value~"${tok}"`);
      } else if (container.includes(tok)) {
        score += 8;
        matchedTokens++;
        reasons.push(`context~"${tok}"`);
      } else if (tok.length >= 4 && primaryWords.some((w) => editDistanceAtMostOne(w, tok))) {
        score += 10;
        matchedTokens++;
        reasons.push(`fuzzy~"${tok}"`);
      }
    }

    if (tokens.length > 1 && matchedTokens === tokens.length) {
      score += 25;
    }

    if (score > 0) {
      scored.push({
        ref: item.ref,
        role: item.role,
        name: item.name || item.ariaLabel || item.labelText || item.placeholder || item.testId || '',
        value: item.value || undefined,
        score,
        reason: reasons.slice(0, 3).join(', '),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 20);
}
