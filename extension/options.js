const i18n = globalThis.NsmI18n;
const t = (key, vars) => (i18n ? i18n.t(key, vars) : key);

let currentAuditLog = [];
let currentUserscripts = [];
let selectedPreset = 'smart_guard';
let selectedTone = 'chime';

const DEFAULT_USERSCRIPT_TEMPLATE = `// ==UserScript==
// @name         Site Helper Script
// @namespace    not-simple-mcp
// @version      1.0.0
// @match        *://*.example.com/*
// @run-at       document-idle
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// ==/UserScript==

console.log('[Not Simple MCP Userscript] Loaded on', location.href);
`;

function activateStudioTab(tabName) {
  const targetBtn = document.querySelector(`.rail-item[data-tab="${tabName}"]`);
  const targetPanel = document.getElementById(`tab-${tabName}`);
  if (!targetBtn || !targetPanel) return;
  document.querySelectorAll('.rail-item').forEach((b) => b.classList.remove('active'));
  document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
  targetBtn.classList.add('active');
  targetPanel.classList.add('active');
}

document.querySelectorAll('.rail-item').forEach((btn) => {
  btn.addEventListener('click', () => activateStudioTab(btn.getAttribute('data-tab')));
});

function showToast(text) {
  const el = document.getElementById('saved-toast');
  el.textContent = text || t('toast_saved');
  el.style.display = 'block';
  setTimeout(() => (el.style.display = 'none'), 2200);
}

function setActivePreset(preset) {
  selectedPreset = preset || 'smart_guard';
  document.querySelectorAll('#sec-preset-cards [data-preset]').forEach((card) => {
    card.classList.toggle('active', card.getAttribute('data-preset') === selectedPreset);
  });
}

function setActiveTone(tone) {
  selectedTone = tone || 'chime';
  document.querySelectorAll('#snd-tone-grid [data-tone]').forEach((card) => {
    card.classList.toggle('active', card.getAttribute('data-tone') === selectedTone);
  });
}

document.querySelectorAll('#sec-preset-cards [data-preset]').forEach((card) => {
  card.addEventListener('click', () => setActivePreset(card.getAttribute('data-preset')));
});

document.querySelectorAll('#snd-tone-grid [data-tone]').forEach((card) => {
  card.addEventListener('click', () => {
    setActiveTone(card.getAttribute('data-tone'));
    previewSound('action_required');
  });
});

document.getElementById('snd-volume').addEventListener('input', (e) => {
  document.getElementById('snd-volume-label').textContent = `${e.target.value}%`;
});

function previewSound(kind) {
  const volume = Number(document.getElementById('snd-volume').value || 65) / 100;
  chrome.runtime
    .sendMessage({
      type: 'UI_TEST_SOUND',
      kind,
      tone: selectedTone,
      volume,
    })
    .catch(() => {});
}

document.getElementById('btn-prev-action').addEventListener('click', () => previewSound('action_required'));
document.getElementById('btn-prev-complete').addEventListener('click', () => previewSound('complete'));
document.getElementById('btn-prev-error').addEventListener('click', () => previewSound('error'));

