// How much a call can do, and the words of the question about it. Pure: the settings come in as arguments.
import type { ErrorCode } from '../../../protocol/errors.ts';
import type { RiskTierName, SecuritySettings } from '../../shared/messages.ts';
import type { Userscript } from '../userscript-manager.ts';
import { hostOf } from './address.ts';
import { blockedBy, siteRule } from './policy.ts';

/** The arguments of any tool that the rules look at. */
export interface ActionArgs {
  action?: string;
  approach?: string;
  arguments?: unknown;
  code?: string;
  cookies?: { url?: string; domain?: string }[];
  css?: string;
  customUrlTemplate?: string;
  domain?: string;
  domains?: string[];
  enabled?: boolean;
  engine?: string;
  expression?: string;
  fields?: { selector?: string; value?: unknown }[];
  filename?: string;
  imageId?: string;
  initScript?: string;
  instruction?: string;
  js?: string;
  key?: string;
  lineNumber?: number;
  matches?: string[];
  name?: string;
  paths?: string[];
  query?: string;
  ref?: string;
  requestId?: string;
  routeAction?: string;
  rules?: unknown[];
  scriptId?: string;
  selector?: string;
  tabId?: number;
  text?: string;
  toolName?: string;
  url?: string;
  urlPattern?: string;
  value?: unknown;
}

export interface ActionContext {
  /** Every address the call reaches. */
  urls?: string[];
  ru?: boolean;
  /** What the page calls the element the call acts on. */
  targetLabel?: string;
  isSensitiveField?: boolean;
  /** Says it better than the tool and the site would. */
  summary?: string;
  /** The userscript the call is about, as it will be saved. */
  script?: ScriptInQuestion;
}

type ScriptInQuestion = Partial<Pick<Userscript, 'name' | 'matches' | 'excludeMatches' | 'world' | 'js' | 'css' | 'rules'>>;

export interface Classification {
  /** Set when the refusal is not a security rule. */
  code?: ErrorCode;
  tier: RiskTierName;
  reason: string;
  summary: string;
  detailPreview: string;
}

