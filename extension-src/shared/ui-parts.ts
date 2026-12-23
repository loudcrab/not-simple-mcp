import type { ApprovalDecision, Lifecycle } from './messages.ts';

type Translate = (key: string, vars?: Record<string, unknown>) => string;
type IconKind = 'pin' | 'focus' | 'close' | 'play' | 'trash';

export interface ApprovalView {
  requestId: string;
  agentName: string;
  toolName: string;
  domain?: string;
  riskTier: string;
  summary?: string;
  detailPreview?: string;
}

export interface SessionView {
  sessionId: string;
  groupTitle: string;
  groupColor: string;
  status: string;
  lifecycle: Lifecycle;
  tabCount?: number;
  tabs?: { title: string; url: string }[];
}

interface SessionHandlers {
  showTabs?: boolean;
  onPin(sessionId: string): void;
  onFocus(sessionId: string): void;
  onClose(sessionId: string): void;
}

type UiParts = ReturnType<typeof createUiParts>;

declare global {
  var NsmUiParts: UiParts;
}

function createUiParts() {
  const COLOR_MAP: Record<string, string> = {
    blue: '#1d9bf0',
    cyan: '#06b6d4',
    purple: '#7856ff',
    green: '#00ba7c',
    orange: '#ff7a00',
    red: '#f4212e',
    pink: '#f91880',
    grey: '#536471',
  };

  const NS = 'http://www.w3.org/2000/svg';
  const ICONS: Record<IconKind, string[]> = {
    pin: [
      'M12 17v5',
      'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
    ],
    focus: ['M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z', 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z'],
    close: ['M18 6 6 18', 'M6 6l12 12'],
    play: ['M7 4v16l13-8z'],
    trash: ['M3 6h18', 'M8 6V4h8v2', 'M6 6l1 14h10l1-14'],
  };

  function icon(kind: IconKind) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'nsm-ico');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of ICONS[kind]) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function iconButton(kind: IconKind, label: string, onClick: () => void, extraClass = '') {
    const btn = el('button', `nsm-btn icon sm ${extraClass}`.trim());
    btn.type = 'button';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.append(icon(kind));
    btn.addEventListener('click', onClick);
    return btn;
  }

  function textButton(label: string, onClick: () => void, extraClass = '') {
    const btn = el('button', `nsm-btn sm ${extraClass}`.trim(), label);
    btn.type = 'button';
    btn.addEventListener('click', onClick);
    return btn;
  }

  function tabCountLabel(t: Translate, lang: string | undefined, count: number) {
    const form = new Intl.PluralRules(lang || 'en').select(count);
    return t(`tabs_${form}`, { n: count });
  }

  function renderApprovals(
    container: HTMLElement,
    approvals: ApprovalView[],
    t: Translate,
    onResolve: (requestId: string, decision: ApprovalDecision) => void
  ) {
    // The pages ask for the state every second or two: what has not changed keeps its keyboard focus.
    const shown = JSON.stringify([t('deny_btn'), ...approvals.map((a) => a.requestId)]);
    if (container.dataset.shown === shown) return;
    container.dataset.shown = shown;
    const shownAt = performance.now();
    container.replaceChildren();
    for (const app of approvals) {
      const box = el('div', `nsm-approval-card ${app.riskTier === 'sensitive' ? 'sensitive' : ''}`.trim());
      const title = t('approval_title', { agent: app.agentName, tool: app.toolName });
      box.role = 'group';
      box.ariaLabel = title;
      box.append(
        el('div', 'nsm-approval-title', title),
        el('div', 'nsm-row-sub', app.domain || ''),
        el('div', '', app.summary || '')
      );
      if (app.detailPreview) box.append(el('pre', 'nsm-approval-preview', app.detailPreview));
      const btns = el('div', 'nsm-approval-btns');
      for (const [decision, cls, key] of [
        ['allow_once', 'accent', 'allow_once'],
        ['deny', 'danger', 'deny_btn'],
        ['allow_hour', '', 'allow_hour'],
        ['allow_session', '', 'allow_session'],
        ['allow_domain', '', 'allow_domain'],
      ] as const) {
        // A click meant for what was here a moment ago answers nothing.
        const answer = () => performance.now() - shownAt > 500 && onResolve(app.requestId, decision);
        btns.append(textButton(t(key), answer, cls));
      }
      box.append(btns);
      container.append(box);
    }
  }

  function renderSessions(
    container: HTMLElement,
    sessions: SessionView[],
    t: Translate,
    lang: string | undefined,
    handlers: SessionHandlers
  ) {
    container.replaceChildren();
    if (sessions.length === 0) {
      container.append(el('div', 'nsm-empty', t('no_sessions')));
      return;
    }
    for (const s of sessions) {
      const row = el('div', 'nsm-row');
      const avatar = el('span', 'nsm-avatar', (s.groupTitle || '?').trim().charAt(0).toUpperCase());
      avatar.setAttribute('aria-hidden', 'true');
      avatar.style.background = COLOR_MAP[s.groupColor] || COLOR_MAP.blue;

      const main = el('div', 'nsm-row-main');
      const name = el('span', 'nsm-row-title', s.groupTitle);
      name.title = s.sessionId;
      const waiting = s.status === 'waiting';
      const sub = el('span', `nsm-row-sub ${waiting ? 'nsm-attention' : ''}`.trim(), waiting ? t('session_waiting') : tabCountLabel(t, lang, s.tabCount ?? (s.tabs || []).length));
      main.append(name, sub);
      if (handlers.showTabs && Array.isArray(s.tabs)) {
        for (const tab of s.tabs) main.append(el('span', 'nsm-row-sub', tab.title || tab.url || 'about:blank'));
      }

      const keep = s.lifecycle === 'keep';
      const acts = el('div', 'nsm-row-actions');
      acts.append(
        iconButton('pin', keep ? t('unpin_title') : t('pin_title'), () => handlers.onPin(s.sessionId), keep ? 'active' : ''),
        iconButton('focus', t('focus_tab_title'), () => handlers.onFocus(s.sessionId)),
        iconButton('close', t('close_group_title'), () => handlers.onClose(s.sessionId), 'danger')
      );
      row.append(avatar, main, acts);
      container.append(row);
    }
  }

  return { COLOR_MAP, icon, el, iconButton, textButton, tabCountLabel, renderApprovals, renderSessions };
}

globalThis.NsmUiParts = createUiParts();
