import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type StartedApiServer, startApiServer } from "@trt-services/webpilot-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FixtureServer, startFixtureServer } from "../fixtures/server.js";
import { makeTestEnv, waitFor, waitForTerminalTask } from "../helpers.js";

type Json = Record<string, unknown>;

function dataOf(body: Json): Json {
  return (body.data ?? {}) as Json;
}

describe("REST API integration", () => {
  let site: FixtureServer;
  let started: StartedApiServer;
  let dashboardDir: string;
  let testEnv: ReturnType<typeof makeTestEnv>;
  const token = "test-token-0123456789abcdef";

  beforeAll(async () => {
    site = await startFixtureServer();
    dashboardDir = fs.mkdtempSync(path.join(os.tmpdir(), "webpilot-dashboard-"));
    fs.writeFileSync(
      path.join(dashboardDir, "index.html"),
      '<!doctype html><html><head><title>WebPilot Test Dashboard</title></head><body><div id="app">dashboard shell</div></body></html>',
      "utf8",
    );
    testEnv = makeTestEnv({
      WEBPILOT_PERMISSION_LEVEL: "3",
      WEBPILOT_MCP_HTTP_ENABLED: "true",
    });
    started = await startApiServer({
      env: testEnv.env,
      provider: null,
      port: 0,
      host: "127.0.0.1",
      startBackgroundJobs: false,
      dashboardDir,
    });
  });

  afterAll(async () => {
    await started.close();
    await site.close();
    fs.rmSync(dashboardDir, { recursive: true, force: true, maxRetries: 5 });
    fs.rmSync(testEnv.dataDir, { recursive: true, force: true, maxRetries: 5 });
  });

  async function request(
    route: string,
    init: RequestInit = {},
    options: { token?: string | null; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; body: Json; response: Response }> {
    const headers = new Headers(init.headers);
    for (const [key, value] of Object.entries(options.headers ?? {})) headers.set(key, value);
    const auth = options.token === undefined ? token : options.token;
    if (auth) headers.set("Authorization", `Bearer ${auth}`);
    const response = await fetch(`${started.url}${route}`, { ...init, headers });
    const body = (await response.json()) as Json;
    return { status: response.status, body, response };
  }

  it("serves health, readiness, dashboard and enforces bearer/cookie auth", async () => {
    const health = await request("/api/health", {}, { token: null });
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({ ok: true, status: "healthy", service: "trt-webpilot" });
    expect(typeof health.body.version).toBe("string");

    const ready = await request("/api/ready", {}, { token: null });
    expect(ready.status).toBe(200);
    expect(ready.body).toMatchObject({ ok: true, status: "ready", checks: { database: true } });

    const index = await fetch(`${started.url}/`);
    expect(index.status).toBe(200);
    expect(await index.text()).toContain("WebPilot Test Dashboard");
    expect(index.headers.get("x-content-type-options")).toBe("nosniff");
    expect(index.headers.get("content-security-policy")).toContain("default-src 'self'");

    const missing = await request("/api/config", {}, { token: null });
    expect(missing.status).toBe(401);
    expect((missing.body.error as Json).code).toBe("UNAUTHORIZED");
    expect(missing.response.headers.get("www-authenticate")).toContain("Bearer");

    const wrong = await request("/api/config", {}, { token: "wrong-token" });
    expect(wrong.status).toBe(401);

    const config = await request("/api/config");
    expect(config.status).toBe(200);
    expect(dataOf(config.body)).toMatchObject({
      auth: { mode: "local-token" },
      mcp: { http_enabled: true, http_path: "/mcp" },
    });

    const badLogin = await request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "nope" }),
      },
      { token: null },
    );
    expect(badLogin.status).toBe(401);

    const login = await request(
      "/api/auth/login",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) },
      { token: null },
    );
    expect(login.status).toBe(200);
    expect(dataOf(login.body)).toMatchObject({ authenticated: true, via: "cookie" });
    const setCookie = login.response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("webpilot_session=");
    const cookie = setCookie.split(";")[0]!;

    const session = await request("/api/auth/session", {}, { token: null, headers: { Cookie: cookie } });
    expect(session.status).toBe(200);
    expect(dataOf(session.body)).toMatchObject({ authenticated: true, via: "cookie" });

    // Cookie-authenticated mutations require the CSRF header.
    const withoutCsrf = await request(
      "/api/tasks",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: "open http://127.0.0.1" }),
      },
      { token: null, headers: { Cookie: cookie } },
    );
    expect(withoutCsrf.status).toBe(403);
    expect((withoutCsrf.body.error as Json).code).toBe("FORBIDDEN");
  });

  it("manages browser sessions through their lifecycle", async () => {
    const empty = await request("/api/sessions");
    expect(empty.status).toBe(200);
    expect((dataOf(empty.body).sessions as unknown[]).length).toBe(0);

    const launched = await request("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: "api-session", browser: "chromium", headless: true }),
    });
    expect(launched.status).toBe(200);
    expect(dataOf(launched.body)).toMatchObject({
      sessionId: "api-session",
      browser: "chromium",
      reused: false,
    });

    const list = await request("/api/sessions");
    expect((dataOf(list.body).sessions as Array<{ id: string }>).map((s) => s.id)).toContain("api-session");

    const detail = await request("/api/sessions/api-session");
    expect(detail.status).toBe(200);
    expect((dataOf(detail.body).pages as unknown[]).length).toBeGreaterThanOrEqual(1);

    const closed = await request("/api/sessions/api-session", { method: "DELETE" });
    expect(closed.status).toBe(200);
    expect(dataOf(closed.body).closed).toBe(true);

    const gone = await request("/api/sessions/api-session");
    expect(gone.status).toBe(404);
    expect((gone.body.error as Json).code).toBe("NOT_FOUND");
  });

  it("creates and retrieves agent tasks with steps, results and exports", async () => {
    const invalid = await request("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ goal: "  " }),
    });
    expect(invalid.status).toBe(400);
    expect((invalid.body.error as Json).code).toBe("INVALID_INPUT");

    const created = await request("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        goal: `open ${site.url}/static then read the page content`,
        max_steps: 10,
      }),
    });
    expect(created.status).toBe(202);
    const taskId = String(dataOf(created.body).task_id);
    expect(taskId).toMatch(/^task_/);

    const terminal = await waitForTerminalTask(started.runtime, taskId, 30_000);
    expect(terminal.status).toBe("completed");

    const detail = await request(`/api/tasks/${taskId}`);
    expect(detail.status).toBe(200);
    const detailData = dataOf(detail.body);
    expect((detailData.task as Json).status).toBe("completed");
    expect((detailData.steps as unknown[]).length).toBeGreaterThanOrEqual(2);
    const result = detailData.result as Json;
    expect(result.status).toBe("completed");
    expect((result.evidence as unknown[]).length).toBeGreaterThan(0);
    expect(String(result.summary)).toContain("Static");

    const steps = await request(`/api/tasks/${taskId}/steps`);
    expect(steps.status).toBe(200);
    expect((dataOf(steps.body).steps as unknown[]).length).toBe((detailData.steps as unknown[]).length);

    const list = await request("/api/tasks");
    expect((dataOf(list.body).tasks as Array<{ id: string }>).some((t) => t.id === taskId)).toBe(true);

    const exported = await request(`/api/tasks/${taskId}/export?format=json`);
    expect(exported.status).toBe(200);
    expect(String(dataOf(exported.body).content)).toContain(taskId);
  });

  it("lists, inspects and decides human approval requests", async () => {
    const sessionId = "approval-session";
    const exec = async (name: string, args: Record<string, unknown>) =>
      started.runtime.registry.execute(name, { session_id: sessionId, ...args }, { actor: "api" });
    try {
      expect((await exec("browser_navigate", { url: `${site.url}/form` })).ok).toBe(true);
      expect((await exec("browser_fill", { target: { label: "Full name" }, value: "Ada" })).ok).toBe(true);
      expect(
        (await exec("browser_fill", { target: { label: "Email address" }, value: "ada@example.com" })).ok,
      ).toBe(true);
      const submit = await exec("browser_click", { target: { role: "button", name: "Create account" } });
      expect(submit.ok).toBe(false);
      expect(submit.error?.code).toBe("APPROVAL_REQUIRED");
      const approvalId = submit.approval?.approval_id;
      expect(approvalId).toBeTruthy();

      const pending = await request("/api/approvals?status=pending");
      expect(pending.status).toBe(200);
      const pendingList = dataOf(pending.body).approvals as Array<{
        id: string;
        status: string;
        risk: string;
      }>;
      expect(
        pendingList.some((a) => a.id === approvalId && a.status === "pending" && a.risk === "submit"),
      ).toBe(true);

      const detail = await request(`/api/approvals/${approvalId}`);
      expect(detail.status).toBe(200);
      expect(dataOf(detail.body)).toMatchObject({ id: approvalId, status: "pending" });

      const decided = await request(`/api/approvals/${approvalId}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approved", note: "approved by integration test" }),
      });
      expect(decided.status).toBe(200);
      expect(dataOf(decided.body)).toMatchObject({
        id: approvalId,
        status: "approved",
        decision_note: "approved by integration test",
      });

      const conflict = await request(`/api/approvals/${approvalId}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "denied" }),
      });
      expect(conflict.status).toBe(409);
      expect((conflict.body.error as Json).code).toBe("CONFLICT");
    } finally {
      await started.runtime.browser.closeSession(sessionId);
    }
  });

  it("creates, populates, reads and exports datasets", async () => {
    const created = await request("/api/datasets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Fixture companies", columns: ["License", "Language"] }),
    });
    expect(created.status).toBe(200);
    const datasetId = String(dataOf(created.body).id);
    expect(datasetId).toMatch(/^ds_/);

    const added = await request(`/api/datasets/${datasetId}/add-website`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: `${site.url}/research/acme` }),
    });
    expect(added.status).toBe(200);
    expect(dataOf(added.body).row).not.toBeNull();

    const list = await request("/api/datasets");
    expect(list.status).toBe(200);
    expect(
      (dataOf(list.body).datasets as Array<{ id: string; row_count: number }>).some(
        (d) => d.id === datasetId && d.row_count >= 1,
      ),
    ).toBe(true);

    const detail = await request(`/api/datasets/${datasetId}`);
    expect(detail.status).toBe(200);
    expect(dataOf(detail.body).row_count).toBe(1);
    expect((dataOf(detail.body).rows as Array<{ sourceUrl: string }>)[0]?.sourceUrl).toBe(
      `${site.url}/research/acme`,
    );

    const rows = await request(`/api/datasets/${datasetId}/rows`);
    expect(rows.status).toBe(200);
    expect(dataOf(rows.body).total).toBe(1);
    expect(dataOf(rows.body).columns).toEqual(["License", "Language"]);

    const exported = await request(`/api/datasets/${datasetId}/export?format=csv`);
    expect(exported.status).toBe(200);
    expect(String(dataOf(exported.body).content)).toContain("License");
    expect(String(dataOf(exported.body).content)).toContain(`${site.url}/research/acme`);
  });

  it("exposes audit, settings, status, security and logs", async () => {
    const audit = await request("/api/audit?limit=100");
    expect(audit.status).toBe(200);
    const entries = dataOf(audit.body).audit as Array<{ action: string }>;
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((e) => e.action === "tool.browser_launch")).toBe(true);

    const settings = await request("/api/settings");
    expect(settings.status).toBe(200);
    expect(dataOf(settings.body)).toMatchObject({
      editable: false,
      permission_level: 3,
      paths: { data_dir: testEnv.dataDir },
    });

    const status = await request("/api/status");
    expect(status.status).toBe(200);
    expect((dataOf(status.body).counts as Json).tasks_total).toBeGreaterThanOrEqual(1);

    const security = await request("/api/security");
    expect(security.status).toBe(200);
    expect(dataOf(security.body)).toMatchObject({ permissionLevel: 3 });
    expect((dataOf(security.body).levels as unknown[]).length).toBeGreaterThan(0);

    const logs = await request("/api/logs");
    expect(logs.status).toBe(200);
    expect(Array.isArray(dataOf(logs.body).logs)).toBe(true);

    for (const route of [
      "/api/monitors",
      "/api/workflows",
      "/api/screenshots",
      "/api/searches",
      "/api/profiles",
    ]) {
      const res = await request(route);
      expect(res.status, route).toBe(200);
      expect(res.body.ok).toBe(true);
    }
  });

  it("requires bearer auth on the /mcp endpoint and supports an authenticated session", async () => {
    const initialize = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "integration-test", version: "0.1" },
      },
    };
    const post = (body: unknown, headers: Record<string, string> = {}, auth: string | null = token) =>
      fetch(`${started.url}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2025-06-18",
          ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
          ...headers,
        },
        body: JSON.stringify(body),
      });
    const parseMcpBody = async (
      response: Response,
    ): Promise<{ result?: { tools?: unknown[] }; error?: Json }> => {
      const raw = await response.text();
      const jsonLine = raw
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .find(Boolean);
      return JSON.parse(jsonLine ?? raw) as { result?: { tools?: unknown[] }; error?: Json };
    };

    const unauthenticated = await post(initialize, {}, null);
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("www-authenticate")).toContain("Bearer");
    expect(((await unauthenticated.json()) as Json).error).toMatchObject({ code: "UNAUTHORIZED" });

    const wrong = await post(initialize, {}, "bad-token");
    expect(wrong.status).toBe(401);

    const ok = await post(initialize);
    expect(ok.status).toBe(200);
    const sessionId = ok.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();
    expect(started.api.mcpHttp?.activeSessions()).toBe(1);

    const tools = await post(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { "mcp-session-id": sessionId! },
    );
    expect(tools.status).toBe(200);
    const payload = await parseMcpBody(tools);
    expect(payload.result?.tools?.length).toBe(87);

    const deleted = await fetch(`${started.url}/mcp`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}`, "mcp-session-id": sessionId! },
    });
    expect(deleted.status).toBe(200);
    await waitFor(() => started.api.mcpHttp?.activeSessions() === 0, {
      timeoutMs: 5000,
      label: "MCP session close",
    });
  });

  it("closes gracefully and releases the listener and database", async () => {
    const env = makeTestEnv();
    const other = await startApiServer({
      env: env.env,
      provider: null,
      port: 0,
      host: "127.0.0.1",
      startBackgroundJobs: false,
    });
    try {
      expect((await fetch(`${other.url}/api/health`)).status).toBe(200);
      await other.close();
      expect(other.server.listening).toBe(false);
      expect(() => other.runtime.storage.ping()).toThrow();
    } finally {
      fs.rmSync(env.dataDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
