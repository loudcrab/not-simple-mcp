const ui = globalThis.NsmUiParts;
const i18n = globalThis.NsmI18n;
const t = (key, vars) => (i18n ? i18n.t(key, vars) : key);

let cachedWindowId = null;
let cachedTabId = null;

// Pre-cache current windowId immediately so chrome.sidePanel.open executes synchronously inside user gesture
chrome.windows.getCurrent((win) => {
  if (win?.id) cachedWindowId = win.id;
});
chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  if (tabs?.[0]?.windowId) cachedWindowId = tabs[0].windowId;
  if (tabs?.[0]?.id) cachedTabId = tabs[0].id;
});

function buildSetupPrompt(state) {
  const platform = navigator.userAgentData?.platform || navigator.platform || 'unknown OS';
  return [
    'Set up Not Simple MCP for yourself, so you can control my real Chrome browser.',
    `The Chrome extension ${state.version} is installed on ${platform}. It waits for its local hub at ${state.bridgeUrl}.`,
    '',
    '1. Follow option 2 (manual setup) of https://github.com/loudcrab/not-simple-mcp/blob/main/INSTALL.md on this computer.',
    '2. Add the not-simple-mcp server to your own MCP config. Back up the file first and keep every other entry in it.',
    '3. Start the hub, call the tabs_context_mcp tool and show me the result.',
  ].join('\n');
}

function updateSoundIcons(enabled) {
  const icoOn = document.getElementById('ico-sound-on');
  const icoOff = document.getElementById('ico-sound-off');
  const muteBtn = document.getElementById('btn-sound-mute');
  if (icoOn) icoOn.style.display = enabled ? '' : 'none';
  if (icoOff) icoOff.style.display = enabled ? 'none' : '';
  if (muteBtn) muteBtn.classList.toggle('active', Boolean(enabled));
}

async function refreshState() {
  const state = await chrome.runtime.sendMessage({ type: 'UI_GET_STATE' }).catch(() => null);
  if (!state) return;

  const verEl = document.getElementById('popup-version');
  if (verEl && state.version) {
    verEl.textContent = `v${state.version}`;
  }
  const usBtn = document.getElementById('btn-userscripts');
  if (usBtn) {
    const activeOnTab = (state.userscripts || []).filter((s) => s.enabled && s.matchesCurrentTab).length;
    usBtn.textContent = activeOnTab > 0 ? `${t('popup_userscripts_btn')} (${activeOnTab})` : t('popup_userscripts_btn');
  }

  const badge = document.getElementById('bridge-badge');
  const badgeText = document.getElementById('bridge-badge-text');
  badge.className = `nsm-status-pill ${state.bridgeConnected ? 'online' : 'offline'}`;
  badgeText.textContent = state.bridgeConnected ? t('bridge_connected') : t('bridge_waiting');

  const setupCard = document.getElementById('setup-card');
  setupCard.hidden = Boolean(state.bridgeConnected);
  if (!state.bridgeConnected) {
    const prompt = document.getElementById('setup-prompt');
    const next = buildSetupPrompt(state);
    if (prompt.value !== next) prompt.value = next;
  }

  for (const seg of document.querySelectorAll('#perm-segmented [data-preset]')) {
    seg.classList.toggle('active', seg.getAttribute('data-preset') === state.permissionMode);
  }

  const chkTabUi = document.getElementById('chk-popup-tab-ui');
  if (chkTabUi && state.securitySettings) {
    chkTabUi.checked = Boolean(state.securitySettings.enableInteractiveTabUi);
  }

  const snd = state.soundSettings || { enabled: true };
  const chkSound = document.getElementById('chk-popup-sound');
  if (chkSound) chkSound.checked = Boolean(snd.enabled);
  updateSoundIcons(Boolean(snd.enabled));

  const urlInput = document.getElementById('bridge-url');
  if (state.bridgeUrl && document.activeElement !== urlInput) {
    urlInput.value = state.bridgeUrl;
  }

  ui.renderApprovals(document.getElementById('approvals-container'), state.pendingApprovals || [], t, async (requestId, decision) => {
    await chrome.runtime.sendMessage({ type: 'UI_RESOLVE_APPROVAL', requestId, decision });
    await refreshState();
  });

  const sessions = state.sessions || [];
  document.getElementById('btn-cleanup').hidden = sessions.length === 0;
  const act = (type) => async (sessionId) => {
    await chrome.runtime.sendMessage({ type, sessionId });
    await refreshState();
  };
  ui.renderSessions(document.getElementById('sessions-list'), sessions, t, i18n?.getLang?.(), {
    onPin: act('UI_TOGGLE_PIN_SESSION'),
    onFocus: act('UI_FOCUS_SESSION'),
    onClose: act('UI_CLOSE_SESSION_GROUP'),
  });
}

