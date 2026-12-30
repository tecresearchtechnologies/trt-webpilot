import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response, Router } from "express";
import {
  APP_VERSION,
  type AgentResult,
  WebPilotError,
  publicConfig,
  redactSecrets,
  resolveApiToken,
} from "@trt-services/webpilot-shared";
import {
  LEVEL_NAMES,
  RISK_REQUIRED_LEVEL,
  type ApprovalRecord,
  resolveWithin,
} from "@trt-services/webpilot-security";
import type { TaskRecord } from "@trt-services/webpilot-storage";
import {
  WebPilotRuntime,
  constantTimeEqual,
  createMcpHttpRouter,
  extractBearerToken,
  type McpHttpHandle,
  type RuntimeOptions,
} from "@trt-services/webpilot-mcp-server";
import { asyncHandler, parsePositiveInt, sendError, sendToolResult } from "./http-utils.js";

export interface CreateApiAppOptions extends RuntimeOptions {
  /** Reuse an existing runtime instead of creating one from config. */
  runtime?: WebPilotRuntime;
  /** Explicit API token (defaults to WEBPILOT_API_TOKEN / data/api-token file). */
  token?: string;
  /** Mount the authenticated Streamable HTTP MCP endpoint at /mcp. */
  enableMcpHttp?: boolean;
  /** Directory containing the built dashboard (index.html + assets). */
  dashboardDir?: string;
}

export interface ApiApp {
  app: express.Express;
  runtime: WebPilotRuntime;
  token: string;
  mcpHttp: McpHttpHandle | null;
  close: () => Promise<void>;
}

type AuthInfo = { via: "bearer" | "cookie" };

declare module "express-serve-static-core" {
  interface Request {
    auth?: AuthInfo;
  }
}

const COOKIE_NAME = "webpilot_session";
const CSRF_HEADER = "x-webpilot-csrf";

function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

function taskSummary(task: TaskRecord) {
  const stored = task.result as AgentResult | undefined;
  return {
    id: task.id,
    goal: redactSecrets(task.goal),
    url: task.url ?? null,
    profile: task.profile ?? null,
    status: task.status,
    steps_used: task.stepsUsed,
    max_steps: task.maxSteps,
    summary: stored?.summary ?? null,
    error: task.error ?? null,
    approval_id: task.approvalId ?? null,
    cancel_requested: task.cancelRequested,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
    started_at: task.startedAt ?? null,
    finished_at: task.finishedAt ?? null,
  };
}

function approvalView(record: ApprovalRecord, runtime: WebPilotRuntime) {
  const task = record.taskId ? runtime.storage.getTask(record.taskId) : undefined;
  return {
    id: record.id,
    task_id: record.taskId ?? null,
    task_goal: task ? redactSecrets(task.goal) : null,
    tool: record.tool,
    description: record.description,
    risk: record.risk,
    status: record.status,
    created_at: record.createdAt,
    decided_at: record.decidedAt ?? null,
    decision_note: record.decisionNote ?? null,
    consumed_at: record.consumedAt ?? null,
  };
}

/** Express 5 types route params as string | string[]; route definitions here only use single names. */
function param(req: Request, key: string): string {
  const value = req.params[key];
  return Array.isArray(value) ? (value[0] ?? "") : String(value ?? "");
}

