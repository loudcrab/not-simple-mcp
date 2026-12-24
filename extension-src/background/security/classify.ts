// How much a call can do, and the words of the question about it. Pure: the settings come in as arguments.
import type { Risk, ToolDef } from '../../../protocol/define.ts';
import type { ErrorCode } from '../../../protocol/errors.ts';
import { isToolName, TOOLS } from '../../../protocol/tools/index.ts';
import '../../shared/i18n.ts';
import type { RiskTierName, SecuritySettings } from '../../shared/messages.ts';
import { hideMembers, isSecretFieldName, REDACTED } from '../../shared/sensitive.ts';
import type { Aim } from '../tools/input.ts';
import type { Userscript } from '../userscript-manager.ts';
import { hostOf } from './address.ts';
import { blockedBy, closedFor, siteRule } from './policy.ts';
import { isDangerous, withoutBadgeCount } from './risky-words.ts';

const { t } = globalThis.NsmI18n;

/** The arguments of any tool that the rules look at. */
export interface ActionArgs {
  action?: string;
  applyPresetId?: string;
  approach?: string;
  promptText?: string;
  arguments?: unknown;
  base64Data?: string;
  code?: string;
  cookies?: { url?: string; domain?: string }[];
  css?: string;
  customUrlTemplate?: string;
  domain?: string;
  domains?: string[];
  enabled?: boolean;
  engine?: string;
  expression?: string;
  extraHeaders?: Record<string, unknown>;
  fields?: FieldArgs[];
  filename?: string;
  headers?: Record<string, unknown>;
  imageId?: string;
  includeSecrets?: boolean;
  initScript?: string;
  injectTraceparent?: boolean;
  instruction?: string;
  js?: string;
  key?: string;
  lineNumber?: number;
  matches?: string[];
  name?: string;
  path?: string;
  paths?: string[];
  presets?: { routes?: unknown }[];
  query?: string;
  ref?: string;
  requestId?: string;
  routeAction?: string;
  rules?: unknown[];
  scriptId?: string;
  selector?: string;
  storageType?: string;
  tabId?: number;
  text?: string;
  toolName?: string;
  url?: string;
  urlPattern?: string;
  value?: unknown;
}

interface FieldArgs {
  ref?: string;
  selector?: string;
  query?: string;
  label?: string;
  value?: unknown;
}

export interface ActionContext {
  /** Every address the call reaches. */
  urls?: string[];
  /** Checked addresses for display in questions, when different from `urls`. */
  shownUrls?: string[];
  /** What the page calls the element the call acts on. */
  targetLabel?: string;
  isSensitiveField?: boolean;
  /** See `Aim`. */
  pressed?: Aim['pressed'];
  fields?: Aim['fields'];
  /** The page or frame of a field the extension cannot see. */
  unseenIn?: string;
  /** Says it better than the tool and the site would. */
  summary?: string;
  /** What the summary leaves out. */
  detail?: string;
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
  /** Set when an answer is always needed: what a longer one holds for, each on its own. */
  covers?: string[];
}

const INPUT_TOOLS = new Set(['computer', 'smart_act', 'form_input']);
const PRESSES = new Set(['left_click', 'double_click', 'triple_click', 'middle_click', 'right_click', 'long_press', 'left_click_drag', 'type', 'key']);

/** What the tool says about itself. */
function riskOf(toolName: string, action: unknown): Risk {
  const tool: ToolDef | undefined = isToolName(toolName) ? TOOLS[toolName] : undefined;
  return !tool ? 'interact' : tool.harmless?.includes(String(action)) ? 'safe_read' : tool.risk;
}

const SETS_ON_NETWORK = new Set(['add', 'mock', 'block', 'set_extra_headers']);

/** Tools whose addresses are pages they will open. Reading a new site needs an answer as much as visiting it does. */
export const opensPages = (toolName: string, args: ActionArgs) =>
  toolName === 'navigate' || toolName === 'parallel_extract' || (toolName === 'web_search' && args.engine?.toLowerCase() === 'custom');

