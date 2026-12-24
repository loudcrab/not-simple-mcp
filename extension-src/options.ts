
import type { AuditItem } from './background/security-manager.ts';
import { SENSITIVE_SITES } from './background/security/policy.ts';
import type { UserscriptTools } from './background/tools/userscripts.ts';
import type { Userscript } from './background/userscript-manager.ts';
import type { Lifecycle, SecurityPreset, SecuritySettings, SoundKind, UiMessage } from './shared/messages.ts';
import { mountSetupCard, showHealth } from './shared/setup-card.ts';
import { ask, byId, errorOf, getState, inputById, markChosen, mayDeleteFlow, showUpdate, t, type UiState, wireLanguageSwitch } from './shared/ui-client.ts';

const ui = globalThis.NsmUiParts;
const i18n = globalThis.NsmI18n;
const updateSetupCard = mountSetupCard(byId('setup-card'));

let currentAuditLog: AuditItem[] = [];
let selectedPreset: SecurityPreset = 'smart_guard';
let selectedTone = 'chime';

const SECURITY_TOGGLES = [
  'protectSensitiveSites',
  'confirmDangerousClicks',
  'confirmJsExecution',
  'confirmFileUpload',
  'confirmNetworkBody',
  'confirmNetworkMock',
  'confirmStorageAccess',
  'confirmWorkspaceRead',
  'confirmAdoptTab',
  'confirmNewDomains',
  'confirmDomainTransition',
  'allowFileUrls',
  'enableInteractiveTabUi',
] as const satisfies (keyof SecuritySettings)[];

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

type ScriptReply = { result: Awaited<ReturnType<UserscriptTools['handleUserscriptManager']>> };
const scriptOf = (reply: ScriptReply | object): Userscript | null =>
  'result' in reply && 'script' in reply.result ? reply.result.script : null;

function activateStudioTab(tabName: string | null) {
  const targetPanel = byId(`tab-${tabName}`);
  if (!targetPanel) return;
  document.querySelectorAll('.rail-item').forEach((b) => markChosen(b, b.getAttribute('data-tab') === tabName));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p === targetPanel));
}

document.querySelectorAll('.rail-item').forEach((btn) => {
  btn.addEventListener('click', () => activateStudioTab(btn.getAttribute('data-tab')));
});

let toastTimer = 0;
function showToast(text: string, ms = 2200) {
  const el = byId('saved-toast');
  el.textContent = text || t('toast_saved');
  el.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.style.display = 'none'), ms);
}

/** False when there was none. */
function showErrors(...replies: object[]): boolean {
  const errors = [...new Set(replies.map(errorOf).filter(Boolean))].join(' ');
  if (errors) showToast(errors, 10_000);
  return errors !== '';
}

/** Does one thing at once, without "Save". False when it failed. */
async function act(message: UiMessage) {
  const reply = await ask(message);
  await refreshLists();
  return !showErrors(reply);
}

function setActivePreset(preset: string | null) {
  selectedPreset = (preset || 'smart_guard') as SecurityPreset;
  document.querySelectorAll('#sec-preset-cards [data-preset]').forEach((card) => {
    markChosen(card, card.getAttribute('data-preset') === selectedPreset);
  });
}

/** Switched off, with a note that tells why. */
function lock(control: HTMLInputElement | HTMLButtonElement, isLocked: boolean, place?: Element | null) {
  control.disabled = isLocked;
  place?.querySelector('.managed-note')?.remove();
  if (!isLocked) return;
  const note = document.createElement('span');
  note.className = 'nsm-switch-desc managed-note';
  note.id = `managed-${control.id || control.dataset.preset}`;
  note.textContent = t('managed_note');
  place?.append(' ', note);
  control.setAttribute('aria-describedby', note.id);
}

function setActiveTone(tone: string | null) {
  selectedTone = tone || 'chime';
  document.querySelectorAll('#snd-tone-grid [data-tone]').forEach((card) => {
    markChosen(card, card.getAttribute('data-tone') === selectedTone);
  });
}

