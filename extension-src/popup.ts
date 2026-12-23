import type { PageMessage, SecurityPreset } from './shared/messages.ts';
import { ask, byId, getState, inputById, showUpdate, t, type UiState, wireLanguageSwitch } from './shared/ui-client.ts';

const ui = globalThis.NsmUiParts;
const i18n = globalThis.NsmI18n;

let cachedWindowId: number | undefined;
let cachedTabId: number | undefined;

// Pre-cache current windowId immediately so chrome.sidePanel.open executes synchronously inside user gesture
chrome.windows.getCurrent((win) => {
  if (win?.id) cachedWindowId = win.id;
});
chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  if (tabs?.[0]?.windowId) cachedWindowId = tabs[0].windowId;
  if (tabs?.[0]?.id) cachedTabId = tabs[0].id;
});

function buildSetupPrompt(state: UiState) {
  const platform = (navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || 'unknown OS';
  return [
    'Set up Not Simple MCP for yourself, so you can control my real Chrome browser.',
    `The Chrome extension ${state.version} is installed on ${platform}. It waits for its local hub at ${state.bridgeUrl}.`,
    '',
    '1. Follow option 2 (manual setup) of https://github.com/loudcrab/not-simple-mcp/blob/main/INSTALL.md on this computer.',
    '2. Add the not-simple-mcp server to your own MCP config. Back up the file first and keep every other entry in it.',
    '3. Start the hub, call the tabs_context_mcp tool and show me the result.',
  ].join('\n');
}

function updateSoundIcons(enabled: boolean) {
  const icoOn = byId('ico-sound-on');
  const icoOff = byId('ico-sound-off');
  const muteBtn = inputById('btn-sound-mute');
  icoOn.style.display = enabled ? '' : 'none';
  icoOff.style.display = enabled ? 'none' : '';
  muteBtn.classList.toggle('active', enabled);
}

async function refreshState() {
  const state = await getState();
  if (!state) return;

  byId('popup-version').textContent = `v${state.version}`;
  showUpdate(state);
  const usBtn = inputById('btn-userscripts');
  const activeOnTab = state.userscripts.filter((s) => s.enabled && s.matchesCurrentTab).length;
  usBtn.textContent = activeOnTab > 0 ? `${t('popup_userscripts_btn')} (${activeOnTab})` : t('popup_userscripts_btn');

  const badge = byId('bridge-badge');
  const badgeText = byId('bridge-badge-text');
  badge.className = `nsm-status-pill ${state.bridgeConnected ? 'online' : 'offline'}`;
  badgeText.textContent = state.bridgeConnected ? t('bridge_connected') : t('bridge_waiting');

  const setupCard = byId('setup-card');
  setupCard.hidden = state.bridgeConnected;
  if (!state.bridgeConnected) {
    const prompt = inputById('setup-prompt');
    const next = buildSetupPrompt(state);
    if (prompt.value !== next) prompt.value = next;
  }

  const { presets, switches } = state.lockedSettings;
  const lock = (control: HTMLInputElement | HTMLButtonElement, isLocked: boolean) => {
    control.disabled = isLocked;
    control.title = isLocked ? t('managed_note') : '';
  };
  for (const seg of document.querySelectorAll<HTMLButtonElement>('#perm-segmented [data-preset]')) {
    const preset = seg.dataset.preset as SecurityPreset;
    seg.classList.toggle('active', preset === state.permissionMode);
    lock(seg, presets.includes(preset));
  }

  inputById('chk-popup-tab-ui').checked = state.securitySettings.enableInteractiveTabUi;
  lock(inputById('chk-popup-tab-ui'), switches.includes('enableInteractiveTabUi'));

  inputById('chk-popup-sound').checked = state.soundSettings.enabled;
  updateSoundIcons(state.soundSettings.enabled);

  const urlInput = inputById('bridge-url');
  if (state.bridgeUrl && document.activeElement !== urlInput) {
    urlInput.value = state.bridgeUrl;
  }

  ui.renderApprovals(byId('approvals-container'), state.pendingApprovals, t, async (requestId, decision) => {
    await ask({ type: 'UI_RESOLVE_APPROVAL', requestId, decision });
    await refreshState();
  });

  const sessions = state.sessions;
  inputById('btn-cleanup').hidden = sessions.length === 0;
  const act = (type: 'UI_TOGGLE_PIN_SESSION' | 'UI_FOCUS_SESSION' | 'UI_CLOSE_SESSION_GROUP') => async (sessionId: string) => {
    await ask({ type, sessionId });
    await refreshState();
  };
  ui.renderSessions(byId('sessions-list'), sessions, t, i18n.getLang(), {
    onPin: act('UI_TOGGLE_PIN_SESSION'),
    onFocus: act('UI_FOCUS_SESSION'),
    onClose: act('UI_CLOSE_SESSION_GROUP'),
  });
}

wireLanguageSwitch(refreshState);

document.querySelectorAll('#perm-segmented [data-preset]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    await ask({
      type: 'POPUP_SET_PERMISSION_MODE',
      mode: btn.getAttribute('data-preset') || '',
    });
    await refreshState();
  });
});

