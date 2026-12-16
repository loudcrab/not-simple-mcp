// Not Simple MCP v2.3 — Closed Shadow DOM Visual Indicator, Per-Agent Color Accent,
// Phantom Cursor, 4-Button Risk Confirmation Card, Multi-Sticker Annotations & In-Tab Widgets
(function () {
  if (window.__nsmVisualIndicatorInitialized) return;
  window.__nsmVisualIndicatorInitialized = true;

  const motion = globalThis.NsmCursorMotion;
  const i18n = globalThis.NsmI18n;

  function tr(key, vars) {
    return i18n && typeof i18n.t === 'function' ? i18n.t(key, vars) : key;
  }

  let hostEl = null;
  let shadowRoot = null;
  let glowBorder = null;
  let stopContainer = null;
  let cursorEl = null;
  let cursorBadge = null;
  let cursorArrow = null;
  let permissionBanner = null;
  let askCard = null;
  let handoffBar = null;
  let mockDock = null;
  let progressCard = null;
  let tabAskBar = null;
  let tracePill = null;
  let pickerOverlay = null;
  let stickerLayer = null;
  let animationsFrozen = false;
  let stopDockedTop = false;
  let batchStepLabel = '';

  const faviconState = {
    originalHref: null,
    linkEl: null,
    createdLink: false,
    cspBlocked: false,
    activeColor: null,
  };

  let isAgentActive = false;
  let isHiddenForScreenshot = false;
  let currentAccent = '#3B82F6';
  let customStopLabel = '';

  let lastPermPayload = null;
  let lastAskPayload = null;
  let lastHandoffPayload = null;
  let lastMockPayload = null;
  let lastProgressPayload = null;
  let mockDockCollapsed = false;

  let cursorPos = {
    x: Math.round((window.innerWidth || 1280) * 0.5),
    y: Math.round((window.innerHeight || 800) * 0.5),
  };
  let animRafId = null;
  let audioCtx = null;
  let keepAliveSource = null;

  function applyAccentColor(hex) {
    if (!hex) return;
    currentAccent = hex;
    if (hostEl) hostEl.style.setProperty('--nsm-accent', hex);
    if (cursorArrow) cursorArrow.setAttribute('fill', hex);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function ensureShadowHost() {
    if (hostEl && document.documentElement.contains(hostEl)) return;

    hostEl = document.createElement('div');
    hostEl.id = 'nsm-agent-shadow-host';
    hostEl.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:2147483646;border:0;margin:0;padding:0;';
    hostEl.style.setProperty('--nsm-accent', currentAccent);
    shadowRoot = hostEl.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      @keyframes nsm-pulse-glow {
        0%, 100% {
          box-shadow:
            inset 0 0 0 2px color-mix(in srgb, var(--nsm-accent, #3B82F6) 55%, transparent),
            inset 0 0 18px color-mix(in srgb, var(--nsm-accent, #3B82F6) 22%, transparent);
        }
        50% {
          box-shadow:
            inset 0 0 0 2.5px var(--nsm-accent, #3B82F6),
            inset 0 0 26px color-mix(in srgb, var(--nsm-accent, #3B82F6) 36%, transparent);
        }
      }
      @keyframes nsm-ripple {
        0% { transform: translate(-50%, -50%) scale(0.3); opacity: 0.9; }
        100% { transform: translate(-50%, -50%) scale(2.3); opacity: 0; }
      }
      * { box-sizing: border-box; font-family: 'Segoe UI Variable', 'SF Pro Text', -apple-system, BlinkMacSystemFont, sans-serif; }
      #nsm-agent-glow-border {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2147483644;
        opacity: 0;
        transition: opacity 0.22s ease;
        animation: nsm-pulse-glow 2.4s ease-in-out infinite;
      }
      #nsm-agent-glow-border.active { opacity: 1; }

      /* Bottom Stop Pill */
      #nsm-stop-container {
        position: fixed;
        bottom: 16px;
        left: 50%;
        transform: translateX(-50%) translateY(90px);
        opacity: 0;
        pointer-events: none;
        z-index: 2147483646;
        transition: transform 0.28s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.22s ease;
        display: flex;
        align-items: center;
        gap: 10px;
        background: rgba(18, 18, 21, 0.96);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 9999px;
        padding: 6px 10px 6px 14px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
        color: #FAFAFA;
        font-size: 12px;
      }
      #nsm-stop-container.active {
        transform: translateX(-50%) translateY(0);
        opacity: 1;
        pointer-events: auto;
      }
      #nsm-stop-container.dock-top {
        bottom: auto;
        top: 14px;
        transform: translateX(-50%) translateY(-90px);
      }
      #nsm-stop-container.dock-top.active {
        transform: translateX(-50%) translateY(0);
      }
      #nsm-tab-ask-bar {
        top: 14px;
        left: 50%;
        transform: translateX(-50%);
        width: 490px;
        max-width: calc(100vw - 28px);
        padding: 11px 14px;
        border-color: rgba(59, 130, 246, 0.58);
      }
      #nsm-tab-ask-bar.dock-bottom {
        top: auto;
        bottom: 18px;
      }
      #nsm-trace-pill {
        position: fixed;
        top: 12px;
        left: 12px;
        z-index: 2147483647;
        pointer-events: auto;
        background: rgba(15, 16, 22, 0.92);
        border: 1px solid rgba(59, 130, 246, 0.45);
        color: #93C5FD;
        font-family: Consolas, monospace;
        font-size: 11px;
        font-weight: 600;
        padding: 4px 10px;
        border-radius: 999px;
        cursor: pointer;
        display: none;
        box-shadow: 0 8px 20px rgba(0, 0, 0, 0.45);
      }
      #nsm-trace-pill.visible { display: inline-flex; align-items: center; gap: 6px; }
      #nsm-picker-overlay {
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        pointer-events: auto;
        cursor: crosshair;
        display: none;
        background: rgba(9, 9, 11, 0.14);
      }
      #nsm-picker-overlay.visible { display: block; }
      .nsm-picker-banner {
        position: fixed;
        top: 14px;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(15, 16, 22, 0.96);
        border: 1px solid var(--nsm-accent, #3B82F6);
        color: #FAFAFA;
        padding: 7px 14px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        pointer-events: none;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.5);
      }
      .nsm-picker-box {
        position: fixed;
        border: 2px solid var(--nsm-accent, #3B82F6);
        background: rgba(59, 130, 246, 0.16);
        pointer-events: none;
        border-radius: 4px;
        display: none;
      }
      .nsm-picker-tag {
        position: absolute;
        top: -22px;
        left: -2px;
        background: var(--nsm-accent, #3B82F6);
        color: #fff;
        font-family: Consolas, monospace;
        font-size: 10.5px;
        font-weight: 700;
        padding: 2px 6px;
        border-radius: 4px;
        white-space: nowrap;
      }
      .nsm-status-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--nsm-accent, #3B82F6);
      }
      .nsm-stop-btn {
        background: rgba(220, 38, 38, 0.16);
        color: #FCA5A5;
        border: 1px solid rgba(220, 38, 38, 0.42);
        border-radius: 9999px;
        padding: 4px 10px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .nsm-stop-btn:hover { background: rgba(220, 38, 38, 0.32); color: #fff; }

      /* Phantom Cursor */
      #nsm-phantom-cursor {
        position: fixed;
        top: 0; left: 0;
        width: 24px; height: 24px;
        pointer-events: none;
        z-index: 2147483647;
        opacity: 0;
        transition: opacity 0.18s ease;
        will-change: transform;
        filter: drop-shadow(0 2px 5px rgba(0, 0, 0, 0.5));
      }
      #nsm-phantom-cursor.visible { opacity: 1; }
      #nsm-cursor-badge {
        position: absolute;
        left: 20px; top: 16px;
        background: #121215;
        border: 1px solid var(--nsm-accent, #3B82F6);
        color: #FAFAFA;
        font-size: 10.5px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 6px;
        white-space: nowrap;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
      }
      .nsm-click-ripple {
        position: fixed;
        width: 26px; height: 26px;
        border-radius: 50%;
        border: 2px solid var(--nsm-accent, #3B82F6);
        background: rgba(59, 130, 246, 0.16);
        pointer-events: none;
        z-index: 2147483646;
        animation: nsm-ripple 0.46s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      }

      @keyframes nsm-pop {
        0% { opacity: 0; transform: translateY(6px) scale(0.985); }
        100% { opacity: 1; transform: translateY(0) scale(1); }
      }
      /* Shared Obsidian Glass Panel Shell */
      .nsm-panel {
        position: fixed;
        background: linear-gradient(180deg, rgba(23, 24, 33, 0.96) 0%, rgba(15, 16, 22, 0.97) 100%);
        backdrop-filter: blur(16px);
        border: 1px solid rgba(255, 255, 255, 0.13);
        border-radius: 13px;
        color: #FAFAFA;
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 22px 54px rgba(0, 0, 0, 0.65);
        pointer-events: auto;
        z-index: 2147483647;
        display: none;
      }
      .nsm-panel.visible { display: block; animation: nsm-pop 0.18s cubic-bezier(0.16, 1, 0.3, 1); }
      .nsm-panel-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 8px;
      }
      .nsm-panel-brand {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }
      .nsm-panel-title {
        font-size: 13px;
        font-weight: 600;
        color: #FAFAFA;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .nsm-badge {
        font-size: 10px;
        font-weight: 700;
        padding: 2px 7px;
        border-radius: 999px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: #18181B;
        color: #A1A1AA;
        white-space: nowrap;
      }
      .nsm-badge.warn {
        background: rgba(217, 119, 6, 0.16);
        border-color: rgba(217, 119, 6, 0.45);
        color: #FBBF24;
      }
      .nsm-badge.danger {
        background: rgba(220, 38, 38, 0.18);
        border-color: rgba(220, 38, 38, 0.5);
        color: #FCA5A5;
      }
      .nsm-badge.accent {
        background: rgba(59, 130, 246, 0.16);
        border-color: rgba(59, 130, 246, 0.45);
        color: #93C5FD;
      }
      .nsm-badge.ok {
        background: rgba(34, 160, 107, 0.16);
        border-color: rgba(34, 160, 107, 0.45);
        color: #6EE7B7;
      }
      .nsm-desc {
        font-size: 12px;
        color: #A1A1AA;
        line-height: 1.45;
        margin-bottom: 10px;
      }
      .nsm-btn-ui {
        height: 29px;
        padding: 0 11px;
        border-radius: 7px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: #18181B;
        color: #FAFAFA;
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: background-color 0.14s ease, border-color 0.14s ease;
      }
      .nsm-btn-ui:hover { background: #27272A; }
      .nsm-btn-ui.primary {
        background: #F4F4F5;
        color: #09090B;
        border-color: #F4F4F5;
      }
      .nsm-btn-ui.primary:hover { background: #FFFFFF; }
      .nsm-btn-ui.accent {
        background: var(--nsm-accent, #3B82F6);
        border-color: var(--nsm-accent, #3B82F6);
        color: #FFFFFF;
      }
      .nsm-btn-ui.danger {
        background: rgba(220, 38, 38, 0.15);
        border-color: rgba(220, 38, 38, 0.45);
        color: #FCA5A5;
      }
      .nsm-btn-ui.ok {
        background: rgba(34, 160, 107, 0.18);
        border-color: rgba(34, 160, 107, 0.45);
        color: #6EE7B7;
      }
      .nsm-mini-icon-btn {
        width: 22px; height: 22px;
        border-radius: 6px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: #18181B;
        color: #A1A1AA;
        font-size: 12px;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .nsm-mini-icon-btn:hover { color: #FAFAFA; background: #27272A; }

      /* Permission Banner */
      #nsm-permission-banner {
        top: 16px;
        right: 16px;
        width: 392px;
        max-width: calc(100vw - 32px);
        padding: 14px;
        border-color: rgba(217, 119, 6, 0.55);
      }
      #nsm-permission-banner.sensitive { border-color: rgba(220, 38, 38, 0.6); }
      .nsm-perm-preview {
        background: #09090B;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 7px;
        padding: 7px 9px;
        font-family: Consolas, monospace;
        font-size: 11px;
        color: #93C5FD;
        max-height: 92px;
        overflow: auto;
        white-space: pre-wrap;
        word-break: break-word;
        margin-bottom: 10px;
        display: none;
      }
      .nsm-perm-actions {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }

      /* 1. Ask / Choice Card */
      #nsm-ui-ask {
        width: 420px;
        max-width: calc(100vw - 32px);
        max-height: calc(100vh - 48px);
        overflow: auto;
        padding: 16px;
      }
      #nsm-ui-ask.pos-center {
        top: 50%; left: 50%;
        transform: translate(-50%, -50%);
      }
      #nsm-ui-ask.pos-top-right { top: 18px; right: 18px; }
      #nsm-ui-ask.pos-bottom-right { bottom: 64px; right: 18px; }
      .nsm-field { margin-bottom: 11px; }
      .nsm-field-label {
        display: block;
        font-size: 11.5px;
        font-weight: 600;
        color: #E4E4E7;
        margin-bottom: 5px;
      }
      .nsm-field-input, .nsm-field-select, .nsm-field-textarea {
        width: 100%;
        background: #09090B;
        color: #FAFAFA;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 7px;
        padding: 7px 10px;
        font-size: 12.5px;
        outline: none;
      }
      .nsm-field-input:focus, .nsm-field-select:focus, .nsm-field-textarea:focus {
        border-color: var(--nsm-accent, #3B82F6);
      }
      .nsm-choice-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .nsm-radio-list {
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .nsm-radio-opt {
        display: flex;
        align-items: center;
        gap: 8px;
        background: #18181B;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 7px;
        padding: 7px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      .nsm-ask-footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 12px;
        padding-top: 10px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
      }

      /* 2. Human Handoff Banner (Non-blocking Top Center) */
      #nsm-ui-handoff {
        top: 14px;
        left: 50%;
        transform: translateX(-50%);
        width: 500px;
        max-width: calc(100vw - 28px);
        padding: 12px 14px;
        border-color: rgba(59, 130, 246, 0.55);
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
        gap: 6px;
        flex-shrink: 0;
      }

      /* 3. Floating QA Mock Switcher Dock */
      #nsm-ui-mock {
        bottom: 18px;
        right: 18px;
        width: 310px;
        max-width: calc(100vw - 32px);
        padding: 12px;
      }
      .nsm-mock-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        margin: 8px 0;
      }
      .nsm-mock-chip {
        padding: 5px 9px;
        border-radius: 7px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: #18181B;
        color: #D4D4D8;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .nsm-mock-chip:hover { background: #27272A; }
      .nsm-mock-chip.active {
        background: rgba(59, 130, 246, 0.22);
        border-color: #3B82F6;
        color: #FFFFFF;
      }
      .nsm-mock-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-top: 8px;
        font-size: 11px;
        color: #A1A1AA;
      }

      /* 4. Progress & Control Card (Bottom Left) */
      #nsm-ui-progress {
        bottom: 18px;
        left: 18px;
        width: 280px;
        max-width: calc(100vw - 32px);
        padding: 11px 12px;
      }
      .nsm-prog-steps {
        margin: 7px 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
        max-height: 140px;
        overflow: auto;
      }
      .nsm-prog-step {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 11.5px;
        color: #A1A1AA;
      }
      .nsm-prog-step.in_progress { color: #FAFAFA; font-weight: 600; }
      .nsm-prog-step.done { color: #6EE7B7; }
      .nsm-prog-step.error { color: #FCA5A5; }
      .nsm-prog-dot {
        width: 7px; height: 7px;
        border-radius: 50%;
        background: #3F3F46;
        flex-shrink: 0;
      }
      .nsm-prog-step.in_progress .nsm-prog-dot { background: var(--nsm-accent, #3B82F6); }
      .nsm-prog-step.done .nsm-prog-dot { background: #22A06B; }
      .nsm-prog-step.error .nsm-prog-dot { background: #DC2626; }
      .nsm-prog-actions {
        display: flex;
        gap: 5px;
        margin-top: 8px;
      }
      .nsm-prog-actions .nsm-btn-ui { flex: 1; height: 26px; font-size: 11px; padding: 0 7px; }
    `;

    glowBorder = el('div');
    glowBorder.id = 'nsm-agent-glow-border';

    stopContainer = el('div');
    stopContainer.id = 'nsm-stop-container';
    const dot = el('span', 'nsm-status-dot');
    const lbl = el('span', '', tr('page_stop_default'));
    lbl.id = 'nsm-status-label';
    const moveBtn = el('button', 'nsm-mini-icon-btn', '↑');
    moveBtn.id = 'nsm-stop-move-btn';
    moveBtn.title = tr('page_move_top');
    moveBtn.addEventListener('click', () => {
      stopDockedTop = !stopDockedTop;
      stopContainer.classList.toggle('dock-top', stopDockedTop);
      moveBtn.textContent = stopDockedTop ? '↓' : '↑';
      moveBtn.title = stopDockedTop ? tr('page_move_bottom') : tr('page_move_top');
    });
    const stopBtn = el('button', 'nsm-stop-btn', tr('page_stop_btn'));
    stopBtn.id = 'nsm-stop-btn';
    stopBtn.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'STOP_AGENT_FROM_PAGE' }).catch(() => {});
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
    cursorArrow.setAttribute('fill', '#3B82F6');
    cursorArrow.setAttribute('stroke', '#09090B');
    cursorArrow.setAttribute('stroke-width', '2');
    cursorArrow.setAttribute('stroke-linejoin', 'round');
    cursorSvg.appendChild(cursorArrow);
    cursorBadge = el('div', '', 'Not Simple MCP');
    cursorBadge.id = 'nsm-cursor-badge';
    cursorEl.append(cursorSvg, cursorBadge);

    permissionBanner = el('div', 'nsm-panel');
    permissionBanner.id = 'nsm-permission-banner';

    askCard = el('div', 'nsm-panel pos-center');
    askCard.id = 'nsm-ui-ask';

    handoffBar = el('div', 'nsm-panel');
    handoffBar.id = 'nsm-ui-handoff';

    mockDock = el('div', 'nsm-panel');
    mockDock.id = 'nsm-ui-mock';

    progressCard = el('div', 'nsm-panel');
    progressCard.id = 'nsm-ui-progress';

    tabAskBar = el('div', 'nsm-panel');
    tabAskBar.id = 'nsm-tab-ask-bar';

    tracePill = el('button', '');
    tracePill.id = 'nsm-trace-pill';
    tracePill.type = 'button';
    tracePill.title = 'Click to download JSONL waterfall trace';
    tracePill.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'UI_DOWNLOAD_TRACE_FROM_PILL' }).catch(() => {});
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

  function renderPermissionBanner(msg) {
    lastPermPayload = msg;
    ensureShadowHost();
    permissionBanner.replaceChildren();

    const isSensitive = msg.riskTier === 'sensitive';
    permissionBanner.classList.toggle('sensitive', isSensitive);

    const head = el('div', 'nsm-panel-head');
    const title = el('div', 'nsm-panel-title', `${msg.agentName || 'Agent'} · ${msg.toolName || 'tool'}`);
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
      ['allow_session', '', tr('allow_session')],
      ['allow_domain', 'ok', tr('allow_domain')],
      ['deny', 'danger', tr('deny_btn')],
    ];
    for (const [dec, cls, text] of btns) {
      const b = el('button', `nsm-btn-ui ${cls}`, text);
      b.addEventListener('click', () => {
        permissionBanner.classList.remove('visible');
        lastPermPayload = null;
        chrome.runtime
          .sendMessage({ type: 'PERMISSION_PROMPT_RESPONSE', requestId: msg.requestId, decision: dec })
          .catch(() => {});
      });
      actions.append(b);
    }
    permissionBanner.append(actions);
    permissionBanner.classList.add('visible');
  }

  function renderAskCard(msg) {
    lastAskPayload = msg;
    ensureShadowHost();
    if (msg.accentColor) applyAccentColor(msg.accentColor);
    askCard.replaceChildren();
    askCard.className = `nsm-panel visible pos-${msg.position || 'center'}`;

    const head = el('div', 'nsm-panel-head');
    const brand = el('div', 'nsm-panel-brand');
    const badge = el('span', 'nsm-badge accent', msg.agentName || 'Agent');
    const title = el('div', 'nsm-panel-title', msg.title || 'Input Required');
    brand.append(badge, title);
    const closeBtn = el('button', 'nsm-mini-icon-btn', '×');
    closeBtn.addEventListener('click', () => {
      askCard.classList.remove('visible');
      lastAskPayload = null;
      chrome.runtime
        .sendMessage({ type: 'TAB_UI_RESPONSE', requestId: msg.requestId, payload: { status: 'cancelled', values: {} } })
        .catch(() => {});
    });
    head.append(brand, closeBtn);
    askCard.append(head);

    if (msg.description) {
      askCard.append(el('div', 'nsm-desc', msg.description));
    }

    const values = {};
    const fields = Array.isArray(msg.fields) ? msg.fields : [];
    const hasOnlyButtons = fields.length > 0 && fields.every((f) => f.type === 'buttons');

    const submit = (btnValue) => {
      askCard.classList.remove('visible');
      lastAskPayload = null;
      chrome.runtime
        .sendMessage({
          type: 'TAB_UI_RESPONSE',
          requestId: msg.requestId,
          payload: { status: 'submitted', button: btnValue, values },
        })
        .catch(() => {});
    };

    for (const f of fields) {
      const wrap = el('div', 'nsm-field');
      if (f.label && f.type !== 'checkbox') {
        wrap.append(el('label', 'nsm-field-label', f.label));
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
          const selected = new Set(Array.isArray(f.defaultValue) ? f.defaultValue : []);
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
          inp.checked = values[f.id];
          inp.addEventListener('change', () => {
            values[f.id] = inp.checked;
          });
          row.append(inp, el('span', '', f.label));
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
        sel.value = values[f.id];
        sel.addEventListener('change', () => {
          values[f.id] = sel.value;
        });
        wrap.append(sel);
      } else if (f.type === 'textarea') {
        const ta = el('textarea', 'nsm-field-textarea');
        ta.rows = 3;
        ta.placeholder = f.placeholder || '';
        values[f.id] = f.defaultValue !== undefined ? String(f.defaultValue) : '';
        ta.value = values[f.id];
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
      askCard.append(wrap);
    }

    const footer = el('div', 'nsm-ask-footer');
    const cancelBtn = el('button', 'nsm-btn-ui', msg.cancelLabel || tr('page_ask_cancel'));
    cancelBtn.addEventListener('click', () => {
      askCard.classList.remove('visible');
      lastAskPayload = null;
      chrome.runtime
        .sendMessage({ type: 'TAB_UI_RESPONSE', requestId: msg.requestId, payload: { status: 'cancelled', values } })
        .catch(() => {});
    });
    footer.append(cancelBtn);

    if (!hasOnlyButtons) {
      const subBtn = el('button', 'nsm-btn-ui primary', msg.submitLabel || tr('page_ask_submit'));
      subBtn.addEventListener('click', () => submit(undefined));
      footer.append(subBtn);
    }
    askCard.append(footer);
  }

  function renderHandoffBar(msg) {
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
    const desc = el('div', 'nsm-desc', msg.instructions || tr('page_handoff_default_desc'));
    desc.style.marginBottom = '0';
    info.append(head, desc);

    const actions = el('div', 'nsm-handoff-actions');
    const contBtn = el('button', 'nsm-btn-ui primary', msg.continueLabel || tr('page_handoff_continue'));
    contBtn.addEventListener('click', () => {
      handoffBar.classList.remove('visible');
      lastHandoffPayload = null;
      chrome.runtime
        .sendMessage({ type: 'TAB_UI_RESPONSE', requestId: msg.requestId, payload: { status: 'continued' } })
        .catch(() => {});
    });
    const cancelBtn = el('button', 'nsm-btn-ui danger', msg.cancelLabel || tr('page_handoff_cancel'));
    cancelBtn.addEventListener('click', () => {
      handoffBar.classList.remove('visible');
      lastHandoffPayload = null;
      chrome.runtime
        .sendMessage({ type: 'TAB_UI_RESPONSE', requestId: msg.requestId, payload: { status: 'cancelled' } })
        .catch(() => {});
    });
    actions.append(contBtn, cancelBtn);
    row.append(info, actions);
    handoffBar.append(row);
  }

  function renderMockDock(msg) {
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

    const winBtns = el('div');
    winBtns.style.display = 'flex';
    winBtns.style.gap = '4px';
    const minBtn = el('button', 'nsm-mini-icon-btn', mockDockCollapsed ? '+' : '−');
    minBtn.addEventListener('click', () => {
      mockDockCollapsed = !mockDockCollapsed;
      renderMockDock(lastMockPayload);
    });
    const closeBtn = el('button', 'nsm-mini-icon-btn', '×');
    closeBtn.addEventListener('click', () => {
      mockDock.classList.remove('visible');
      lastMockPayload = null;
      chrome.runtime.sendMessage({ type: 'TAB_UI_DISMISS_FROM_PAGE', target: 'mock_switcher' }).catch(() => {});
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
      chip.addEventListener('click', () => {
        chrome.runtime
          .sendMessage({ type: 'TAB_UI_APPLY_MOCK_PRESET', presetId: p.id, autoReload })
          .catch(() => {});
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

    if (msg.blocking && msg.requestId) {
      const cont = el('button', 'nsm-btn-ui primary', tr('page_mock_continue'));
      cont.style.height = '25px';
      cont.style.fontSize = '11px';
      cont.addEventListener('click', () => {
        chrome.runtime
          .sendMessage({ type: 'TAB_UI_RESPONSE', requestId: msg.requestId, payload: { status: 'submitted' } })
          .catch(() => {});
      });
      footer.append(cont);
    }
    mockDock.append(footer);
  }

  function renderProgressCard(msg) {
    lastProgressPayload = msg;
    ensureShadowHost();
    if (msg.accentColor) applyAccentColor(msg.accentColor);
    progressCard.replaceChildren();
    progressCard.className = 'nsm-panel visible';

    const head = el('div', 'nsm-panel-head');
    const brand = el('div', 'nsm-panel-brand');
    brand.append(
      el('span', 'nsm-panel-title', msg.title || tr('page_prog_title')),
      msg.paused
        ? el('span', 'nsm-badge warn', tr('page_prog_paused_badge'))
        : el('span', 'nsm-badge accent', msg.agentName || 'Agent')
    );
    const closeBtn = el('button', 'nsm-mini-icon-btn', '×');
    closeBtn.addEventListener('click', () => {
      progressCard.classList.remove('visible');
      lastProgressPayload = null;
      chrome.runtime.sendMessage({ type: 'TAB_UI_DISMISS_FROM_PAGE', target: 'progress' }).catch(() => {});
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
        row.append(el('span', 'nsm-prog-dot'), el('span', '', s.title));
        list.append(row);
      }
      progressCard.append(list);
    }

    const actions = el('div', 'nsm-prog-actions');
    if (msg.allowPause !== false) {
      const pBtn = el('button', 'nsm-btn-ui', msg.paused ? tr('page_prog_resume') : tr('page_prog_pause'));
      pBtn.addEventListener('click', () => {
        chrome.runtime
          .sendMessage({ type: 'TAB_UI_PROGRESS_ACTION', action: msg.paused ? 'resume' : 'pause' })
          .catch(() => {});
      });
      actions.append(pBtn);
    }
    if (msg.allowSkip !== false) {
      const sBtn = el('button', 'nsm-btn-ui', tr('page_prog_skip'));
      sBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'TAB_UI_PROGRESS_ACTION', action: 'skip' }).catch(() => {});
      });
      actions.append(sBtn);
    }
    if (msg.allowCancel !== false) {
      const cBtn = el('button', 'nsm-btn-ui danger', tr('page_prog_cancel'));
      cBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'TAB_UI_PROGRESS_ACTION', action: 'cancel' }).catch(() => {});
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

  function updateCursorTransform(x, y, angle = 0) {
    if (!cursorEl) return;
    cursorEl.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) rotate(${angle.toFixed(2)}deg)`;
  }

  function spawnRipple(x, y, color = currentAccent) {
    ensureShadowHost();
    if (isHiddenForScreenshot) return;
    const ripple = el('div', 'nsm-click-ripple');
    ripple.style.left = `${Math.round(x)}px`;
    ripple.style.top = `${Math.round(y)}px`;
    ripple.style.borderColor = color;
    shadowRoot.appendChild(ripple);
    setTimeout(() => ripple.remove(), 500);
  }

  function animateCursorTo(targetX, targetY, opts = {}) {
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

    if (!motion) {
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
      function step(now) {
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

  function updateTabFavicon(accentColor) {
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

      ctx.strokeStyle = accentColor || '#3B82F6';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.fillStyle = accentColor || '#3B82F6';
      ctx.beginPath();
      ctx.arc(16, 16, 7, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(16, 16, 2.6, 0, Math.PI * 2);
      ctx.fill();

      const dataUrl = canvas.toDataURL('image/png');
      let link = faviconState.linkEl || document.querySelector('link[rel*="icon"]');
      if (link) {
        if (faviconState.originalHref === null) {
          faviconState.originalHref = link.getAttribute('href') || '';
        }
        faviconState.linkEl = link;
        link.setAttribute('href', dataUrl);
      } else {
        link = document.createElement('link');
        link.rel = 'icon';
        link.href = dataUrl;
        document.head.appendChild(link);
        faviconState.linkEl = link;
        faviconState.createdLink = true;
      }
      faviconState.activeColor = accentColor;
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
      faviconState.activeColor = null;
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
    chrome.runtime
      .sendMessage({
        type: 'EXFILTRATION_BLOCKED_AUDIT',
        destination: ev?.detail?.destination || '',
        url: location.href,
      })
      .catch(() => {});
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

  function renderTabAskBar(msg) {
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
    info.append(head);
    if (msg.hint) {
      const desc = el('div', 'nsm-desc', msg.hint);
      desc.style.marginBottom = '0';
      info.append(desc);
    }

    const actions = el('div', 'nsm-handoff-actions');
    const posBtn = el('button', 'nsm-mini-icon-btn', dockedBottom ? '↑' : '↓');
    posBtn.title = dockedBottom ? tr('page_move_top') : tr('page_move_bottom');
    posBtn.addEventListener('click', () => {
      dockedBottom = !dockedBottom;
      tabAskBar.classList.toggle('dock-bottom', dockedBottom);
      posBtn.textContent = dockedBottom ? '↑' : '↓';
    });

    const allowBtn = el('button', 'nsm-btn-ui primary', tr('page_tab_ask_allow'));
    allowBtn.addEventListener('click', () => {
      tabAskBar.classList.remove('visible');
      chrome.runtime
        .sendMessage({ type: 'TAB_ASK_RESPONSE', requestId: msg.requestId, decision: 'allow' })
        .catch(() => {});
    });

    const denyBtn = el('button', 'nsm-btn-ui danger', tr('page_tab_ask_deny'));
    denyBtn.addEventListener('click', () => {
      tabAskBar.classList.remove('visible');
      chrome.runtime
        .sendMessage({ type: 'TAB_ASK_RESPONSE', requestId: msg.requestId, decision: 'deny' })
        .catch(() => {});
    });

    actions.append(posBtn, allowBtn, denyBtn);
    row.append(info, actions);
    tabAskBar.append(row);
  }

  function startInteractivePicker(msg) {
    ensureShadowHost();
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

    let hoveredEl = null;
    let dragStart = null;

    function buildCssPath(node) {
      if (!node || !node.tagName) return '';
      if (node.id && !/^\d/.test(node.id)) return `#${CSS.escape(node.id)}`;
      for (const a of ['data-testid', 'data-test-id', 'data-qa', 'data-cy', 'name', 'aria-label']) {
        const v = node.getAttribute?.(a);
        if (v && v.length < 80) return `${node.tagName.toLowerCase()}[${a}="${v.replace(/"/g, '\\"')}"]`;
      }
      const parts = [];
      let cur = node;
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

    function cleanup() {
      pickerOverlay.classList.remove('visible');
      pickerOverlay.replaceChildren();
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('keydown', onKey, true);
    }

    function finish(payload) {
      cleanup();
      chrome.runtime
        .sendMessage({
          type: 'NSM_PICKER_RESULT',
          requestId: msg.requestId,
          ...payload,
        })
        .catch(() => {});
    }

    function onMove(e) {
      if (mode === 'element') {
        const path = e.composedPath ? e.composedPath() : [e.target];
        const target = path.find((n) => n && n.nodeType === 1 && n !== hostEl && !String(n.id || '').startsWith('nsm-'));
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
        tag.textContent = `${target.tagName.toLowerCase()}${target.id ? '#' + target.id : cls} (${Math.round(r.width)}×${Math.round(r.height)})`;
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

    function onDown(e) {
      if (mode !== 'region') return;
      e.preventDefault();
      e.stopPropagation();
      dragStart = { x: e.clientX, y: e.clientY };
    }

    function onUp(e) {
      if (mode !== 'region' || !dragStart) return;
      e.preventDefault();
      e.stopPropagation();
      const x0 = Math.round(Math.min(dragStart.x, e.clientX));
      const y0 = Math.round(Math.min(dragStart.y, e.clientY));
      const x1 = Math.round(Math.max(dragStart.x, e.clientX));
      const y1 = Math.round(Math.max(dragStart.y, e.clientY));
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

    function onClick(e) {
      if (mode !== 'element') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const elNode = hoveredEl || e.target;
      if (!elNode || !elNode.tagName) {
        finish({ status: 'cancelled', mode });
        return;
      }
      const r = elNode.getBoundingClientRect();
      const cs = window.getComputedStyle(elNode);
      finish({
        status: 'picked',
        mode: 'element',
        element: {
          tagName: elNode.tagName.toLowerCase(),
          id: elNode.id || '',
          className: typeof elNode.className === 'string' ? elNode.className.slice(0, 160) : '',
          selector: buildCssPath(elNode),
          text: (elNode.innerText || elNode.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 240),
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

    function onKey(e) {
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

  function setAnimationFreeze(freeze) {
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

  function renderPersistentStickerPins(stickers = []) {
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
        isResolved ? '#10b981' : '#f59e0b'
      };color:#09090b;font:700 11px Consolas,monospace;padding:3px 8px;border-radius:999px;box-shadow:0 4px 14px rgba(0,0,0,0.5);border:2px solid #fff;pointer-events:auto;cursor:help;`;
      pin.textContent = isResolved ? `#${s.index || idx + 1} ✓` : `#${s.index || idx + 1}`;
      pin.title = `${s.note || ''}${s.resolutionNote ? '\n✓ ' + s.resolutionNote : ''}`;
      stickerLayer.appendChild(pin);
    });
  }

  function startStickerAnnotationMode(msg) {
    ensureShadowHost();
    if (msg.accentColor) applyAccentColor(msg.accentColor);
    if (msg.freezeAnimations) setAnimationFreeze(true);

    stickerLayer.replaceChildren();
    const localStickers = Array.isArray(msg.existingStickers) ? [...msg.existingStickers] : [];
    renderPersistentStickerPins(localStickers);

    const toolbar = el('div', '');
    toolbar.style.cssText =
      'position:fixed;top:14px;left:50%;transform:translateX(-50%);background:rgba(15,16,22,0.96);border:1px solid var(--nsm-accent,#3B82F6);color:#FAFAFA;padding:7px 12px;border-radius:999px;display:flex;align-items:center;gap:8px;pointer-events:auto;box-shadow:0 12px 32px rgba(0,0,0,0.55);font-size:12px;';
    const titleSpan = el('span', '', msg.prompt || '📌 Click elements to attach feedback notes');
    const freezeBtn = el('button', 'nsm-btn-ui', animationsFrozen ? '❄️ Frozen' : '❄️ Freeze');
    freezeBtn.style.height = '24px';
    freezeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setAnimationFreeze(!animationsFrozen);
      freezeBtn.textContent = animationsFrozen ? '❄️ Frozen' : '❄️ Freeze';
    });
    const doneBtn = el('button', 'nsm-btn-ui primary', `✓ Done (${localStickers.length})`);
    doneBtn.style.height = '24px';
    const cancelBtn = el('button', 'nsm-btn-ui danger', '×');
    cancelBtn.style.height = '24px';
    toolbar.append(titleSpan, freezeBtn, doneBtn, cancelBtn);

    const hoverBox = el('div', 'nsm-picker-box');
    stickerLayer.append(toolbar, hoverBox);

    let activePopover = null;
    let hoveredTarget = null;

    function buildSelector(node) {
      if (!node || !node.tagName) return '';
      if (node.id && !/^\d/.test(node.id)) return `#${CSS.escape(node.id)}`;
      for (const a of ['data-testid', 'data-test-id', 'data-qa', 'data-cy', 'name', 'aria-label']) {
        const v = node.getAttribute?.(a);
        if (v && v.length < 80) return `${node.tagName.toLowerCase()}[${a}="${v.replace(/"/g, '\\"')}"]`;
      }
      const parts = [];
      let cur = node;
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

    function teardown(status) {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('keydown', onKey, true);
      toolbar.remove();
      hoverBox.remove();
      if (activePopover) activePopover.remove();
      renderPersistentStickerPins(localStickers);
      chrome.runtime
        .sendMessage({
          type: 'NSM_STICKER_SESSION_DONE',
          requestId: msg.requestId,
          status,
          stickers: localStickers,
        })
        .catch(() => {});
    }

    doneBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      teardown('done');
    });
    cancelBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      teardown('cancelled');
    });

    function onMove(e) {
      if (activePopover) return;
      const path = e.composedPath ? e.composedPath() : [e.target];
      if (path.includes(hostEl)) {
        hoverBox.style.display = 'none';
        return;
      }
      const target = path.find((n) => n && n.nodeType === 1 && n !== hostEl && !String(n.id || '').startsWith('nsm-'));
      if (!target) return;
      hoveredTarget = target;
      const r = target.getBoundingClientRect();
      hoverBox.style.display = 'block';
      hoverBox.style.left = `${Math.round(r.left)}px`;
      hoverBox.style.top = `${Math.round(r.top)}px`;
      hoverBox.style.width = `${Math.max(4, Math.round(r.width))}px`;
      hoverBox.style.height = `${Math.max(4, Math.round(r.height))}px`;
    }

    function onClick(e) {
      const path = e.composedPath ? e.composedPath() : [e.target];
      if (path.includes(hostEl)) return;
      if (activePopover) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const target = hoveredTarget || e.target;
      if (!target || !target.tagName) return;

      const r = target.getBoundingClientRect();
      const pop = el('div', 'nsm-panel visible');
      pop.style.cssText = `position:fixed;left:${Math.min(window.innerWidth - 290, Math.max(12, Math.round(e.clientX)))}px;top:${Math.min(window.innerHeight - 130, Math.max(54, Math.round(e.clientY + 10)))}px;width:276px;padding:10px;pointer-events:auto;z-index:2147483647;`;
      const inp = el('input', 'nsm-field-input');
      inp.type = 'text';
      inp.placeholder = 'Comment for agent (Enter to pin)...';
      const btnRow = el('div', '');
      btnRow.style.cssText = 'display:flex;justify-content:flex-end;gap:6px;margin-top:8px;';
      const addB = el('button', 'nsm-btn-ui primary', 'Pin Note');
      addB.style.height = '25px';
      const skipB = el('button', 'nsm-btn-ui', 'Cancel');
      skipB.style.height = '25px';

      const commitNote = () => {
        const note = inp.value.trim();
        pop.remove();
        activePopover = null;
        if (!note) return;
        const item = {
          id: `stk_${Date.now().toString(36)}_${localStickers.length + 1}`,
          index: localStickers.length + 1,
          note,
          status: 'open',
          selector: buildSelector(target),
          tagName: target.tagName.toLowerCase(),
          elementId: target.id || '',
          className: typeof target.className === 'string' ? target.className.slice(0, 120) : '',
          text: String(target.innerText || target.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160),
          coordinate: [Math.round(e.clientX), Math.round(e.clientY)],
          rect: {
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
          },
          createdAt: Date.now(),
        };
        localStickers.push(item);
        doneBtn.textContent = `✓ Done (${localStickers.length})`;
        renderPersistentStickerPins(localStickers);
        chrome.runtime
          .sendMessage({
            type: 'NSM_STICKER_ADDED',
            sticker: item,
          })
          .catch(() => {});
      };

      addB.addEventListener('click', commitNote);
      skipB.addEventListener('click', () => {
        pop.remove();
        activePopover = null;
      });
      inp.addEventListener('keydown', (ke) => {
        if (ke.key === 'Enter') {
          ke.preventDefault();
          commitNote();
        } else if (ke.key === 'Escape') {
          ke.preventDefault();
          pop.remove();
          activePopover = null;
        }
      });

      btnRow.append(skipB, addB);
      pop.append(inp, btnRow);
      stickerLayer.appendChild(pop);
      activePopover = pop;
      setTimeout(() => inp.focus(), 10);
    }

    function onKey(e) {
      if (e.key === 'Escape' && !activePopover) {
        e.preventDefault();
        teardown('done');
      }
    }

    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKey, true);
  }

  function showIndicators(label, accentColor) {
    ensureShadowHost();
    if (accentColor) applyAccentColor(accentColor);
    isAgentActive = true;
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
    isAgentActive = false;
    batchStepLabel = '';
    stopAudioKeepalive();
    restoreTabFavicon();
    if (!glowBorder) return;
    glowBorder.classList.remove('active');
    stopContainer.classList.remove('active');
    cursorEl.classList.remove('visible');
    permissionBanner.classList.remove('visible');
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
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
      for (const node of [glowBorder, stopContainer, cursorEl, permissionBanner, askCard, handoffBar, mockDock, progressCard, tabAskBar, tracePill, pickerOverlay, stickerLayer]) {
        if (node) node.style.visibility = 'hidden';
      }
      requestAnimationFrame(() => requestAnimationFrame(() => sendResponse({ success: true })));
      return true;
    }

    if (msg.type === 'SHOW_AFTER_TOOL_USE') {
      isHiddenForScreenshot = false;
      for (const node of [glowBorder, stopContainer, cursorEl, permissionBanner, askCard, handoffBar, mockDock, progressCard, tabAskBar, tracePill, pickerOverlay, stickerLayer]) {
        if (node) node.style.visibility = '';
      }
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

    if (msg.type === 'UPDATE_TRACE_PILL') {
      ensureShadowHost();
      if (tracePill) {
        if (msg.visible === false) {
          tracePill.classList.remove('visible');
        } else {
          tracePill.textContent = `⚡ ${msg.spanCount || 0} spans${msg.lastDurationMs !== undefined ? ` · ${msg.lastDurationMs}ms` : ''}`;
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
      if ((target === 'all' || target === 'ask') && askCard) {
        askCard.classList.remove('visible');
        lastAskPayload = null;
      }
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