document.querySelectorAll('#sec-preset-cards [data-preset]').forEach((card) => {
  card.addEventListener('click', async () => {
    const mode = card.getAttribute('data-preset') || '';
    const before = selectedPreset;
    setActivePreset(mode);
    const reply = await ask({ type: 'POPUP_SET_PERMISSION_MODE', mode });
    if (showErrors(reply)) {
      setActivePreset(before);
      return;
    }
    const savedMode = ('mode' in reply ? reply.mode : mode) as SecurityPreset;
    setActivePreset(savedMode);
    shown.security.preset = savedMode;
    showToast(t('toast_saved'));
  });
});

document.querySelectorAll('#snd-tone-grid [data-tone]').forEach((card) => {
  card.addEventListener('click', () => {
    setActiveTone(card.getAttribute('data-tone'));
    previewSound('action_required');
  });
});

inputById('snd-volume').addEventListener('input', () => {
  byId('snd-volume-label').textContent = `${inputById('snd-volume').value}%`;
});

function previewSound(kind: SoundKind) {
  const volume = Number(inputById('snd-volume').value || 65) / 100;
  ask({
      type: 'UI_TEST_SOUND',
      kind,
      tone: selectedTone,
      volume,
    })
    .catch(() => {});
}

inputById('btn-prev-action').addEventListener('click', () => previewSound('action_required'));
inputById('btn-prev-complete').addEventListener('click', () => previewSound('complete'));
inputById('btn-prev-error').addEventListener('click', () => previewSound('error'));

function showBridge(state: UiState) {
  showHealth('opt-bridge-status', 'opt-bridge-status-text', state.bridge);
  updateSetupCard(state);
  const { used, problem } = state.bridge.nativeHost;
  const status = used ? t('opt_native_used') : problem && t('opt_native_failed', { reason: problem });
  // Said once by a screen reader, and not every two seconds.
  if (byId('native-status').textContent !== status) byId('native-status').textContent = status;
}

/** What the fields hold now. */
function readForm() {
  const lines = (id: string) =>
    inputById(id)
      .value.split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  return {
    security: {
      preset: selectedPreset,
      ...Object.fromEntries(SECURITY_TOGGLES.map((key) => [key, inputById(`chk-${key}`).checked])),
      allowedDomains: lines('sec-allowlist'),
      blockedDomains: lines('sec-blocklist'),
    } as Partial<SecuritySettings>,
    sound: {
      enabled: inputById('snd-enabled').checked,
      volume: Number(inputById('snd-volume').value || 65) / 100,
      tone: selectedTone,
      onActionRequired: inputById('snd-onActionRequired').checked,
      onComplete: inputById('snd-onComplete').checked,
      onError: inputById('snd-onError').checked,
      systemNotifications: inputById('snd-systemNotifications').checked,
    },
    lifecycle: {
      defaultLifecycle: inputById('life-default').value as Lifecycle,
      autoIdleTimeoutMinutes: Number(inputById('life-timeout').value || 10),
      closeAutoGroupsOnDisconnect: inputById('life-close-disconnect').checked,
      defaultIsolatedWindow: inputById('life-isolated-win').checked,
    },
    bridgeUrl: inputById('opt-bridge-url').value.trim(),
  };
}
let shown = readForm();

/** Only what the person has changed here: anything else may have been changed elsewhere since the page was opened. */
const changed = <T extends object>(now: T, before: T) =>
  Object.fromEntries(Object.entries(now).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof T]))) as Partial<T>;

/** The stored list with the lines the person has added or taken out here: an answer to a question adds sites too. */
const withOwnLines = (stored: string[], now: string[] = [], before: string[] = []) => [
  ...stored.filter((line) => now.includes(line) || !before.includes(line)),
  ...now.filter((line) => !before.includes(line)),
];