inputById('chk-popup-tab-ui').addEventListener('change', async () => {
  await ask({
    type: 'UI_UPDATE_SECURITY',
    settings: { enableInteractiveTabUi: inputById('chk-popup-tab-ui').checked },
  });
  await refreshState();
});

async function setSoundEnabled(enabled: boolean) {
  await ask({
    type: 'UI_UPDATE_SOUND',
    settings: { enabled },
  });
  await refreshState();
}

inputById('chk-popup-sound').addEventListener('change', () => {
  setSoundEnabled(inputById('chk-popup-sound').checked);
});

inputById('btn-sound-mute').addEventListener('click', async () => {
  await setSoundEnabled(!inputById('chk-popup-sound').checked);
});

inputById('btn-test-sound').addEventListener('click', () => {
  ask({ type: 'UI_TEST_SOUND', kind: 'action_required' }).catch(() => {});
});

// Synchronously invoke chrome.sidePanel.open inside click handler so transient user activation is never lost
inputById('btn-sidepanel').addEventListener('click', () => {
  if (chrome.sidePanel?.open && cachedWindowId) {
    chrome.sidePanel
      .open({ windowId: cachedWindowId })
      .then(() => window.close())
      .catch(() => {
        ask({ type: 'UI_OPEN_SIDEPANEL' }).finally(() => window.close());
      });
    return;
  }
  if (chrome.sidePanel?.open && cachedTabId) {
    chrome.sidePanel
      .open({ tabId: cachedTabId })
      .then(() => window.close())
      .catch(() => {});
    return;
  }
  ask({ type: 'UI_OPEN_SIDEPANEL' }).finally(() => window.close());
});

inputById('btn-options').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

inputById('btn-userscripts').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('options.html#userscripts') });
  window.close();
});

inputById('btn-kill-all').addEventListener('click', async () => {
  await ask({ type: 'UI_EMERGENCY_STOP' });
  await refreshState();
});

inputById('btn-cleanup').addEventListener('click', async () => {
  await ask({ type: 'UI_CLEANUP_COMPLETED' });
  await refreshState();
});

inputById('btn-pair').addEventListener('click', async () => {
  await ask({ type: 'UI_PAIR_BRIDGE' });
  setTimeout(refreshState, 320);
});

inputById('btn-create-group').addEventListener('click', async () => {
  const sessionId = `session_${Math.random().toString(36).slice(2, 6)}`;
  await ask({
    type: 'POPUP_EXECUTE_TOOL',
    sessionId,
    tool: 'tabs_create_mcp',
    arguments: { url: 'https://example.com', displayName: 'Not Simple', active: true },
  });
  await refreshState();
});

inputById('btn-test-cursor').addEventListener('click', async () => {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab?.id) return;
  await chrome.tabs
    .sendMessage(activeTab.id, {
      type: 'CURSOR_ACTION',
      action: 'left_click',
      x: Math.round(200 + Math.random() * 400),
      y: Math.round(150 + Math.random() * 250),
      label: 'Cursor Test',
    } satisfies PageMessage)
    .catch(() => {});
});

inputById('btn-copy-setup').addEventListener('click', async () => {
  const btn = byId('btn-copy-setup');
  await navigator.clipboard.writeText(inputById('setup-prompt').value).catch(() => {});
  btn.textContent = t('setup_copied');
  setTimeout(() => {
    btn.textContent = t('setup_copy');
  }, 2000);
});

inputById('btn-reconnect').addEventListener('click', async () => {
  const bridgeUrl = inputById('bridge-url').value.trim();
  await ask({ type: 'UI_SAVE_BRIDGE', bridgeUrl });
  setTimeout(refreshState, 350);
});

(async () => {
  await i18n.init(() => refreshState());
  await refreshState();
})();
setInterval(refreshState, 1600);