/** Every address the call reaches: it has to be allowed on all of them. */
export function addressesOf(toolName: string, args: ActionArgs, url: string): string[] {
  const site = (domain: string) => `https://${domain.replace(/^\./, '')}/`;
  if (toolName === 'update_plan') return (args.domains ?? []).map(site);
  if (toolName !== 'storage_manager') return [url];
  const cookies = Array.isArray(args.cookies) ? args.cookies : [];
  return [
    args.url || url,
    ...(args.domain ? [site(String(args.domain))] : []),
    ...cookies.flatMap((c) => [...(c?.url ? [String(c.url)] : []), ...(c?.domain ? [site(String(c.domain))] : [])]),
  ];
}

/** For a name in the first line of a question: a page or an agent has chosen it, and it must not push the rest out of sight. */
export const cut = (text: string, max = 80) => {
  const flat = text.replace(/[\r\n]+/g, ' ');
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

const sizeOf = (base64: string) => `${Math.ceil((base64.length * 3) / 4 / 1024)} KB`;

/** What the agent calls a field that the page has not named. */
const asCalled = ({ query, label, selector, ref }: FieldArgs) => query || label || selector || ref || '';
/** Where an agent may have written what goes into a field. */
const HOLDS_INPUT = new Set(['text', 'value', 'instruction', 'promptText']);

/**
 * Every argument on a line of its own, as the agent gave it: what has an effect must be in the question. Only the value of a
 * secret field is for that field alone, neither for the screen nor for the log.
 */
function listed(args: ActionArgs, { fields = [], isSensitiveField = false }: ActionContext = {}): string {
  return Object.entries(args)
    .filter(([name, value]) => name !== 'tabId' && name !== 'action' && value != null)
    .flatMap(([name, value]) => {
      if (name === 'base64Data') return [[name, sizeOf(String(value))]];
      if (name === 'files' && Array.isArray(value)) return [[name, value.map((file) => file?.name).join(', ')]];
      if (name === 'fields' && Array.isArray(value)) {
        return (value as FieldArgs[]).map((given, i) => {
          const called = fields[i]?.name || asCalled(given);
          return [called, (fields[i]?.isSecret ?? isSecretFieldName(called)) ? REDACTED : given.value];
        });
      }
      return [[name, isSensitiveField && HOLDS_INPUT.has(name) ? REDACTED : value]];
    })
    .map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join('\n');
}

const blocked = (reason: string, detailPreview: string): Classification => ({ tier: 'blocked', reason, summary: reason, detailPreview });

export function classify(settings: SecuritySettings, toolName: string, args: ActionArgs, context: ActionContext = {}): Classification {
  const { urls = [] } = context;
  const site = [...new Set(urls.map(hostOf).filter(Boolean))].join(', ');
  const place = site || t('ask_page');
  const shownAt = (at: string) => at.replace(/dialog "(.+)"$/, (_, title: string) => `dialog "${cut(title)}"`);
  const names = (context.pressed?.length ? context.pressed : (context.fields ?? [])).flatMap((one) => (one?.name ? [`"${one.name}" (${shownAt(one.at)})`] : []));
  const target = names.length ? names.join(' | ') : context.targetLabel && `"${context.targetLabel}"`;
  /** The whole call, for a person to read. */
  const theCall = (shown = args) =>
    [`tool=${toolName}${args.action ? ` action=${args.action}` : ''}${target ? ` target=${target}` : ''}`, listed(shown, context)].filter(Boolean).join('\n');
  // An answer holds for exactly what was asked, unless the question itself speaks of more.
  const ask = (reason: string, summary: string, detail: unknown, covers: string | string[] = JSON.stringify(['ask', summary, String(detail ?? '')])): Classification => ({
    tier: 'sensitive',
    reason,
    summary,
    detailPreview: String(detail ?? ''),
    covers: [covers].flat(),
  });

  // Answers for the page are mocks, whichever tool brings them.
  const bringsMocks = args.action === 'mock_switcher' && Boolean(args.presets?.length || args.applyPresetId);
  if (toolName === 'tab_ui_overlay' && settings.enableInteractiveTabUi && bringsMocks) {
    const patterns = (args.presets ?? []).flatMap(({ routes }) => (Array.isArray(routes) ? routes.map((r: { urlPattern?: string }) => r?.urlPattern || '*') : []));
    return classify(settings, 'network_intercept', { ...args, action: 'mock', urlPattern: patterns.join(', ') || args.urlPattern || '*api*' }, context);
  }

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
    const refused = urls.map((url) => closedFor(settings, toolName, url)).find(Boolean);
    if (refused) return blocked(refused, site);
    return { tier: 'safe_read', reason: 'Opt-in interactive in-tab UI overlay enabled by user', summary: `tab_ui_overlay.${args.action || 'ask'}`, detailPreview: '' };
  }

  for (const url of urls) {
    const refused = blockedBy(settings, url);
    if (refused) return blocked(refused, url);
  }

  const act = args.action;
  const risk = riskOf(toolName, act);

  if (toolName === 'network_intercept' && SETS_ON_NETWORK.has(String(act)) && urls.every((url) => !url || url.startsWith('about:blank'))) {
    return { ...blocked('Open the page first: a mock or a header holds for the site it is set on, and a blank page has none.', ''), code: 'INVALID_ARGS' };
  }

  if (toolName === 'update_plan') {
    const domains = Array.isArray(args.domains) ? args.domains.map((d) => String(d).trim().toLowerCase()).filter(Boolean) : [];
    for (const d of domains) {
      const rule = siteRule(settings, `https://${d}/`);
      if (rule) return blocked(`Plan includes blocked domain '${d}' (${rule})`, d);
    }
    return ask(
      'Agent plan approval for multi-domain navigation',
      t('ask_plan', { n: domains.length }),
      `Domains: ${domains.join(', ') || '(current)'}\nApproach: ${args.approach || ''}`,
      // The sites are kept one by one next to it.
      toolName
    );
  }

  if (toolName === 'userscript_manager') {
    const known = classifyUserscript(settings, args, context, ask);
    if (known) return known;
  }

  if (toolName === 'workflow_recorder' && ['delete', 'schedule', 'unschedule'].includes(String(act))) {
    return ask('Changing a saved workflow or a schedule', context.summary || `${toolName}.${act}`, context.detail);
  }

  if (settings.confirmJsExecution) {
    if (toolName === 'execute_page_tool' && (act || 'call') === 'call') {
      return ask('Invoking page-exposed WebMCP tool in MAIN world', t('ask_page_tool', { tool: cut(String(args.toolName)), place }), listed(args));
    }
    if (toolName === 'set_logpoints' && (act || 'add') === 'add') {
      const at = `${args.urlPattern || ''}:${args.lineNumber || ''}`;
      return ask('Setting live CDP logpoint expression', t('ask_logpoint', { at: cut(at) }), listed(args));
    }
    if (toolName === 'navigate' && args.initScript) {
      return ask('Injecting pre-document initScript on navigation', t('ask_init_script', { place }), args.initScript);
    }
    if (risk === 'runs_code') {
      return ask('Arbitrary JavaScript execution in page context', t('ask_js', { place }), args.text ?? listed(args), toolName);
    }
  }

  if ((toolName === 'file_upload' || toolName === 'upload_image') && settings.confirmFileUpload) {
    const { files: contents, paths } = args as { files?: { name?: string }[]; paths?: string[] };
    const picture = [args.filename, args.base64Data ? sizeOf(args.base64Data) : args.imageId].filter(Boolean).join(', ');
    const files = contents?.map((f) => f.name).join(', ') || paths?.join(', ') || picture || 'image';
    return ask(
      'Uploading file or image from host/memory to web page',
      t('ask_upload', { place, files: cut(files) }),
      listed(args),
      JSON.stringify([toolName, args.base64Data ?? args.imageId ?? files])
    );
  }

  if (toolName === 'read_network_body' && settings.confirmNetworkBody) {
    return ask('Reading raw HTTP response body via CDP', t('ask_response', { place }), `requestId: ${args.requestId || 'unknown'}`, toolName);
  }

  if (toolName === 'network_intercept' && settings.confirmNetworkMock && SETS_ON_NETWORK.has(String(act))) {
    const names = [...Object.keys(args.headers || args.extraHeaders || {}), ...(args.injectTraceparent ? ['traceparent'] : [])];
    const pattern =
      act === 'set_extra_headers' ? `${act}: ${names.join(', ')}` : `${act === 'block' ? 'abort' : args.routeAction || 'fulfill'}: ${args.urlPattern || '*'}`;
    return ask('Intercepting / mocking live HTTP traffic', t('ask_mock', { pattern: cut(pattern) }), listed(args));
  }

  if (toolName === 'storage_manager' && settings.confirmStorageAccess) {
    const isRead = /^(?:get|export)_/.test(String(act));
    const key = isRead ? undefined : /_cookie$/.test(String(act)) ? args.name : args.key;
    const summary = t('ask_storage', { act: `${act}${key ? `: ${cut(key)}` : ''}${args.includeSecrets ? `, ${t('ask_secrets')}` : ''}`, place });
    const where = JSON.stringify(['storage', act, args.storageType === 'session' ? 'session' : 'local', args.url ?? null, args.path ?? null, key ?? null]);
    return ask('Accessing or modifying browser cookies / web storage', summary, listed(args), isRead ? JSON.stringify(['storage_read', summary]) : act === 'import_state' ? undefined : where);
  }

  const isRead = /^(?:list|search)_/.test(act || 'list_all_tabs');
  // The switch speaks of reading: a change has its question all the same.
  if (toolName === 'chrome_context' && (settings.confirmWorkspaceRead || !isRead)) {
    const summary = context.summary || t('ask_context', { act });
    return ask('Reading or changing browser-wide tabs, bookmarks, history, downloads or extensions', summary, listed(args), isRead ? summary : undefined);
  }

  if (toolName === 'tabs_manage_mcp' && act === 'adopt_tab' && settings.confirmAdoptTab) {
    const [summary, tab] = [context.summary || toolName, `tabId=${args.tabId}`];
    // The answer is about the tab, whatever the agent says it wants it for.
    return ask('Adopting an existing user tab into agent session group', summary, [context.detail, tab].filter(Boolean).join('\n'), JSON.stringify(['adopt_tab', summary, args.tabId]));
  }

  if (toolName === 'tabs_manage_mcp' && act === 'close_tabs') {
    return ask('Closing a tab of the user', context.summary || toolName, `tabId=${args.tabId}`);
  }

  if (settings.confirmDangerousClicks && (INPUT_TOOLS.has(toolName) || context.targetLabel) && (toolName !== 'computer' || PRESSES.has(String(act)))) {
    const fields = Array.isArray(args.fields) ? args.fields.map((f) => `${f?.selector || ''} ${f?.value ?? ''}`) : [];
    const words = [context.targetLabel, args.instruction, args.text, args.selector, args.value, args.promptText, ...fields].filter((w) => w !== undefined && w !== null).join(' ');
    if (context.isSensitiveField || isDangerous(words)) {
      const { presses, typings, covers } = inQuestion(args, context, JSON.stringify(['exact', toolName, act ?? null, context.targetLabel ?? '', words]));
      const what = presses.join(', ') || context.targetLabel || (context.isSensitiveField ? args.selector || args.ref || '' : words);
      const summary = context.unseenIn
        ? t('ask_risky', { place, what: context.targetLabel })
        : typings.length && !presses.length
          ? t('ask_typing', { place, field: typings.map((name) => cut(name)).join(', ') })
          : presses.length && !typings.length
            ? t('ask_press', { place, what: cut(what.trim()) })
            : t('ask_risky', { place, what: [...what ? [cut(what.trim())] : [], ...typings.map((name) => cut(name))].join(', ') });
      return ask('Potentially irreversible or financial action detected', summary, theCall(), covers);
    }
  }

  if (toolName === 'computer' && risk !== 'safe_read') {
    return {
      tier: 'interact',
      reason: `Input action computer.${act}`,
      summary: t('ask_input', { act, place }),
      detailPreview: theCall(),
    };
  }

  const interactive = risk !== 'safe_read';
  if (interactive || opensPages(toolName, args)) {
    // Its addresses come first.
    const { url, urls: opened, ...rest } = args as ActionArgs & { urls?: unknown };
    const shown = toolName === 'storage_manager' ? rest : hideMembers(rest);
    return {
      tier: interactive ? 'interact' : 'safe_read',
      reason: `Interactive browser action (${toolName})`,
      summary: context.summary || `${toolName} @ ${site || 'page'}`,
      detailPreview: [...(context.shownUrls ?? urls).filter(Boolean), theCall(shown)].join('\n'),
    };
  }

  return { tier: 'safe_read', reason: `Read-only / safe action (${toolName})`, summary: toolName, detailPreview: '' };
}

