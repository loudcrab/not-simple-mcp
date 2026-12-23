// Not Simple MCP v2.1 — Opt-In Interactive In-Tab UI Overlay Orchestrator
// Supports 4 closed Shadow DOM overlays per tab:
// 1. 'ask' (declarative choices/forms for scenario branching)
// 2. 'handoff' (Human Handoff non-blocking bar for manual login/2FA/verification)
// 3. 'mock_switcher' (floating QA network_intercept preset dock)
// 4. 'progress' (step tracker + Pause / Skip / Cancel controls)

import { holderOf } from './running-call.ts';
import type { ToolArgs } from '../../protocol/tools/index.ts';
import type {
  AskPayload,
  HandoffPayload,
  MockSwitcherPayload,
  OverlayField,
  OverlayResponse,
  OverlayTarget,
  PageMessage,
  ProgressAction,
  ProgressPayload,
  SoundKind,
} from '../shared/messages.ts';
import type { CDPDebuggerManager } from './cdp-manager.ts';
import type { SessionInfo } from './dispatch.ts';
import type { TabGroupManager } from './tab-group-manager.ts';
import { tellPage } from './to-page.ts';
import { ensureVisualIndicator } from './tools/page-scripts.ts';

type OverlayArgs = Partial<ToolArgs<'tab_ui_overlay'>>;
type RouteConfig = Parameters<CDPDebuggerManager['addNetworkRoute']>[1];
type PromptKind = 'ask' | 'handoff' | 'mock_switcher';

interface MockPreset {
  id: string;
  label: string;
  description: string;
  routes: RouteConfig[];
}

interface MockState {
  presets: MockPreset[];
  activePresetId: string;
  autoReload: boolean;
  appliedRouteIds: string[];
  blockingRequestId: string | null;
  resolveOnSelect: boolean;
}

interface ControlState {
  paused: boolean;
  skipRequested: boolean;
  cancelled: boolean;
  pauseWaiters: (() => void)[];
}

interface OverlayState {
  ask?: AskPayload;
  handoff?: HandoffPayload;
  mockSwitcher?: MockSwitcherPayload;
  progress?: ProgressPayload;
}

interface PendingPrompt {
  tabId: number;
  kind: PromptKind;
  resolve(response: OverlayResponse): void;
}

interface OverlayDeps {
  tabGroupManager?: TabGroupManager;
  cdpManager?: Pick<CDPDebuggerManager, 'addNetworkRoute' | 'removeNetworkRoute' | 'listNetworkRoutes'> & Partial<Pick<CDPDebuggerManager, 'onDetached'>>;
  playOffscreenSound?: (kind: SoundKind) => unknown;
}

const DEFAULT_QA_MOCK_PRESETS = (urlPattern: string): MockPreset[] => [
  {
    id: 'empty_list',
    label: 'Empty 200',
    description: '200 OK with empty array/items payload',
    routes: [
      {
        urlPattern,
        routeAction: 'fulfill',
        status: 200,
        body: { items: [], data: [], results: [] },
      },
    ],
  },
  {
    id: 'server_500',
    label: 'HTTP 500',
    description: 'Simulate backend internal server error',
    routes: [
      {
        urlPattern,
        routeAction: 'fulfill',
        status: 500,
        body: { error: 'Simulated 500 Internal Server Error (Not Simple MCP)' },
      },
    ],
  },
  {
    id: 'slow_2s',
    label: 'Slow 2.5s',
    description: 'Delayed 200 response for skeleton/loading QA',
    routes: [
      {
        urlPattern,
        routeAction: 'fulfill',
        status: 200,
        delayMs: 2500,
        body: { delayed: true, items: [] },
      },
    ],
  },
];

const ALLOWED_FIELD_TYPES = new Set([
  'buttons',
  'radio',
  'checkbox',
  'select',
  'text',
  'textarea',
  'number',
]);

const timeoutOf = (args: OverlayArgs) => Math.min(600, Math.max(10, Number(args.timeoutSec || 300))) * 1000;

const identityOf = (session: SessionInfo | undefined, fallback: string) => ({
  agentName: session?.agentName || session?.baseTitle || session?.sessionId || fallback,
  accentColor: session?.accentColor || '#3B82F6',
});

function releaseWaiters(ctrl: ControlState) {
  for (const release of ctrl.pauseWaiters.splice(0)) release();
}

