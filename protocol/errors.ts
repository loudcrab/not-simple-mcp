/** Error codes and the name each one carries as `errorName` on the wire. */
const ERROR_NAMES = {
  INVALID_ARGS: 'InvalidArgsError',
  UNKNOWN_TOOL: 'UnknownToolError',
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