/** Shows what is in force. What a person has typed and not saved is gone after it. */
async function loadState() {
  const state = await getState();
  if (!state) return;

  const sec = state.securitySettings;
  setActivePreset(sec.preset);
  const { switches, presets, blockedDomains } = state.lockedSettings;
  for (const key of SECURITY_TOGGLES) {
    const box = inputById(`chk-${key}`);
    box.checked = Boolean(sec[key]);
    lock(box, switches.includes(key), box.closest('.nsm-switch-row')?.querySelector('.nsm-switch-label'));
  }
  for (const card of document.querySelectorAll<HTMLButtonElement>('#sec-preset-cards [data-preset]')) {
    lock(card, presets.includes(card.dataset.preset as SecurityPreset), card.querySelector('.preset-card-desc'));
  }
  inputById('sec-allowlist').value = state.ownAllowedDomains.join('\n');
  inputById('sec-blocklist').value = state.ownBlockedDomains.join('\n');
  byId('sec-managed-blocklist').hidden = blockedDomains.length === 0;
  byId('sec-managed-sites').textContent = blockedDomains.join(', ');

  const snd = state.soundSettings;
  inputById('snd-enabled').checked = snd.enabled !== false;
  const volPct = Math.round(snd.volume * 100);
  inputById('snd-volume').value = String(volPct);
  byId('snd-volume-label').textContent = `${volPct}%`;
  setActiveTone(snd.tone || 'chime');
  inputById('snd-onActionRequired').checked = snd.onActionRequired !== false;
  inputById('snd-onComplete').checked = snd.onComplete !== false;
  inputById('snd-onError').checked = snd.onError !== false;
  inputById('snd-systemNotifications').checked = snd.systemNotifications;

  const life = state.lifecycleSettings;
  inputById('life-default').value = life.defaultLifecycle || 'auto';
  inputById('life-timeout').value = String(life.autoIdleTimeoutMinutes || 10);
  inputById('life-close-disconnect').checked = Boolean(life.closeAutoGroupsOnDisconnect);
  inputById('life-isolated-win').checked = Boolean(life.defaultIsolatedWindow);

  inputById('opt-bridge-url').value = state.bridge.url;
  inputById('opt-native-host').checked = state.nativeHostAllowed;
  shown = readForm();
  // Not before: the empty fields would be saved over what is stored.
  inputById('btn-save-all').disabled = false;
  byId('studio-main').hidden = false;
  await showLists(state);
}

/** Everything but the fields a person may be editing. */
async function refreshLists() {
  const state = await getState();
  if (state) await showLists(state);
}

async function showLists(state: UiState) {
  showUpdate(state);
  showBridge(state);
  byId('sec-sensitive-note').textContent = t('opt_protect_sensitive_note', { autopilot: t('preset_autopilot'), sites: SENSITIVE_SITES.join(', ') });
  byId('sec-allowlist-note').textContent = t('opt_allowlist_note', { always: t('allow_domain'), session: t('allow_session'), stop: t('emergency_stop_btn') });

  const mgmtBtn = inputById('opt-grant-mgmt-btn');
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
  showFlows(state);

  const auditRes = await ask({ type: 'UI_GET_AUDIT_LOG', limit: 250 }).catch(() => null);
  currentAuditLog = auditRes && 'auditLog' in auditRes ? auditRes.auditLog : state.auditLog;
  const tbody = byId('opt-audit-rows');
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
    code.textContent = row.summary.startsWith(row.tool) ? row.summary : `${row.tool}: ${row.summary}`;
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

wireLanguageSwitch(refreshLists);

inputById('btn-save-all').addEventListener('click', async () => {
  const state = await getState();
  if (!state) return;
  const now = readForm();
  const own = changed(now.security, shown.security);
  if (own.allowedDomains) own.allowedDomains = withOwnLines(state.ownAllowedDomains, own.allowedDomains, shown.security.allowedDomains);
  if (own.blockedDomains) own.blockedDomains = withOwnLines(state.ownBlockedDomains, own.blockedDomains, shown.security.blockedDomains);
  const security = await ask({ type: 'UI_UPDATE_SECURITY', settings: own });
  const sound = await ask({ type: 'UI_UPDATE_SOUND', settings: changed(now.sound, shown.sound) });
  const lifecycle = await ask({ type: 'UI_UPDATE_LIFECYCLE', settings: changed(now.lifecycle, shown.lifecycle) });
  const bridge = now.bridgeUrl === shown.bridgeUrl ? {} : await saveBridge();
  // What was not saved stays in its field for another try.
  if (showErrors(security, sound, lifecycle, bridge)) return;
  await loadState();
  showToast(t('toast_saved'));
});

const saveBridge = () => ask({ type: 'UI_SAVE_BRIDGE', bridgeUrl: inputById('opt-bridge-url').value.trim() });

inputById('opt-reconnect-btn').addEventListener('click', async () => {
  if (!showErrors(await saveBridge())) showToast(t('toast_reconnecting'));
});

inputById('opt-clear-audit').addEventListener('click', async () => {
  if (confirm(t('confirm_clear_audit')) && (await act({ type: 'UI_CLEAR_AUDIT_LOG' }))) showToast(t('toast_audit_cleared'));
});

inputById('opt-export-audit').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(currentAuditLog, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `not-simple-mcp-audit-${Date.now()}.json`;
  a.click();
});

