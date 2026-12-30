import type { NextFunction, Request, RequestHandler, Response } from "express";
import { WebPilotError, toErrorPayload } from "@trt-services/webpilot-shared";
import type { ToolResult } from "@trt-services/webpilot-mcp-server";

export function statusForCode(code: string): number {
  switch (code) {
    case "INVALID_INPUT":
      return 400;
    case "CONFIRMATION_REQUIRED":
      return 400;
    case "UNAUTHORIZED":
      return 401;
    case "PERMISSION_DENIED":
    case "URL_BLOCKED":
    case "ROBOTS_DISALLOWED":
    case "PATH_BLOCKED":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "APPROVAL_REQUIRED":
      return 428;
    case "CONFLICT":
    case "APPROVAL_INVALID":
      return 409;
    case "LIMIT_REACHED":
      return 429;
    case "TIMEOUT":
      return 504;
    case "FETCH_ERROR":
    case "SEARCH_ERROR":
    case "MODEL_ERROR":
    case "BROWSER_ERROR":
      return 502;
    default:
      return 500;
  }
}

export function sendError(res: Response, error: unknown): void {
  const payload = toErrorPayload(error);
  if (!(error instanceof WebPilotError)) {
    // Unexpected errors keep a generic message in production-like responses, but local tooling benefits from detail.
    res.status(500).json({ ok: false, error: payload });
    return;
  }
  res.status(statusForCode(payload.code)).json({ ok: false, error: payload });
}

/** Wrap an async Express handler so rejections reach the error middleware. */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

export function sendToolResult(res: Response, result: ToolResult): void {
  if (result.ok) {
    res.json({
      ok: true,
      ...(result.data !== undefined ? { data: result.data } : {}),
      ...(result.evidence ? { evidence: result.evidence } : {}),
    });
    return;
  }
  const code = result.error?.code ?? "INTERNAL";
  res.status(statusForCode(code)).json({
    ok: false,
    error: result.error ?? { code: "INTERNAL", message: "Request failed" },
    ...(result.approval ? { approval: result.approval } : {}),
  });
}

export function parsePositiveInt(value: unknown, fallback: number, max: number): number {
  const parsed =
    typeof value === "string"
      ? Number.parseInt(value, 10)
      : typeof value === "number"
        ? Math.floor(value)
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

export function requireObjectBody(req: Request): Record<string, unknown> {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new WebPilotError("INVALID_INPUT", "A JSON object request body is required");
  }
  return body as Record<string, unknown>;
}
