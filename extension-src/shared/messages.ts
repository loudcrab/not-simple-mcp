import type { ToolArgs } from '../../protocol/tools/index.ts';

export type RiskTierName = 'safe_read' | 'interact' | 'sensitive' | 'blocked';
export type ApprovalDecision = 'allow_once' | 'allow_hour' | 'allow_session' | 'allow_domain' | 'deny';
export type SoundKind = 'action_required' | 'complete' | 'error';
export type OverlayTarget = 'all' | 'ask' | 'handoff' | 'mock_switcher' | 'progress';
export type ProgressAction = 'pause' | 'resume' | 'skip' | 'cancel';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Sticker {
  id: string;
  index: number;
  note: string;
  status: string;
  selector?: string;
  tagName?: string;
  elementId?: string;
  className?: string;
  text?: string;
  coordinate?: number[];
  rect?: Rect;
  createdAt?: number;
  resolvedAt?: number;
  resolutionNote?: string;
  ref?: string;
  framework?: NsmFrameworkInfo;
  componentNote?: string;
}

export interface PickedElement {
  tagName: string;
  id: string;
  className: string;
  selector: string;
  text: string;
  ariaLabel: string;
  placeholder: string;
  href: string;
  inShadowDom: boolean;
  coordinate: [number, number];
  rect: Rect;
  region: [number, number, number, number];
  styles: { color: string; backgroundColor: string; fontSize: string; display: string; position: string };
  ref?: string | null;
  framework?: NsmFrameworkInfo | null;
  componentNote?: string;
}

export interface PickerResult {
  status: 'picked' | 'cancelled' | 'timeout' | 'error';
  mode?: 'element' | 'region';
  fullViewport?: boolean;
  region?: [number, number, number, number];
  viewport?: { width: number; height: number };
  element?: PickedElement;
  error?: string;
}

export interface StickerSessionResult {
  status: 'done' | 'cancelled' | 'timeout' | 'error';
  stickers?: Sticker[];
  error?: string;
}

export interface OverlayField {
  id: string;
  type: string;
  label: string;
  placeholder?: string;
  defaultValue?: unknown;
  required?: boolean;
  options: { value: string; label: string }[];
}

export interface OverlayResponse {
  status: string;
  button?: string;
  values?: Record<string, unknown>;
}

export interface AskPayload {
  type: 'TAB_UI_SHOW_ASK';
  requestId: string;
  agentName: string;
  accentColor?: string;
  title: string;
  description: string;
  fields: OverlayField[];
  submitLabel: string;
  cancelLabel: string;
  position: string;
}

export interface HandoffPayload {
  type: 'TAB_UI_SHOW_HANDOFF';
  requestId: string;
  agentName: string;
  accentColor?: string;
  title: string;
  instructions: string;
  continueLabel: string;
  cancelLabel: string;
}

export interface MockSwitcherPayload {
  type: 'TAB_UI_SHOW_MOCK_SWITCHER';
  requestId: string | null;
  blocking: boolean;
  agentName: string;
  accentColor?: string;
  title: string;
  presets: { id: string; label: string; description: string; routeCount: number }[];
  activePresetId: string;
  autoReload: boolean;
  activeRoutesCount: number;
}

export interface ProgressPayload {
  type: 'TAB_UI_SHOW_PROGRESS';
  requestId?: string;
  agentName: string;
  accentColor?: string;
  title: string;
  message: string;
  steps: { title: string; status: string }[];
  paused: boolean;
  allowPause: boolean;
  allowSkip: boolean;
  allowCancel: boolean;
}

export interface PermissionPromptPayload {
  type: 'SHOW_PERMISSION_PROMPT';
  requestId: string;
  agentName: string;
  toolName: string;
  domain: string;
  riskTier: string;
  summary: string;
  detailPreview: string;
}