async function loadState() {
  const state = await chrome.runtime.sendMessage({ type: 'UI_GET_STATE' }).catch(() => null);
  if (!state) return;

  const sec = state.securitySettings || {};
  setActivePreset(sec.preset || 'smart_guard');
  document.getElementById('chk-protectSensitiveSites').checked = Boolean(sec.protectSensitiveSites);
  document.getElementById('chk-confirmDangerousClicks').checked = Boolean(sec.confirmDangerousClicks);
  document.getElementById('chk-confirmJsExecution').checked = Boolean(sec.confirmJsExecution);
  document.getElementById('chk-confirmFileUpload').checked = Boolean(sec.confirmFileUpload);
  document.getElementById('chk-confirmNetworkBody').checked = Boolean(sec.confirmNetworkBody);
  document.getElementById('chk-confirmNetworkMock').checked = Boolean(sec.confirmNetworkMock);
  document.getElementById('chk-confirmStorageAccess').checked = Boolean(sec.confirmStorageAccess);
  document.getElementById('chk-confirmWorkspaceRead').checked = Boolean(sec.confirmWorkspaceRead);
  document.getElementById('chk-confirmAdoptTab').checked = Boolean(sec.confirmAdoptTab);
  document.getElementById('chk-confirmNewDomains').checked = Boolean(sec.confirmNewDomains);
  const domTransEl = document.getElementById('chk-confirmDomainTransition');
  if (domTransEl) domTransEl.checked = sec.confirmDomainTransition !== false;
  document.getElementById('chk-allowFileUrls').checked = Boolean(sec.allowFileUrls);
  document.getElementById('chk-enableInteractiveTabUi').checked = Boolean(sec.enableInteractiveTabUi);
  document.getElementById('sec-allowlist').value = (sec.allowedDomains || []).join('\n');
  document.getElementById('sec-blocklist').value = (sec.blockedDomains || []).join('\n');

  const snd = state.soundSettings || {};
  document.getElementById('snd-enabled').checked = snd.enabled !== false;
  const volPct = Math.round(Number(snd.volume ?? 0.65) * 100);
  document.getElementById('snd-volume').value = volPct;
  document.getElementById('snd-volume-label').textContent = `${volPct}%`;
  setActiveTone(snd.tone || 'chime');
  document.getElementById('snd-onActionRequired').checked = snd.onActionRequired !== false;
  document.getElementById('snd-onComplete').checked = snd.onComplete !== false;
  document.getElementById('snd-onError').checked = snd.onError !== false;

  const life = state.lifecycleSettings || {};
  document.getElementById('life-default').value = life.defaultLifecycle || 'auto';
  document.getElementById('life-timeout').value = life.autoIdleTimeoutMinutes || 10;
  document.getElementById('life-close-disconnect').checked = Boolean(life.closeAutoGroupsOnDisconnect);
  document.getElementById('life-isolated-win').checked = Boolean(life.defaultIsolatedWindow);

  document.getElementById('opt-bridge-url').value = state.bridgeUrl || 'ws://127.0.0.1:18991/extension';

  const mgmtBtn = document.getElementById('opt-grant-mgmt-btn');
  if (mgmtBtn) {
    if (state.managementPermissionGranted) {
      mgmtBtn.textContent = `✓ ${t('opt_mgmt_perm_ok')}`;
      mgmtBtn.disabled = true;
    } else {
      mgmtBtn.textContent = t('opt_mgmt_perm_btn');
      mgmtBtn.disabled = false;
    }
  }

  renderUserscriptsStudio(state);

  const auditRes = await chrome.runtime.sendMessage({ type: 'UI_GET_AUDIT_LOG', limit: 250 }).catch(() => null);
  currentAuditLog = auditRes?.auditLog || state.auditLog || [];
  const tbody = document.getElementById('opt-audit-rows');
  tbody.replaceChildren();
  for (const row of currentAuditLog) {
    const tr = document.createElement('tr');
    const c1 = document.createElement('td');
    c1.className = 'nsm-mono';
    c1.textContent = new Date(row.ts).toLocaleTimeString();
    const c2 = document.createElement('td');
    c2.textContent = row.agentName;
    const c3 = document.createElement('td');
    const code = document.createElement('code');
    code.className = 'nsm-mono';
    code.textContent = row.tool;
    c3.append(code);
    const c4 = document.createElement('td');
    c4.textContent = row.domain || '—';
    const c5 = document.createElement('td');
    c5.textContent = row.riskTier;
    const c6 = document.createElement('td');
    c6.className = 'nsm-mono';
    c6.textContent = `${row.status} (${row.durationMs}ms)`;
    tr.append(c1, c2, c3, c4, c5, c6);
    tbody.append(tr);
  }
}

document.querySelectorAll('[data-lang-opt]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    await i18n?.setLang(btn.getAttribute('data-lang-opt'));
  });
});

document.getElementById('btn-save-all').addEventListener('click', async () => {
  const splitLines = (id) =>
    document
      .getElementById(id)
      .value.split('\n')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

  await chrome.runtime.sendMessage({
    type: 'UI_UPDATE_SECURITY',
    settings: {
      preset: selectedPreset,
      protectSensitiveSites: document.getElementById('chk-protectSensitiveSites').checked,
      confirmDangerousClicks: document.getElementById('chk-confirmDangerousClicks').checked,
      confirmJsExecution: document.getElementById('chk-confirmJsExecution').checked,
      confirmFileUpload: document.getElementById('chk-confirmFileUpload').checked,
      confirmNetworkBody: document.getElementById('chk-confirmNetworkBody').checked,
      confirmNetworkMock: document.getElementById('chk-confirmNetworkMock').checked,
      confirmStorageAccess: document.getElementById('chk-confirmStorageAccess').checked,
      confirmWorkspaceRead: document.getElementById('chk-confirmWorkspaceRead').checked,
      confirmAdoptTab: document.getElementById('chk-confirmAdoptTab').checked,
      confirmNewDomains: document.getElementById('chk-confirmNewDomains').checked,
      confirmDomainTransition: document.getElementById('chk-confirmDomainTransition')?.checked ?? true,
      allowFileUrls: document.getElementById('chk-allowFileUrls').checked,
      enableInteractiveTabUi: document.getElementById('chk-enableInteractiveTabUi').checked,
      allowedDomains: splitLines('sec-allowlist'),
      blockedDomains: splitLines('sec-blocklist'),
    },
  });

  await chrome.runtime.sendMessage({
    type: 'UI_UPDATE_SOUND',
    settings: {
      enabled: document.getElementById('snd-enabled').checked,
      volume: Number(document.getElementById('snd-volume').value || 65) / 100,
      tone: selectedTone,
      onActionRequired: document.getElementById('snd-onActionRequired').checked,
      onComplete: document.getElementById('snd-onComplete').checked,
      onError: document.getElementById('snd-onError').checked,
    },
  });

  await chrome.runtime.sendMessage({
    type: 'UI_UPDATE_LIFECYCLE',
    settings: {
      defaultLifecycle: document.getElementById('life-default').value,
      autoIdleTimeoutMinutes: Number(document.getElementById('life-timeout').value || 10),
      closeAutoGroupsOnDisconnect: document.getElementById('life-close-disconnect').checked,
      defaultIsolatedWindow: document.getElementById('life-isolated-win').checked,
    },
  });

  await chrome.runtime.sendMessage({
    type: 'UI_SAVE_BRIDGE',
    bridgeUrl: document.getElementById('opt-bridge-url').value.trim(),
    bridgeToken: document.getElementById('opt-bridge-token').value.trim(),
  });

  showToast(t('toast_saved'));
});