document.querySelectorAll('[data-lang-opt]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    await i18n?.setLang(btn.getAttribute('data-lang-opt'));
    await refreshState();
  });
});

document.querySelectorAll('#perm-segmented [data-preset]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({
      type: 'POPUP_SET_PERMISSION_MODE',
      mode: btn.getAttribute('data-preset'),
    });
    await refreshState();
  });
});

document.getElementById('chk-popup-tab-ui').addEventListener('change', async (e) => {
  await chrome.runtime.sendMessage({
    type: 'UI_UPDATE_SECURITY',
    settings: { enableInteractiveTabUi: Boolean(e.target.checked) },
  });
  await refreshState();
});

async function setSoundEnabled(enabled) {
  await chrome.runtime.sendMessage({
    type: 'UI_UPDATE_SOUND',
    settings: { enabled: Boolean(enabled) },
  });
  await refreshState();
}

document.getElementById('chk-popup-sound').addEventListener('change', (e) => {
  setSoundEnabled(e.target.checked);
});

document.getElementById('btn-sound-mute').addEventListener('click', async () => {
  const chk = document.getElementById('chk-popup-sound');
  await setSoundEnabled(!chk.checked);
});

document.getElementById('btn-test-sound').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'UI_TEST_SOUND', kind: 'action_required' }).catch(() => {});
});

// Synchronously invoke chrome.sidePanel.open inside click handler so transient user activation is never lost
document.getElementById('btn-sidepanel').addEventListener('click', () => {
  if (chrome.sidePanel?.open && cachedWindowId) {
    chrome.sidePanel
      .open({ windowId: cachedWindowId })
      .then(() => window.close())
      .catch(() => {
        chrome.runtime.sendMessage({ type: 'UI_OPEN_SIDEPANEL' }).finally(() => window.close());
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
  chrome.runtime.sendMessage({ type: 'UI_OPEN_SIDEPANEL' }).finally(() => window.close());
});

document.getElementById('btn-options').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

document.getElementById('btn-userscripts')?.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('options.html#userscripts') });
  window.close();
});

document.getElementById('btn-kill-all').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'UI_EMERGENCY_STOP' });
  await refreshState();
});

document.getElementById('btn-cleanup').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'UI_CLEANUP_COMPLETED' });
  await refreshState();
});

document.getElementById('btn-pair').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'UI_PAIR_BRIDGE' });
  setTimeout(refreshState, 320);
});

document.getElementById('btn-create-group').addEventListener('click', async () => {
  const sessionId = `session_${Math.random().toString(36).slice(2, 6)}`;
  await chrome.runtime.sendMessage({
    type: 'POPUP_EXECUTE_TOOL',
    sessionId,
    tool: 'tabs_create_mcp',
    arguments: { url: 'https://example.com', displayName: 'Not Simple', active: true },
  });
  await refreshState();
});

document.getElementById('btn-test-cursor').addEventListener('click', async () => {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab?.id) return;
  await chrome.tabs
    .sendMessage(activeTab.id, {
      type: 'CURSOR_ACTION',
      action: 'left_click',
      x: Math.round(200 + Math.random() * 400),
      y: Math.round(150 + Math.random() * 250),
      label: 'Cursor Test',
    })
    .catch(() => {});
});

document.getElementById('btn-copy-setup').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  await navigator.clipboard.writeText(document.getElementById('setup-prompt').value).catch(() => {});
  btn.textContent = t('setup_copied');
  setTimeout(() => {
    btn.textContent = t('setup_copy');
  }, 2000);
});

document.getElementById('btn-reconnect').addEventListener('click', async () => {
  const bridgeUrl = document.getElementById('bridge-url').value.trim();
  await chrome.runtime.sendMessage({ type: 'UI_SAVE_BRIDGE', bridgeUrl });
  setTimeout(refreshState, 350);
});

(async () => {
  await i18n?.init(() => refreshState());
  await refreshState();
})();
setInterval(refreshState, 1600);