/** Service worker (and popup) → content/agent-visual-indicator.ts. */
export type PageMessage =
  | { type: 'SHOW_AGENT_INDICATORS'; label?: string; accentColor?: string; agentName?: string }
  | { type: 'HIDE_AGENT_INDICATORS' }
  | { type: 'HIDE_FOR_TOOL_USE' }
  | { type: 'SHOW_AFTER_TOOL_USE' }
  | { type: 'NSM_SET_ANIMATION_FREEZE'; frozen: boolean }
  | {
      type: 'NSM_START_STICKER_MODE';
      requestId: string;
      prompt: string;
      freezeAnimations: boolean;
      accentColor?: string;
      existingStickers: Sticker[];
    }
  | { type: 'NSM_SYNC_STICKERS'; stickers: Sticker[] }
  | { type: 'NSM_CLEAR_STICKERS' }
  | { type: 'UPDATE_PHANTOM_CURSOR_STEP'; step: number; total: number; tool?: string }
  | { type: 'UPDATE_TAB_ICON'; active?: boolean; accentColor?: string }
  | {
      type: 'SHOW_TAB_ASK';
      requestId: string;
      agentName: string;
      accentColor?: string;
      hint: string;
      position: 'top' | 'bottom';
    }
  | { type: 'HIDE_TAB_ASK' }
  | { type: 'NSM_STOP_PICKER' }
  | {
      type: 'NSM_START_PICKER';
      requestId: string;
      mode: 'element' | 'region';
      prompt: string;
      accentColor?: string;
    }
  | {
      type: 'UPDATE_TRACE_PILL';
      visible: boolean;
      spanCount: number;
      lastTool?: string;
      lastDurationMs?: number;
    }
  | {
      type: 'CURSOR_ACTION';
      action: string;
      x: number;
      y: number;
      startX?: number;
      startY?: number;
      label?: string;
      statusText?: string;
      accentColor?: string;
      agentName?: string;
    }
  | PermissionPromptPayload
  | { type: 'HIDE_PERMISSION_PROMPT'; requestId: string }
  | AskPayload
  | HandoffPayload
  | MockSwitcherPayload
  | { type: 'TAB_UI_SYNC_MOCK_SWITCHER'; activePresetId: string; autoReload: boolean; activeRoutesCount: number }
  | ProgressPayload
  | { type: 'TAB_UI_DISMISS'; target?: OverlayTarget };

export interface WorkflowStep {
  type: string;
  ts?: number;
  url?: string;
  selector?: string;
  label?: string;
  tag?: string;
  description?: string;
  value?: string | boolean;
  /** The value is a secret, so the recording does not have it. */
  leftOut?: boolean;
  key?: string;
  coordinate?: number[];
  ref?: string | null;
  source?: string | null;
  [extra: string]: unknown;
}

export interface GifFrame {
  dataUrl: string;
  timestamp: number;
  delay: number;
  coordinate: number[] | null;
  startCoordinate: number[] | null;
  label: string;
}

/** Service worker → offscreen document. */
export type OffscreenMessage =
  | { type: 'PLAY_NOTIFICATION_SOUND'; kind: SoundKind; tone: string; volume: number }
  | { type: 'GENERATE_GIF'; frames: GifFrame[]; options: Record<string, unknown> }
  | { type: 'SCREENCAST_START'; tabId: number; width: number; height: number; fps: number }
  | { type: 'SCREENCAST_FRAME'; tabId: number; data: string; format: string }
  | { type: 'SCREENCAST_STOP'; tabId: number }
  | { type: 'SCREENCAST_ABORT'; tabId: number };

/** Content scripts → service worker. */
export type ContentMessage =
  | { type: 'OPEN_BG_TAB_FROM_GUARD'; url: string }
  | { type: 'STOP_AGENT_FROM_PAGE' }
  | { type: 'PERMISSION_PROMPT_RESPONSE'; requestId: string; decision: ApprovalDecision }
  | { type: 'TAB_ASK_RESPONSE'; requestId: string; decision: 'allow' | 'deny' }
  | ({ type: 'NSM_PICKER_RESULT'; requestId: string } & PickerResult)
  | { type: 'NSM_STICKER_ADDED'; sticker: Sticker }
  | ({ type: 'NSM_STICKER_SESSION_DONE'; requestId: string } & StickerSessionResult)
  | { type: 'WORKFLOW_RECORDER_STEP'; step: WorkflowStep }
  | { type: 'EXFILTRATION_BLOCKED_AUDIT'; destination: string; url: string }
  | { type: 'UI_DOWNLOAD_TRACE_FROM_PILL' }
  | { type: 'TAB_UI_RESPONSE'; requestId: string; payload: OverlayResponse }
  | { type: 'TAB_UI_APPLY_MOCK_PRESET'; presetId: string; autoReload: boolean; tabId?: number }
  | { type: 'TAB_UI_PROGRESS_ACTION'; action: ProgressAction; tabId?: number }
  | { type: 'TAB_UI_DISMISS_FROM_PAGE'; target: OverlayTarget; tabId?: number };

export interface SoundSettings {
  enabled: boolean;
  /** 0..1 */
  volume: number;
  tone: string;
  onActionRequired: boolean;
  onComplete: boolean;
  onError: boolean;
  systemNotifications: boolean;
}

