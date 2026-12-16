const COLOR_MAP = {
  blue: '#3B82F6',
  cyan: '#06B6D4',
  purple: '#8B5CF6',
  green: '#22A06B',
  orange: '#D97706',
  red: '#DC2626',
  pink: '#EC4899',
  grey: '#71717A',
};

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

function renderApprovals(approvals = []) {
  const container = document.getElementById('approvals-container');
  container.replaceChildren();
  for (const app of approvals) {
    const box = document.createElement('div');
    box.className = `nsm-approval-card ${app.riskTier === 'sensitive' ? 'sensitive' : ''}`;

    const title = document.createElement('div');
    title.className = 'nsm-approval-title';
    title.textContent = `${app.agentName} · ${app.toolName} (${app.domain})`;

    const summary = document.createElement('div');
    summary.style.fontSize = '11.5px';
    summary.textContent = app.summary || '';

    box.append(title, summary);

    if (app.detailPreview) {
      const pre = document.createElement('pre');
      pre.className = 'nsm-approval-preview';
      pre.textContent = app.detailPreview;
      box.append(pre);
    }

    const btns = document.createElement('div');
    btns.className = 'p-approval-btns';
    const actions = [
      ['allow_once', 'accent', t('allow_once')],
      ['allow_session', '', t('allow_session')],
      ['allow_domain', '', t('allow_domain')],
      ['deny', 'danger', t('deny_btn')],
    ];
    for (const [dec, cls, label] of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `nsm-btn sm ${cls}`;
      btn.textContent = label;
      btn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({
          type: 'UI_RESOLVE_APPROVAL',
          requestId: app.requestId,
          decision: dec,
        });
        await refreshState();
      });
      btns.append(btn);
    }
    box.append(btns);
    container.append(box);
  }
}

function updateSoundIcons(enabled) {
  const icoOn = document.getElementById('ico-sound-on');
  const icoOff = document.getElementById('ico-sound-off');
  const muteBtn = document.getElementById('btn-sound-mute');
  if (icoOn) icoOn.style.display = enabled ? '' : 'none';
  if (icoOff) icoOff.style.display = enabled ? 'none' : '';
  if (muteBtn) muteBtn.classList.toggle('active', Boolean(enabled));
}

function createIconSvg(kind) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'nsm-ico');
  svg.setAttribute('viewBox', '0 0 24 24');
  if (kind === 'pin') {
    for (const d of [
      'M12 17v5',
      'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
    ]) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
  } else if (kind === 'focus') {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z');
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', '12');
    c.setAttribute('cy', '12');
    c.setAttribute('r', '3');
    svg.append(p, c);
  } else if (kind === 'close') {
    for (const [x1, y1, x2, y2] of [
      ['18', '6', '6', '18'],
      ['6', '6', '18', '18'],
    ]) {
      const l = document.createElementNS(NS, 'line');
      l.setAttribute('x1', x1);
      l.setAttribute('y1', y1);
      l.setAttribute('x2', x2);
      l.setAttribute('y2', y2);
      svg.appendChild(l);
    }
  }
  return svg;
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
  if (state.bridgeConnected) {
    badge.className = 'nsm-status-pill online';
    badgeText.textContent = state.hasToken
      ? `${t('bridge_connected')} · ${t('bridge_token_ok')}`
      : t('bridge_connected');
  } else {
    badge.className = 'nsm-status-pill offline';
    badgeText.textContent = t('bridge_waiting');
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

  renderApprovals(state.pendingApprovals || []);

  const listEl = document.getElementById('sessions-list');
  const sessions = state.sessions || [];
  listEl.replaceChildren();
  if (sessions.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'nsm-empty';
    empty.textContent = t('no_sessions');
    listEl.append(empty);
  } else {
    for (const s of sessions) {
      const row = document.createElement('div');
      row.className = 'p-session-row';

      const meta = document.createElement('div');
      meta.className = 'p-session-meta';

      const dot = document.createElement('span');
      dot.className = 'p-dot';
      dot.style.background = COLOR_MAP[s.groupColor] || '#3B82F6';

      const name = document.createElement('span');
      name.className = 'p-session-name';
      name.title = s.sessionId;
      name.textContent = `${s.groupTitle} (${s.tabCount})`;

      const tag = document.createElement('span');
      const isKeep = s.lifecycle === 'keep';
      const isWaiting = s.status === 'waiting';
      tag.className = `p-tag ${isWaiting ? 'waiting' : isKeep ? 'keep' : ''}`;
      tag.textContent = isWaiting ? 'WAIT' : s.lifecycle;

      meta.append(dot, name, tag);

      const acts = document.createElement('div');
      acts.className = 'p-session-actions';

      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = `nsm-btn icon sm ${isKeep ? 'active' : ''}`;
      pinBtn.title = isKeep ? t('unpin_title') : t('pin_title');
      pinBtn.append(createIconSvg('pin'));
      pinBtn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'UI_TOGGLE_PIN_SESSION', sessionId: s.sessionId });
        await refreshState();
      });

      const focusBtn = document.createElement('button');
      focusBtn.type = 'button';
      focusBtn.className = 'nsm-btn icon sm';
      focusBtn.title = t('focus_tab_title');
      focusBtn.append(createIconSvg('focus'));
      focusBtn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'UI_FOCUS_SESSION', sessionId: s.sessionId });
        await refreshState();
      });

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'nsm-btn icon danger sm';
      closeBtn.title = t('close_group_title');
      closeBtn.append(createIconSvg('close'));
      closeBtn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'UI_CLOSE_SESSION_GROUP', sessionId: s.sessionId });
        await refreshState();
      });

      acts.append(pinBtn, focusBtn, closeBtn);
      row.append(meta, acts);
      listEl.append(row);
    }
  }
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