/**
 * What a question about input is about, and what a longer answer holds for: this button, whichever tool presses it and
 * whatever was typed before, or this field, whatever is typed into it. Another element of the same name is another one. `exactly` stands for a call that has neither.
 */
function inQuestion(args: ActionArgs, { pressed = [], fields = [], unseenIn }: ActionContext, exactly: string): { presses: string[]; typings: string[]; covers: string[] } {
  if (unseenIn) return { presses: [], typings: [], covers: [JSON.stringify(['unseen', unseenIn])] };
  const given: FieldArgs[] = Array.isArray(args.fields) ? args.fields : [args];
  const typed = fields.flatMap((field, i) => {
    if (field?.isTicked) return [];
    const { selector = '', value = args.text ?? args.instruction } = given[i] ?? {};
    const name = field ? field.name : asCalled(given[i] ?? {});
    // Which field it will be shows only when it is there: until then the answer is for this value.
    const cover = field
      ? JSON.stringify([field.isSecret ? 'secret' : 'typing', field.at, name])
      : JSON.stringify(['typing_unknown', name, value ?? null]);
    return [{ name, cover, isSecret: field?.isSecret, isRisky: field?.isSecret || isDangerous(`${name} ${selector} ${value}`) }];
  });
  const isDrag = args.action === 'left_click_drag';
  const all =
    isDrag && pressed.length
      ? [
          {
            name: pressed.map(({ name }) => name).join(' | '),
            cover: JSON.stringify(['dragging', ...pressed.map(({ at, name }) => [at, withoutBadgeCount(name)])]),
          },
        ]
      : pressed.map((one) => ({ name: one.name, cover: JSON.stringify(['pressing', one.at, withoutBadgeCount(one.name)]) }));
  const risky = all.filter(({ name }) => isDangerous(name));
  const risks = typed.filter(({ isRisky }) => isRisky);
  const typings = risky.length ? typed.filter(({ isSecret }) => isSecret) : risks.length ? risks : typed;
  const presses = risky.length ? risky : typings.length || !all.every(({ name }) => name) ? [] : all;
  const covers = [...presses.map(({ cover }) => cover), ...typings.map(({ cover }) => cover)];
  return { presses: presses.map(({ name }) => name), typings: typings.map(({ name }) => name), covers: covers.length ? covers : [exactly] };
}

