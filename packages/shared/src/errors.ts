export type ErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PERMISSION_DENIED"
  | "APPROVAL_REQUIRED"
  | "APPROVAL_INVALID"
  | "URL_BLOCKED"
  | "ROBOTS_DISALLOWED"
  | "PATH_BLOCKED"
  | "TARGET_NOT_FOUND"
  | "TARGET_STALE"
  | "TIMEOUT"
  | "CANCELLED"
  | "LIMIT_REACHED"
  | "CONFIRMATION_REQUIRED"
  | "BROWSER_ERROR"
  | "FETCH_ERROR"
  | "SEARCH_ERROR"
  | "MODEL_ERROR"
  | "STORAGE_ERROR"
  | "INTERNAL";

export class WebPilotError extends Error {
  readonly code: ErrorCode;
  readonly details?: unknown;
  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "WebPilotError";
    this.code = code;
    this.details = details;
  }
  toJSON() {
    return { code: this.code, message: this.message, details: this.details };
  }
}

export function toErrorPayload(error: unknown) {
  if (error instanceof WebPilotError) return error.toJSON();
  if (error instanceof Error) return { code: "INTERNAL" as ErrorCode, message: error.message };
  return { code: "INTERNAL" as ErrorCode, message: String(error) };
}