export class TabUiOverlayManager {
  private readonly tabGroupManager: TabGroupManager | null;
  private readonly cdp: NonNullable<OverlayDeps['cdpManager']> | null;
  private readonly playOffscreenSound: (kind: SoundKind) => unknown;
  private readonly pendingPrompts = new Map<string, PendingPrompt>();
  private readonly persistentOverlays = new Map<number, OverlayState>();
  private readonly tabControls = new Map<number, ControlState>();
  private readonly tabMockPresets = new Map<number, MockState>();

  constructor({ tabGroupManager, cdpManager, playOffscreenSound }: OverlayDeps = {}) {
    this.tabGroupManager = tabGroupManager || null;
    this.cdp = cdpManager || null;
    this.playOffscreenSound = playOffscreenSound || (() => {});
    // The routes go with the debugger: the switcher must not show them as active.
    this.cdp?.onDetached?.((tabId) => {
      const mockState = this.tabMockPresets.get(tabId);
      if (!mockState?.appliedRouteIds.length) return;
      Object.assign(mockState, { activePresetId: '__live__', appliedRouteIds: [] });
      this.syncMockSwitcher(tabId, mockState).catch(() => {});
    });
  }

  private syncMockSwitcher(tabId: number, { activePresetId, autoReload, appliedRouteIds }: MockState) {
    const state = { activePresetId, autoReload, activeRoutesCount: appliedRouteIds.length };
    const shown = this.persistentOverlays.get(tabId)?.mockSwitcher;
    if (shown) Object.assign(shown, state);
    return this.sendToTab(tabId, { type: 'TAB_UI_SYNC_MOCK_SWITCHER', ...state });
  }

  getOrCreateOverlayState(tabId: number): OverlayState {
    let st = this.persistentOverlays.get(tabId);
    if (!st) {
      st = {};
      this.persistentOverlays.set(tabId, st);
    }
    return st;
  }

  getOrCreateControlState(tabId: number): ControlState {
    let ctrl = this.tabControls.get(tabId);
    if (!ctrl) {
      ctrl = { paused: false, skipRequested: false, cancelled: false, pauseWaiters: [] };
      this.tabControls.set(tabId, ctrl);
    }
    return ctrl;
  }

  private waitForUser(
    { requestId, tabId, kind }: { requestId: string; tabId: number; kind: PromptKind },
    timeoutMs: number,
    payload: PageMessage
  ): Promise<OverlayResponse> {
    return new Promise((resolve) => {
      const end = (status: string) => this.pendingPrompts.get(requestId)?.resolve({ status });
      const timer = setTimeout(end, timeoutMs, 'timeout');

      this.pendingPrompts.set(requestId, {
        tabId,
        kind,
        resolve: (response) => {
          clearTimeout(timer);
          unsubscribe?.();
          this.pendingPrompts.delete(requestId);
          resolve(response);
        },
      });
      const unsubscribe = holderOf(tabId)?.onStop(() => end('cancelled'));

      this.sendToTab(tabId, payload);
    });
  }

