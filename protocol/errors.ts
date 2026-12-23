/** Error codes and the name each one carries as `errorName` on the wire. */
const ERROR_NAMES = {
  INVALID_ARGS: 'InvalidArgsError',
  UNKNOWN_TOOL: 'UnknownToolError',
  TAB_CONFINEMENT: 'TabConfinementError',
  SECURITY_BLOCKED: 'SecurityBlockedError',
  FEATURE_DISABLED: 'FeatureDisabledError',
  PERMISSION_DENIED: 'PermissionDeniedError',
  DOMAIN_TRANSITION_BLOCKED: 'DomainTransitionBlockedError',
  DOMAIN_TRANSITION_PAUSED: 'DomainTransitionPausedError',
  TAB_SHARE_DECLINED: 'TabShareDeclinedError',
  ELEMENT_OCCLUDED: 'ElementOccludedError',
  /** The page shows alert, confirm, prompt or beforeunload and waits for an answer. */
  DIALOG_OPEN: 'DialogOpenError',
  CANCELLED: 'CancelledError',
  TIMEOUT: 'TimeoutError',
  NOT_CONNECTED: 'NotConnectedError',
  /** The connection broke during the call, so the action may or may not have happened. */
  CONNECTION_LOST: 'ConnectionLostError',
  BROWSER_NOT_FOUND: 'BrowserNotFoundError',
  FILE_ACCESS: 'FileAccessError',
  TOO_LARGE: 'TooLargeError',
} as const;

export type ErrorCode = keyof typeof ERROR_NAMES;

export class NsmError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = ERROR_NAMES[code];
  }
}