const SCRIPT_ACTIONS = new Set(['create', 'update', 'run_now', 'delete', 'on', 'off']);

function classifyUserscript(
  settings: SecuritySettings,
  args: ActionArgs,
  { script = { ...(args as ScriptInQuestion), js: args.js ?? args.code } }: ActionContext,
  ask: (reason: string, summary: string, detail: unknown) => Classification
): Classification | null {
  const act = args.action || 'list';
  const change = act === 'toggle' ? (args.enabled ? 'on' : 'off') : act;
  if (!SCRIPT_ACTIONS.has(change)) return null;

  const { name = args.scriptId || 'script', matches = [], excludeMatches = [], world, js, css, rules = [] } = script;
  if (act === 'create' || act === 'update') {
    for (const pattern of matches) {
      const refused = refusedPattern(settings, pattern);
      if (refused) return blocked(refused, pattern);
    }
  }
  const everywhere = matches.length === 0 || matches.some((pattern) => /^(?:<all_urls>|(?:\*|https?):\/\/\*\/\*)$/.test(pattern));
  const some = matches.slice(0, 3).join(', ') + (matches.length > 3 ? ` + ${matches.length - 3}` : '');
  const scope = everywhere ? t('ask_every_site') : some;
  const shownName = cut(name);
  const title = t(`ask_script_${change}`, { name: shownName, scope: cut(scope) });
  if (!settings.confirmJsExecution) {
    return { tier: 'interact', reason: `Userscript ${act}`, summary: title, detailPreview: matches.join(', ') };
  }
  const runs = act !== 'delete' && !(act === 'toggle' && !args.enabled);
  const detail = [
    shownName !== name ? `name: ${name}` : '',
    `matches: ${matches.join(', ') || '*://*/*'}`,
    excludeMatches.length ? `except: ${excludeMatches.join(', ')}` : '',
    runs && js ? `JavaScript${world === 'MAIN' ? ' (as a part of the page)' : ''}:\n${js}` : '',
    runs && css ? `CSS:\n${css}` : '',
    runs && rules.length ? `rules: ${JSON.stringify(rules)}` : '',
  ];
  return ask('Creating, running or changing a userscript', title, detail.filter(Boolean).join('\n'));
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
