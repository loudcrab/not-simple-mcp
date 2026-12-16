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

async function refresh() {
  const state = await chrome.runtime.sendMessage({ type: 'UI_GET_STATE' }).catch(() => null);
  if (!state) return;

  const statusEl = document.getElementById('sp-status');
  statusEl.replaceChildren();
  const pill = document.createElement('div');
  pill.className = `nsm-status-pill ${state.bridgeConnected ? 'online' : 'offline'}`;
  const dot = document.createElement('span');
  dot.className = 'nsm-status-dot';
  const lbl = document.createElement('span');
  lbl.textContent = state.bridgeConnected ? t('bridge_connected') : t('bridge_waiting');
  pill.append(dot, lbl);

  const modeBadge = document.createElement('span');
  modeBadge.className = 'nsm-mono';
  modeBadge.style.cssText = 'font-size:11px;color:#A1A1AA;';
  modeBadge.textContent = `${t('sp_mode_prefix')} ${state.permissionMode}`;
  statusEl.append(pill, modeBadge);

  const chkTabUi = document.getElementById('chk-sp-tab-ui');
  if (chkTabUi && state.securitySettings) {
    chkTabUi.checked = Boolean(state.securitySettings.enableInteractiveTabUi);
  }
  const chkSound = document.getElementById('chk-sp-sound');
  if (chkSound && state.soundSettings) {
    chkSound.checked = Boolean(state.soundSettings.enabled);
  }
  const chkTrace = document.getElementById('chk-sp-trace-pill');
  if (chkTrace) {
    chkTrace.checked = Boolean(state.tracePillEnabled);
  }
  const brwLbl = document.getElementById('sp-browser-label');
  if (brwLbl) {
    brwLbl.textContent = state.browserLabel ? `${state.browserLabel}` : '';
  }

  const recBtn = document.getElementById('sp-rec-toggle');
  const activeRecs = state.activeRecordings || [];
  if (recBtn) {
    const isRec = activeRecs.length > 0;
    recBtn.textContent = isRec ? `${t('sp_rec_stop_btn')} (${activeRecs[0].stepCount})` : t('sp_rec_start_btn');
    recBtn.className = `nsm-btn sm ${isRec ? 'danger' : 'accent'}`;
    recBtn.dataset.recording = isRec ? '1' : '0';
  }

  const wfEl = document.getElementById('sp-workflows');
  if (wfEl) {
    wfEl.replaceChildren();
    const wfs = state.workflows || [];
    if (wfs.length > 0) {
      for (const wf of wfs.slice(0, 8)) {
        const row = document.createElement('div');
        row.className = 'sp-audit-row';
        const title = document.createElement('span');
        title.style.cssText = 'font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        title.textContent = `${wf.name} (${wf.stepCount})`;
        const acts = document.createElement('div');
        acts.style.cssText = 'display:flex;gap:4px;flex-shrink:0;';
        const runB = document.createElement('button');
        runB.type = 'button';
        runB.className = 'nsm-btn sm';
        runB.textContent = t('sp_run_wf_btn');
        runB.addEventListener('click', async () => {
          await chrome.runtime.sendMessage({
            type: 'UI_WORKFLOW_ACTION',
            payload: { action: 'run', workflowId: wf.id },
          });
          await refresh();
        });
        const delB = document.createElement('button');
        delB.type = 'button';
        delB.className = 'nsm-btn danger sm';
        delB.textContent = t('sp_del_wf_btn');
        delB.addEventListener('click', async () => {
          await chrome.runtime.sendMessage({
            type: 'UI_WORKFLOW_ACTION',
            payload: { action: 'delete', workflowId: wf.id },
          });
          await refresh();
        });
        acts.append(runB, delB);
        row.append(title, acts);
        wfEl.append(row);
      }
    }
  }

  const usEl = document.getElementById('sp-userscripts');
  if (usEl) {
    usEl.replaceChildren();
    const scripts = state.userscripts || [];
    if (scripts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'nsm-empty';
      empty.textContent = t('sp_no_userscripts');
      usEl.append(empty);
    } else {
      for (const s of scripts) {
        const row = document.createElement('div');
        row.className = 'sp-audit-row';

        const left = document.createElement('div');
        left.style.cssText = 'display:flex;align-items:center;gap:7px;min-width:0;flex:1;';

        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = Boolean(s.enabled);
        chk.addEventListener('change', async () => {
          await chrome.runtime.sendMessage({
            type: 'UI_USERSCRIPT_ACTION',
            payload: { action: 'toggle', scriptId: s.id, enabled: chk.checked },
          });
          await refresh();
        });

        const titleWrap = document.createElement('div');
        titleWrap.style.cssText = 'min-width:0;overflow:hidden;';
        const title = document.createElement('div');
        title.style.cssText = 'font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
        title.textContent = s.name;
        const sub = document.createElement('div');
        sub.className = 'nsm-mono';
        sub.style.cssText = 'font-size:10px;color:#A1A1AA;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
        sub.textContent = (s.matches || []).join(', ');
        titleWrap.append(title, sub);
        left.append(chk, titleWrap);

        if (s.matchesCurrentTab) {
          const matchBadge = document.createElement('span');
          matchBadge.className = 'sp-pill ok nsm-mono';
          matchBadge.textContent = t('sp_us_on_tab');
          left.append(matchBadge);
        }

        const acts = document.createElement('div');
        acts.style.cssText = 'display:flex;gap:4px;flex-shrink:0;';

        const runB = document.createElement('button');
        runB.type = 'button';
        runB.className = 'nsm-btn sm';
        runB.textContent = t('sp_run_wf_btn');
        runB.addEventListener('click', async () => {
          await chrome.runtime.sendMessage({
            type: 'UI_USERSCRIPT_ACTION',
            payload: { action: 'run_now', scriptId: s.id },
          });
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
          await refresh();
        });

        acts.append(runB, delB);
        row.append(left, acts);
        usEl.append(row);
      }
    }
  }

  const appEl = document.getElementById('sp-approvals');
  appEl.replaceChildren();
  const approvals = state.pendingApprovals || [];
  if (approvals.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'nsm-empty';
    empty.textContent = t('no_approvals');
    appEl.append(empty);
  } else {
    for (const a of approvals) {
      const card = document.createElement('div');
      card.className = `nsm-approval-card ${a.riskTier === 'sensitive' ? 'sensitive' : ''}`;
      const title = document.createElement('div');
      title.className = 'nsm-approval-title';
      title.textContent = `${a.agentName} → ${a.toolName} (${a.domain})`;
      const desc = document.createElement('div');
      desc.style.fontSize = '12px';
      desc.textContent = a.summary || '';
      card.append(title, desc);
      if (a.detailPreview) {
        const pre = document.createElement('pre');
        pre.className = 'nsm-approval-preview';
        pre.textContent = a.detailPreview;
        card.append(pre);
      }
      const row = document.createElement('div');
      row.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin-top:7px;';
      for (const [dec, cls, label] of [
        ['allow_once', 'accent', t('allow_once')],
        ['allow_session', '', t('allow_session')],
        ['allow_domain', '', t('allow_domain')],
        ['deny', 'danger', t('deny_btn')],
      ]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `nsm-btn sm ${cls}`;
        b.textContent = label;
        b.addEventListener('click', async () => {
          await chrome.runtime.sendMessage({
            type: 'UI_RESOLVE_APPROVAL',
            requestId: a.requestId,
            decision: dec,
          });
          await refresh();
        });
        row.append(b);
      }
      card.append(row);
      appEl.append(card);
    }
  }

  const sessEl = document.getElementById('sp-sessions');
  sessEl.replaceChildren();
  const sessions = state.sessions || [];
  if (sessions.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'nsm-empty';
    empty.textContent = t('no_sessions');
    sessEl.append(empty);
  } else {
    for (const s of sessions) {
      const item = document.createElement('div');
      item.style.cssText = 'padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.06);';

      const head = document.createElement('div');
      head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:6px;';

      const left = document.createElement('div');
      left.style.cssText = 'display:flex;align-items:center;gap:7px;min-width:0;';
      const dotEl = document.createElement('span');
      dotEl.style.cssText = `width:8px;height:8px;border-radius:50%;background:${COLOR_MAP[s.groupColor] || '#3B82F6'};flex-shrink:0;`;
      const name = document.createElement('strong');
      name.textContent = s.groupTitle;
      const life = document.createElement('span');
      life.className = 'nsm-mono';
      life.style.cssText = 'font-size:10.5px;color:#A1A1AA;';
      life.textContent = `[${s.lifecycle}]`;
      left.append(dotEl, name, life);

      const btns = document.createElement('div');
      btns.style.cssText = 'display:flex;gap:4px;';
      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = `nsm-btn icon sm ${s.lifecycle === 'keep' ? 'active' : ''}`;
      pinBtn.title = s.lifecycle === 'keep' ? t('unpin_title') : t('pin_title');
      pinBtn.append(createIconSvg('pin'));
      pinBtn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'UI_TOGGLE_PIN_SESSION', sessionId: s.sessionId });
        await refresh();
      });
      const focusBtn = document.createElement('button');
      focusBtn.type = 'button';
      focusBtn.className = 'nsm-btn icon sm';
      focusBtn.title = t('focus_tab_title');
      focusBtn.append(createIconSvg('focus'));
      focusBtn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'UI_FOCUS_SESSION', sessionId: s.sessionId });
        await refresh();
      });
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'nsm-btn icon danger sm';
      closeBtn.title = t('close_group_title');
      closeBtn.append(createIconSvg('close'));
      closeBtn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'UI_CLOSE_SESSION_GROUP', sessionId: s.sessionId });
        await refresh();
      });
      btns.append(pinBtn, focusBtn, closeBtn);
      head.append(left, btns);
      item.append(head);

      if (Array.isArray(s.tabs) && s.tabs.length > 0) {
        const tree = document.createElement('div');
        tree.className = 'sp-tab-tree';
        for (const tab of s.tabs) {
          const line = document.createElement('div');
          line.className = 'sp-tab-line nsm-mono';
          line.textContent = `#${tab.tabId} — ${tab.title || tab.url || 'about:blank'}`;
          tree.append(line);
        }
        item.append(tree);
      }
      sessEl.append(item);
    }
  }

  const auditEl = document.getElementById('sp-audit');
  auditEl.replaceChildren();
  const logs = (state.auditLog || []).slice(0, 30);
  if (logs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'nsm-empty';
    empty.textContent = t('audit_empty');
    auditEl.append(empty);
  } else {
    for (const entry of logs) {
      const row = document.createElement('div');
      row.className = 'sp-audit-row';
      const info = document.createElement('div');
      info.style.minWidth = '0';
      const toolLine = document.createElement('div');
      toolLine.style.fontSize = '12px';
      toolLine.textContent = `${entry.tool}${entry.domain ? ` @ ${entry.domain}` : ''}`;
      const metaLine = document.createElement('div');
      metaLine.className = 'nsm-mono';
      metaLine.style.cssText = 'font-size:10.5px;color:#71717A;';
      metaLine.textContent = `${new Date(entry.ts).toLocaleTimeString()} · ${entry.agentName}`;
      info.append(toolLine, metaLine);

      const pillEl = document.createElement('span');
      pillEl.className = `sp-pill nsm-mono ${entry.status === 'ok' ? 'ok' : 'err'}`;
      pillEl.textContent = `${entry.status} ${entry.durationMs}ms`;

      row.append(info, pillEl);
      auditEl.append(row);
    }
  }
}