document.getElementById('opt-pair-btn').addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: 'UI_PAIR_BRIDGE' });
  if (res?.ok) {
    showToast(t('toast_paired', { preview: res.tokenPreview }));
    await loadState();
  } else {
    showToast(t('toast_pair_error', { error: res?.error || 'Hub offline' }));
  }
});

document.getElementById('opt-reconnect-btn').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({
    type: 'UI_SAVE_BRIDGE',
    bridgeUrl: document.getElementById('opt-bridge-url').value.trim(),
  });
  showToast(t('toast_reconnecting'));
});

document.getElementById('opt-clear-audit').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'UI_CLEAR_AUDIT_LOG' });
  await loadState();
  showToast(t('toast_audit_cleared'));
});

document.getElementById('opt-export-audit').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(currentAuditLog, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `not-simple-mcp-audit-${Date.now()}.json`;
  a.click();
});

function renderUserscriptsStudio(state) {
  currentUserscripts = state.userscripts || [];
  const banner = document.getElementById('us-api-banner');
  if (banner) {
    if (state.userScriptsApiAvailable) {
      banner.style.cssText =
        'font-size:12px;padding:9px 12px;border-radius:8px;margin-bottom:12px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.4);color:#6ee7b7;';
      banner.textContent = `✓ ${t('opt_us_api_ok')}`;
    } else {
      banner.style.cssText =
        'font-size:12px;padding:9px 12px;border-radius:8px;margin-bottom:12px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.4);color:#fcd34d;';
      banner.textContent = `⚠️ ${t('opt_us_api_off')}`;
    }
  }

  const listEl = document.getElementById('us-list');
  if (!listEl) return;
  listEl.replaceChildren();
  if (currentUserscripts.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'nsm-empty';
    empty.textContent = t('sp_no_userscripts');
    listEl.append(empty);
    return;
  }

  for (const s of currentUserscripts) {
    const row = document.createElement('div');
    row.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px solid rgba(255,255,255,0.06);';

    const left = document.createElement('div');
    left.style.cssText = 'display:flex;align-items:center;gap:10px;min-width:0;';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = Boolean(s.enabled);
    chk.addEventListener('change', async () => {
      await chrome.runtime.sendMessage({
        type: 'UI_USERSCRIPT_ACTION',
        payload: { action: 'toggle', scriptId: s.id, enabled: chk.checked },
      });
      await loadState();
    });

    const meta = document.createElement('div');
    const title = document.createElement('div');
    title.style.cssText = 'font-size:13px;font-weight:600;';
    title.textContent = `${s.name} (v${s.version || '1.0.0'})`;
    const sub = document.createElement('div');
    sub.className = 'nsm-mono';
    sub.style.cssText = 'font-size:11px;color:#A1A1AA;';
    sub.textContent = `${(s.matches || []).join(', ')} · ${s.runAt} · ${s.world}`;
    meta.append(title, sub);
    left.append(chk, meta);

    const acts = document.createElement('div');
    acts.style.cssText = 'display:flex;gap:6px;flex-shrink:0;';

    const editB = document.createElement('button');
    editB.type = 'button';
    editB.className = 'nsm-btn sm';
    editB.textContent = 'Edit';
    editB.addEventListener('click', async () => {
      const res = await chrome.runtime.sendMessage({
        type: 'UI_USERSCRIPT_ACTION',
        payload: { action: 'get', scriptId: s.id },
      });
      const full = res?.result?.script;
      if (!full) return;
      document.getElementById('us-edit-id').value = full.id;
      document.getElementById('us-edit-name').value = full.name || '';
      document.getElementById('us-edit-matches').value = (full.matches || []).join(', ');
      document.getElementById('us-edit-runat').value = full.runAt || 'document_idle';
      document.getElementById('us-edit-world').value = full.world || 'USER_SCRIPT';
      document.getElementById('us-edit-js').value = full.js || '';
      document.getElementById('us-edit-css').value = full.css || '';
    });

    const delB = document.createElement('button');
    delB.type = 'button';
    delB.className = 'nsm-btn danger sm';
    delB.textContent = t('sp_del_wf_btn');
    delB.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({
        type: 'UI_USERSCRIPT_ACTION',
        payload: { action: 'delete', scriptId: s.id },
      });
      await loadState();
    });

    acts.append(editB, delB);
    row.append(left, acts);
    listEl.append(row);
  }
}

