import type { PageMessage, SecurityPreset } from './shared/messages.ts';
import { mountSetupCard, showHealth } from './shared/setup-card.ts';
import { ask, byId, getState, inputById, markChosen, perform, showUpdate, t, wireLanguageSwitch } from './shared/ui-client.ts';

const ui = globalThis.NsmUiParts;
const i18n = globalThis.NsmI18n;
const updateSetupCard = mountSetupCard(byId('setup-card'));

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

function updateSoundIcons(enabled: boolean) {
  const icoOn = byId('ico-sound-on');
  const icoOff = byId('ico-sound-off');
  const muteBtn = inputById('btn-sound-mute');
  icoOn.style.display = enabled ? '' : 'none';
  icoOff.style.display = enabled ? 'none' : '';
  markChosen(muteBtn, enabled);
}

async function refreshState() {
  const state = await getState();
  if (!state) return;

  byId('popup-version').textContent = `v${state.version}`;
  showUpdate(state);
  const usBtn = inputById('btn-userscripts');
  const activeOnTab = state.userscripts.filter((s) => s.enabled && s.matchesCurrentTab).length;
  usBtn.textContent = activeOnTab > 0 ? `${t('popup_userscripts_btn')} (${activeOnTab})` : t('popup_userscripts_btn');

  showHealth('bridge-badge', 'bridge-badge-text', state.bridge);
  updateSetupCard(state);

  const { presets, switches } = state.lockedSettings;
  const lock = (control: HTMLInputElement | HTMLButtonElement, isLocked: boolean) => {
    control.disabled = isLocked;
    const { i18nTitle } = control.dataset;
    control.title = isLocked ? t('managed_note') : i18nTitle ? t(i18nTitle) : '';
  };
  for (const seg of document.querySelectorAll<HTMLButtonElement>('#perm-segmented [data-preset]')) {
    const preset = seg.dataset.preset as SecurityPreset;
    markChosen(seg, preset === state.permissionMode);
    lock(seg, presets.includes(preset));
  }

  inputById('chk-popup-tab-ui').checked = state.securitySettings.enableInteractiveTabUi;
  lock(inputById('chk-popup-tab-ui'), switches.includes('enableInteractiveTabUi'));

  for (const id of ['chk-popup-sound', 'btn-sound-mute']) inputById(id).disabled = false;
  inputById('chk-popup-sound').checked = state.soundSettings.enabled;
  updateSoundIcons(state.soundSettings.enabled);

  // Not over what a person is typing, also when the focus has moved on to the button.
  const urlInput = inputById('bridge-url');
  if (urlInput.defaultValue !== state.bridge.url) urlInput.value = urlInput.defaultValue = state.bridge.url;

  ui.renderApprovals(byId('approvals-container'), state.pendingApprovals, t, async (requestId, decision) => {
    await perform({ type: 'UI_RESOLVE_APPROVAL', requestId, decision });
    await refreshState();
  });

  const sessions = state.sessions;
  inputById('btn-cleanup').hidden = sessions.length === 0;
  const act = (type: 'UI_TOGGLE_PIN_SESSION' | 'UI_FOCUS_SESSION' | 'UI_CLOSE_SESSION_GROUP') => async (sessionId: string) => {
    await perform({ type, sessionId });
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
    await perform({
      type: 'POPUP_SET_PERMISSION_MODE',
      mode: btn.getAttribute('data-preset') || '',
    });
    await refreshState();
  });
});

inputById('chk-popup-tab-ui').addEventListener('change', async () => {
  await perform({
    type: 'UI_UPDATE_SECURITY',
    settings: { enableInteractiveTabUi: inputById('chk-popup-tab-ui').checked },
  });
  await refreshState();
});

async function setSoundEnabled(enabled: boolean) {
  await perform({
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
  await perform({ type: 'UI_EMERGENCY_STOP' });
  await refreshState();
});

inputById('btn-cleanup').addEventListener('click', async () => {
  await perform({ type: 'UI_CLEANUP_COMPLETED' });
  await refreshState();
});

inputById('btn-create-group').addEventListener('click', async () => {
  await perform({ type: 'UI_NEW_GROUP' });
  await refreshState();
});

inputById('btn-test-cursor').addEventListener('click', async () => {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab?.id) return;
  const isShown = await chrome.tabs
    .sendMessage(activeTab.id, {
      type: 'CURSOR_ACTION',
      action: 'left_click',
      x: Math.round(200 + Math.random() * 400),
      y: Math.round(150 + Math.random() * 250),
      label: t('test_cursor_btn'),
    } satisfies PageMessage)
    .then(() => true, () => false);
  byId('page-error').textContent = isShown ? '' : t('test_cursor_failed');
});

inputById('btn-reconnect').addEventListener('click', async () => {
  await perform({ type: 'UI_SAVE_BRIDGE', bridgeUrl: inputById('bridge-url').value.trim() });
  setTimeout(refreshState, 350);
});

(async () => {
  await i18n.init(() => refreshState());
  await refreshState();
})();
setInterval(refreshState, 1600);
