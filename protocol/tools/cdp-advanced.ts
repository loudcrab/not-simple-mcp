import * as z from 'zod';
import { defineTool, freeObject } from '../define.ts';

export const emulate_environment = defineTool({
  name: 'emulate_environment',
  description:
    'Per-tab CDP device/network/CPU/geo/theme emulation (mobile/tablet/desktop/reset presets, Slow 3G/Offline, dark mode, geolocation, userAgent). timezone and locale are refused by newer Chrome versions for extensions (trusted clients only).',
  scope: 'tab',
  risk: 'safe_read',
  pageContent: false,
  params: {
    tabId: z.number(),
    preset: z.enum(['mobile', 'tablet', 'desktop', 'desktop_hd', 'reset']).optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    deviceScaleFactor: z.number().optional(),
    mobile: z.boolean().optional(),
    network: z.enum(['none', 'offline', 'slow_3g', 'fast_3g', '4g']).optional(),
    cpuThrottlingRate: z.number().optional(),
    colorScheme: z.enum(['dark', 'light']).optional(),
    reducedMotion: z.boolean().optional(),
    geolocation: z.looseObject({
      latitude: z.number().optional(),
      longitude: z.number().optional(),
      accuracy: z.number().optional(),
    }).optional(),
    timezone: z.string().describe('IANA timezone ID (e.g. "Europe/Berlin"). Newer Chrome refuses timezone overrides to extensions.').optional(),
    locale: z.string().describe('BCP-47 locale (e.g. "de-DE"). Newer Chrome refuses locale overrides to extensions.').optional(),
    userAgent: z.string().optional(),
  },
  hidden: {
    touch: z.boolean().optional(),
  },
});

export const memory_diagnostics = defineTool({
  name: 'memory_diagnostics',
  description:
    'Deep V8 Memory & Leak Hunter: inspect Heap/DOM counters (snapshot / gc / diff), count live V8 instances of any class/store via Runtime.queryObjects (count_instances), or list DOM trees that left the page but are still held by its scripts (detached_dom). heap_retainers (GC retaining paths) needs the V8 heap profiler, which Chrome does not open to extensions, so it answers with an error.',
  scope: 'tab',
  risk: 'safe_read',
  params: {
    tabId: z.number(),
    action: z.enum(['snapshot', 'gc', 'diff', 'detached_dom', 'count_instances', 'heap_retainers']).optional(),
    className: z.string().describe(
      'Global constructor/prototype name for count_instances or filter for heap_retainers (e.g. "WebSocket", "HTMLDivElement").'
    ).optional(),
    constructorName: z.string().describe('Alias for className.').optional(),
    targetFilter: z.string().describe(
      'Substring filter for the elements of detached_dom, as "ul#menu", or for heap_retainers node names (defaults to "Detached ").'
    ).optional(),
    maxRetainers: z.number().describe('Max trees or retaining paths to return (default: 15).').optional(),
  },
  hidden: {
    prototypeExpression: z.string().optional(),
  },
});

export const set_logpoints = defineTool({
  name: 'set_logpoints',
  description:
    'Inject non-pausing live CDP Logpoints by source file/URL pattern and 1-based lineNumber without modifying files on disk or triggering HMR. Outputs directly into read_console_messages and survives page reloads, on the site of the page only.',
  scope: 'tab',
  risk: 'interact',
  harmless: ['list', 'remove', 'clear'],
  params: {
    tabId: z.number(),
    action: z.enum(['add', 'list', 'remove', 'clear']).optional(),
    urlPattern: z.string().describe('Source file or bundle URL substring (e.g. "FilterStore.ts").').optional(),
    lineNumber: z.number().describe('1-based source line number.').optional(),
    columnNumber: z.number().describe('0-based column number (default: 0).').optional(),
    expression: z.string().describe('JS expression to log (e.g. "{ filter, count: items.length }").').optional(),
    condition: z.string().describe('Optional boolean guard expression so the logpoint only logs when true.').optional(),
    logpointId: z.string().describe('Logpoint ID to remove when action="remove".').optional(),
  },
});

export const wipe_logs = defineTool({
  name: 'wipe_logs',
  description:
    'Reset console messages, network waterfall requests, dialog history, and optional session trace spans in one call before reproducing a bug, and toggle preserveLog across cross-domain redirects.',
  scope: 'tab',
  risk: 'safe_read',
  pageContent: false,
  params: {
    tabId: z.number().optional(),
    clearConsole: z.boolean().describe('Clear console buffer (default: true).').optional(),
    clearNetwork: z.boolean().describe('Clear network waterfall buffer (default: true).').optional(),
    clearDialogs: z.boolean().describe('Clear last dialog record (default: true).').optional(),
    clearTraces: z.boolean().describe('Also clear session_trace spans (default: false). The only thing that can be cleared without tabId.').optional(),
    clearSnapshotCache: z.boolean().describe('Reset read_page diff baseline for this tab.').optional(),
    preserveLog: z.boolean().describe('Preserve console & network buffers across cross-domain redirects.').optional(),
  },
});

export const configure_webauthn = defineTool({
  name: 'configure_webauthn',
  description:
    'Configure a virtual WebAuthn / Passkey authenticator via CDP (TouchID, Windows Hello, USB/NFC/BLE FIDO2 security keys) to automate navigator.credentials.create() and get() flows without OS prompts.',
  scope: 'tab',
  risk: 'interact',
  pageContent: false,
  params: {
    tabId: z.number(),
    action: z.enum([
      'enable',
      'add_credential',
      'disable',
      'list_credentials',
      'clear_credentials',
      'set_user_verified',
    ]).optional(),
    credential: freeObject().describe(
      'Credential descriptor when action="add_credential" ({ credentialId, isResidentCredential, rpId, privateKey, signCount, userHandle? }).'
    ).optional(),
    enabled: z.boolean().optional(),
    protocol: z.enum(['ctap2', 'u2f']).describe('Authenticator protocol (default: ctap2).').optional(),
    transport: z.enum(['internal', 'usb', 'nfc', 'ble', 'hybrid']).describe(
      'internal = platform Passkey (TouchID/Windows Hello); usb/nfc/ble/hybrid = roaming key.'
    ).optional(),
    hasResidentKey: z.boolean().describe('Support discoverable passkeys (default: true).').optional(),
    hasUserVerification: z.boolean().describe('Support biometric/PIN verification (default: true).').optional(),
    isUserVerified: z.boolean().describe('Simulate verification success or failure (default: true).').optional(),
    automaticPresenceSimulation: z.boolean().optional(),
  },
});
