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
  TIMEOUT: 'TimeoutError',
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