  async sendToTab(tabId: number, payload: PageMessage) {
    if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) return;
    if (await tellPage(tabId, payload)) return;
    await ensureVisualIndicator(tabId);
    await tellPage(tabId, payload);
  }

  async rehydrateTab(tabId: number) {
    const state = this.persistentOverlays.get(tabId);
    if (!state) return;
    if (state.handoff) await this.sendToTab(tabId, state.handoff);
    if (state.mockSwitcher) await this.sendToTab(tabId, state.mockSwitcher);
    if (state.progress) await this.sendToTab(tabId, state.progress);
    if (state.ask) await this.sendToTab(tabId, state.ask);
  }

  sanitizeFields(rawFields: OverlayArgs['fields']): OverlayField[] {
    if (!Array.isArray(rawFields)) return [];
    return rawFields.slice(0, 20).map((f, idx) => {
      const type = ALLOWED_FIELD_TYPES.has(f?.type) ? f.type : 'text';
      const options = Array.isArray(f?.options)
        ? (f.options as ({ value?: unknown; label?: unknown } | string | number)[]).slice(0, 40).map((opt) =>
            typeof opt === 'object' && opt !== null
              ? {
                  value: String(opt.value ?? opt.label ?? ''),
                  label: String(opt.label ?? opt.value ?? ''),
                }
              : { value: String(opt), label: String(opt) }
          )
        : [];
      return {
        id: String(f?.id || `field_${idx + 1}`),
        type,
        label: String(f?.label || f?.id || `Option ${idx + 1}`).slice(0, 200),
        placeholder: f?.placeholder ? String(f.placeholder).slice(0, 160) : '',
        defaultValue: f?.defaultValue !== undefined ? f.defaultValue : '',
        required: Boolean(f?.required),
        options,
      };
    });
  }

  normalizePresets(rawPresets: OverlayArgs['presets'], urlPattern: string): MockPreset[] {
    const custom: Partial<Record<keyof MockPreset, unknown>>[] = Array.isArray(rawPresets) && rawPresets.length > 0 ? rawPresets : DEFAULT_QA_MOCK_PRESETS(urlPattern);
    const hasLive = custom.some((p) => p && p.id === '__live__');
    const normalizedCustom = custom.slice(0, 15).map((p, idx) => ({
      id: String(p?.id || `preset_${idx + 1}`),
      label: String(p?.label || p?.id || `Preset ${idx + 1}`).slice(0, 40),
      description: p?.description ? String(p.description).slice(0, 160) : '',
      routes: Array.isArray(p?.routes) ? p.routes : [],
    }));
    if (hasLive) return normalizedCustom;
    return [
      {
        id: '__live__',
        label: 'Live (No Mock)',
        description: 'Passthrough real network requests',
        routes: [],
      },
      ...normalizedCustom,
    ];
  }

  async focusTabIfRequested(session: SessionInfo | undefined, tabId: number, focus = true) {
    if (!focus || !this.tabGroupManager || !session?.sessionId) return;
    await this.tabGroupManager
      .manageSessionGroup(session.sessionId, {
        action: 'present_result',
        tabId,
        focusWindow: true,
      })
      .catch(() => {});
  }

  async execute(session: SessionInfo, tabId: number, args: OverlayArgs = {}) {
    const action = args.action || 'ask';
    if (action === 'ask') return this.handleAsk(session, tabId, args);
    if (action === 'handoff') return this.handleHandoff(session, tabId, args);
    if (action === 'mock_switcher') return this.handleMockSwitcher(session, tabId, args);
    if (action === 'progress') return this.handleProgress(session, tabId, args);
    if (action === 'get_state') return this.handleGetState(tabId);
    if (action === 'dismiss') return this.dismiss(tabId, args.target || 'all');
    throw new Error(`Unknown tab_ui_overlay action: ${action}`);
  }

  async handleAsk(session: SessionInfo, tabId: number, args: OverlayArgs) {
    const sessionId = session?.sessionId || 'default';
    await this.focusTabIfRequested(session, tabId, args.focusTab !== false);
    if (this.tabGroupManager) {
      await this.tabGroupManager.markWaitingForAck(sessionId, tabId).catch(() => {});
    }
    this.playOffscreenSound('action_required');

    const requestId = `tabui_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const timeoutMs = timeoutOf(args);
    const fields = this.sanitizeFields(args.fields);
    if (fields.length === 0) {
      fields.push({
        id: 'choice',
        type: 'buttons',
        label: '',
        options: [
          { value: 'continue', label: args.submitLabel || 'Continue' },
          { value: 'skip', label: 'Skip' },
        ],
      });
    }

    const payload: AskPayload = {
      type: 'TAB_UI_SHOW_ASK',
      requestId,
      ...identityOf(session, 'default'),
      title: String(args.title || '').slice(0, 140),
      description: args.description ? String(args.description).slice(0, 800) : '',
      fields,
      submitLabel: args.submitLabel ? String(args.submitLabel).slice(0, 40) : '',
      cancelLabel: args.cancelLabel ? String(args.cancelLabel).slice(0, 40) : '',
      position: args.position && ['center', 'top-right', 'bottom-right'].includes(args.position) ? args.position : 'center',
    };

    const st = this.getOrCreateOverlayState(tabId);
    st.ask = payload;

    const result = await this.waitForUser({ requestId, tabId, kind: 'ask' }, timeoutMs, payload);

    delete st.ask;
    await this.sendToTab(tabId, { type: 'TAB_UI_DISMISS', target: 'ask' });
    if (this.tabGroupManager) {
      await this.tabGroupManager.markRunning(sessionId).catch(() => {});
    }

    return {
      tabId,
      action: 'ask',
      status: result?.status || 'cancelled',
      button: result?.button,
      values: result?.values || {},
    };
  }

  async handleHandoff(session: SessionInfo, tabId: number, args: OverlayArgs) {
    const sessionId = session?.sessionId || 'default';
    await this.focusTabIfRequested(session, tabId, args.focusTab !== false);
    if (this.tabGroupManager) {
      await this.tabGroupManager.markWaitingForAck(sessionId, tabId).catch(() => {});
    }
    this.playOffscreenSound('action_required');

    const requestId = `handoff_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const timeoutMs = timeoutOf(args);

    const payload: HandoffPayload = {
      type: 'TAB_UI_SHOW_HANDOFF',
      requestId,
      ...identityOf(session, 'default'),
      title: String(args.title || '').slice(0, 140),
      instructions: String(args.instructions || args.description || '').slice(0, 800),
      continueLabel: args.continueLabel ? String(args.continueLabel).slice(0, 40) : '',
      cancelLabel: args.cancelLabel ? String(args.cancelLabel).slice(0, 40) : '',
    };

    const st = this.getOrCreateOverlayState(tabId);
    st.handoff = payload;

    const result = await this.waitForUser({ requestId, tabId, kind: 'handoff' }, timeoutMs, payload);

    delete st.handoff;
    await this.sendToTab(tabId, { type: 'TAB_UI_DISMISS', target: 'handoff' });
    if (this.tabGroupManager) {
      await this.tabGroupManager.markRunning(sessionId).catch(() => {});
    }

    const tab =
      typeof chrome !== 'undefined' && chrome.tabs?.get
        ? await chrome.tabs.get(tabId).catch(() => null)
        : null;

    return {
      tabId,
      action: 'handoff',
      status: result?.status === 'submitted' || result?.status === 'continued' ? 'continued' : result?.status || 'cancelled',
      url: tab?.url || '',
      title: tab?.title || '',
    };
  }

  async handleMockSwitcher(session: SessionInfo, tabId: number, args: OverlayArgs) {
    const sessionId = session?.sessionId || 'default';
    const presets = this.normalizePresets(args.presets, args.urlPattern || '*api*');
    const existing = this.tabMockPresets.get(tabId);

    const mockState: MockState = {
      presets,
      activePresetId: existing?.activePresetId || '__live__',
      autoReload: args.autoReload !== undefined ? Boolean(args.autoReload) : Boolean(existing?.autoReload),
      appliedRouteIds: existing?.appliedRouteIds || [],
      blockingRequestId: null,
      resolveOnSelect: Boolean(args.resolveOnSelect),
    };
    this.tabMockPresets.set(tabId, mockState);

    if (args.applyPresetId) {
      await this.applyMockPreset(tabId, args.applyPresetId, false);
    }

    const requestId = args.blocking ? `mock_${Date.now()}_${Math.random().toString(36).slice(2, 7)}` : null;
    if (requestId) {
      mockState.blockingRequestId = requestId;
      await this.focusTabIfRequested(session, tabId, args.focusTab !== false);
      if (this.tabGroupManager) {
        await this.tabGroupManager.markWaitingForAck(sessionId, tabId).catch(() => {});
      }
      this.playOffscreenSound('action_required');
    }

    const payload: MockSwitcherPayload = {
      type: 'TAB_UI_SHOW_MOCK_SWITCHER',
      requestId,
      blocking: requestId !== null,
      ...identityOf(session, 'default'),
      title: args.title ? String(args.title).slice(0, 80) : '',
      presets: presets.map(({ id, label, description, routes }) => ({
        id,
        label,
        description,
        routeCount: routes.length,
      })),
      activePresetId: mockState.activePresetId,
      autoReload: mockState.autoReload,
      activeRoutesCount: mockState.appliedRouteIds.length,
    };

    const st = this.getOrCreateOverlayState(tabId);
    st.mockSwitcher = payload;

    if (!requestId) {
      await this.sendToTab(tabId, payload);
      return {
        tabId,
        action: 'mock_switcher',
        status: 'shown',
        activePresetId: mockState.activePresetId,
        presetsCount: presets.length,
        activeRoutes: this.cdp ? this.cdp.listNetworkRoutes(tabId) : [],
      };
    }

    const timeoutMs = timeoutOf(args);
    const result = await this.waitForUser({ requestId, tabId, kind: 'mock_switcher' }, timeoutMs, payload);

    mockState.blockingRequestId = null;
    // Gone when the overlay was dismissed instead of answered.
    if (st.mockSwitcher) {
      st.mockSwitcher.blocking = false;
      st.mockSwitcher.requestId = null;
      await this.sendToTab(tabId, st.mockSwitcher);
    }

    if (this.tabGroupManager) {
      await this.tabGroupManager.markRunning(sessionId).catch(() => {});
    }

    return {
      tabId,
      action: 'mock_switcher',
      status: result?.status === 'submitted' ? 'continued' : result?.status || 'continued',
      activePresetId: mockState.activePresetId,
      activeRoutes: this.cdp ? this.cdp.listNetworkRoutes(tabId) : [],
    };
  }

  private async removeMockRoutes(tabId: number, mockState: MockState) {
    for (const routeId of mockState.appliedRouteIds.splice(0)) {
      await this.cdp?.removeNetworkRoute(tabId, routeId).catch(() => {});
    }
  }

  private async endMocks(tabId: number) {
    const mockState = this.tabMockPresets.get(tabId);
    if (!mockState) return;
    this.tabMockPresets.delete(tabId);
    mockState.activePresetId = '__live__';
    await this.removeMockRoutes(tabId, mockState);
  }

  async applyMockPreset(tabId: number, presetId: string, autoReload = false) {
    const mockState = this.tabMockPresets.get(tabId);
    if (!mockState) return { ok: false, error: 'No mock switcher configured on this tab' };

    const target = mockState.presets.find((p) => p.id === presetId) || mockState.presets[0];
    if (!target) return { ok: false, error: `Preset '${presetId}' not found` };

    if (this.cdp) {
      await this.removeMockRoutes(tabId, mockState);
      for (const r of target.routes || []) {
        const added = await this.cdp.addNetworkRoute(tabId, r);
        if (added?.routeId) mockState.appliedRouteIds.push(added.routeId);
      }
    }

    mockState.activePresetId = target.id;
    mockState.autoReload = Boolean(autoReload);

    await this.syncMockSwitcher(tabId, mockState);

    if (mockState.autoReload && typeof chrome !== 'undefined' && chrome.tabs?.reload) {
      await chrome.tabs.reload(tabId).catch(() => {});
    }

    if (mockState.resolveOnSelect && mockState.blockingRequestId) {
      this.handleTabResponse(mockState.blockingRequestId, {
        status: 'submitted',
      });
    }

    return {
      ok: true,
      tabId,
      activePresetId: mockState.activePresetId,
      activeRoutesCount: mockState.appliedRouteIds.length,
    };
  }

  async handleProgress(session: SessionInfo, tabId: number, args: OverlayArgs) {
    const ctrl = this.getOrCreateControlState(tabId);
    const steps = Array.isArray(args.steps)
      ? args.steps.slice(0, 12).map((s, idx) => ({
          title: String(s?.title || s?.label || `Step ${idx + 1}`).slice(0, 100),
          status: ['pending', 'in_progress', 'done', 'error', 'skipped'].includes(s?.status as string)
            ? (s.status as string)
            : 'pending',
        }))
      : [];

    const payload: ProgressPayload = {
      type: 'TAB_UI_SHOW_PROGRESS',
      ...identityOf(session, 'Agent'),
      title: String(args.title || '').slice(0, 100),
      message: String(args.message || '').slice(0, 260),
      steps,
      allowPause: args.allowPause !== false,
      allowSkip: args.allowSkip !== false,
      allowCancel: args.allowCancel !== false,
      paused: ctrl.paused,
    };

    const st = this.getOrCreateOverlayState(tabId);
    st.progress = payload;
    await this.sendToTab(tabId, payload);

    if (args.waitWhilePaused !== false && ctrl.paused && !ctrl.cancelled) {
      await new Promise<void>((resolve) => {
        ctrl.pauseWaiters.push(resolve);
        holderOf(tabId)?.onStop(resolve);
      });
    }

    const skipRequested = ctrl.skipRequested;
    if (skipRequested) ctrl.skipRequested = false;

    return {
      tabId,
      action: 'progress',
      status: 'updated',
      paused: ctrl.paused,
      skipRequested,
      cancelled: ctrl.cancelled,
    };
  }

  handleProgressAction(tabId: number, action: ProgressAction) {
    const ctrl = this.getOrCreateControlState(tabId);
    if (action === 'pause') {
      ctrl.paused = true;
    } else if (action === 'resume') {
      ctrl.paused = false;
      releaseWaiters(ctrl);
    } else if (action === 'skip') {
      ctrl.skipRequested = true;
      if (ctrl.paused) {
        ctrl.paused = false;
        releaseWaiters(ctrl);
      }
    } else if (action === 'cancel') {
      ctrl.cancelled = true;
      ctrl.paused = false;
      releaseWaiters(ctrl);
    }

    const st = this.persistentOverlays.get(tabId);
    if (st?.progress) {
      st.progress.paused = ctrl.paused;
      this.sendToTab(tabId, st.progress);
    }

    return { ok: true, paused: ctrl.paused, skipRequested: ctrl.skipRequested, cancelled: ctrl.cancelled };
  }

  handleGetState(tabId: number) {
    const ctrl = this.tabControls.get(tabId) || { paused: false, skipRequested: false, cancelled: false };
    const mockState = this.tabMockPresets.get(tabId);
    return {
      tabId,
      controls: {
        paused: ctrl.paused,
        skipRequested: ctrl.skipRequested,
        cancelled: ctrl.cancelled,
      },
      mockSwitcher: mockState
        ? {
            activePresetId: mockState.activePresetId,
            autoReload: mockState.autoReload,
            activeRoutes: this.cdp ? this.cdp.listNetworkRoutes(tabId) : [],
          }
        : null,
    };
  }

  handleTabResponse(requestId: string, payload: OverlayResponse) {
    const pending = this.pendingPrompts.get(requestId);
    if (!pending) return false;
    pending.resolve(payload);
    return true;
  }

  async dismiss(tabId: number, target: OverlayTarget = 'all') {
    const st = this.persistentOverlays.get(tabId);
    const targets: OverlayTarget[] = target === 'all' ? ['ask', 'handoff', 'mock_switcher', 'progress'] : [target];

    if (st) {
      for (const t of targets) {
        if (t === 'mock_switcher') delete st.mockSwitcher;
        else if (t !== 'all') delete st[t];
      }
      if (!st.ask && !st.handoff && !st.mockSwitcher && !st.progress) {
        this.persistentOverlays.delete(tabId);
      }
    }
    if (targets.includes('mock_switcher')) await this.endMocks(tabId);

    for (const [reqId, p] of Array.from(this.pendingPrompts.entries())) {
      if (p.tabId === tabId && (target === 'all' || p.kind === target)) {
        p.resolve({ status: 'dismissed' });
        this.pendingPrompts.delete(reqId);
      }
    }

    if (targets.includes('progress')) {
      const ctrl = this.tabControls.get(tabId);
      if (ctrl) {
        releaseWaiters(ctrl);
        this.tabControls.delete(tabId);
      }
    }

    await this.sendToTab(tabId, { type: 'TAB_UI_DISMISS', target });
    return { tabId, dismissed: target };
  }

  async cancelAll(reason = 'cancelled') {
    const mocksEnded = Promise.all(Array.from(this.tabMockPresets.keys(), (tabId) => this.endMocks(tabId)));

    for (const p of Array.from(this.pendingPrompts.values())) {
      p.resolve({ status: reason });
    }
    this.pendingPrompts.clear();

    for (const ctrl of this.tabControls.values()) {
      ctrl.cancelled = true;
      ctrl.paused = false;
      releaseWaiters(ctrl);
    }
    this.tabControls.clear();

    for (const tabId of Array.from(this.persistentOverlays.keys())) {
      await this.sendToTab(tabId, { type: 'TAB_UI_DISMISS', target: 'all' });
    }
    this.persistentOverlays.clear();
    await mocksEnded;
  }

  cleanupTab(tabId: number) {
    for (const [reqId, p] of Array.from(this.pendingPrompts.entries())) {
      if (p.tabId === tabId) {
        p.resolve({ status: 'tab_closed' });
        this.pendingPrompts.delete(reqId);
      }
    }
    const ctrl = this.tabControls.get(tabId);
    if (ctrl) {
      releaseWaiters(ctrl);
      this.tabControls.delete(tabId);
    }
    this.persistentOverlays.delete(tabId);
    this.tabMockPresets.delete(tabId);
  }
}