function resetUserscriptEditor() {
  document.getElementById('us-edit-id').value = '';
  document.getElementById('us-edit-name').value = 'Site Helper Script';
  document.getElementById('us-edit-matches').value = '*://*.example.com/*';
  document.getElementById('us-edit-runat').value = 'document_idle';
  document.getElementById('us-edit-world').value = 'USER_SCRIPT';
  document.getElementById('us-edit-js').value = DEFAULT_USERSCRIPT_TEMPLATE;
  document.getElementById('us-edit-css').value = '';
}

document.getElementById('us-new-btn')?.addEventListener('click', () => {
  resetUserscriptEditor();
});

document.getElementById('us-save-btn')?.addEventListener('click', async () => {
  const scriptId = document.getElementById('us-edit-id').value.trim();
  const name = document.getElementById('us-edit-name').value.trim() || 'Untitled Userscript';
  const matches = document
    .getElementById('us-edit-matches')
    .value.split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const runAt = document.getElementById('us-edit-runat').value;
  const world = document.getElementById('us-edit-world').value;
  const js = document.getElementById('us-edit-js').value;
  const css = document.getElementById('us-edit-css').value;

  const res = await chrome.runtime.sendMessage({
    type: 'UI_USERSCRIPT_ACTION',
    payload: {
      action: scriptId ? 'update' : 'create',
      scriptId: scriptId || undefined,
      name,
      matches: matches.length ? matches : ['*://*/*'],
      runAt,
      world,
      js,
      css,
      enabled: true,
    },
  });
  if (res?.ok && res.result?.script) {
    document.getElementById('us-edit-id').value = res.result.script.id;
    showToast(t('toast_saved'));
    await loadState();
  } else {
    showToast(res?.error || 'Failed to save userscript');
  }
});

document.getElementById('us-export-btn')?.addEventListener('click', async () => {
  const scriptId = document.getElementById('us-edit-id').value.trim();
  if (!scriptId) {
    const rawJs = document.getElementById('us-edit-js').value || DEFAULT_USERSCRIPT_TEMPLATE;
    const blob = new Blob([rawJs], { type: 'text/javascript' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'script.user.js';
    a.click();
    return;
  }
  const res = await chrome.runtime.sendMessage({
    type: 'UI_USERSCRIPT_ACTION',
    payload: { action: 'export_userjs', scriptId },
  });
  if (res?.ok && res.result?.userjsSource) {
    const blob = new Blob([res.result.userjsSource], { type: 'text/javascript' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = res.result.filename || 'script.user.js';
    a.click();
  }
});

document.getElementById('us-import-file')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const code = await file.text();
  const res = await chrome.runtime.sendMessage({
    type: 'UI_USERSCRIPT_ACTION',
    payload: { action: 'create', code, enabled: true },
  });
  e.target.value = '';
  if (res?.ok && res.result?.script) {
    const s = res.result.script;
    document.getElementById('us-edit-id').value = s.id;
    document.getElementById('us-edit-name').value = s.name;
    document.getElementById('us-edit-matches').value = (s.matches || []).join(', ');
    document.getElementById('us-edit-runat').value = s.runAt;
    document.getElementById('us-edit-world').value = s.world;
    document.getElementById('us-edit-js').value = s.js || '';
    document.getElementById('us-edit-css').value = s.css || '';
    showToast(t('toast_saved'));
    await loadState();
  } else {
    showToast(res?.error || 'Import failed');
  }
});

document.getElementById('opt-grant-mgmt-btn')?.addEventListener('click', () => {
  if (!chrome.permissions?.request) return;
  chrome.permissions.request({ permissions: ['management'] }, async (granted) => {
    if (granted) {
      showToast(t('opt_mgmt_perm_ok'));
      await loadState();
    }
  });
});

(async () => {
  resetUserscriptEditor();
  if (location.hash === '#userscripts') {
    activateStudioTab('userscripts');
  }
  await i18n?.init();
  await loadState();
})();