function requireString(body: Record<string, unknown>, key: string, max = 200): string {
  const value = body[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new WebPilotError("INVALID_INPUT", `${key} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw new WebPilotError("INVALID_INPUT", `${key} is too long (max ${max})`);
  return trimmed;
}

function optionalString(body: Record<string, unknown>, key: string, max = 200): string | undefined {
  const value = body[key];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new WebPilotError("INVALID_INPUT", `${key} must be a string`);
  if (value.length > max) throw new WebPilotError("INVALID_INPUT", `${key} is too long (max ${max})`);
  return value;
}

function optionalInt(
  body: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | undefined {
  const value = body[key];
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? Math.floor(value) : Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new WebPilotError("INVALID_INPUT", `${key} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function bodyObject(req: Request): Record<string, unknown> {
  const body = req.body as unknown;
  if (body === undefined || body === null) return {};
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new WebPilotError("INVALID_INPUT", "A JSON object request body is required");
  }
  return body as Record<string, unknown>;
}

/**
 * Create the TRT WebPilot REST API + optional MCP HTTP app. Every /api route except
 * health, readiness and login requires the local bearer token (Authorization header or
 * the HttpOnly session cookie issued by /api/auth/login). Cookie-authenticated mutations
 * must also send `X-WebPilot-CSRF: 1`.
 */
export function createApiApp(options: CreateApiAppOptions = {}): ApiApp {
  const runtime = options.runtime ?? new WebPilotRuntime(options);
  const token = options.token ?? runtime.config.apiToken ?? resolveApiToken(runtime.config);
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);

  const mcpEnabled = options.enableMcpHttp ?? runtime.config.mcpHttpEnabled;
  let mcpHttp: McpHttpHandle | null = null;
  if (mcpEnabled) {
    mcpHttp = createMcpHttpRouter(runtime, { token, actor: "mcp:http" });
    app.use("/mcp", mcpHttp.router);
  }

  // ------------------------------------------------------------------ security headers
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (!req.path.startsWith("/mcp")) {
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
    }
    next();
  });

  const api = Router();
  api.use(express.json({ limit: "2mb" }));

  // ------------------------------------------------------------------ public endpoints
  api.get("/health", (_req, res) => {
    res.json({
      ok: true,
      status: "healthy",
      service: "trt-webpilot",
      version: APP_VERSION,
      uptime_seconds: Math.round(process.uptime()),
    });
  });

  api.get("/ready", (_req, res) => {
    let db = false;
    try {
      db = runtime.storage.ping();
    } catch {
      db = false;
    }
    const ready = db;
    res.status(ready ? 200 : 503).json({
      ok: ready,
      status: ready ? "ready" : "not_ready",
      checks: { database: db },
    });
  });

  api.post(
    "/auth/login",
    asyncHandler(async (req, res) => {
      const body = bodyObject(req);
      const supplied = typeof body.token === "string" ? body.token.trim() : "";
      if (!supplied || !constantTimeEqual(supplied, token)) {
        runtime.storage.addAudit({
          actor: "api:login",
          action: "auth.login",
          outcome: "denied",
          resource: req.ip,
        });
        res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "Invalid API token" } });
        return;
      }
      res.cookie(COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: "strict",
        secure: false,
        path: "/",
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      runtime.storage.addAudit({ actor: "api:login", action: "auth.login", outcome: "ok", resource: req.ip });
      res.json({ ok: true, data: { authenticated: true, via: "cookie" } });
    }),
  );

  api.post("/auth/logout", (_req, res) => {
    res.clearCookie(COOKIE_NAME, { path: "/" });
    res.json({ ok: true, data: { authenticated: false } });
  });

  // ------------------------------------------------------------------ authentication
  const authenticate = (req: Request, res: Response, next: NextFunction): void => {
    const bearer = extractBearerToken(req);
    if (bearer && constantTimeEqual(bearer, token)) {
      req.auth = { via: "bearer" };
      next();
      return;
    }
    const cookie = parseCookies(req.headers.cookie)[COOKIE_NAME];
    if (cookie && constantTimeEqual(cookie, token)) {
      req.auth = { via: "cookie" };
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        const csrf = req.headers[CSRF_HEADER];
        if (csrf !== "1") {
          res.status(403).json({
            ok: false,
            error: {
              code: "FORBIDDEN",
              message: `Cookie-authenticated requests must send the ${CSRF_HEADER}: 1 header`,
            },
          });
          return;
        }
      }
      next();
      return;
    }
    res.setHeader("WWW-Authenticate", 'Bearer realm="trt-webpilot"');
    res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "Authentication required" } });
  };

  api.use(authenticate);

  api.get("/auth/session", (req, res) => {
    res.json({ ok: true, data: { authenticated: true, via: req.auth?.via ?? "unknown" } });
  });

  const audit = (action: string, outcome: string, resource?: string, details?: unknown) => {
    try {
      runtime.storage.addAudit({ actor: "api", action, outcome, resource, details });
    } catch {
      // Auditing must never break the request.
    }
  };

  const runTool = async (_req: Request, res: Response, name: string, args: unknown) => {
    const result = await runtime.registry.execute(name, args, { actor: "api" });
    sendToolResult(res, result);
  };

  // ------------------------------------------------------------------ config & overview
  api.get("/config", (_req, res) => {
    res.json({
      ok: true,
      data: {
        ...publicConfig(runtime.config),
        auth: { mode: "local-token" },
        mcp: {
          stdio: { command: "npx", args: ["-y", "@trt-services/trt-webpilot", "mcp"] },
          http_enabled: mcpEnabled,
          http_path: mcpEnabled ? "/mcp" : null,
        },
      },
    });
  });

  api.get(
    "/status",
    asyncHandler(async (_req, res) => {
      const tasks = runtime.storage.listTasks({ limit: 500 });
      const counts = {
        sessions: runtime.browser.listSessions ? (await runtime.browser.listSessions()).length : 0,
        profiles: runtime.storage.listProfiles().length,
        datasets: runtime.storage.listDatasets().length,
        monitors: runtime.storage.listMonitors().length,
        screenshots: runtime.storage.listScreenshots(undefined, 500).length,
        searches: runtime.storage.listSearches(100).length,
        workflows: runtime.storage.listWorkflows().length,
        tasks_total: tasks.length,
        tasks_running: tasks.filter((t) => t.status === "running").length,
        tasks_awaiting_approval: tasks.filter((t) => t.status === "awaiting_approval").length,
        tasks_completed: tasks.filter((t) => t.status === "completed").length,
        tasks_partial: tasks.filter((t) => t.status === "partial").length,
        tasks_blocked: tasks.filter((t) => t.status === "blocked").length,
        tasks_failed: tasks.filter((t) => t.status === "failed").length,
        tasks_cancelled: tasks.filter((t) => t.status === "cancelled").length,
      };
      const pending = runtime.storage.listApprovals({ status: "pending" });
      res.json({
        ok: true,
        data: {
          version: APP_VERSION,
          started_at: runtime.startedAt,
          uptime_ms: Date.now() - new Date(runtime.startedAt).getTime(),
          permission_level: runtime.config.permissionLevel,
          counts,
          pending_approvals: pending.map((record) => approvalView(record, runtime)),
          recent_tasks: tasks.slice(0, 8).map(taskSummary),
          recent_audit: runtime.storage.listAudit(12),
          monitors: runtime.monitors.list().slice(0, 20),
        },
      });
    }),
  );

  // ------------------------------------------------------------------ browser sessions
  api.get(
    "/sessions",
    asyncHandler(async (_req, res) => {
      res.json({ ok: true, data: { sessions: await runtime.browser.listSessions() } });
    }),
  );

  api.post(
    "/sessions",
    asyncHandler(async (req, res) => {
      const body = bodyObject(req);
      await runTool(req, res, "browser_launch", {
        session_id: optionalString(body, "session_id", 80),
        browser: optionalString(body, "browser", 20),
        headless: typeof body.headless === "boolean" ? body.headless : undefined,
      });
    }),
  );

  api.get(
    "/sessions/:id",
    asyncHandler(async (req, res) => {
      const id = param(req, "id");
      if (!runtime.browser.hasSession(id))
        throw new WebPilotError("NOT_FOUND", `Browser session not found: ${id}`);
      const status = await runtime.browser.status(id);
      const pages = await runtime.browser.listPages(id);
      res.json({ ok: true, data: { ...status, pages } });
    }),
  );

  api.delete(
    "/sessions/:id",
    asyncHandler(async (req, res) => {
      const id = param(req, "id");
      if (!runtime.browser.hasSession(id))
        throw new WebPilotError("NOT_FOUND", `Browser session not found: ${id}`);
      const closed = await runtime.browser.closeSession(id);
      audit("session.close", "ok", id);
      res.json({ ok: true, data: closed });
    }),
  );

  // ------------------------------------------------------------------ browser profiles
  api.get("/profiles", (_req, res) => {
    res.json({ ok: true, data: { profiles: runtime.profiles.list() } });
  });

  api.post(
    "/profiles",
    asyncHandler(async (req, res) => {
      await runTool(req, res, "browser_profile_create", bodyObject(req));
    }),
  );

  api.post(
    "/profiles/:name/open",
    asyncHandler(async (req, res) => {
      const body = bodyObject(req);
      await runTool(req, res, "browser_profile_open", {
        name: param(req, "name"),
        headless: typeof body.headless === "boolean" ? body.headless : false,
      });
    }),
  );

  api.post(
    "/profiles/:name/close",
    asyncHandler(async (req, res) => {
      await runTool(req, res, "browser_profile_close", { name: param(req, "name") });
    }),
  );

  api.delete(
    "/profiles/:name",
    asyncHandler(async (req, res) => {
      const confirm =
        req.query.confirm === "true" || (req.body as { confirm?: unknown } | undefined)?.confirm === true;
      if (!confirm) {
        throw new WebPilotError(
          "CONFIRMATION_REQUIRED",
          "Deleting a profile permanently removes its local browser data. Pass confirm=true.",
        );
      }
      const result = await runtime.profiles.delete({ name: param(req, "name"), confirm: true });
      audit("profile.delete", "ok", param(req, "name"), { confirmed: true });
      res.json({ ok: true, data: result });
    }),
  );

  // ------------------------------------------------------------------ agent tasks
  api.get("/tasks", (req, res) => {
    const limit = parsePositiveInt(req.query.limit, 100, 500);
    const status = typeof req.query.status === "string" && req.query.status ? req.query.status : undefined;
    res.json({ ok: true, data: { tasks: runtime.storage.listTasks({ limit, status }).map(taskSummary) } });
  });

  api.post(
    "/tasks",
    asyncHandler(async (req, res) => {
      const body = bodyObject(req);
      const goal = requireString(body, "goal", 4000);
      const url = optionalString(body, "url", 2048);
      if (url) await runtime.urlGuard.assertAllowed(url);
      const input = {
        goal,
        url,
        profile: optionalString(body, "profile", 41),
        max_steps: optionalInt(body, "max_steps", 1, 100),
        timeout_ms: optionalInt(body, "timeout_ms", 1000, 1_800_000),
        inputs:
          body.inputs && typeof body.inputs === "object" && !Array.isArray(body.inputs)
            ? (body.inputs as Record<string, unknown>)
            : undefined,
      };
      const started = runtime.agent.start(input);
      audit("task.start", "ok", started.task_id, {
        goal: redactSecrets(goal),
        url: url ?? null,
        profile: input.profile ?? null,
      });
      res.status(202).json({ ok: true, data: started });
    }),
  );

  api.get("/tasks/:id", (req, res) => {
    const task = runtime.storage.getTask(param(req, "id"));
    if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${param(req, "id")}`);
    const steps = runtime.storage.getTaskSteps(task.id);
    const result = runtime.agent.getResult(task.id);
    const approval = task.approvalId ? runtime.storage.getApproval(task.approvalId) : undefined;
    res.json({
      ok: true,
      data: {
        task: taskSummary(task),
        steps,
        result,
        approval: approval ? approvalView(approval, runtime) : null,
      },
    });
  });

  api.get("/tasks/:id/steps", (req, res) => {
    const task = runtime.storage.getTask(param(req, "id"));
    if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${param(req, "id")}`);
    res.json({ ok: true, data: { task_id: task.id, steps: runtime.storage.getTaskSteps(task.id) } });
  });

  api.post(
    "/tasks/:id/resume",
    asyncHandler(async (req, res) => {
      const task = runtime.storage.getTask(param(req, "id"));
      if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${param(req, "id")}`);
      if (runtime.agent.isRunning(task.id))
        throw new WebPilotError("CONFLICT", `Task is already running: ${task.id}`);
      if (["completed", "partial", "blocked", "failed", "cancelled"].includes(task.status)) {
        res.json({
          ok: true,
          data: { task_id: task.id, status: task.status, result: runtime.agent.getResult(task.id) },
        });
        return;
      }
      const body = bodyObject(req);
      const timeoutMs = optionalInt(body, "timeout_ms", 1000, 1_800_000);
      runtime.agent.resumeInBackground(task.id, timeoutMs);
      audit("task.resume", "ok", task.id);
      res.status(202).json({ ok: true, data: { task_id: task.id, status: "resuming" } });
    }),
  );

  api.post(
    "/tasks/:id/cancel",
    asyncHandler(async (req, res) => {
      const result = await runtime.agent.cancel(param(req, "id"));
      audit("task.cancel", "ok", param(req, "id"), result);
      res.json({ ok: true, data: result });
    }),
  );

  api.get(
    "/tasks/:id/export",
    asyncHandler(async (req, res) => {
      const format = req.query.format === "json" ? "json" : "markdown";
      await runTool(req, res, "task_history_export", { task_id: param(req, "id"), format });
    }),
  );

  // ------------------------------------------------------------------ approvals
  api.get("/approvals", (req, res) => {
    const status =
      typeof req.query.status === "string" && req.query.status ? (req.query.status as never) : undefined;
    const taskId = typeof req.query.task_id === "string" && req.query.task_id ? req.query.task_id : undefined;
    res.json({
      ok: true,
      data: {
        approvals: runtime.storage
          .listApprovals({ status, taskId })
          .map((record) => approvalView(record, runtime)),
      },
    });
  });

  api.get("/approvals/:id", (req, res) => {
    const record = runtime.storage.getApproval(param(req, "id"));
    if (!record) throw new WebPilotError("NOT_FOUND", `Approval not found: ${param(req, "id")}`);
    res.json({ ok: true, data: approvalView(record, runtime) });
  });

  api.post(
    "/approvals/:id/decide",
    asyncHandler(async (req, res) => {
      const body = bodyObject(req);
      const decision = body.decision;
      if (decision !== "approved" && decision !== "denied") {
        throw new WebPilotError("INVALID_INPUT", 'decision must be "approved" or "denied"');
      }
      const note = optionalString(body, "note", 500);
      const record = runtime.storage.getApproval(param(req, "id"));
      if (!record) throw new WebPilotError("NOT_FOUND", `Approval not found: ${param(req, "id")}`);
      if (record.status !== "pending") {
        throw new WebPilotError("CONFLICT", `Approval ${record.id} is already ${record.status}`);
      }
      let updated: typeof record;
      try {
        updated = runtime.storage.decideApproval(record.id, decision, note);
      } catch (error) {
        throw new WebPilotError("CONFLICT", (error as Error).message);
      }
      audit("approval.decide", decision, record.id, {
        tool: record.tool,
        task_id: record.taskId ?? null,
        note: note ?? null,
        description: record.description,
      });
      res.json({ ok: true, data: approvalView(updated, runtime) });
    }),
  );

  // ------------------------------------------------------------------ screenshots
  api.get("/screenshots", (req, res) => {
    const taskId = typeof req.query.task_id === "string" && req.query.task_id ? req.query.task_id : undefined;
    const limit = parsePositiveInt(req.query.limit, 200, 500);
    res.json({ ok: true, data: { screenshots: runtime.storage.listScreenshots(taskId, limit) } });
  });

  api.get("/screenshots/:id/file", (req, res) => {
    const record = runtime.storage.getScreenshot(param(req, "id"));
    if (!record) throw new WebPilotError("NOT_FOUND", `Screenshot not found: ${param(req, "id")}`);
    const safePath = resolveWithin(runtime.config.paths.screenshots, record.path);
    if (!fs.existsSync(safePath))
      throw new WebPilotError("NOT_FOUND", "Screenshot file is missing from disk");
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "private, max-age=60");
    res.sendFile(safePath);
  });

  // ------------------------------------------------------------------ searches
  api.get("/searches", (req, res) => {
    const limit = parsePositiveInt(req.query.limit, 100, 500);
    res.json({ ok: true, data: { searches: runtime.storage.listSearches(limit) } });
  });

  api.post(
    "/searches",
    asyncHandler(async (req, res) => {
      const body = bodyObject(req);
      await runTool(req, res, "web_search", {
        query: body.query,
        limit: body.limit,
        provider: body.provider,
      });
    }),
  );

  // ------------------------------------------------------------------ datasets
  api.get("/datasets", (_req, res) => {
    const datasets = runtime.storage.listDatasets().map((dataset) => ({
      ...dataset,
      row_count: runtime.storage.getDatasetRows(dataset.id, 100_000).length,
    }));
    res.json({ ok: true, data: { datasets } });
  });

  api.post(
    "/datasets",
    asyncHandler(async (req, res) => {
      await runTool(req, res, "dataset_create", bodyObject(req));
    }),
  );

  api.post(
    "/datasets/research",
    asyncHandler(async (req, res) => {
      await runTool(req, res, "dataset_research", bodyObject(req));
    }),
  );

  api.get("/datasets/:id", (req, res) => {
    const dataset = runtime.datasets.get(param(req, "id"));
    const allRows = runtime.datasets.getRows(dataset.id, 100_000);
    res.json({
      ok: true,
      data: { dataset, row_count: allRows.length, rows: allRows },
    });
  });

  api.get("/datasets/:id/rows", (req, res) => {
    const dataset = runtime.datasets.get(param(req, "id"));
    const limit = parsePositiveInt(req.query.limit, 200, 1000);
    const offset = Math.max(0, Number.parseInt(String(req.query.offset ?? "0"), 10) || 0);
    const allRows = runtime.datasets.getRows(dataset.id, 100_000);
    res.json({
      ok: true,
      data: {
        dataset_id: dataset.id,
        name: dataset.name,
        columns: dataset.columns,
        total: allRows.length,
        offset,
        limit,
        rows: allRows.slice(offset, offset + limit),
      },
    });
  });

  api.post(
    "/datasets/:id/add-website",
    asyncHandler(async (req, res) => {
      const body = bodyObject(req);
      await runTool(req, res, "dataset_add_website", { dataset_id: param(req, "id"), url: body.url });
    }),
  );

  api.get(
    "/datasets/:id/export",
    asyncHandler(async (req, res) => {
      const format = typeof req.query.format === "string" ? req.query.format : "json";
      if (!["json", "csv", "markdown"].includes(format)) {
        throw new WebPilotError("INVALID_INPUT", "format must be json, csv or markdown");
      }
      const exported = runtime.datasets.export(param(req, "id"), format as "json" | "csv" | "markdown");
      res.json({
        ok: true,
        data: {
          dataset_id: exported.dataset.id,
          name: exported.dataset.name,
          format: exported.format,
          filePath: exported.filePath,
          rows: exported.rows,
          content: exported.content,
        },
      });
    }),
  );

  // ------------------------------------------------------------------ monitors
  api.get("/monitors", (_req, res) => {
    res.json({ ok: true, data: { monitors: runtime.monitors.list() } });
  });

  api.post(
    "/monitors",
    asyncHandler(async (req, res) => {
      await runTool(req, res, "website_monitor_create", bodyObject(req));
    }),
  );

  api.get("/monitors/:id", (req, res) => {
    const monitor = runtime.monitors.get(param(req, "id"));
    res.json({ ok: true, data: { monitor, runs: runtime.monitors.runs(monitor.id, 50) } });
  });

  api.get("/monitors/:id/runs", (req, res) => {
    const monitor = runtime.monitors.get(param(req, "id"));
    const limit = parsePositiveInt(req.query.limit, 50, 500);
    res.json({ ok: true, data: { monitor_id: monitor.id, runs: runtime.monitors.runs(monitor.id, limit) } });
  });

  api.post(
    "/monitors/:id/check",
    asyncHandler(async (req, res) => {
      await runTool(req, res, "website_monitor_check", { monitor_id: param(req, "id") });
    }),
  );

  api.post(
    "/monitors/:id/pause",
    asyncHandler(async (req, res) => {
      await runTool(req, res, "website_monitor_pause", { monitor_id: param(req, "id") });
    }),
  );

  api.post(
    "/monitors/:id/resume",
    asyncHandler(async (req, res) => {
      await runTool(req, res, "website_monitor_resume", { monitor_id: param(req, "id") });
    }),
  );

  // ------------------------------------------------------------------ workflows
  api.get("/workflows", (_req, res) => {
    res.json({ ok: true, data: { workflows: runtime.workflows.list() } });
  });

  api.post(
    "/workflows",
    asyncHandler(async (req, res) => {
      await runTool(req, res, "workflow_create", bodyObject(req));
    }),
  );

  api.get("/workflows/:id", (req, res) => {
    res.json({ ok: true, data: runtime.workflows.get(param(req, "id")) });
  });

  api.post(
    "/workflows/:id/run",
    asyncHandler(async (req, res) => {
      await runTool(req, res, "workflow_run", { workflow_id: param(req, "id") });
    }),
  );

  api.get("/workflow-runs", (req, res) => {
    const workflowId =
      typeof req.query.workflow_id === "string" && req.query.workflow_id ? req.query.workflow_id : undefined;
    const limit = parsePositiveInt(req.query.limit, 50, 200);
    res.json({ ok: true, data: { runs: runtime.workflows.runs(workflowId, limit) } });
  });

  // ------------------------------------------------------------------ logs, audit, security, settings
  api.get("/audit", (req, res) => {
    const limit = parsePositiveInt(req.query.limit, 100, 500);
    res.json({ ok: true, data: { audit: runtime.storage.listAudit(limit) } });
  });

  api.get("/logs", (req, res) => {
    const limit = parsePositiveInt(req.query.limit, 200, 1000);
    res.json({ ok: true, data: { logs: runtime.recentLogs(limit) } });
  });

  api.get("/security", (_req, res) => {
    const pending = runtime.storage.listApprovals({ status: "pending" });
    const decided = runtime.storage
      .listApprovals({})
      .filter((record) => record.status !== "pending")
      .slice(0, 50);
    res.json({
      ok: true,
      data: {
        permissionLevel: runtime.config.permissionLevel,
        levels: (Object.keys(RISK_REQUIRED_LEVEL) as Array<keyof typeof RISK_REQUIRED_LEVEL>).map((risk) => ({
          risk,
          required_level: RISK_REQUIRED_LEVEL[risk],
          name: LEVEL_NAMES[RISK_REQUIRED_LEVEL[risk]],
        })),
        level_names: LEVEL_NAMES,
        url_policy: {
          allow_localhost: runtime.config.allowLocalhost,
          allow_private_network: runtime.config.allowPrivateNetwork,
          allowed_hosts: runtime.config.allowedHosts,
          respect_robots: runtime.config.respectRobots,
          fetch_timeout_ms: runtime.config.fetchTimeoutMs,
          fetch_max_bytes: runtime.config.fetchMaxBytes,
        },
        limits: {
          max_output_chars: runtime.config.maxOutputChars,
          agent_default_max_steps: runtime.config.agentDefaultMaxSteps,
          agent_default_timeout_ms: runtime.config.agentDefaultTimeoutMs,
        },
        pending_approvals: pending.map((record) => approvalView(record, runtime)),
        decided_approvals: decided.map((record) => approvalView(record, runtime)),
        recent_audit: runtime.storage.listAudit(50),
      },
    });
  });

  api.get("/settings", (_req, res) => {
    res.json({
      ok: true,
      data: {
        config: publicConfig(runtime.config),
        paths: {
          data_dir: runtime.config.dataDir,
          uploads: runtime.config.paths.uploads,
          downloads: runtime.config.paths.downloads,
          screenshots: runtime.config.paths.screenshots,
          exports: runtime.config.paths.exports,
          logs: runtime.config.paths.logs,
          database: runtime.config.paths.db,
          profiles: runtime.config.paths.profiles,
        },
        permission_level: runtime.config.permissionLevel,
        token_source: runtime.config.apiToken ? "environment (WEBPILOT_API_TOKEN)" : "file (data/api-token)",
        editable: false,
        note: "Settings are read-only here and loaded from environment variables / .env. Update WEBPILOT_* variables and restart the server to change them.",
      },
    });
  });

  // ------------------------------------------------------------------ 404 + errors
  api.use((req, _res, next) => {
    next(new WebPilotError("NOT_FOUND", `API route not found: ${req.method} ${req.originalUrl}`));
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  api.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    const err = error as { type?: string; status?: number; message?: string };
    if (err?.type === "entity.parse.failed") {
      res
        .status(400)
        .json({ ok: false, error: { code: "INVALID_INPUT", message: "Request body is not valid JSON" } });
      return;
    }
    if (err?.type === "entity.too.large") {
      res
        .status(413)
        .json({ ok: false, error: { code: "INVALID_INPUT", message: "Request body is too large" } });
      return;
    }
    if (!(error instanceof WebPilotError)) {
      runtime.logger.error("Unhandled API error", {
        path: req.originalUrl,
        error: err?.message ?? String(error),
      });
    }
    if (res.headersSent) {
      res.end();
      return;
    }
    sendError(res, error);
  });

  app.use("/api", api);

  // ------------------------------------------------------------------ dashboard static files
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const dashboardDir = options.dashboardDir ?? path.resolve(moduleDir, "../../dashboard/dist");
  const indexHtml = path.join(dashboardDir, "index.html");
  if (fs.existsSync(indexHtml)) {
    app.use(
      express.static(dashboardDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith("index.html")) res.setHeader("Cache-Control", "no-cache");
        },
      }),
    );
    app.get(/^(?!\/(?:api|mcp)(?:\/|$)).*/, (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(indexHtml);
    });
  } else {
    app.get("/", (_req, res) => {
      res
        .status(200)
        .type("text/plain")
        .send(
          "TRT WebPilot API is running. Dashboard build not found — run `npm run build:dashboard` (or use the Docker image).",
        );
    });
  }

  return {
    app,
    runtime,
    token,
    mcpHttp,
    close: async () => {
      if (mcpHttp) await mcpHttp.close();
      await runtime.shutdown();
    },
  };
}
