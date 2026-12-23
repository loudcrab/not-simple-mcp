// Not Simple MCP v2.3 — Closed Shadow DOM Visual Indicator, Per-Agent Color Accent,
// Phantom Cursor, 4-Button Risk Confirmation Card, Multi-Sticker Annotations & In-Tab Widgets
import type {
  AskPayload,
  ContentMessage,
  HandoffPayload,
  MockSwitcherPayload,
  PageMessage,
  PermissionPromptPayload,
  PickerResult,
  ProgressPayload,
  Sticker,
  StickerSessionResult,
} from '../shared/messages.ts';
import { redactText } from '../shared/sensitive.ts';

declare global {
  interface Window {
    __nsmVisualIndicatorInitialized?: boolean;
    webkitAudioContext?: typeof AudioContext;
  }
  interface WindowEventMap {
    'nsm-exfiltration-blocked': CustomEvent<{ destination?: string }>;
  }
}

type MessageOf<T extends PageMessage['type']> = Extract<PageMessage, { type: T }>;

(function () {
  if (window.__nsmVisualIndicatorInitialized) return;
  window.__nsmVisualIndicatorInitialized = true;

  const motion = globalThis.NsmCursorMotion;
  const i18n = globalThis.NsmI18n;

  function tr(key: string, vars?: Record<string, unknown>) {
    return i18n && typeof i18n.t === 'function' ? i18n.t(key, vars) : key;
  }

  function send(message: ContentMessage) {
    chrome.runtime.sendMessage(message).catch(() => {});
  }

  // Set by ensureShadowHost(); undefined until the first overlay is shown.
  let hostEl!: HTMLElement;
  let shadowRoot!: ShadowRoot;
  let glowBorder!: HTMLElement;
  let stopContainer!: HTMLElement;
  let cursorEl!: HTMLElement;
  let cursorBadge!: HTMLElement;
  let cursorArrow!: SVGPathElement;
  let permissionBanner!: HTMLElement;
  let askCard!: HTMLElement;
  let handoffBar!: HTMLElement;
  let mockDock!: HTMLElement;
  let progressCard!: HTMLElement;
  let tabAskBar!: HTMLElement;
  let tracePill!: HTMLButtonElement;
  let pickerOverlay!: HTMLElement;
  let stickerLayer!: HTMLElement;
  let animationsFrozen = false;
  let stopDockedTop = false;
  let batchStepLabel = '';

  const faviconState = {
    originalHref: null as string | null,
    linkEl: null as Element | null,
    createdLink: false,
    cspBlocked: false,
  };

  let isHiddenForScreenshot = false;
  let currentAccent = '#1d9bf0';
  let customStopLabel = '';

  let lastPermPayload: PermissionPromptPayload | null = null;
  let lastAskPayload: AskPayload | null = null;
  let lastHandoffPayload: HandoffPayload | null = null;
  let lastMockPayload: MockSwitcherPayload | null = null;
  let lastProgressPayload: ProgressPayload | null = null;
  let mockDockCollapsed = false;

  let cursorPos = {
    x: Math.round((window.innerWidth || 1280) * 0.5),
    y: Math.round((window.innerHeight || 800) * 0.5),
  };
  let animRafId: number | null = null;
  let audioCtx: AudioContext | null = null;
  let keepAliveSource: AudioBufferSourceNode | null = null;

  function applyAccentColor(hex: string) {
    if (!hex) return;
    currentAccent = hex;
    if (hostEl) hostEl.style.setProperty('--nsm-accent', hex);
    if (cursorArrow) cursorArrow.setAttribute('fill', hex);
  }

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  /** The name of a button that shows only a sign. */
  function nameIcon(btn: HTMLElement, name: string) {
    btn.title = name;
    btn.setAttribute('aria-label', name);
  }

  /** Moves the focus into a card; the returned function gives it back to the page. */
  function takeFocus(node: HTMLElement) {
    const before = document.activeElement as HTMLElement | null;
    node.focus({ preventScroll: true });
    return () => {
      if (document.activeElement === hostEl) before?.focus?.({ preventScroll: true });
    };
  }

  function ensureShadowHost() {
    if (hostEl && document.documentElement.contains(hostEl)) return;

    hostEl = document.createElement('div');
    hostEl.id = 'nsm-agent-shadow-host';
    hostEl.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:2147483646;border:0;margin:0;padding:0;transition:none !important;';
    hostEl.style.setProperty('--nsm-accent', currentAccent);
    shadowRoot = hostEl.attachShadow({ mode: 'closed' });
    // Shortcuts of the page would take the letters typed into a card.
    for (const type of ['keydown', 'keypress', 'keyup']) shadowRoot.addEventListener(type, (ev) => ev.stopPropagation());

    const style = document.createElement('style');
    style.textContent = `
      @keyframes nsm-ripple {
        0% { transform: translate(-50%, -50%) scale(0.3); opacity: 0.9; }
        100% { transform: translate(-50%, -50%) scale(2.3); opacity: 0; }
      }
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
      #nsm-agent-glow-border {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2147483644;
        opacity: 0;
        transition: opacity 150ms ease-out;
        box-shadow: inset 0 0 0 2px var(--nsm-accent, #1d9bf0);
      }
      #nsm-agent-glow-border.active { opacity: 1; }

      #nsm-stop-container {
        position: fixed;
        bottom: 16px;
        left: 50%;
        transform: translateX(-50%) translateY(90px);
        opacity: 0;
        visibility: hidden;
        pointer-events: none;
        z-index: 2147483646;
        transition: transform 200ms ease-out, opacity 150ms ease-out, visibility 150ms;
        display: flex;
        align-items: center;
        gap: 12px;
        background: #000000;
        border: 1px solid #2f3336;
        border-radius: 9999px;
        padding: 6px 6px 6px 16px;
        box-shadow: 0 0 15px rgba(255, 255, 255, 0.2), 0 0 3px 1px rgba(255, 255, 255, 0.15);
        color: #e7e9ea;
        font-size: 15px;
      }
      #nsm-stop-container.active {
        transform: translateX(-50%) translateY(0);
        opacity: 1;
        visibility: visible;
        pointer-events: auto;
      }
      #nsm-stop-container.dock-top {
        bottom: auto;
        top: 16px;
        transform: translateX(-50%) translateY(-90px);
      }
      #nsm-stop-container.dock-top.active {
        transform: translateX(-50%) translateY(0);
      }
      #nsm-tab-ask-bar {
        top: 16px;
        left: 50%;
        transform: translateX(-50%);
        width: 500px;
        max-width: calc(100vw - 32px);
        padding: 16px;
      }
      #nsm-tab-ask-bar.dock-bottom {
        top: auto;
        bottom: 16px;
      }
      #nsm-trace-pill {
        position: fixed;
        top: 12px;
        left: 12px;
        z-index: 2147483647;
        pointer-events: auto;
        background: #000000;
        border: 1px solid #2f3336;
        color: #e7e9ea;
        font-family: 'Cascadia Mono', ui-monospace, Consolas, monospace;
        font-size: 13px;
        padding: 4px 12px;
        border-radius: 9999px;
        cursor: pointer;
        display: none;
      }
      #nsm-trace-pill.visible { display: inline-flex; align-items: center; gap: 8px; }
      #nsm-picker-overlay {
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        pointer-events: auto;
        cursor: crosshair;
        display: none;
        background: rgba(0, 0, 0, 0.12);
      }
      #nsm-picker-overlay.visible { display: block; }
      .nsm-picker-banner {
        position: fixed;
        top: 16px;
        left: 50%;
        transform: translateX(-50%);
        background: #000000;
        border: 1px solid #2f3336;
        color: #e7e9ea;
        padding: 8px 16px;
        border-radius: 9999px;
        font-size: 15px;
        pointer-events: none;
        box-shadow: 0 0 15px rgba(255, 255, 255, 0.2), 0 0 3px 1px rgba(255, 255, 255, 0.15);
      }
      .nsm-picker-box {
        position: fixed;
        border: 2px solid var(--nsm-accent, #1d9bf0);
        background: color-mix(in srgb, var(--nsm-accent, #1d9bf0) 12%, transparent);
        pointer-events: none;
        border-radius: 4px;
        display: none;
      }
      .nsm-picker-tag {
        position: absolute;
        top: -24px;
        left: -2px;
        background: var(--nsm-accent, #1d9bf0);
        color: #ffffff;
        font-family: 'Cascadia Mono', ui-monospace, Consolas, monospace;
        font-size: 12px;
        padding: 2px 8px;
        border-radius: 4px;
        white-space: nowrap;
      }
      .nsm-status-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--nsm-accent, #1d9bf0);
      }
      .nsm-stop-btn {
        background: transparent;
        color: #f4212e;
        border: 1px solid #67070f;
        border-radius: 9999px;
        min-height: 32px;
        padding: 0 16px;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
        transition: background-color 150ms ease-out;
      }
      .nsm-stop-btn:hover { background: rgba(244, 33, 46, 0.1); }

      #nsm-phantom-cursor {
        position: fixed;
        top: 0; left: 0;
        width: 24px; height: 24px;
        pointer-events: none;
        z-index: 2147483647;
        opacity: 0;
        transition: opacity 150ms ease-out;
        will-change: transform;
        filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.5));
      }
      #nsm-phantom-cursor.visible { opacity: 1; }
      #nsm-cursor-badge {
        position: absolute;
        left: 20px; top: 16px;
        background: #000000;
        border: 1px solid #2f3336;
        color: #e7e9ea;
        font-size: 13px;
        padding: 2px 8px;
        border-radius: 9999px;
        white-space: nowrap;
      }
      .nsm-click-ripple {
        position: fixed;
        width: 26px; height: 26px;
        border-radius: 50%;
        border: 2px solid var(--nsm-accent, #1d9bf0);
        pointer-events: none;
        z-index: 2147483646;
        animation: nsm-ripple 0.46s ease-out forwards;
      }

      .nsm-panel {
        position: fixed;
        background: #000000;
        border: 1px solid #2f3336;
        border-radius: 16px;
        color: #e7e9ea;
        font-size: 15px;
        line-height: 20px;
        box-shadow: 0 0 15px rgba(255, 255, 255, 0.2), 0 0 3px 1px rgba(255, 255, 255, 0.15);
        pointer-events: auto;
        z-index: 2147483647;
        display: none;
      }
      .nsm-panel.visible { display: block; }
      .nsm-panel-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 8px;
      }
      .nsm-panel-brand {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .nsm-panel-title {
        font-size: 17px;
        line-height: 20px;
        font-weight: 700;
        color: #e7e9ea;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .nsm-badge {
        font-size: 13px;
        font-weight: 500;
        padding: 2px 8px;
        border-radius: 9999px;
        border: 1px solid #2f3336;
        background: transparent;
        color: #71767b;
        white-space: nowrap;
      }
      .nsm-badge.warn { border-color: #ffd400; color: #ffd400; }
      .nsm-badge.danger { border-color: #67070f; color: #f4212e; }
      .nsm-badge.accent { border-color: #1d9bf0; color: #1d9bf0; }
      .nsm-badge.ok { border-color: #00ba7c; color: #00ba7c; }
      .nsm-desc {
        font-size: 15px;
        color: #71767b;
        line-height: 20px;
        margin-bottom: 12px;
      }
      .nsm-btn-ui {
        min-height: 32px;
        padding: 0 16px;
        border-radius: 9999px;
        border: 1px solid #536471;
        background: transparent;
        color: #eff3f4;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
        transition: background-color 150ms ease-out;
      }
      .nsm-btn-ui:hover { background: rgba(239, 243, 244, 0.1); }
      .nsm-btn-ui.primary {
        background: #eff3f4;
        color: #0f1419;
        border-color: #eff3f4;
      }
      .nsm-btn-ui.primary:hover { background: #d7dbdc; }
      .nsm-btn-ui.accent {
        background: var(--nsm-accent, #1d9bf0);
        border-color: var(--nsm-accent, #1d9bf0);
        color: #ffffff;
      }
      .nsm-btn-ui.accent:hover { filter: brightness(0.92); }
      .nsm-btn-ui.danger { border-color: #67070f; color: #f4212e; }
      .nsm-btn-ui.danger:hover { background: rgba(244, 33, 46, 0.1); }
      .nsm-btn-ui.ok { border-color: #00ba7c; color: #00ba7c; }
      .nsm-mini-icon-btn {
        width: 32px; height: 32px;
        border-radius: 50%;
        border: none;
        background: transparent;
        color: #71767b;
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: background-color 150ms ease-out;
      }
      .nsm-mini-icon-btn:hover { color: #e7e9ea; background: rgba(239, 243, 244, 0.1); }

      #nsm-permission-banner {
        top: 16px;
        right: 16px;
        width: 400px;
        max-width: calc(100vw - 32px);
        padding: 16px;
      }
      #nsm-permission-banner.sensitive { border-color: #67070f; }
      .nsm-perm-preview {
        border: 1px solid #2f3336;
        border-radius: 16px;
        padding: 12px;
        font-family: 'Cascadia Mono', ui-monospace, Consolas, monospace;
        font-size: 13px;
        line-height: 18px;
        color: #e7e9ea;
        max-height: 96px;
        overflow: auto;
        white-space: pre-wrap;
        word-break: break-word;
        margin-bottom: 12px;
        display: none;
      }
      .nsm-perm-actions {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }

      .nsm-perm-actions > :last-child:nth-child(odd) {
        grid-column: 1 / -1;
      }

      #nsm-ui-ask {
        width: 440px;
        max-width: calc(100vw - 32px);
        max-height: calc(100vh - 48px);
        overflow: auto;
        padding: 16px;
      }
      #nsm-ui-ask.pos-center {
        top: 50%; left: 50%;
        transform: translate(-50%, -50%);
      }
      #nsm-ui-ask.pos-top-right { top: 16px; right: 16px; }
      #nsm-ui-ask.pos-bottom-right { bottom: 64px; right: 16px; }
      #nsm-ui-ask:focus { outline: none; }
      .nsm-field { margin-bottom: 12px; }
      .nsm-field-error { font-size: 13px; color: #f4212e; margin-top: 4px; }
      .nsm-field-label {
        display: block;
        font-size: 13px;
        color: #71767b;
        margin-bottom: 4px;
      }
      .nsm-field-input, .nsm-field-select, .nsm-field-textarea {
        width: 100%;
        min-height: 40px;
        background: transparent;
        color: #e7e9ea;
        border: 1px solid #536471;
        border-radius: 4px;
        padding: 8px 12px;
        font-size: 15px;
        outline: none;
      }
      .nsm-field-input:focus, .nsm-field-select:focus, .nsm-field-textarea:focus {
        border-color: var(--nsm-accent, #1d9bf0);
        box-shadow: 0 0 0 1px var(--nsm-accent, #1d9bf0);
      }
      .nsm-field-select option { background: #000000; }
      .nsm-choice-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .nsm-radio-list {
        display: flex;
        flex-direction: column;
      }
      .nsm-radio-opt {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px 0;
        border-bottom: 1px solid #2f3336;
        font-size: 15px;
        cursor: pointer;
      }
      .nsm-radio-opt:last-child { border-bottom: none; }
      .nsm-ask-footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 12px;
        padding-top: 12px;
        border-top: 1px solid #2f3336;
      }

      #nsm-ui-handoff {
        top: 16px;
        left: 50%;
        transform: translateX(-50%);
        width: 520px;
        max-width: calc(100vw - 32px);
        padding: 16px;
      }
      .nsm-handoff-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .nsm-handoff-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }

      #nsm-ui-mock {
        bottom: 16px;
        right: 16px;
        width: 320px;
        max-width: calc(100vw - 32px);
        padding: 16px;
      }
      .nsm-mock-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin: 8px 0;
      }
      .nsm-mock-chip {
        min-height: 32px;
        padding: 0 14px;
        border-radius: 9999px;
        border: 1px solid #536471;
        background: transparent;
        color: #eff3f4;
        font-size: 14px;
        cursor: pointer;
        transition: background-color 150ms ease-out;
      }
      .nsm-mock-chip:hover { background: rgba(239, 243, 244, 0.1); }
      .nsm-mock-chip.active {
        background: #eff3f4;
        border-color: #eff3f4;
        color: #0f1419;
        font-weight: 700;
      }
      .nsm-mock-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-top: 8px;
        font-size: 13px;
        color: #71767b;
      }

      #nsm-ui-progress {
        bottom: 16px;
        left: 16px;
        width: 300px;
        max-width: calc(100vw - 32px);
        padding: 16px;
      }
      .nsm-prog-steps {
        margin: 8px 0;
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-height: 160px;
        overflow: auto;
      }
      .nsm-prog-step {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 15px;
        color: #71767b;
      }
      .nsm-prog-step.in_progress { color: #e7e9ea; font-weight: 700; }
      .nsm-prog-step.done { color: #e7e9ea; }
      .nsm-prog-step.error { color: #f4212e; }
      .nsm-prog-dot {
        width: 8px; height: 8px;
        border-radius: 50%;
        background: #536471;
        flex-shrink: 0;
      }
      .nsm-prog-step.in_progress .nsm-prog-dot { background: var(--nsm-accent, #1d9bf0); }
      .nsm-prog-step.done .nsm-prog-dot { background: #00ba7c; }
      .nsm-prog-step.error .nsm-prog-dot { background: #f4212e; }
      .nsm-prog-actions {
        display: flex;
        gap: 8px;
        margin-top: 12px;
      }
      .nsm-prog-actions .nsm-btn-ui { flex: 1; padding: 0 8px; }
    `;

    glowBorder = el('div');
    glowBorder.id = 'nsm-agent-glow-border';

    stopContainer = el('div');
    stopContainer.id = 'nsm-stop-container';
    stopContainer.setAttribute('role', 'group');
    stopContainer.setAttribute('aria-labelledby', 'nsm-status-label');
    const dot = el('span', 'nsm-status-dot');
    const lbl = el('span', '', tr('page_stop_default'));
    lbl.id = 'nsm-status-label';
    const moveBtn = el('button', 'nsm-mini-icon-btn', '↑');
    moveBtn.id = 'nsm-stop-move-btn';
    nameIcon(moveBtn, tr('page_move_top'));
    moveBtn.addEventListener('click', () => {
      stopDockedTop = !stopDockedTop;
      stopContainer.classList.toggle('dock-top', stopDockedTop);
      moveBtn.textContent = stopDockedTop ? '↓' : '↑';
      nameIcon(moveBtn, stopDockedTop ? tr('page_move_bottom') : tr('page_move_top'));
    });
    const stopBtn = el('button', 'nsm-stop-btn', tr('page_stop_btn'));
    stopBtn.id = 'nsm-stop-btn';
    stopBtn.addEventListener('click', () => {
      send({ type: 'STOP_AGENT_FROM_PAGE' });
      hideIndicators();
    });
    stopContainer.append(dot, lbl, moveBtn, stopBtn);

    cursorEl = el('div');
    cursorEl.id = 'nsm-phantom-cursor';
    const cursorSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    cursorSvg.setAttribute('width', '22');
    cursorSvg.setAttribute('height', '22');
    cursorSvg.setAttribute('viewBox', '0 0 24 24');
    cursorSvg.setAttribute('fill', 'none');
    cursorArrow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    cursorArrow.setAttribute('id', 'nsm-cursor-arrow');
    cursorArrow.setAttribute('d', 'M4 3L19 10.5L11.5 13L9 20.5L4 3Z');
    cursorArrow.setAttribute('fill', '#1d9bf0');
    cursorArrow.setAttribute('stroke', '#09090B');
    cursorArrow.setAttribute('stroke-width', '2');
    cursorArrow.setAttribute('stroke-linejoin', 'round');
    cursorSvg.appendChild(cursorArrow);
    cursorBadge = el('div', '', 'Not Simple MCP');
    cursorBadge.id = 'nsm-cursor-badge';
    cursorEl.append(cursorSvg, cursorBadge);

    permissionBanner = el('div', 'nsm-panel');
    permissionBanner.id = 'nsm-permission-banner';
    permissionBanner.setAttribute('role', 'alertdialog');

    askCard = el('div', 'nsm-panel pos-center');
    askCard.id = 'nsm-ui-ask';
    askCard.setAttribute('role', 'dialog');
    askCard.tabIndex = -1;

    handoffBar = el('div', 'nsm-panel');
    handoffBar.id = 'nsm-ui-handoff';
    handoffBar.setAttribute('role', 'alertdialog');

    mockDock = el('div', 'nsm-panel');
    mockDock.id = 'nsm-ui-mock';
    mockDock.setAttribute('role', 'region');

    progressCard = el('div', 'nsm-panel');
    progressCard.id = 'nsm-ui-progress';
    progressCard.setAttribute('role', 'region');

    tabAskBar = el('div', 'nsm-panel');
    tabAskBar.id = 'nsm-tab-ask-bar';
    tabAskBar.setAttribute('role', 'alertdialog');
    // Read aloud when they appear: they do not take the focus, a key meant for the page must not answer them.
    for (const panel of [permissionBanner, handoffBar, tabAskBar]) panel.setAttribute('aria-live', 'assertive');

    tracePill = el('button', '');
    tracePill.id = 'nsm-trace-pill';
    tracePill.type = 'button';
    tracePill.title = tr('page_trace_title');
    tracePill.addEventListener('click', () => {
      send({ type: 'UI_DOWNLOAD_TRACE_FROM_PILL' });
    });

    pickerOverlay = el('div', '');
    pickerOverlay.id = 'nsm-picker-overlay';

    stickerLayer = el('div', '');
    stickerLayer.id = 'nsm-sticker-layer';
    stickerLayer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';

    shadowRoot.append(
      style,
      glowBorder,
      stopContainer,
      cursorEl,
      permissionBanner,
      askCard,
      handoffBar,
      mockDock,
      progressCard,
      tabAskBar,
      tracePill,
      pickerOverlay,
      stickerLayer
    );

    (document.documentElement || document.body).appendChild(hostEl);
    updateCursorTransform(cursorPos.x, cursorPos.y, 0);
  }

  function renderPermissionBanner(msg: PermissionPromptPayload) {
    lastPermPayload = msg;
    ensureShadowHost();
    permissionBanner.replaceChildren();

    const isSensitive = msg.riskTier === 'sensitive';
    permissionBanner.classList.toggle('sensitive', isSensitive);

    const head = el('div', 'nsm-panel-head');
    const title = el('div', 'nsm-panel-title', `${msg.agentName || 'Agent'} · ${msg.toolName || 'tool'}`);
    permissionBanner.setAttribute('aria-label', title.textContent || '');
    const badge = el(
      'span',
      `nsm-badge ${isSensitive ? 'danger' : 'warn'}`,
      isSensitive ? tr('risk_high') : tr('risk_confirm')
    );
    head.append(title, badge);

    const desc = el(
      'div',
      'nsm-desc',
      msg.summary || tr('page_perm_default_desc', { tool: msg.toolName, domain: msg.domain || location.hostname })
    );
    permissionBanner.append(head, desc);

    if (msg.detailPreview) {
      const pre = el('pre', 'nsm-perm-preview', msg.detailPreview);
      pre.style.display = 'block';
      permissionBanner.append(pre);
    }

    const actions = el('div', 'nsm-perm-actions');
    const btns = [
      ['allow_once', 'accent', tr('allow_once')],
      ['allow_hour', '', tr('allow_hour')],
      ['allow_session', '', tr('allow_session')],
      ['allow_domain', '', tr('allow_domain')],
      ['deny', 'danger', tr('deny_btn')],
    ] as const;
    for (const [dec, cls, text] of btns) {
      const b = el('button', `nsm-btn-ui ${cls}`, text);
      b.addEventListener('click', (e) => {
        if (!e.isTrusted) return;
        permissionBanner.classList.remove('visible');
        lastPermPayload = null;
        send({ type: 'PERMISSION_PROMPT_RESPONSE', requestId: msg.requestId, decision: dec });
      });
      actions.append(b);
    }
    permissionBanner.append(actions);
    permissionBanner.classList.add('visible');
  }

  const isEmptyAnswer = (value: unknown) =>
    value === undefined || value === false || (Array.isArray(value) ? value.length === 0 : String(value).trim() === '');

  let releaseAskFocus = () => {};

  function closeAskCard() {
    releaseAskFocus();
    askCard.classList.remove('visible');
    lastAskPayload = null;
  }

  function renderAskCard(msg: AskPayload) {
    lastAskPayload = msg;
    ensureShadowHost();
    if (msg.accentColor) applyAccentColor(msg.accentColor);
    askCard.replaceChildren();
    askCard.className = `nsm-panel visible pos-${msg.position || 'center'}`;

    const head = el('div', 'nsm-panel-head');
    const brand = el('div', 'nsm-panel-brand');
    const badge = el('span', 'nsm-badge accent', msg.agentName || 'Agent');
    const title = el('div', 'nsm-panel-title', msg.title || tr('page_ask_title'));
    askCard.setAttribute('aria-label', title.textContent || '');
    brand.append(badge, title);
    const closeBtn = el('button', 'nsm-mini-icon-btn', '×');
    nameIcon(closeBtn, msg.cancelLabel || tr('page_ask_cancel'));
    closeBtn.addEventListener('click', () => {
      closeAskCard();
      send({ type: 'TAB_UI_RESPONSE', requestId: msg.requestId, payload: { status: 'cancelled', values: {} } });
    });
    head.append(brand, closeBtn);
    askCard.append(head);

    if (msg.description) {
      askCard.append(el('div', 'nsm-desc', msg.description));
    }

    const values: Record<string, unknown> = {};
    const fields = Array.isArray(msg.fields) ? msg.fields : [];
    const hasOnlyButtons = fields.length > 0 && fields.every((f) => f.type === 'buttons');

    const wraps = new Map<string, HTMLElement>();
    const submit = (btnValue?: string) => {
      askCard.querySelector('.nsm-field-error')?.remove();
      const missing = wraps.get(fields.find((f) => f.required && isEmptyAnswer(values[f.id]))?.id ?? '');
      if (missing) {
        const error = el('div', 'nsm-field-error', tr('page_ask_required'));
        error.setAttribute('role', 'alert');
        missing.append(error);
        missing.querySelector<HTMLElement>('input, select, textarea, button')?.focus();
        return;
      }
      closeAskCard();
      send({
        type: 'TAB_UI_RESPONSE',
        requestId: msg.requestId,
        payload: { status: 'submitted', button: btnValue, values },
      });
    };

    for (const [index, f] of fields.entries()) {
      const wrap = el('div', 'nsm-field');
      wraps.set(f.id, wrap);
      const marked = f.required ? `${f.label} *` : f.label;
      const isGroup = f.type === 'buttons' || f.type === 'radio' || (f.type === 'checkbox' && f.options?.length > 0);
      if (f.label && (isGroup || f.type !== 'checkbox')) {
        const label = el('label', 'nsm-field-label', marked);
        if (!isGroup) label.htmlFor = `nsm-field-${index}`;
        wrap.append(label);
      }
      if (isGroup) {
        wrap.setAttribute('role', f.type === 'radio' ? 'radiogroup' : 'group');
        wrap.setAttribute('aria-label', f.label);
      }

      if (f.type === 'buttons') {
        const grid = el('div', 'nsm-choice-grid');
        for (const opt of f.options || []) {
          const btn = el('button', 'nsm-btn-ui primary', opt.label);
          btn.addEventListener('click', () => {
            values[f.id] = opt.value;
            submit(opt.value);
          });
          grid.append(btn);
        }
        wrap.append(grid);
      } else if (f.type === 'radio') {
        const list = el('div', 'nsm-radio-list');
        values[f.id] = f.defaultValue || (f.options?.[0]?.value ?? '');
        for (const opt of f.options || []) {
          const row = el('label', 'nsm-radio-opt');
          const inp = document.createElement('input');
          inp.type = 'radio';
          inp.name = `nsm_r_${f.id}`;
          inp.value = opt.value;
          inp.checked = values[f.id] === opt.value;
          inp.addEventListener('change', () => {
            if (inp.checked) values[f.id] = opt.value;
          });
          row.append(inp, el('span', '', opt.label));
          list.append(row);
        }
        wrap.append(list);
      } else if (f.type === 'checkbox') {
        if (Array.isArray(f.options) && f.options.length > 0) {
          const selected = new Set<unknown>(Array.isArray(f.defaultValue) ? f.defaultValue : []);
          values[f.id] = Array.from(selected);
          const list = el('div', 'nsm-radio-list');
          for (const opt of f.options) {
            const row = el('label', 'nsm-radio-opt');
            const inp = document.createElement('input');
            inp.type = 'checkbox';
            inp.checked = selected.has(opt.value);
            inp.addEventListener('change', () => {
              if (inp.checked) selected.add(opt.value);
              else selected.delete(opt.value);
              values[f.id] = Array.from(selected);
            });
            row.append(inp, el('span', '', opt.label));
            list.append(row);
          }
          wrap.append(list);
        } else {
          values[f.id] = Boolean(f.defaultValue);
          const row = el('label', 'nsm-radio-opt');
          const inp = document.createElement('input');
          inp.type = 'checkbox';
          inp.checked = Boolean(f.defaultValue);
          inp.addEventListener('change', () => {
            values[f.id] = inp.checked;
          });
          row.append(inp, el('span', '', marked));
          wrap.append(row);
        }
      } else if (f.type === 'select') {
        const sel = el('select', 'nsm-field-select');
        for (const opt of f.options || []) {
          const o = document.createElement('option');
          o.value = opt.value;
          o.textContent = opt.label;
          sel.append(o);
        }
        values[f.id] = f.defaultValue || (f.options?.[0]?.value ?? '');
        sel.value = String(values[f.id]);
        sel.addEventListener('change', () => {
          values[f.id] = sel.value;
        });
        wrap.append(sel);
      } else if (f.type === 'textarea') {
        const ta = el('textarea', 'nsm-field-textarea');
        ta.rows = 3;
        ta.placeholder = f.placeholder || '';
        values[f.id] = f.defaultValue !== undefined ? String(f.defaultValue) : '';
        ta.value = String(values[f.id]);
        ta.addEventListener('input', () => {
          values[f.id] = ta.value;
        });
        wrap.append(ta);
      } else {
        const inp = el('input', 'nsm-field-input');
        inp.type = f.type === 'number' ? 'number' : 'text';
        inp.placeholder = f.placeholder || '';
        values[f.id] = f.defaultValue !== undefined ? f.defaultValue : '';
        inp.value = String(values[f.id]);
        inp.addEventListener('input', () => {
          values[f.id] = f.type === 'number' && inp.value !== '' ? Number(inp.value) : inp.value;
        });
        wrap.append(inp);
      }
      const control = isGroup ? null : wrap.querySelector<HTMLInputElement>('input, select, textarea');
      if (control) {
        control.id = `nsm-field-${index}`;
        control.required = Boolean(f.required);
      }
      askCard.append(wrap);
    }

    const footer = el('div', 'nsm-ask-footer');
    const cancelBtn = el('button', 'nsm-btn-ui', msg.cancelLabel || tr('page_ask_cancel'));
    cancelBtn.addEventListener('click', () => {
      closeAskCard();
      send({ type: 'TAB_UI_RESPONSE', requestId: msg.requestId, payload: { status: 'cancelled', values } });
    });
    footer.append(cancelBtn);

    if (!hasOnlyButtons) {
      const subBtn = el('button', 'nsm-btn-ui primary', msg.submitLabel || tr('page_ask_submit'));
      subBtn.addEventListener('click', () => submit(undefined));
      footer.append(subBtn);
    }
    askCard.append(footer);
    releaseAskFocus = takeFocus(askCard);
  }

  function renderHandoffBar(msg: HandoffPayload) {
    lastHandoffPayload = msg;
    ensureShadowHost();
    if (msg.accentColor) applyAccentColor(msg.accentColor);
    handoffBar.replaceChildren();
    handoffBar.className = 'nsm-panel visible';

    const row = el('div', 'nsm-handoff-row');
    const info = el('div');
    const head = el('div', 'nsm-panel-brand');
    head.style.marginBottom = '4px';
    head.append(
      el('span', 'nsm-badge accent', tr('page_handoff_badge')),
      el('span', 'nsm-panel-title', msg.title || tr('page_handoff_default_title'))
    );
    handoffBar.setAttribute('aria-label', msg.title || tr('page_handoff_default_title'));
    const desc = el('div', 'nsm-desc', msg.instructions || tr('page_handoff_default_desc'));
    desc.style.marginBottom = '0';
    info.append(head, desc);

    const actions = el('div', 'nsm-handoff-actions');
    const contBtn = el('button', 'nsm-btn-ui primary', msg.continueLabel || tr('page_handoff_continue'));
    contBtn.addEventListener('click', () => {
      handoffBar.classList.remove('visible');
      lastHandoffPayload = null;
      send({ type: 'TAB_UI_RESPONSE', requestId: msg.requestId, payload: { status: 'continued' } });
    });
    const cancelBtn = el('button', 'nsm-btn-ui danger', msg.cancelLabel || tr('page_handoff_cancel'));
    cancelBtn.addEventListener('click', () => {
      handoffBar.classList.remove('visible');
      lastHandoffPayload = null;
      send({ type: 'TAB_UI_RESPONSE', requestId: msg.requestId, payload: { status: 'cancelled' } });
    });
    actions.append(contBtn, cancelBtn);
    row.append(info, actions);
    handoffBar.append(row);
  }

  function renderMockDock(msg: MockSwitcherPayload) {
    lastMockPayload = msg;
    ensureShadowHost();
    if (msg.accentColor) applyAccentColor(msg.accentColor);
    mockDock.replaceChildren();
    mockDock.className = 'nsm-panel visible';

    const head = el('div', 'nsm-panel-head');
    const brand = el('div', 'nsm-panel-brand');
    const countText =
      msg.activeRoutesCount > 0
        ? tr('page_mock_routes_active', { count: msg.activeRoutesCount })
        : tr('page_mock_live');
    const statusBadge = el('span', `nsm-badge ${msg.activeRoutesCount > 0 ? 'accent' : 'ok'}`, countText);
    brand.append(el('span', 'nsm-panel-title', msg.title || tr('page_mock_title')), statusBadge);
    mockDock.setAttribute('aria-label', msg.title || tr('page_mock_title'));

    const winBtns = el('div');
    winBtns.style.display = 'flex';
    winBtns.style.gap = '4px';
    const minBtn = el('button', 'nsm-mini-icon-btn', mockDockCollapsed ? '+' : '−');
    nameIcon(minBtn, mockDockCollapsed ? tr('page_expand') : tr('page_collapse'));
    minBtn.addEventListener('click', () => {
      mockDockCollapsed = !mockDockCollapsed;
      if (lastMockPayload) renderMockDock(lastMockPayload);
    });
    const closeBtn = el('button', 'nsm-mini-icon-btn', '×');
    nameIcon(closeBtn, tr('page_close'));
    closeBtn.addEventListener('click', () => {
      mockDock.classList.remove('visible');
      lastMockPayload = null;
      send({ type: 'TAB_UI_DISMISS_FROM_PAGE', target: 'mock_switcher' });
    });
    winBtns.append(minBtn, closeBtn);
    head.append(brand, winBtns);
    mockDock.append(head);

    if (mockDockCollapsed) return;

    let autoReload = Boolean(msg.autoReload);
    const chips = el('div', 'nsm-mock-chips');
    for (const p of msg.presets || []) {
      const chip = el('button', `nsm-mock-chip ${p.id === msg.activePresetId ? 'active' : ''}`, p.label);
      if (p.description) chip.title = p.description;
      chip.setAttribute('aria-pressed', String(p.id === msg.activePresetId));
      chip.addEventListener('click', () => {
        send({ type: 'TAB_UI_APPLY_MOCK_PRESET', presetId: p.id, autoReload });
      });
      chips.append(chip);
    }
    mockDock.append(chips);

    const footer = el('div', 'nsm-mock-footer');
    const reloadLbl = el('label');
    reloadLbl.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer;';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = autoReload;
    chk.addEventListener('change', () => {
      autoReload = chk.checked;
      if (lastMockPayload) lastMockPayload.autoReload = autoReload;
    });
    reloadLbl.append(chk, el('span', '', tr('page_mock_reload')));
    footer.append(reloadLbl);

    const { requestId } = msg;
    if (msg.blocking && requestId) {
      const cont = el('button', 'nsm-btn-ui primary', tr('page_mock_continue'));
      cont.style.height = '25px';
      cont.style.fontSize = '11px';
      cont.addEventListener('click', () => {
        send({ type: 'TAB_UI_RESPONSE', requestId, payload: { status: 'submitted' } });
      });
      footer.append(cont);
    }
    mockDock.append(footer);
  }

  function renderProgressCard(msg: ProgressPayload) {
    lastProgressPayload = msg;
    ensureShadowHost();
    if (msg.accentColor) applyAccentColor(msg.accentColor);
    progressCard.replaceChildren();
    progressCard.className = 'nsm-panel visible';
    const title = msg.title || tr('page_prog_title');
    progressCard.setAttribute('aria-label', title);

    const head = el('div', 'nsm-panel-head');
    const brand = el('div', 'nsm-panel-brand');
    brand.append(
      el('span', 'nsm-panel-title', title),
      msg.paused
        ? el('span', 'nsm-badge warn', tr('page_prog_paused_badge'))
        : el('span', 'nsm-badge accent', msg.agentName || 'Agent')
    );
    const closeBtn = el('button', 'nsm-mini-icon-btn', '×');
    nameIcon(closeBtn, tr('page_close'));
    closeBtn.addEventListener('click', () => {
      progressCard.classList.remove('visible');
      lastProgressPayload = null;
      send({ type: 'TAB_UI_DISMISS_FROM_PAGE', target: 'progress' });
    });
    head.append(brand, closeBtn);
    progressCard.append(head);

    if (msg.message) {
      const desc = el('div', 'nsm-desc', msg.message);
      desc.style.marginBottom = '6px';
      progressCard.append(desc);
    }

    if (Array.isArray(msg.steps) && msg.steps.length > 0) {
      const list = el('div', 'nsm-prog-steps');
      for (const s of msg.steps) {
        const row = el('div', `nsm-prog-step ${s.status || 'pending'}`);
        const dot = el('span', 'nsm-prog-dot');
        dot.setAttribute('role', 'img');
        dot.setAttribute('aria-label', tr(`page_step_${s.status || 'pending'}`));
        row.append(dot, el('span', '', s.title));
        list.append(row);
      }
      progressCard.append(list);
    }

    const actions = el('div', 'nsm-prog-actions');
    if (msg.allowPause !== false) {
      const pBtn = el('button', 'nsm-btn-ui', msg.paused ? tr('page_prog_resume') : tr('page_prog_pause'));
      pBtn.addEventListener('click', () => {
        send({ type: 'TAB_UI_PROGRESS_ACTION', action: msg.paused ? 'resume' : 'pause' });
      });
      actions.append(pBtn);
    }
    if (msg.allowSkip !== false) {
      const sBtn = el('button', 'nsm-btn-ui', tr('page_prog_skip'));
      sBtn.addEventListener('click', () => {
        send({ type: 'TAB_UI_PROGRESS_ACTION', action: 'skip' });
      });
      actions.append(sBtn);
    }
    if (msg.allowCancel !== false) {
      const cBtn = el('button', 'nsm-btn-ui danger', tr('page_prog_cancel'));
      cBtn.addEventListener('click', () => {
        send({ type: 'TAB_UI_PROGRESS_ACTION', action: 'cancel' });
      });
      actions.append(cBtn);
    }
    if (actions.childNodes.length > 0) progressCard.append(actions);
  }

  function refreshLocalizedLabels() {
    if (stopContainer) {
      const lbl = stopContainer.querySelector('#nsm-status-label');
      const btn = stopContainer.querySelector('#nsm-stop-btn');
      if (lbl && !customStopLabel) lbl.textContent = tr('page_stop_default');
      if (btn) btn.textContent = tr('page_stop_btn');
      const move = stopContainer.querySelector<HTMLElement>('#nsm-stop-move-btn');
      if (move) nameIcon(move, stopDockedTop ? tr('page_move_bottom') : tr('page_move_top'));
    }
    if (lastPermPayload && permissionBanner?.classList.contains('visible')) {
      renderPermissionBanner(lastPermPayload);
    }
    if (lastAskPayload && askCard?.classList.contains('visible')) renderAskCard(lastAskPayload);
    if (lastHandoffPayload && handoffBar?.classList.contains('visible')) renderHandoffBar(lastHandoffPayload);
    if (lastMockPayload && mockDock?.classList.contains('visible')) renderMockDock(lastMockPayload);
    if (lastProgressPayload && progressCard?.classList.contains('visible')) renderProgressCard(lastProgressPayload);
  }

  if (i18n?.init) {
    i18n.init(() => refreshLocalizedLabels());
  }

  function updateCursorTransform(x: number, y: number, angle = 0) {
    if (!cursorEl) return;
    cursorEl.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) rotate(${angle.toFixed(2)}deg)`;
  }

  function spawnRipple(x: number, y: number, color = currentAccent) {
    ensureShadowHost();
    if (isHiddenForScreenshot) return;
    const ripple = el('div', 'nsm-click-ripple');
    ripple.style.left = `${Math.round(x)}px`;
    ripple.style.top = `${Math.round(y)}px`;
    ripple.style.borderColor = color;
    shadowRoot.appendChild(ripple);
    setTimeout(() => ripple.remove(), 500);
  }

  function animateCursorTo(
    targetX: number,
    targetY: number,
    opts: { label?: string; agentName?: string; isDrag?: boolean } = {}
  ): Promise<void> {
    ensureShadowHost();
    if (!isHiddenForScreenshot) cursorEl.classList.add('visible');
    if (opts.label && cursorBadge) {
      const prefix = batchStepLabel ? `[${batchStepLabel}] ` : '';
      const core = opts.agentName ? `${opts.agentName} · ${opts.label}` : opts.label;
      cursorBadge.textContent = `${prefix}${core}`;
    }

    if (animRafId) {
      cancelAnimationFrame(animRafId);
      animRafId = null;
    }

    // A hidden tab gets no animation frames.
    if (!motion || document.hidden) {
      cursorPos = { x: targetX, y: targetY };
      updateCursorTransform(targetX, targetY, 0);
      return Promise.resolve();
    }

    const traj = motion.buildTrajectory(cursorPos, { x: targetX, y: targetY }, opts);
    if (traj.duration <= 0) {
      cursorPos = { x: targetX, y: targetY };
      updateCursorTransform(targetX, targetY, 0);
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      const startTime = performance.now();
      function step(now: number) {
        const t = Math.min(1, (now - startTime) / traj.duration);
        const sample = traj.sample(t);
        cursorPos = { x: sample.x, y: sample.y };
        updateCursorTransform(sample.x, sample.y, sample.angle);
        if (t < 1) animRafId = requestAnimationFrame(step);
        else {
          animRafId = null;
          resolve();
        }
      }
      animRafId = requestAnimationFrame(step);
    });
  }

  function startAudioKeepalive() {
    try {
      if (!audioCtx) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return;
        audioCtx = new AudioContextClass();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      if (!keepAliveSource) {
        const buf = audioCtx.createBuffer(1, audioCtx.sampleRate, audioCtx.sampleRate);
        const src = audioCtx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const gain = audioCtx.createGain();
        gain.gain.value = 0.0001;
        src.connect(gain);
        gain.connect(audioCtx.destination);
        src.start();
        keepAliveSource = src;
      }
    } catch {}
  }

  function stopAudioKeepalive() {
    try {
      if (keepAliveSource) {
        keepAliveSource.stop();
        keepAliveSource.disconnect();
        keepAliveSource = null;
      }
      if (audioCtx) {
        const ctxToClose = audioCtx;
        audioCtx = null;
        Promise.resolve(ctxToClose.close()).catch(() => {});
      }
    } catch {}
  }

  function updateTabFavicon(accentColor: string) {
    if (faviconState.cspBlocked || !document.head) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 32;
      canvas.height = 32;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = '#09090B';
      ctx.beginPath();
      ctx.roundRect(2, 2, 28, 28, 8);
      ctx.fill();

      ctx.strokeStyle = accentColor || '#1d9bf0';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.fillStyle = accentColor || '#1d9bf0';
      ctx.beginPath();
      ctx.arc(16, 16, 7, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(16, 16, 2.6, 0, Math.PI * 2);
      ctx.fill();

      const dataUrl = canvas.toDataURL('image/png');
      const link = faviconState.linkEl || document.querySelector('link[rel*="icon"]');
      if (link) {
        if (faviconState.originalHref === null) {
          faviconState.originalHref = link.getAttribute('href') || '';
        }
        faviconState.linkEl = link;
        link.setAttribute('href', dataUrl);
      } else {
        const created = document.createElement('link');
        created.rel = 'icon';
        created.href = dataUrl;
        document.head.appendChild(created);
        faviconState.linkEl = created;
        faviconState.createdLink = true;
      }
    } catch {}
  }

  function restoreTabFavicon() {
    try {
      if (faviconState.createdLink && faviconState.linkEl) {
        faviconState.linkEl.remove();
      } else if (faviconState.linkEl && faviconState.originalHref !== null) {
        faviconState.linkEl.setAttribute('href', faviconState.originalHref);
      }
      faviconState.linkEl = null;
      faviconState.originalHref = null;
      faviconState.createdLink = false;
    } catch {}
  }

  document.addEventListener('securitypolicyviolation', (ev) => {
    if (ev.effectiveDirective === 'img-src' && String(ev.blockedURI || '').startsWith('data')) {
      faviconState.cspBlocked = true;
      restoreTabFavicon();
    }
  });
  window.addEventListener('pagehide', restoreTabFavicon);
  window.addEventListener('beforeunload', restoreTabFavicon);

  // Forward MAIN-world URL exfiltration block events to Service Worker audit log
  window.addEventListener('nsm-exfiltration-blocked', (ev) => {
    send({
      type: 'EXFILTRATION_BLOCKED_AUDIT',
      destination: ev?.detail?.destination || '',
      url: location.href,
    });
  });

  // Escape key collapses non-blocking status pill when no picker is active
  window.addEventListener(
    'keydown',
    (ev) => {
      if (ev.key === 'Escape' && stopContainer?.classList.contains('active') && !pickerOverlay?.classList.contains('visible')) {
        stopContainer.classList.remove('active');
      }
    },
    true
  );

  function renderTabAskBar(msg: MessageOf<'SHOW_TAB_ASK'>) {
    ensureShadowHost();
    if (msg.accentColor) applyAccentColor(msg.accentColor);
    tabAskBar.replaceChildren();
    let dockedBottom = msg.position === 'bottom';
    tabAskBar.className = `nsm-panel visible ${dockedBottom ? 'dock-bottom' : ''}`;

    const row = el('div', 'nsm-handoff-row');
    const info = el('div');
    const head = el('div', 'nsm-panel-brand');
    head.style.marginBottom = '3px';
    head.append(
      el('span', 'nsm-badge accent', msg.agentName || 'Agent'),
      el('span', 'nsm-panel-title', tr('page_tab_ask_title', { agent: msg.agentName || 'Not Simple MCP' }))
    );
    tabAskBar.setAttribute('aria-label', tr('page_tab_ask_title', { agent: msg.agentName || 'Not Simple MCP' }));
    info.append(head);
    if (msg.hint) {
      const desc = el('div', 'nsm-desc', msg.hint);
      desc.style.marginBottom = '0';
      info.append(desc);
    }

    const actions = el('div', 'nsm-handoff-actions');
    const posBtn = el('button', 'nsm-mini-icon-btn', dockedBottom ? '↑' : '↓');
    nameIcon(posBtn, dockedBottom ? tr('page_move_top') : tr('page_move_bottom'));
    posBtn.addEventListener('click', () => {
      dockedBottom = !dockedBottom;
      tabAskBar.classList.toggle('dock-bottom', dockedBottom);
      posBtn.textContent = dockedBottom ? '↑' : '↓';
      nameIcon(posBtn, dockedBottom ? tr('page_move_top') : tr('page_move_bottom'));
    });

    const allowBtn = el('button', 'nsm-btn-ui primary', tr('page_tab_ask_allow'));
    allowBtn.addEventListener('click', (e) => {
      if (!e.isTrusted) return;
      tabAskBar.classList.remove('visible');
      send({ type: 'TAB_ASK_RESPONSE', requestId: msg.requestId, decision: 'allow' });
    });

    const denyBtn = el('button', 'nsm-btn-ui danger', tr('page_tab_ask_deny'));
    denyBtn.addEventListener('click', () => {
      tabAskBar.classList.remove('visible');
      send({ type: 'TAB_ASK_RESPONSE', requestId: msg.requestId, decision: 'deny' });
    });

    actions.append(posBtn, allowBtn, denyBtn);
    row.append(info, actions);
    tabAskBar.append(row);
  }

  /** Topmost element of the page under the pointer, our own overlay excluded. */
  /** Not el.id: in a form that may be a field named "id". */
  const idOf = (node: Element) => node.getAttribute?.('id') || '';

  function pageElementAt(e: MouseEvent) {
    const path = (e.composedPath ? e.composedPath() : [e.target]) as (HTMLElement | null)[];
    return path.find((n) => n && n.nodeType === 1 && n !== hostEl && !String(n.id || '').startsWith('nsm-'));
  }

  function buildCssPath(node: Element) {
    const id = idOf(node);
    if (id && !/^\d/.test(id)) return `#${CSS.escape(id)}`;
    for (const a of ['data-testid', 'data-test-id', 'data-qa', 'data-cy', 'name', 'aria-label']) {
      const v = node.getAttribute?.(a);
      if (v && v.length < 80) return `${node.tagName.toLowerCase()}[${a}="${v.replace(/"/g, '\\"')}"]`;
    }
    const parts: string[] = [];
    let cur: Element | null = node;
    let d = 0;
    while (cur && cur.nodeType === 1 && d < 4 && cur !== document.body) {
      let seg = cur.tagName.toLowerCase();
      const cls = typeof cur.className === 'string' ? cur.className.trim().split(/\s+/).filter(Boolean)[0] : '';
      if (cls && !/[:[\]]/.test(cls)) seg += `.${CSS.escape(cls)}`;
      parts.unshift(seg);
      cur = cur.parentElement;
      d++;
    }
    return parts.join(' > ');
  }

  let stopPicker = () => {};
  /** On a page zoomed with two fingers the picture the agent gets starts here. */
  const visibleFrom = () => ({ left: window.visualViewport?.offsetLeft ?? 0, top: window.visualViewport?.offsetTop ?? 0 });

  function startInteractivePicker(msg: MessageOf<'NSM_START_PICKER'>) {
    ensureShadowHost();
    stopPicker();
    if (msg.accentColor) applyAccentColor(msg.accentColor);
    const mode = msg.mode === 'region' ? 'region' : 'element';
    pickerOverlay.replaceChildren();
    pickerOverlay.classList.add('visible');

    const banner = el(
      'div',
      'nsm-picker-banner',
      msg.prompt || (mode === 'region' ? tr('page_pick_region_hint') : tr('page_pick_element_hint'))
    );
    const box = el('div', 'nsm-picker-box');
    const tag = el('div', 'nsm-picker-tag');
    box.append(tag);
    pickerOverlay.append(banner, box);

    if (mode === 'element') {
      pickerOverlay.style.pointerEvents = 'none';
      pickerOverlay.style.background = 'transparent';
    } else {
      pickerOverlay.style.pointerEvents = 'auto';
      pickerOverlay.style.background = 'rgba(9, 9, 11, 0.16)';
    }

    let hoveredEl: HTMLElement | null = null;
    let dragStart: { x: number; y: number } | null = null;
    stopPicker = cleanup;

    function cleanup() {
      pickerOverlay.classList.remove('visible');
      pickerOverlay.replaceChildren();
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('keydown', onKey, true);
    }

    function finish(payload: PickerResult) {
      cleanup();
      send({
        type: 'NSM_PICKER_RESULT',
        requestId: msg.requestId,
        ...payload,
      });
    }

    function onMove(e: MouseEvent) {
      if (mode === 'element') {
        const target = pageElementAt(e);
        if (!target) return;
        hoveredEl = target;
        const r = target.getBoundingClientRect();
        box.style.display = 'block';
        box.style.left = `${Math.round(r.left)}px`;
        box.style.top = `${Math.round(r.top)}px`;
        box.style.width = `${Math.max(4, Math.round(r.width))}px`;
        box.style.height = `${Math.max(4, Math.round(r.height))}px`;
        const cls = typeof target.className === 'string' && target.className.trim()
          ? '.' + target.className.trim().split(/\s+/)[0]
          : '';
        tag.textContent = `${target.tagName.toLowerCase()}${idOf(target) ? '#' + idOf(target) : cls} (${Math.round(r.width)}×${Math.round(r.height)})`;
      } else if (dragStart) {
        const x0 = Math.min(dragStart.x, e.clientX);
        const y0 = Math.min(dragStart.y, e.clientY);
        const w = Math.abs(e.clientX - dragStart.x);
        const h = Math.abs(e.clientY - dragStart.y);
        box.style.display = 'block';
        box.style.left = `${Math.round(x0)}px`;
        box.style.top = `${Math.round(y0)}px`;
        box.style.width = `${Math.round(w)}px`;
        box.style.height = `${Math.round(h)}px`;
        tag.textContent = `${Math.round(w)} × ${Math.round(h)} px`;
      }
    }

    function onDown(e: MouseEvent) {
      if (mode !== 'region') return;
      e.preventDefault();
      e.stopPropagation();
      dragStart = { x: e.clientX, y: e.clientY };
    }

    function onUp(e: MouseEvent) {
      if (mode !== 'region' || !dragStart) return;
      e.preventDefault();
      e.stopPropagation();
      const { left, top } = visibleFrom();
      const x0 = Math.round(Math.min(dragStart.x, e.clientX) - left);
      const y0 = Math.round(Math.min(dragStart.y, e.clientY) - top);
      const x1 = Math.round(Math.max(dragStart.x, e.clientX) - left);
      const y1 = Math.round(Math.max(dragStart.y, e.clientY) - top);
      dragStart = null;
      if (x1 - x0 < 8 || y1 - y0 < 8) {
        finish({
          status: 'picked',
          mode: 'region',
          fullViewport: true,
          region: [0, 0, window.innerWidth, window.innerHeight],
          viewport: { width: window.innerWidth, height: window.innerHeight },
        });
      } else {
        finish({
          status: 'picked',
          mode: 'region',
          region: [x0, y0, x1, y1],
          viewport: { width: window.innerWidth, height: window.innerHeight },
        });
      }
    }

    function onClick(e: MouseEvent) {
      if (mode !== 'element') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const elNode = hoveredEl || (e.target as HTMLElement | null);
      if (!elNode || !elNode.tagName) {
        finish({ status: 'cancelled', mode });
        return;
      }
      const at = elNode.getBoundingClientRect();
      const { left, top } = visibleFrom();
      const r = new DOMRect(at.left - left, at.top - top, at.width, at.height);
      const cs = window.getComputedStyle(elNode);
      finish({
        status: 'picked',
        mode: 'element',
        element: {
          tagName: elNode.tagName.toLowerCase(),
          id: idOf(elNode),
          className: typeof elNode.className === 'string' ? elNode.className.slice(0, 160) : '',
          selector: buildCssPath(elNode),
          text: redactText(elNode, elNode.innerText || elNode.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 240),
          ariaLabel: elNode.getAttribute?.('aria-label') || '',
          placeholder: elNode.getAttribute?.('placeholder') || '',
          href: elNode.getAttribute?.('href') || '',
          inShadowDom: elNode.getRootNode?.() !== document,
          coordinate: [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)],
          rect: {
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
          },
          region: [
            Math.max(0, Math.round(r.left)),
            Math.max(0, Math.round(r.top)),
            Math.round(r.right),
            Math.round(r.bottom),
          ],
          styles: {
            color: cs.color,
            backgroundColor: cs.backgroundColor,
            fontSize: cs.fontSize,
            display: cs.display,
            position: cs.position,
          },
        },
      });
    }

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        finish({ status: 'cancelled', mode });
      } else if (e.key === 'Enter' && mode === 'region') {
        e.preventDefault();
        e.stopImmediatePropagation();
        finish({
          status: 'picked',
          mode: 'region',
          fullViewport: true,
          region: [0, 0, window.innerWidth, window.innerHeight],
          viewport: { width: window.innerWidth, height: window.innerHeight },
        });
      }
    }

    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('mouseup', onUp, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKey, true);
  }

  function setAnimationFreeze(freeze: boolean) {
    animationsFrozen = Boolean(freeze);
    const STYLE_ID = 'nsm-freeze-animations-style';
    const existing = document.getElementById(STYLE_ID);
    if (animationsFrozen) {
      if (!existing) {
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent =
          '*, *::before, *::after { animation-play-state: paused !important; transition-duration: 0s !important; transition-delay: 0s !important; scroll-behavior: auto !important; }';
        (document.head || document.documentElement).appendChild(st);
      }
      try {
        document.getAnimations?.().forEach((a) => a.pause?.());
      } catch {}
    } else {
      if (existing) existing.remove();
      try {
        document.getAnimations?.().forEach((a) => a.play?.());
      } catch {}
    }
    return animationsFrozen;
  }

  function renderPersistentStickerPins(stickers: Sticker[] = []) {
    ensureShadowHost();
    if (!stickerLayer) return;
    // Keep active toolbar/popover if sticker mode is open, only replace pin badges
    Array.from(stickerLayer.querySelectorAll('.nsm-sticker-pin')).forEach((n) => n.remove());

    stickers.forEach((s, idx) => {
      const pin = el('div', 'nsm-sticker-pin');
      const isResolved = s.status === 'resolved';
      const x = s.coordinate?.[0] ?? s.rect?.x ?? 40;
      const y = s.coordinate?.[1] ?? s.rect?.y ?? 40;
      pin.style.cssText = `position:fixed;left:${Math.max(8, Math.min(window.innerWidth - 36, Math.round(x)))}px;top:${Math.max(8, Math.min(window.innerHeight - 36, Math.round(y)))}px;transform:translate(-50%,-50%);background:${
        isResolved ? '#00ba7c' : '#1d9bf0'
      };color:#fff;font:700 13px -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:2px 8px;border-radius:9999px;border:2px solid #fff;pointer-events:auto;cursor:help;`;
      pin.textContent = isResolved ? `#${s.index || idx + 1} ✓` : `#${s.index || idx + 1}`;
      pin.title = `${s.note || ''}${s.resolutionNote ? '\n✓ ' + s.resolutionNote : ''}`;
      pin.setAttribute('role', 'note');
      pin.setAttribute('aria-label', `${pin.textContent} ${pin.title}`);
      stickerLayer.appendChild(pin);
    });
  }

  function startStickerAnnotationMode(msg: MessageOf<'NSM_START_STICKER_MODE'>) {
    ensureShadowHost();
    if (msg.accentColor) applyAccentColor(msg.accentColor);
    if (msg.freezeAnimations) setAnimationFreeze(true);

    stickerLayer.replaceChildren();
    const localStickers = Array.isArray(msg.existingStickers) ? [...msg.existingStickers] : [];
    renderPersistentStickerPins(localStickers);

    const toolbar = el('div', '');
    toolbar.style.cssText =
      'position:fixed;top:16px;left:50%;transform:translateX(-50%);width:max-content;max-width:calc(100vw - 32px);background:#000;border:1px solid #2f3336;color:#e7e9ea;padding:6px 6px 6px 16px;border-radius:9999px;display:flex;align-items:center;gap:12px;pointer-events:auto;box-shadow:0 0 15px rgba(255,255,255,0.2),0 0 3px 1px rgba(255,255,255,0.15);font-size:15px;';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', msg.prompt || tr('page_note_hint'));
    const titleSpan = el('span', '', msg.prompt || tr('page_note_hint'));
    const freezeText = () => (animationsFrozen ? tr('page_note_frozen') : tr('page_note_freeze'));
    const freezeBtn = el('button', 'nsm-btn-ui', freezeText());
    freezeBtn.style.height = '24px';
    freezeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setAnimationFreeze(!animationsFrozen);
      freezeBtn.textContent = freezeText();
    });
    const doneText = () => tr('page_note_done', { count: localStickers.length });
    const doneBtn = el('button', 'nsm-btn-ui primary', doneText());
    doneBtn.style.height = '24px';
    const cancelBtn = el('button', 'nsm-btn-ui danger', '×');
    cancelBtn.style.height = '24px';
    cancelBtn.setAttribute('aria-label', tr('page_ask_cancel'));
    toolbar.append(titleSpan, freezeBtn, doneBtn, cancelBtn);

    const hoverBox = el('div', 'nsm-picker-box');
    stickerLayer.append(toolbar, hoverBox);

    let activePopover: HTMLElement | null = null;
    let hoveredTarget: HTMLElement | null = null;

    function teardown(status: StickerSessionResult['status']) {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('keydown', onKey, true);
      toolbar.remove();
      hoverBox.remove();
      if (activePopover) activePopover.remove();
      renderPersistentStickerPins(localStickers);
      send({
        type: 'NSM_STICKER_SESSION_DONE',
        requestId: msg.requestId,
        status,
        stickers: localStickers,
      });
    }

    doneBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      teardown('done');
    });
    cancelBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      teardown('cancelled');
    });

    function onMove(e: MouseEvent) {
      if (activePopover) return;
      const path = e.composedPath ? e.composedPath() : [e.target];
      if (path.includes(hostEl)) {
        hoverBox.style.display = 'none';
        return;
      }
      const target = pageElementAt(e);
      if (!target) return;
      hoveredTarget = target;
      const r = target.getBoundingClientRect();
      hoverBox.style.display = 'block';
      hoverBox.style.left = `${Math.round(r.left)}px`;
      hoverBox.style.top = `${Math.round(r.top)}px`;
      hoverBox.style.width = `${Math.max(4, Math.round(r.width))}px`;
      hoverBox.style.height = `${Math.max(4, Math.round(r.height))}px`;
    }

    function onClick(e: MouseEvent) {
      const path = e.composedPath ? e.composedPath() : [e.target];
      if (path.includes(hostEl)) return;
      if (activePopover) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      // Enter on a focused element is a click without a position.
      const byKey = e.detail === 0;
      const target = (!byKey && hoveredTarget) || (e.target as HTMLElement | null);
      if (!target || !target.tagName) return;

      const r = target.getBoundingClientRect();
      const x = Math.round(byKey ? r.left + r.width / 2 : e.clientX);
      const y = Math.round(byKey ? r.top + r.height / 2 : e.clientY);
      const pop = el('div', 'nsm-panel visible');
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', tr('page_note_placeholder'));
      pop.style.cssText = `position:fixed;left:${Math.min(window.innerWidth - 290, Math.max(12, x))}px;top:${Math.min(window.innerHeight - 130, Math.max(54, y + 10))}px;width:276px;padding:10px;pointer-events:auto;z-index:2147483647;`;
      const inp = el('input', 'nsm-field-input');
      inp.type = 'text';
      inp.placeholder = tr('page_note_placeholder');
      inp.setAttribute('aria-label', tr('page_note_placeholder'));
      const btnRow = el('div', '');
      btnRow.style.cssText = 'display:flex;justify-content:flex-end;gap:6px;margin-top:8px;';
      const addB = el('button', 'nsm-btn-ui primary', tr('page_note_pin'));
      addB.style.height = '25px';
      const skipB = el('button', 'nsm-btn-ui', tr('page_ask_cancel'));
      skipB.style.height = '25px';

      let releaseFocus = () => {};
      const closePop = () => {
        releaseFocus();
        pop.remove();
        activePopover = null;
      };
      const commitNote = () => {
        const note = inp.value.trim();
        closePop();
        if (!note) return;
        const item: Sticker = {
          id: `stk_${Date.now().toString(36)}_${localStickers.length + 1}`,
          index: localStickers.length + 1,
          note,
          status: 'open',
          selector: buildCssPath(target),
          tagName: target.tagName.toLowerCase(),
          elementId: idOf(target),
          className: typeof target.className === 'string' ? target.className.slice(0, 120) : '',
          text: redactText(target, target.innerText || target.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160),
          coordinate: [x, y],
          rect: {
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
          },
          createdAt: Date.now(),
        };
        localStickers.push(item);
        doneBtn.textContent = doneText();
        renderPersistentStickerPins(localStickers);
        send({
          type: 'NSM_STICKER_ADDED',
          sticker: item,
        });
      };

      addB.addEventListener('click', commitNote);
      skipB.addEventListener('click', closePop);
      inp.addEventListener('keydown', (ke) => {
        if (ke.key === 'Enter') {
          ke.preventDefault();
          commitNote();
        } else if (ke.key === 'Escape') {
          ke.preventDefault();
          closePop();
        }
      });

      btnRow.append(skipB, addB);
      pop.append(inp, btnRow);
      stickerLayer.appendChild(pop);
      activePopover = pop;
      setTimeout(() => (releaseFocus = takeFocus(inp)), 10);
    }

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !activePopover) {
        e.preventDefault();
        teardown('done');
      }
    }

    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKey, true);
  }

  function showIndicators(label?: string, accentColor?: string) {
    ensureShadowHost();
    if (accentColor) applyAccentColor(accentColor);
    startAudioKeepalive();
    updateTabFavicon(currentAccent);
    customStopLabel = label || '';
    const lbl = stopContainer.querySelector('#nsm-status-label');
    if (lbl) lbl.textContent = customStopLabel || tr('page_stop_default');
    if (!isHiddenForScreenshot) {
      glowBorder.classList.add('active');
      stopContainer.classList.add('active');
      cursorEl.classList.add('visible');
    }
  }

  function hideIndicators() {
    batchStepLabel = '';
    stopAudioKeepalive();
    restoreTabFavicon();
    if (!glowBorder) return;
    glowBorder.classList.remove('active');
    stopContainer.classList.remove('active');
    cursorEl.classList.remove('visible');
    permissionBanner.classList.remove('visible');
  }

  chrome.runtime.onMessage.addListener((msg: PageMessage, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string') return false;

    if (msg.type === 'SHOW_AGENT_INDICATORS') {
      showIndicators(msg.label, msg.accentColor);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'HIDE_AGENT_INDICATORS') {
      hideIndicators();
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'HIDE_FOR_TOOL_USE') {
      isHiddenForScreenshot = true;
      // Not visibility: a hidden input loses its focus, and the note being typed in it.
      hostEl?.style.setProperty('opacity', '0', 'important');
      if (document.hidden) {
        sendResponse({ success: true });
        return false;
      }
      requestAnimationFrame(() => requestAnimationFrame(() => sendResponse({ success: true })));
      return true;
    }

    if (msg.type === 'SHOW_AFTER_TOOL_USE') {
      isHiddenForScreenshot = false;
      hostEl?.style.removeProperty('opacity');
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'NSM_SET_ANIMATION_FREEZE') {
      setAnimationFreeze(Boolean(msg.frozen));
      sendResponse({ success: true, frozen: animationsFrozen });
      return false;
    }

    if (msg.type === 'NSM_START_STICKER_MODE') {
      startStickerAnnotationMode(msg);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'NSM_SYNC_STICKERS') {
      renderPersistentStickerPins(msg.stickers || []);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'NSM_CLEAR_STICKERS') {
      if (stickerLayer) stickerLayer.replaceChildren();
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'UPDATE_PHANTOM_CURSOR_STEP') {
      batchStepLabel = msg.step && msg.total ? `${msg.step}/${msg.total}` : '';
      if (cursorBadge && batchStepLabel) {
        cursorBadge.textContent = `[${batchStepLabel}] ${msg.tool || 'Batch'}`;
      }
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'UPDATE_TAB_ICON') {
      if (msg.active === false) restoreTabFavicon();
      else updateTabFavicon(msg.accentColor || currentAccent);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'SHOW_TAB_ASK') {
      renderTabAskBar(msg);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'HIDE_TAB_ASK') {
      if (tabAskBar) tabAskBar.classList.remove('visible');
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'NSM_START_PICKER') {
      startInteractivePicker(msg);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'NSM_STOP_PICKER') {
      stopPicker();
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'UPDATE_TRACE_PILL') {
      ensureShadowHost();
      if (tracePill) {
        if (msg.visible === false) {
          tracePill.classList.remove('visible');
        } else {
          tracePill.textContent = `${msg.spanCount || 0} spans${msg.lastDurationMs !== undefined ? ` · ${msg.lastDurationMs}ms` : ''}`;
          tracePill.classList.add('visible');
        }
      }
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'CURSOR_ACTION') {
      showIndicators(msg.statusText, msg.accentColor);
      const { action, x, y, startX, startY, label, agentName } = msg;
      (async () => {
        if (action === 'drag' && typeof startX === 'number' && typeof startY === 'number') {
          await animateCursorTo(startX, startY, { label: label || 'Drag', agentName });
          spawnRipple(startX, startY, '#DC2626');
          await animateCursorTo(x, y, { isDrag: true, label: label || 'Drop', agentName });
          spawnRipple(x, y, currentAccent);
        } else if (typeof x === 'number' && typeof y === 'number') {
          await animateCursorTo(x, y, { label: label || 'Not Simple MCP', agentName });
          if (action !== 'move' && action !== 'hover') {
            spawnRipple(x, y, action === 'right_click' ? '#D97706' : currentAccent);
          }
        }
        sendResponse({ success: true });
      })();
      return true;
    }

    if (msg.type === 'SHOW_PERMISSION_PROMPT') {
      renderPermissionBanner(msg);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'HIDE_PERMISSION_PROMPT') {
      if (lastPermPayload?.requestId === msg.requestId) {
        permissionBanner.classList.remove('visible');
        lastPermPayload = null;
      }
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'TAB_UI_SHOW_ASK') {
      renderAskCard(msg);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'TAB_UI_SHOW_HANDOFF') {
      renderHandoffBar(msg);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'TAB_UI_SHOW_MOCK_SWITCHER') {
      mockDockCollapsed = false;
      renderMockDock(msg);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'TAB_UI_SYNC_MOCK_SWITCHER') {
      if (lastMockPayload) {
        lastMockPayload.activePresetId = msg.activePresetId;
        lastMockPayload.autoReload = msg.autoReload;
        lastMockPayload.activeRoutesCount = msg.activeRoutesCount;
        renderMockDock(lastMockPayload);
      }
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'TAB_UI_SHOW_PROGRESS') {
      renderProgressCard(msg);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'TAB_UI_DISMISS') {
      const target = msg.target || 'all';
      if ((target === 'all' || target === 'ask') && askCard) closeAskCard();
      if ((target === 'all' || target === 'handoff') && handoffBar) {
        handoffBar.classList.remove('visible');
        lastHandoffPayload = null;
      }
      if ((target === 'all' || target === 'mock_switcher') && mockDock) {
        mockDock.classList.remove('visible');
        lastMockPayload = null;
      }
      if ((target === 'all' || target === 'progress') && progressCard) {
        progressCard.classList.remove('visible');
        lastProgressPayload = null;
      }
      sendResponse({ success: true });
      return false;
    }

    return false;
  });
})();
