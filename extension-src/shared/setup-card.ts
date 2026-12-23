// What a person does when the browser is not connected to a hub: copy one prompt and send it to any agent.
import { ask, byId, t, type UiState } from './ui-client.ts';

type Bridge = UiState['bridge'];

const DEFAULT_PORT = '18991';

/** In English whatever the language of the page: it is for the agent. */
export function setupPrompt({ version, bridge }: Pick<UiState, 'version' | 'bridge'>, platform: string): string {
  const { health, detail, pairing, url, hubVersion, browserId, protocolVersion } = bridge;
  const port = /:(\d+)/.exec(url)?.[1] ?? '80';
  const setup = `setup${pairing ? ` --pair ${pairing.code}` : ''}`;
  return [
    'Set up Not Simple MCP on this computer, so that you can work in my real Chrome browser.',
    '',
    `1. Run: npx -y not-simple-mcp@${version} ${setup}`,
    '   It adds the MCP server and the skill to the agents it finds and keeps a copy of every file it changes.' +
      (pairing ? ` It also pairs this browser: the code works once, until ${new Date(pairing.expiresAt).toLocaleTimeString('en-GB', { timeStyle: 'short' })}.` : ''),
    `2. Run: npx -y not-simple-mcp@${version} doctor`,
    '3. Show me what both commands print. If a part failed, say what it is and how to fix it. Change nothing else.',
    '',
    'If I run Not Simple MCP from a folder and not from npm, use "node mcp-server/dist/index.js" in that folder instead of "npx …".',
    ...(port === DEFAULT_PORT ? [] : [`The hub has to use port ${port}: set NSM_PORT=${port} for both commands and in the MCP config.`]),
    '',
    `State: ${health}${detail ? `. ${detail}` : ''}`,
    `Extension ${version}, protocol ${protocolVersion}, ${platform}, browser ${browserId}, hub address ${url}${hubVersion ? `, last hub ${hubVersion}` : ''}`,
  ].join('\n');
}

function platformName(): string {
  const { userAgentData } = navigator as { userAgentData?: { platform?: string } };
  return userAgentData?.platform || navigator.platform || 'unknown system';
}

/** Which words explain the state: a first setup reads differently from a browser that was paired before. */
function reasonOf({ health, paired }: Bridge): string {
  if (health === 'version-mismatch') return 'setup_version';
  if (health === 'unauthorized') return 'setup_stranger';
  if (!paired) return 'setup_first';
  return health === 'unpaired' ? 'setup_again' : 'setup_no_hub';
}

/** Fills `host` once and returns what brings it up to date: it is shown until the browser is connected. */
export function mountSetupCard(host: HTMLElement): (state: UiState) => void {
  const { el, textButton } = globalThis.NsmUiParts;
  const title = el('h2', 'nsm-setup-title');
  const text = el('p', 'nsm-setup-text');
  const prompt = el('textarea', 'nsm-setup-prompt');
  prompt.readOnly = true;
  prompt.spellcheck = false;
  const copy = textButton('', () => void copyPrompt(), 'accent');
  const fresh = textButton('', () => void ask({ type: 'UI_NEW_PAIRING_CODE' }));
  const actions = el('div', 'nsm-setup-actions');
  actions.append(copy, fresh);
  host.append(title, text, prompt, actions);

  let copied = '';
  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(prompt.value);
      copied = 'setup_copied';
    } catch {
      prompt.focus();
      prompt.select();
      copied = 'setup_copy_failed';
    }
    copy.textContent = t(copied);
    setTimeout(() => {
      copied = '';
      copy.textContent = t('setup_copy');
    }, 2500);
  }

  /** Only what has changed, or the selection of the person would be lost every second. */
  const put = (node: HTMLElement, value: string) => {
    if (node.textContent !== value) node.textContent = value;
  };
  return (state) => {
    const { health } = state.bridge;
    host.hidden = health === 'connected' || health === 'connecting';
    if (host.hidden) return;
    const reason = reasonOf(state.bridge);
    put(title, t(`${reason}_title`));
    put(text, t(`${reason}_text`));
    put(copy, t(copied || 'setup_copy'));
    put(fresh, t('setup_new_code'));
    prompt.setAttribute('aria-label', t('setup_prompt_label'));
    const next = setupPrompt(state, platformName());
    if (prompt.value !== next) prompt.value = next;
  };
}

/** The pill at the top of a page. What went wrong is in its tooltip. */
export function showHealth(pillId: string, textId: string, { health, detail }: Bridge) {
  const pill = byId(pillId);
  pill.className = `nsm-status-pill ${health === 'connected' ? 'online' : 'offline'}`;
  pill.title = detail;
  byId(textId).textContent = t(`bridge_${health}`);
}
