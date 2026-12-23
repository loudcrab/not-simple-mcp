import { isSecretName, nameOfMember, REDACTED } from '../../shared/sensitive.ts';

/** Tokens that are secret under any name: JWT, when there is a dot in it, and the keys of well-known services. */
const JWT_RE = /\beyJ[\w-]{10,}(?:\.[\w-]*){0,4}/g;
const KEY_RE = /\b(?:gh[pousr]_|AIza|xox[abprs]-|[sr]k_(?:live|test)_)[\w-]{10,}/g;
/** The digit or the length tells a token from the words "basic information". */
const SCHEME_RE = /\b(bearer|basic)\s+(?=\S*[\d=]|\S{20})[\w.~+/=-]{8,}/gi;
const USER_INFO_RE = /\/\/[^\s/@:"'<>]*:[^\s/@"'<>]+@/g;
// The text comes from any page: every repetition below is bounded or cannot fail, so none of them gets slow on purpose.
// The "+" inside a group is for a picture of 10 MB in a script: one sign at a time it does not fit into the memory of an expression.
const FIELD_TAG_RE = /<(?:input|meta)\b(?:"[^"]*"|'[^']*'|[^<>"']+)*/gi;
const PART_RE = /((?<![^\n])content-disposition:(?=[^\r\n]*?\bname="?([^"\r\n;]{1,80}))[^\r\n]*(?:\r?\n[^\r\n]+){0,20}\r?\n\r?\n)([\s\S]*?)(?=\r?\n--|$)/gi;
const ELEMENT_RE = /(<([\w:.-]{1,80})(?:\s[^<>]{0,500})?>\s*)(?:<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|[^<\s][^<]*(?=<\/|$))/g;
/** JSON or GraphQL inside a JSON string: \"password\": \"…\" and password: \"…\". */
const ESCAPED_MEMBER_RE = /((?:(?<!\\)\\{1,15}"([^"\\]{1,80})\\{1,15}"|(?<![\w$-])([\w$-]{1,64}))\s{0,9}:\s{0,9}\\{1,15}")([\s\S]*?)(?=\\{1,15}"|$)/g;
const MEMBER_RE = /"([^"\\]{1,80})"\s*:\s*(?=["[{\d-])/g;
const TEXT_MEMBER_RE = /"(\w{1,20})"\s*:\s*"([^"\\]{1,80})"/g;
const LITERAL_RE = /(?<![\w$.-])([\w$.-]{1,64})('?\s*[:=]\s*)(["'`])((?:[^\\\n"'`]+|(?!\3)["'`]|\\.)+)/g;
const LINE_RE = /^([ \t]*)([\w-]{2,60})(:[ \t]+)(\S.*)$/gm;
const CODE_END_RE = /[,;{([]$/;
/** Addresses inside one another: a page could go on for thousands of them. */
const MAX_NESTED = 10;
const PAIR_RE = /(^|[?&#\s,;])([^\s=&?#;,"'<>()`]{1,100})=([^\s&#;"'<>`]+)/g;

const utf8 = new TextDecoder();

function decode(text: string) {
  const spaced = text.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(spaced);
  } catch {
    // Cut inside a character, or in letters that are not UTF-8: the rest of it is still read.
    return spaced.replace(/(?:%[\da-f]{2})+/gi, (run) => utf8.decode(Uint8Array.from(run.slice(1).split('%'), (hex) => parseInt(hex, 16))));
  }
}

/** Where the JSON value that starts at `from` ends; a value that is cut off ends with the text. */
function valueEnd(text: string, from: number) {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      while (++i < text.length && text[i] !== '"') if (text[i] === '\\') i++;
      if (!depth) return i + 1;
    } else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') {
      if (!depth) return i;
      if (!--depth) return i + 1;
    } else if (!depth && /[,\s]/.test(char)) return i;
  }
  return text.length;
}

/** The members that hold a text beside the value that starts at `start`. A generator, because few values need them. */
function* membersBeside(text: string, start: number): Generator<[name: string, value: string]> {
  // shortcut: after an object or a list nothing is looked at, find its end when a real body needs it.
  const end = /[[{]/.test(text[start]) ? text.length : text[start] === '"' ? valueEnd(text, start) : start;
  const before = text.slice(Math.max(0, start - 500), start).split(/([{}])/).reverse();
  const after = text.slice(end, end + 500).split(/([{}])/);
  for (const [parts, opens] of [[before, '}'], [after, '{']] as const) {
    let depth = 0;
    for (const part of parts) {
      if (part === opens) depth++;
      else if (/^[{}]$/.test(part)) {
        if (--depth < 0) break;
      } else if (!depth) for (const [, name, value] of part.matchAll(TEXT_MEMBER_RE)) yield [name, value];
    }
  }
}

function redactMembers(text: string) {
  const isJson = /^\s*[[{]/.test(text);
  let out = '';
  let from = 0;
  for (const match of text.matchAll(MEMBER_RE)) {
    const start = match.index + match[0].length;
    if (match.index < from) continue;
    const name = nameOfMember(match[1], membersBeside(text, start));
    if (!isSecretName(name)) continue;
    // In program code brackets may hold anything, and "max_tokens": 100 is a number of tokens.
    if (/[[{]/.test(text[start]) ? !isJson : /[\d-]/.test(text[start]) && name.endsWith('s')) continue;
    if (text.startsWith('""', start)) continue;
    out += `${text.slice(from, start)}"${REDACTED}"`;
    from = valueEnd(text, start);
  }
  return out + text.slice(from);
}

function redactField(tag: string) {
  const names = [...tag.matchAll(/\b(?:name|id|property)\s*=\s*["']?([^\s"'>]+)/gi)].map((m) => m[1]);
  if (!/\btype\s*=\s*["']?password/i.test(tag) && !names.some(isSecretName)) return tag;
  return tag.replace(/\b(value|content)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, `$1="${REDACTED}"`);
}

/** Takes passwords, tokens and keys out of an address, a request, an answer or a console message; the rest stays as it is. */
export function redactSecrets(text: string, nested = 0): string {
  const hide = (all: string, before: string, name: string, after: string) => (isSecretName(name) ? before + name + after : all);
  return redactMembers(
    text
      .replace(FIELD_TAG_RE, redactField)
      .replace(PART_RE, (all, head: string, name: string) => (isSecretName(name) ? head + REDACTED : all))
      .replace(ELEMENT_RE, (all, tag: string, name: string) => (isSecretName(name) ? tag + REDACTED : all))
      .replace(ESCAPED_MEMBER_RE, (all, head: string, quoted: string, bare: string) => (isSecretName(quoted ?? bare) ? head + REDACTED : all))
  )
    .replace(LITERAL_RE, (all, name: string, sign: string, quote: string) => hide(all, '', name, sign + quote + REDACTED))
    .replace(LINE_RE, (all, indent: string, name: string, sign: string, value: string) =>
      value.includes(REDACTED) || CODE_END_RE.test(value) ? all : hide(all, indent, name, sign + REDACTED)
    )
    .replace(PAIR_RE, (all, before: string, name: string, value: string) => {
      // After a space or a comma it may be code: token=getToken().
      if (isSecretName(decode(name)) && (/^[?&#]?$/.test(before) || /^(?=.*\d)[\w.~+/=%-]{8,}$/.test(value))) {
        return `${before}${name}=${REDACTED}`;
      }
      if (!value.includes('%')) return all;
      const plain = decode(value);
      const clean = nested < MAX_NESTED ? redactSecrets(plain, nested + 1) : REDACTED;
      return clean === plain ? all : `${before}${name}=${encodeURIComponent(clean.toWellFormed())}`;
    })
    .replace(USER_INFO_RE, `//${REDACTED}@`)
    .replace(SCHEME_RE, `$1 ${REDACTED}`)
    .replace(JWT_RE, (all) => (all.includes('.') ? REDACTED : all))
    .replace(KEY_RE, REDACTED);
}

export function redactHeaders(headers: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name, isSecretName(name) ? REDACTED : redactSecrets(String(value))])
  );
}