function renderUserscriptsStudio(state: UiState) {
  const banner = byId('us-api-banner');
  if (banner) {
    banner.className = `opt-banner ${state.userScriptsApiAvailable ? '' : 'warn'}`.trim();
    banner.setAttribute('role', state.userScriptsApiAvailable ? 'status' : 'alert');
    banner.textContent = state.userScriptsApiAvailable ? t('opt_us_api_ok') : t('opt_us_api_off');
  }

  const scripts = state.userscripts.map((s): [string, HTMLElement] => [
    s.id,
    ui.listRow({
      title: `${s.name} (v${s.version || '1.0.0'})`,
      sub: (s.matches || []).join(', '),
      subClass: 'nsm-mono',
      hint: `${s.runAt}, ${s.world}`,
      leading: ui.toggle(s.name, s.enabled, (enabled) => act({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'toggle', scriptId: s.id, enabled } })),
      actions: [
        ui.textButton(t('opt_us_edit_btn'), async () => {
          const full = scriptOf(await ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'get', scriptId: s.id } }));
          if (full) showInEditor(full);
        }),
        ui.textButton(t('sp_del_wf_btn'), () => confirm(t('confirm_delete', { name: s.name })) && act({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'delete', scriptId: s.id } }), 'danger'),
      ],
    }),
  ]);
  ui.renderRows(byId('us-list'), scripts.length ? scripts : [['', ui.el('div', 'nsm-empty', t('sp_no_userscripts'))]]);
}

/** Recorded flows and the times they start at by themselves. */
function showFlows({ workflows, schedules }: UiState) {
  const flows = workflows.map((wf): [string, HTMLElement] => [
    wf.id,
    ui.listRow({
      title: wf.name,
      sub: t('sp_wf_steps', { n: wf.stepCount }),
      actions: [ui.textButton(t('sp_del_wf_btn'), async () => (await mayDeleteFlow(wf)) && act({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'delete', workflowId: wf.id } }), 'danger')],
    }),
  ]);
  ui.renderRows(byId('opt-workflows'), flows.length ? flows : [['', ui.el('div', 'nsm-empty', t('opt_workflows_empty'))]]);

  const times = schedules.map((sc): [string, HTMLElement] => {
    const when = sc.dailyAt ? t('sched_daily', { time: sc.dailyAt }) : t('sched_every', { n: sc.intervalMinutes });
    const reason = sc.lastStatus === 'ok' ? '' : sc.lastStatus?.replace(/^error: /, '');
    const last = sc.lastRunAt ? t(reason ? 'sched_failed' : 'sched_ran', { time: new Date(sc.lastRunAt).toLocaleString(), reason }) : '';
    return [
      sc.id,
      ui.listRow({
        title: sc.workflowName,
        sub: [when, last].filter(Boolean).join('. '),
        leading: ui.toggle(sc.workflowName, !sc.paused, (isOn) => act({ type: 'UI_PAUSE_SCHEDULE', scheduleId: sc.id, paused: !isOn })),
        actions: [ui.textButton(t('sp_del_wf_btn'), () => confirm(t('confirm_delete', { name: `${sc.workflowName}, ${when}` })) && act({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'unschedule', scheduleId: sc.id } }), 'danger')],
      }),
    ];
  });
  ui.renderRows(byId('opt-schedules'), times.length ? times : [['', ui.el('div', 'nsm-empty', t('opt_schedules_empty'))]]);
}

function showInEditor(script: Userscript) {
  inputById('us-edit-id').value = script.id;
  inputById('us-edit-name').value = script.name || '';
  inputById('us-edit-matches').value = (script.matches || []).join(', ');
  inputById('us-edit-runat').value = script.runAt || 'document_idle';
  inputById('us-edit-world').value = script.world || 'USER_SCRIPT';
  inputById('us-edit-js').value = script.js || '';
  inputById('us-edit-css').value = script.css || '';
}

