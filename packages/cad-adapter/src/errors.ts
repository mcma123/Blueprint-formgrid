/** Machine-readable CAD adapter error codes (§19: typed errors). */
export type CadErrorCode =
  | "ENGINE_NOT_FOUND"
  | "ENGINE_VERSION_MISMATCH"
  | "DISCOVERY_FAILED"
  | "UNKNOWN_COMMAND"
  | "COMMAND_NOT_ALLOWED"
  | "COMMAND_DISABLED"
  | "INVALID_PARAMS"
  | "ENGINE_ERROR"
  | "ENGINE_CRASHED"
  | "TIMEOUT"
  | "SESSION_CLOSED"
  | "INVALID_PATH"
  | "UNSUPPORTED_FORMAT"
  | "TRANSLATION_FAILED"
  | "MODIFICATION_UNSUPPORTED"
  | "PARENT_UNAVAILABLE";

export class CadError extends Error {
  readonly code: CadErrorCode;
  readonly details: unknown;

  constructor(code: CadErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "CadError";
    this.code = code;
    this.details = details;
  }

  toJSON(): { code: CadErrorCode; message: string; details?: unknown } {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
}
