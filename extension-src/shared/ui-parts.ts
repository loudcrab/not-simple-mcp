import { ANSWERS } from './answers.ts';
import { ClickGuard } from './click-guard.ts';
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

interface ListRow {
  title: string;
  sub?: string;
  subClass?: string;
  /** Shown over `sub`. */
  hint?: string;
  leading?: HTMLElement;
  trailing?: HTMLElement;
  actions?: HTMLElement[];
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

  /** A switch that acts at once; `name` is what a screen reader calls it. */
  function toggle(name: string, isOn: boolean, onChange: (isOn: boolean) => void) {
    const box = el('input');
    box.type = 'checkbox';
    box.checked = isOn;
    box.setAttribute('aria-label', name);
    box.addEventListener('change', () => onChange(box.checked));
    const label = el('label', 'nsm-switch');
    label.append(box, el('span', 'nsm-switch-track'));
    return label;
  }

  function listRow({ title, sub, subClass = '', hint, leading, trailing, actions = [] }: ListRow) {
    const row = el('div', 'nsm-row');
    if (leading) row.append(leading);
    const main = el('div', 'nsm-row-main');
    main.append(el('span', 'nsm-row-title', title));
    if (sub) {
      const line = el('span', `nsm-row-sub ${subClass}`.trim(), sub);
      if (hint) line.title = hint;
      main.append(line);
    }
    row.append(main);
    if (trailing) row.append(trailing);
    if (actions.length) {
      const acts = el('div', 'nsm-row-actions');
      acts.append(...actions);
      row.append(acts);
    }
    return row;
  }

  function tabCountLabel(t: Translate, lang: string | undefined, count: number) {
    const form = new Intl.PluralRules(lang || 'en').select(count);
    return t(`tabs_${form}`, { n: count });
  }

  /** Makes `now` look like `next` and keeps its elements. */
  function morph(now: Element, next: Element) {
    for (const { name } of [...now.attributes]) if (!next.hasAttribute(name)) now.removeAttribute(name);
    for (const { name, value } of [...next.attributes]) if (now.getAttribute(name) !== value) now.setAttribute(name, value);
    if (now instanceof HTMLInputElement) now.checked = (next as HTMLInputElement).checked;
    const known = [...now.childNodes];
    const wanted = [...next.childNodes];
    for (const [i, child] of wanted.entries()) {
      const old = known[i];
      if (!old) now.append(child);
      else if (old.nodeName !== child.nodeName) old.replaceWith(child);
      else if (child instanceof Element) morph(old as Element, child);
      else if (old.nodeValue !== child.nodeValue) old.nodeValue = child.nodeValue;
    }
    for (const extra of known.slice(wanted.length)) extra.remove();
  }

  /**
   * Fills a list that is drawn again every second or two. A row with a known key stays the same element with its first
   * listeners, or the redraw would take the focus and the click a person has begun. True when a row has come, gone or moved.
   */
  function renderRows(container: HTMLElement, rows: [key: string, row: HTMLElement][]): boolean {
    let changed = false;
    const keys = new Set(rows.map(([key]) => key));
    const known = new Map<string | undefined, HTMLElement>();
    for (const row of [...container.children] as HTMLElement[]) {
      if (keys.has(row.dataset.key ?? '')) known.set(row.dataset.key, row);
      else {
        row.remove();
        changed = true;
      }
    }
    let place = container.firstElementChild;
    for (const [key, fresh] of rows) {
      fresh.dataset.key = key;
      const row = known.get(key) ?? fresh;
      if (row !== fresh) morph(row, fresh);
      if (row === place) place = place.nextElementSibling;
      else {
        container.insertBefore(row, place);
        changed = true;
      }
    }
    return changed;
  }

  /** One for the page: what stands below the questions moves up under the pointer when the last of them goes. */
  const guard = new ClickGuard();

  function renderApprovals(
    container: HTMLElement,
    approvals: ApprovalView[],
    t: Translate,
    onResolve: (requestId: string, decision: ApprovalDecision) => void
  ) {
    const changed = renderRows(container, approvals.map((app) => {
      const box = el('div', `nsm-approval-card ${app.riskTier === 'sensitive' ? 'sensitive' : ''}`.trim());
      const title = t('approval_title', { agent: app.agentName, tool: app.toolName });
      box.role = 'group';
      box.ariaLabel = title;
      box.append(
        el('div', 'nsm-approval-title', title),
        el('div', 'nsm-row-sub', app.domain || ''),
        el('div', '', app.summary || '')
      );
      if (app.detailPreview) {
        const detail = el('pre', 'nsm-approval-preview', app.detailPreview);
        // It may be long, and the keys scroll what has the focus.
        Object.assign(detail, { tabIndex: 0, role: 'region', ariaLabel: app.summary || title });
        box.append(detail);
      }
      const btns = el('div', 'nsm-approval-btns');
      for (const [decision, cls, key] of ANSWERS) {
        btns.append(textButton(t(key), () => guard.counts() && onResolve(app.requestId, decision), cls));
      }
      const foot = el('div', 'nsm-approval-foot');
      foot.append(btns, el('p', 'nsm-approval-note', t('approval_timeout')));
      box.append(foot);
      return [app.requestId, box];
    }));
    if (changed) guard.changed();
  }

  function renderSessions(
    container: HTMLElement,
    sessions: SessionView[],
    t: Translate,
    lang: string | undefined,
    handlers: SessionHandlers
  ) {
    if (sessions.length === 0) return void renderRows(container, [['', el('div', 'nsm-empty', t('no_sessions'))]]);
    renderRows(container, sessions.map((s) => {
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
        iconButton('close', t('close_group_title'), () => guard.counts() && handlers.onClose(s.sessionId), 'danger')
      );
      row.append(avatar, main, acts);
      return [s.sessionId, row];
    }));
  }

  return { COLOR_MAP, guard, icon, el, iconButton, textButton, toggle, listRow, tabCountLabel, renderRows, renderApprovals, renderSessions };
}

globalThis.NsmUiParts = createUiParts();