function resetUserscriptEditor() {
  inputById('us-edit-id').value = '';
  inputById('us-edit-name').value = 'Site Helper Script';
  inputById('us-edit-matches').value = '*://*.example.com/*';
  inputById('us-edit-runat').value = 'document_idle';
  inputById('us-edit-world').value = 'USER_SCRIPT';
  inputById('us-edit-js').value = DEFAULT_USERSCRIPT_TEMPLATE;
  inputById('us-edit-css').value = '';
}

inputById('us-new-btn').addEventListener('click', () => {
  resetUserscriptEditor();
});

inputById('us-save-btn').addEventListener('click', async () => {
  const scriptId = inputById('us-edit-id').value.trim();
  const name = inputById('us-edit-name').value.trim() || 'Untitled Userscript';
  const matches = inputById('us-edit-matches')
    .value.split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const runAt = inputById('us-edit-runat').value;
  const world = inputById('us-edit-world').value;
  const js = inputById('us-edit-js').value;
  const css = inputById('us-edit-css').value;

  const res = await ask({
    type: 'UI_USERSCRIPT_ACTION',
    payload: {
      action: scriptId ? 'update' : 'create',
      scriptId: scriptId || undefined,
      name,
      matches,
      runAt,
      world,
      js,
      css,
      enabled: true,
    },
  });
  const saved = scriptOf(res);
  if (saved) {
    inputById('us-edit-id').value = saved.id;
    showToast(t('toast_saved'));
    await refreshLists();
  } else {
    showErrors(res);
  }
});

inputById('us-export-btn').addEventListener('click', async () => {
  const scriptId = inputById('us-edit-id').value.trim();
  if (!scriptId) {
    const rawJs = inputById('us-edit-js').value || DEFAULT_USERSCRIPT_TEMPLATE;
    const blob = new Blob([rawJs], { type: 'text/javascript' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'script.user.js';
    a.click();
    return;
  }
  const res = await ask({
    type: 'UI_USERSCRIPT_ACTION',
    payload: { action: 'export_userjs', scriptId },
  });
  if ('result' in res && 'filename' in res.result && res.result.userjsSource) {
    const blob = new Blob([res.result.userjsSource], { type: 'text/javascript' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = res.result.filename || 'script.user.js';
    a.click();
  }
});

inputById('us-import-file').addEventListener('change', async () => {
  const file = inputById('us-import-file').files?.[0];
  if (!file) return;
  const code = await file.text();
  const res = await ask({
    type: 'UI_USERSCRIPT_ACTION',
    payload: { action: 'create', code, enabled: true },
  });
  inputById('us-import-file').value = '';
  const script = scriptOf(res);
  if (script) {
    showInEditor(script);
    showToast(t('toast_saved'));
    await refreshLists();
  } else {
    showErrors(res);
  }
});

inputById('opt-grant-mgmt-btn').addEventListener('click', () => {
  if (!chrome.permissions?.request) return;
  chrome.permissions.request({ permissions: ['management'] }, async (granted) => {
    if (granted) {
      showToast(t('opt_mgmt_perm_ok'));
      await refreshLists();
    }
  });
});

inputById('opt-native-host').addEventListener('change', async (e) => {
  const box = e.target as HTMLInputElement;
  const permissions: chrome.permissions.Permissions = { permissions: ['nativeMessaging'] };
  // Chrome asks the person here. The service worker hears of the answer by itself.
  await (box.checked ? chrome.permissions.request(permissions) : chrome.permissions.remove(permissions)).catch((err) => showToast(String(err)));
  box.checked = await chrome.permissions.contains(permissions);
});

(async () => {
  resetUserscriptEditor();
  activateStudioTab(location.hash.slice(1));
  await i18n.init();
  await loadState();
  // The connection and the schedules change by themselves. The fields belong to the person who edits them.
  setInterval(async () => {
    if (inputById('btn-save-all').disabled) return loadState();
    const state = await getState();
    if (!state) return;
    setActivePreset(state.securitySettings.preset);
    shown.security.preset = state.securitySettings.preset;
    showBridge(state);
    showFlows(state);
  }, 1800);
})();
