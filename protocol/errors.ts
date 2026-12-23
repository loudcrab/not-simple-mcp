/** Error codes and the name each one carries as `errorName` on the wire. */
const ERROR_NAMES = {
  INVALID_ARGS: 'InvalidArgsError',
  UNKNOWN_TOOL: 'UnknownToolError',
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