document.querySelectorAll('[data-lang-opt]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    await i18n?.setLang(btn.getAttribute('data-lang-opt'));
    await refresh();
  });
});

document.getElementById('chk-sp-tab-ui').addEventListener('change', async (e) => {
  await chrome.runtime.sendMessage({
    type: 'UI_UPDATE_SECURITY',
    settings: { enableInteractiveTabUi: Boolean(e.target.checked) },
  });
  await refresh();
});

document.getElementById('chk-sp-sound').addEventListener('change', async (e) => {
  await chrome.runtime.sendMessage({
    type: 'UI_UPDATE_SOUND',
    settings: { enabled: Boolean(e.target.checked) },
  });
  await refresh();
});

document.getElementById('chk-sp-trace-pill')?.addEventListener('change', async (e) => {
  await chrome.runtime.sendMessage({
    type: 'UI_TOGGLE_TRACE_PILL',
    enabled: Boolean(e.target.checked),
  });
  await refresh();
});

document.getElementById('sp-pick-el')?.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'UI_START_PICKER', mode: 'element' }).catch(() => {});
});

document.getElementById('sp-pick-area')?.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'UI_START_PICKER', mode: 'region' }).catch(() => {});
});

document.getElementById('sp-stickers')?.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'UI_START_STICKERS' }).catch(() => {});
});

document.getElementById('sp-new-userscript')?.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('options.html#userscripts') });
});

document.getElementById('sp-share-tab')?.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'UI_SHARE_ACTIVE_TAB' });
  await refresh();
});

document.getElementById('sp-rec-toggle')?.addEventListener('click', async (e) => {
  const isRec = e.currentTarget.dataset.recording === '1';
  await chrome.runtime.sendMessage({
    type: 'UI_WORKFLOW_ACTION',
    payload: { action: isRec ? 'stop' : 'start' },
  });
  await refresh();
});

document.getElementById('sp-export-trace')?.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'UI_EXPORT_TRACE', downloadDirect: true });
});

document.getElementById('sp-options').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});
document.getElementById('sp-kill').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'UI_EMERGENCY_STOP' });
  await refresh();
});
document.getElementById('sp-cleanup').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'UI_CLEANUP_COMPLETED' });
  await refresh();
});
document.getElementById('sp-clear-audit').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'UI_CLEAR_AUDIT_LOG' });
  await refresh();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'APPROVAL_QUEUE_UPDATED') refresh();
});

(async () => {
  await i18n?.init(() => refresh());
  await refresh();
})();
setInterval(refresh, 1800);
