import type { UiMessage } from './shared/messages.ts';
import { mountSetupCard, showHealth } from './shared/setup-card.ts';
import { ask, byId, getState, inputById, showUpdate, t, wireLanguageSwitch } from './shared/ui-client.ts';

const ui = globalThis.NsmUiParts;
const i18n = globalThis.NsmI18n;
const updateSetupCard = mountSetupCard(byId('setup-card'));

const send = async (msg: UiMessage) => {
  await ask(msg);
  await refresh();
};

interface ListRow {
  title: string;
  sub?: string;
  subClass?: string;
  leading?: HTMLElement;
  trailing?: HTMLElement;
  actions?: HTMLElement[];
}

function listRow({ title, sub, subClass = '', leading, trailing, actions = [] }: ListRow) {
  const row = ui.el('div', 'nsm-row');
  if (leading) row.append(leading);
  const main = ui.el('div', 'nsm-row-main');
  main.append(ui.el('span', 'nsm-row-title', title));
  if (sub) main.append(ui.el('span', `nsm-row-sub ${subClass}`.trim(), sub));
  row.append(main);
  if (trailing) row.append(trailing);
  if (actions.length) {
    const acts = ui.el('div', 'nsm-row-actions');
    acts.append(...actions);
    row.append(acts);
  }
  return row;
}

async function refresh() {
  const state = await getState();
  if (!state) return;

  showUpdate(state);
  showHealth('sp-status', 'sp-status-text', state.bridge);
  updateSetupCard(state);
  const modeKey = { smart_guard: 'preset_smart_guard', strict_ask: 'preset_strict_ask', autopilot: 'preset_autopilot' }[state.permissionMode];
  byId('sp-mode').textContent = modeKey ? t(modeKey) : state.permissionMode;

  inputById('chk-sp-tab-ui').checked = state.securitySettings.enableInteractiveTabUi;
  inputById('chk-sp-sound').checked = state.soundSettings.enabled;
  inputById('chk-sp-trace-pill').checked = state.tracePillEnabled;

  const approvals = state.pendingApprovals;
  byId('sp-approvals-section').hidden = approvals.length === 0;
  ui.renderApprovals(byId('sp-approvals'), approvals, t, (requestId, decision) =>
    send({ type: 'UI_RESOLVE_APPROVAL', requestId, decision })
  );

  const sessions = state.sessions;
  inputById('sp-cleanup').hidden = sessions.length === 0;
  ui.renderSessions(byId('sp-sessions'), sessions, t, i18n.getLang(), {
    showTabs: true,
    onPin: (sessionId) => send({ type: 'UI_TOGGLE_PIN_SESSION', sessionId }),
    onFocus: (sessionId) => send({ type: 'UI_FOCUS_SESSION', sessionId }),
    onClose: (sessionId) => send({ type: 'UI_CLOSE_SESSION_GROUP', sessionId }),
  });

  const recBtn = inputById('sp-rec-toggle');
  const activeRecs = state.activeRecordings;
  const isRec = activeRecs.length > 0;
  recBtn.textContent = isRec ? `${t('sp_rec_stop_btn')} (${activeRecs[0].stepCount})` : t('sp_rec_start_btn');
  recBtn.className = `nsm-btn sm ${isRec ? 'danger' : 'accent'}`;
  recBtn.dataset.recording = isRec ? '1' : '0';

  const wfEl = byId('sp-workflows');
  wfEl.replaceChildren();
  for (const wf of state.workflows.slice(0, 8)) {
    wfEl.append(
      listRow({
        title: wf.name,
        sub: t('sp_wf_steps', { n: wf.stepCount }),
        actions: [
          ui.iconButton('play', t('sp_run_wf_btn'), () => send({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'run', workflowId: wf.id } })),
          ui.iconButton('trash', t('sp_del_wf_btn'), () => send({ type: 'UI_WORKFLOW_ACTION', payload: { action: 'delete', workflowId: wf.id } }), 'danger'),
        ],
      })
    );
  }

  const usEl = byId('sp-userscripts');
  usEl.replaceChildren();
  const scripts = state.userscripts;
  if (scripts.length === 0) usEl.append(ui.el('div', 'nsm-empty', t('sp_no_userscripts')));
  for (const s of scripts) {
    const sw = ui.el('label', 'nsm-switch');
    const chk = ui.el('input');
    chk.type = 'checkbox';
    chk.checked = Boolean(s.enabled);
    chk.setAttribute('aria-label', s.name);
    chk.addEventListener('change', () => send({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'toggle', scriptId: s.id, enabled: chk.checked } }));
    sw.append(chk, ui.el('span', 'nsm-switch-track'));
    usEl.append(
      listRow({
        title: s.name,
        sub: s.matchesCurrentTab ? t('sp_us_on_tab') : (s.matches || []).join(', '),
        subClass: s.matchesCurrentTab ? 'nsm-attention' : 'nsm-mono',
        leading: sw,
        actions: [
          ui.iconButton('play', t('sp_run_wf_btn'), () => ask({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'run_now', scriptId: s.id } })),
          ui.iconButton('trash', t('sp_del_wf_btn'), () => send({ type: 'UI_USERSCRIPT_ACTION', payload: { action: 'delete', scriptId: s.id } }), 'danger'),
        ],
      })
    );
  }

  const auditEl = byId('sp-audit');
  auditEl.replaceChildren();
  const logs = state.auditLog.slice(0, 30);
  if (logs.length === 0) auditEl.append(ui.el('div', 'nsm-empty', t('audit_empty')));
  for (const entry of logs) {
    const ok = entry.status === 'ok' || entry.status === 'allowed';
    const trailing = ui.el('span', `sp-trailing ${ok ? '' : 'err'}`.trim(), ok ? new Date(entry.ts).toLocaleTimeString() : entry.status);
    trailing.title = `${entry.durationMs} ms`;
    auditEl.append(listRow({ title: entry.tool, sub: entry.domain ? t('sp_audit_sub', { agent: entry.agentName, domain: entry.domain }) : entry.agentName, trailing }));
  }
}

