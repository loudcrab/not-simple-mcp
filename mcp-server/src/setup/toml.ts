// Changes the program of one server in Codex's config.toml and leaves every other character of the file as it is.

/** A header like [a.b], or `name = value`. */
interface Statement {
  /** The whole name, with that of the table it stands in. */
  name: string[];
  start: number;
  end: number;
  /** Where the value starts. Headers have none. */
  value?: number;
}

const TOKEN = /"""(?:\\[^]|[^\\])*?"""+|'''[^]*?'''+|"(?:\\.|[^"\\\n])*"|'[^'\n]*'|#[^\n]*|\n|[[\]{}=.,]|[^\s[\]{}=.,#"']+/g;

function plain(word: string): string {
  if (word.startsWith("'")) return word.slice(1, -1);
  try {
    return word.startsWith('"') ? String(JSON.parse(word)) : word;
  } catch {
    // An escape that only TOML has. The names looked for here have none.
    return word;
  }
}

/** Those of a file, or of the inside of a table in one line, where a comma ends them. */
function statements(text: string): Statement[] {
  const found: Statement[] = [];
  let table: string[] = [];
  let tokens: RegExpExecArray[] = [];
  let depth = 0;
  const finish = () => {
    if (!tokens.length) return;
    const words = tokens.map((token) => token[0]);
    const header = words[0] === '[';
    const equals = header ? words.length : words.indexOf('=');
    const own = words.slice(0, equals).filter((word) => !'[].'.includes(word)).map(plain);
    if (header) table = own;
    const last = tokens[tokens.length - 1];
    found.push({ name: header ? own : [...table, ...own], start: tokens[0].index, end: last.index + last[0].length, value: tokens[equals + 1]?.index });
    tokens = [];
  };
  for (const token of text.matchAll(TOKEN)) {
    const word = token[0];
    if ((word === '\n' || word === ',') && depth === 0) {
      finish();
      continue;
    }
    if (word === '\n' || word.startsWith('#')) continue;
    if (word === '[' || word === '{') depth++;
    if (word === ']' || word === '}') depth--;
    tokens.push(token);
  }
  finish();
  return found;
}

/** The statements of one server. `key` is '' for the entry itself, 'env.A' for a name in its env. */
const ofServer = (text: string, server: string) =>
  statements(text)
    .filter(({ name }) => name[0] === 'mcp_servers' && name[1] === server)
    .map(({ name, ...at }) => ({ ...at, key: name.slice(2).join('.') }));

/** Whether the entry has nothing that `codex mcp add` would take away. False also for a form that is not known here. */
export function hasOnlyProgram(text: string, server: string): boolean {
  const isProgram = (key: string) => /^(command|args|url|env(\..*)?)$/.test(key);
  const inOneLine = (from: number, to: number) => statements(text.slice(from + 1, to - 1)).every(({ name }) => isProgram(name.join('.')));
  const own = ofServer(text, server);
  return own.length > 0 && own.every(({ key, value, end }) => (key ? isProgram(key) : value === undefined || inOneLine(value, end)));
}

export interface Program {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** The file with another program in this entry, or null when the entry has a form that is not changed here. */
export function withProgram(text: string, server: string, { command, args, env }: Program): string | null {
  const own = ofServer(text, server);
  const table = (name: string) => own.filter(({ key, value }) => key === name && value === undefined);
  const setting = (name: string) => own.find(({ key, value }) => key === name && value !== undefined);
  const program = setting('command') ?? setting('url');
  if (table('').length !== 1 || !program) return null;

  // JSON and TOML write texts and lists of them alike.
  const json = JSON.stringify;
  const edits: { start: number; end: number; put: string }[] = [];
  const addAfter = ({ end }: { end: number }, line: string) => {
    const at = end + text.slice(end).search(/\r?\n|$/);
    edits.push({ start: at, end: at, put: `${text.includes('\r\n') ? '\r\n' : '\n'}${line}` });
  };
  const set = (name: string, put: string) => {
    const at = setting(name);
    if (at?.value) edits.push({ start: at.value, end: at.end, put });
    else addAfter(program, `${name} = ${put}`);
  };

  if (program.key === 'url') edits.push({ ...program, put: `command = ${json(command)}` });
  else set('command', json(command));
  set('args', json(args));
  const port = `NSM_PORT = ${json(env.NSM_PORT)}`;
  const [envTable] = table('env');
  if (setting('env.NSM_PORT')) set('env.NSM_PORT', json(env.NSM_PORT));
  else if (envTable) addAfter(envTable, port);
  else set('env', `{ ${Object.entries(env).map(([name, value]) => `${json(name)} = ${json(value)}`).join(', ')} }`);

  return edits.sort((a, b) => b.start - a.start).reduce((all, { start, end, put }) => all.slice(0, start) + put + all.slice(end), text);
}