const DANGEROUS_WORDS = [
  'pay|buy|check ?out|purchase|(?<!sort )order(?! by)|transfer|wire|send|delete|remove|destroy|drop(?! ?(?:down|zone))|purge|merge|deploy|publish|approve',
  '(?:submit|confirm|make|complete|authorize) (?:\\p{L}+ )?payment',
  'оплат(?:ить|ите|и|а|у)|куп(?:ить|ите|и)|перевести|переведите|удал(?:ить|ите|и|ять|яйте|ение)|опублик(?:овать|уйте|уй)',
  'отправ(?:ить|ьте|ь|лять|ляйте|ка)|подтверд(?:ить|ите|и)',
];
const DANGEROUS_RE = new RegExp(`(?<!\\p{L})(?:${DANGEROUS_WORDS.join('|')})(?!\\p{L})`, 'iu');
/** Whole words only: "sender" and "dropdown" are harmless. `deleteAll` and `delete-all` are "delete all". */
export const isDangerous = (text: string) => DANGEROUS_RE.test(text.replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').replace(/[\s_-]+/g, ' '));

const INPUT_TOOLS = new Set(['computer', 'smart_act', 'form_input']);
const PASSIVE_COMPUTER = new Set(['screenshot', 'zoom', 'wait', 'scroll_to']);
const PRESSES = new Set(['left_click', 'double_click', 'triple_click', 'middle_click', 'right_click', 'long_press', 'left_click_drag', 'type', 'key']);
const INTERACTIVE = new Set(['navigate', 'form_input', 'smart_act', 'resize_window', 'gif_creator', 'handle_dialog', 'configure_webauthn']);

/** Tools whose addresses are pages they will open. Reading a new site needs an answer as much as visiting it does. */
export const opensPages = (toolName: string, args: ActionArgs) =>
  toolName === 'navigate' || toolName === 'parallel_extract' || (toolName === 'web_search' && args.engine?.toLowerCase() === 'custom');

/** Every address the call reaches: it has to be allowed on all of them. */
export function addressesOf(toolName: string, args: ActionArgs, url: string): string[] {
  if (toolName !== 'storage_manager') return [url];
  const site = (domain: string) => `https://${domain.replace(/^\./, '')}/`;
  const cookies = Array.isArray(args.cookies) ? args.cookies : [];
  return [
    args.url || url,
    ...(args.domain ? [site(String(args.domain))] : []),
    ...cookies.flatMap((c) => [...(c?.url ? [String(c.url)] : []), ...(c?.domain ? [site(String(c.domain))] : [])]),
  ];
}

const MAX_DETAIL = 600;
/** Says how much is missing: what a person agrees to must not hide behind the cut. */
const shorten = (text: string, ru: boolean) =>
  text.length <= MAX_DETAIL ? text : `${text.slice(0, MAX_DETAIL)}\n… ${ru ? `ещё символов: ${text.length - MAX_DETAIL}` : `${text.length - MAX_DETAIL} more characters`}`;

const blocked = (reason: string, detailPreview: string): Classification => ({ tier: 'blocked', reason, summary: reason, detailPreview });

export function classify(settings: SecuritySettings, toolName: string, args: ActionArgs, context: ActionContext = {}): Classification {
  const { urls = [], ru = false } = context;
  const site = [...new Set(urls.map(hostOf).filter(Boolean))].join(', ');
  const place = site || (ru ? 'странице' : 'page');
  const ask = (reason: string, en: string, russian: string, detail: unknown): Classification => ({
    tier: 'sensitive',
    reason,
    summary: ru ? russian : en,
    detailPreview: shorten(String(detail ?? ''), ru),
  });

  if (toolName === 'tab_ui_overlay') {
    if (!settings.enableInteractiveTabUi) {
      return {
        ...blocked(
          'FeatureDisabledError: Interactive in-tab UI overlays are disabled. Enable "Interactive In-Tab UI" in the Not Simple MCP Popup, Side Panel, or Options studio.',
          args.action || toolName
        ),
        code: 'FEATURE_DISABLED',
      };
    }
    // The person turned it on for every site but the ones they block; the page scheme still counts.
    const refused = urls.map((url) => blockedBy({ ...settings, protectSensitiveSites: false }, url)).find(Boolean);
    if (refused) return blocked(refused, site);
    return { tier: 'safe_read', reason: 'Opt-in interactive in-tab UI overlay enabled by user', summary: `tab_ui_overlay.${args.action || 'ask'}`, detailPreview: '' };
  }

  for (const url of urls) {
    const refused = blockedBy(settings, url);
    if (refused) return blocked(refused, url);
  }

  const act = args.action;

  if (toolName === 'update_plan') {
    const domains = Array.isArray(args.domains) ? args.domains.map((d) => String(d).trim().toLowerCase()).filter(Boolean) : [];
    for (const d of domains) {
      const rule = siteRule(settings, `https://${d}/`);
      if (rule) return blocked(`Plan includes blocked domain '${d}' (${rule})`, d);
    }
    return ask(
      'Agent plan approval for multi-domain navigation',
      `Approve agent plan (${domains.length} domain(s))`,
      `План агента (${domains.length} доменов)`,
      `Domains: ${domains.join(', ') || '(current)'}\nApproach: ${args.approach || ''}`
    );
  }

  if (toolName === 'userscript_manager') {
    const known = classifyUserscript(settings, args, context, ask);
    if (known) return known;
  }

  if (settings.confirmJsExecution) {
    if (toolName === 'execute_page_tool' && (act || 'call') === 'call') {
      return ask(
        'Invoking page-exposed WebMCP tool in MAIN world',
        `Invoke WebMCP page tool "${args.toolName || ''}" on ${place}`,
        `Вызов WebMCP-инструмента "${args.toolName || ''}" на ${place}`,
        JSON.stringify({ toolName: args.toolName, arguments: args.arguments || {} })
      );
    }
    if (toolName === 'set_logpoints' && (act || 'add') === 'add') {
      const at = `${args.urlPattern || ''}:${args.lineNumber || ''}`;
      return ask('Setting live CDP logpoint expression', `Set CDP Logpoint (${at})`, `Установка CDP Logpoint (${at})`, args.expression);
    }
    if (toolName === 'navigate' && args.initScript) {
      return ask(
        'Injecting pre-document initScript on navigation',
        `Inject pre-document initScript on ${place}`,
        `Внедрение initScript на ${place}`,
        args.initScript
      );
    }
    if (toolName === 'javascript_tool') {
      return ask('Arbitrary JavaScript execution in page context', `Execute JavaScript on ${place}`, `Выполнение JavaScript на ${place}`, args.text);
    }
  }

  if ((toolName === 'file_upload' || toolName === 'upload_image') && settings.confirmFileUpload) {
    const { files: contents, paths } = args as { files?: { name?: string }[]; paths?: string[] };
    const files = contents?.map((f) => f.name).join(', ') || paths?.join(', ') || args.filename || args.imageId || 'image';
    return ask('Uploading file or image from host/memory to web page', `Upload file to ${place}`, `Загрузка файла: ${place}`, files);
  }

  if (toolName === 'read_network_body' && settings.confirmNetworkBody) {
    const id = args.requestId || '';
    return ask('Reading raw HTTP response body via CDP', `Read HTTP response body (${id})`, `Чтение тела HTTP-ответа (${id})`, `requestId: ${id || 'unknown'}`);
  }

  if (toolName === 'network_intercept' && settings.confirmNetworkMock && ['add', 'mock', 'block', 'set_extra_headers'].includes(String(act))) {
    const pattern = args.urlPattern || '*';
    return ask('Intercepting / mocking live HTTP traffic', `Intercept/mock network (${pattern})`, `Перехват/мок сети (${pattern})`, `${act}: ${pattern} → ${args.routeAction || 'fulfill'}`);
  }

  if (toolName === 'storage_manager' && settings.confirmStorageAccess) {
    return ask(
      'Accessing or modifying browser cookies / web storage',
      `Access Cookies/Storage (${act}) on ${place}`,
      `Доступ к Cookies/Storage (${act}) на ${place}`,
      `${act} ${args.url || ''} ${args.name || args.key || ''}`.trim()
    );
  }

  if (toolName === 'chrome_context' && settings.confirmWorkspaceRead) {
    return ask(
      'Reading browser-wide tabs, bookmarks, history or downloads',
      context.summary || `Read Chrome context (${act})`,
      context.summary || `Чтение контекста Chrome (${act})`,
      args.query ? `query: ${args.query}` : act
    );
  }

  if (toolName === 'tabs_manage_mcp' && act === 'adopt_tab' && settings.confirmAdoptTab) {
    return ask('Adopting an existing user tab into agent session group', `Adopt user tab #${args.tabId}`, `Присоединение пользовательской вкладки #${args.tabId}`, `tabId=${args.tabId}`);
  }

  if (settings.confirmDangerousClicks && (INPUT_TOOLS.has(toolName) || context.targetLabel) && (toolName !== 'computer' || PRESSES.has(String(act)))) {
    const fields = Array.isArray(args.fields) ? args.fields.map((f) => `${f?.selector || ''} ${f?.value ?? ''}`) : [];
    const words = [context.targetLabel, args.instruction, args.text, args.selector, args.value, ...fields].filter((w) => w !== undefined && w !== null).join(' ');
    if (context.isSensitiveField || isDangerous(words)) {
      const what = words.trim().slice(0, 60);
      return ask(
        'Potentially irreversible or financial action detected',
        `Sensitive action on ${place}: "${what}"`,
        `Опасное действие на ${place}: "${what}"`,
        `tool=${toolName} action=${act || 'input'} target="${context.targetLabel || args.instruction || args.ref || ''}"`
      );
    }
  }

  if (toolName === 'computer' && !PASSIVE_COMPUTER.has(String(act))) {
    return {
      tier: 'interact',
      reason: `Input action computer.${act}`,
      summary: ru ? `Ввод (${act}) на ${place}` : `Input (${act}) on ${place}`,
      detailPreview: context.targetLabel || JSON.stringify(args).slice(0, 200),
    };
  }

  const interactive =
    INTERACTIVE.has(toolName) ||
    (toolName === 'workflow_recorder' && ['run', 'schedule'].includes(String(act))) ||
    (toolName === 'execute_page_tool' && (act || 'call') === 'call');
  if (interactive || opensPages(toolName, args)) {
    return {
      tier: interactive ? 'interact' : 'safe_read',
      reason: `Interactive browser action (${toolName})`,
      summary: context.summary || `${toolName} @ ${site || 'page'}`,
      detailPreview: urls.filter(Boolean).join('\n') || JSON.stringify(args).slice(0, 250),
    };
  }

  return { tier: 'safe_read', reason: `Read-only / safe action (${toolName})`, summary: toolName, detailPreview: '' };
}

const SCRIPT_ACTIONS: Record<string, [en: string, ru: string]> = {
  create: ['Add', 'Добавить'],
  update: ['Change', 'Изменить'],
  run_now: ['Run once', 'Запустить один раз'],
  delete: ['Delete', 'Удалить'],
  on: ['Turn on', 'Включить'],
  off: ['Turn off', 'Выключить'],
};

function classifyUserscript(
  settings: SecuritySettings,
  args: ActionArgs,
  { script = { ...(args as ScriptInQuestion), js: args.js ?? args.code }, ru }: ActionContext,
  ask: (reason: string, en: string, ru: string, detail: unknown) => Classification
): Classification | null {
  const act = args.action || 'list';
  const words = SCRIPT_ACTIONS[act === 'toggle' ? (args.enabled ? 'on' : 'off') : act];
  if (!words) return null;

  const { name = args.scriptId || 'script', matches = [], excludeMatches = [], world, js, css, rules = [] } = script;
  if (act === 'create' || act === 'update') {
    for (const pattern of matches) {
      const refused = refusedPattern(settings, pattern);
      if (refused) return blocked(refused, pattern);
    }
  }
  const everywhere = matches.length === 0 || matches.some((pattern) => /^(?:<all_urls>|(?:\*|https?):\/\/\*\/\*)$/.test(pattern));
  const some = matches.slice(0, 3).join(', ') + (matches.length > 3 ? ` + ${matches.length - 3}` : '');
  const scope = everywhere ? (ru ? 'все сайты' : 'every site') : some;
  const title = ru ? `${words[1]} скрипт «${name}»: ${scope}` : `${words[0]} userscript "${name}": ${scope}`;
  if (!settings.confirmJsExecution) {
    return { tier: 'interact', reason: `Userscript ${act}`, summary: title, detailPreview: matches.join(', ') };
  }
  const runs = act !== 'delete' && !(act === 'toggle' && !args.enabled);
  const detail = [
    `matches: ${matches.join(', ') || '*://*/*'}`,
    excludeMatches.length ? `except: ${excludeMatches.join(', ')}` : '',
    runs && js ? `JavaScript${world === 'MAIN' ? ' (as a part of the page)' : ''}:\n${js}` : '',
    runs && css ? `CSS:\n${css}` : '',
    runs && rules.length ? `rules: ${JSON.stringify(rules)}` : '',
  ];
  return ask('Creating, running or changing a userscript', title, title, detail.filter(Boolean).join('\n'));
}

/** A userscript may not name a closed scheme or a blocked site. Wider patterns skip those sites when it is registered. */
export function refusedPattern(settings: SecuritySettings, pattern: string): string | null {
  const [, scheme = '', host = ''] = /^(?:([a-z*-]+):\/\/)?(?:\*\.)?([^/]*)/.exec(pattern.trim().toLowerCase()) || [];
  if (scheme && !['*', 'http', 'https'].includes(scheme) && !(scheme === 'file' && settings.allowFileUrls)) {
    return `Protected scheme in userscript match '${pattern}'`;
  }
  const rule = host && host !== '*' ? siteRule(settings, `https://${host}/`) : null;
  return rule && `Userscript cannot target protected domain '${host}' (${rule})`;
}