wireLanguageSwitch(refresh);

inputById('chk-sp-tab-ui').addEventListener('change', async () => {
  await ask({
    type: 'UI_UPDATE_SECURITY',
    settings: { enableInteractiveTabUi: inputById('chk-sp-tab-ui').checked },
  });
  await refresh();
});

inputById('chk-sp-sound').addEventListener('change', async () => {
  await ask({
    type: 'UI_UPDATE_SOUND',
    settings: { enabled: inputById('chk-sp-sound').checked },
  });
  await refresh();
});

inputById('chk-sp-trace-pill').addEventListener('change', async () => {
  await ask({
    type: 'UI_TOGGLE_TRACE_PILL',
    enabled: inputById('chk-sp-trace-pill').checked,
  });
  await refresh();
});

inputById('sp-pick-el').addEventListener('click', () => {
  ask({ type: 'UI_START_PICKER', mode: 'element' }).catch(() => {});
});

inputById('sp-pick-area').addEventListener('click', () => {
  ask({ type: 'UI_START_PICKER', mode: 'region' }).catch(() => {});
});

inputById('sp-stickers').addEventListener('click', () => {
  ask({ type: 'UI_START_STICKERS' }).catch(() => {});
});

inputById('sp-new-userscript').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('options.html#userscripts') });
});

inputById('sp-share-tab').addEventListener('click', async () => {
  await ask({ type: 'UI_SHARE_ACTIVE_TAB' });
  await refresh();
});

inputById('sp-rec-toggle').addEventListener('click', async () => {
  const isRec = byId('sp-rec-toggle').dataset.recording === '1';
  await ask({
    type: 'UI_WORKFLOW_ACTION',
    payload: { action: isRec ? 'stop' : 'start' },
  });
  await refresh();
});

inputById('sp-export-trace').addEventListener('click', async () => {
  await ask({ type: 'UI_EXPORT_TRACE', downloadDirect: true });
});

inputById('sp-options').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});
inputById('sp-kill').addEventListener('click', async () => {
  await ask({ type: 'UI_EMERGENCY_STOP' });
  await refresh();
});
inputById('sp-cleanup').addEventListener('click', async () => {
  await ask({ type: 'UI_CLEANUP_COMPLETED' });
  await refresh();
});
inputById('sp-clear-audit').addEventListener('click', async () => {
  await ask({ type: 'UI_CLEAR_AUDIT_LOG' });
  await refresh();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'APPROVAL_QUEUE_UPDATED') refresh();
});

(async () => {
  await i18n.init(() => refresh());
  await refresh();
})();
setInterval(refresh, 1800);