export type Lifecycle = 'auto' | 'ephemeral' | 'keep';

export interface LifecycleSettings {
  defaultLifecycle: Lifecycle;
  autoIdleTimeoutMinutes: number;
  closeAutoGroupsOnDisconnect: boolean;
  defaultIsolatedWindow: boolean;
  guardUnfocusedWindows: boolean;
}

export type SecurityPreset = 'smart_guard' | 'strict_ask' | 'autopilot';

/** What the rules of an administrator take out of the person's hands. */
export interface LockedSettings {
  switches: (keyof SecuritySettings)[];
  /** Modes that are too loose. */
  presets: SecurityPreset[];
  blockedDomains: string[];
}

export interface SecuritySettings {
  preset: SecurityPreset;
  protectSensitiveSites: boolean;
  allowFileUrls: boolean;
  confirmNewDomains: boolean;
  confirmJsExecution: boolean;
  confirmFileUpload: boolean;
  confirmNetworkBody: boolean;
  confirmNetworkMock: boolean;
  confirmStorageAccess: boolean;
  confirmWorkspaceRead: boolean;
  confirmAdoptTab: boolean;
  confirmDangerousClicks: boolean;
  confirmDomainTransition: boolean;
  enableInteractiveTabUi: boolean;
  allowedDomains: string[];
  blockedDomains: string[];
}

/** Popup, side panel, options and devtools → service worker. */
export type UiMessage =
  | { type: 'UI_GET_STATE' | 'POPUP_GET_STATE' }
  | { type: 'UI_RESOLVE_APPROVAL'; requestId: string; decision: ApprovalDecision }
  | { type: 'UI_GET_PROTECTED_INPUT'; requestId: string }
  | { type: 'UI_PROTECTED_INPUT_DONE'; requestId: string; filled: boolean }
  | { type: 'DEVTOOLS_SELECTION_UPDATED'; tabId: number; selection: DevToolsSelection }
  | { type: 'UI_START_STICKERS' }
  | { type: 'UI_USERSCRIPT_ACTION'; payload: Partial<ToolArgs<'userscript_manager'>> }
  | { type: 'UI_EXPORT_TRACE'; downloadDirect?: boolean }
  | { type: 'UI_TOGGLE_TRACE_PILL'; enabled: boolean }
  | { type: 'UI_START_PICKER'; mode?: 'element' | 'region' }
  | { type: 'UI_SHARE_ACTIVE_TAB'; sessionId?: string }
  | { type: 'UI_WORKFLOW_ACTION'; payload: Partial<ToolArgs<'workflow_recorder'>> }
  | { type: 'UI_PAUSE_SCHEDULE'; scheduleId: string; paused: boolean }
  | { type: 'UI_UPDATE_SECURITY'; settings: Partial<SecuritySettings> }
  | { type: 'UI_UPDATE_SOUND'; settings: Partial<SoundSettings> }
  | { type: 'UI_TEST_SOUND'; kind?: SoundKind; tone?: string; volume?: number }
  | { type: 'POPUP_SET_PERMISSION_MODE'; mode: string }
  | { type: 'UI_UPDATE_LIFECYCLE'; settings: Partial<LifecycleSettings> }
  | { type: 'UI_TOGGLE_PIN_SESSION' | 'UI_FOCUS_SESSION' | 'UI_CLOSE_SESSION_GROUP'; sessionId: string }
  | { type: 'UI_CLEANUP_COMPLETED' }
  | { type: 'UI_NEW_GROUP' }
  | { type: 'UI_EMERGENCY_STOP' }
  | { type: 'UI_GET_AUDIT_LOG'; limit?: number; sessionId?: string; riskTier?: string }
  | { type: 'UI_CLEAR_AUDIT_LOG' }
  | { type: 'UI_NEW_PAIRING_CODE' }
  | { type: 'UI_TAKE_GIF'; id: string }
  | { type: 'UI_OPEN_SIDEPANEL' }
  | { type: 'UI_OPEN_OPTIONS' }
  | { type: 'UI_INSTALL_UPDATE' }
  | { type: 'POPUP_EXECUTE_TOOL'; tool: string; sessionId?: string; arguments?: Record<string, unknown> }
  | { type: 'UI_SAVE_BRIDGE'; bridgeUrl: string };

export interface DevToolsSelection {
  ref?: string | null;
  selector?: string;
  [detail: string]: unknown;
}

export type RuntimeMessage = ContentMessage | UiMessage | { type: 'KEEPALIVE_PING'; ts: number };
