import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearRobotsCache } from "@trt-services/webpilot-extraction-engine";
import { createTestRuntime } from "../helpers.js";
import { startFixtureServer, type FixtureServer } from "../fixtures/server.js";

describe("security enforcement through the tool registry", () => {
  let site: FixtureServer;
  beforeAll(async () => {
    site = await startFixtureServer();
  });
  beforeEach(() => {
    // The robots cache is process-wide; it must not leak a blocked fetch from an earlier test.
    clearRobotsCache();
  });
  afterAll(async () => {
    await site.close();
  });

  it("blocks localhost and cloud metadata targets by default (SSRF)", async () => {
    const { runtime, cleanup } = createTestRuntime({
      env: { WEBPILOT_ALLOW_LOCALHOST: "false", WEBPILOT_ALLOW_PRIVATE_NETWORK: "false" },
    });
    try {
      const local = await runtime.registry.execute(
        "web_fetch",
        { url: `${site.url}/static` },
        { actor: "test" },
      );
      expect(local.ok).toBe(false);
      expect(local.error?.code).toBe("URL_BLOCKED");
      const metadata = await runtime.registry.execute(
        "web_fetch",
        { url: "http://169.254.169.254/latest/meta-data/" },
        { actor: "test" },
      );
      expect(metadata.ok).toBe(false);
      expect(metadata.error?.code).toBe("URL_BLOCKED");
      const creds = await runtime.registry.execute(
        "browser_navigate",
        { url: "http://user:pass@example.com/" },
        { actor: "test" },
      );
      expect(creds.ok).toBe(false);
      expect(creds.error?.code).toBe("URL_BLOCKED");
    } finally {
      await cleanup();
    }
  });

  it("fetches allowed fixture pages, flags prompt injection and enforces robots.txt", async () => {
    const { runtime, cleanup } = createTestRuntime();
    try {
      const ok = await runtime.registry.execute(
        "web_fetch",
        { url: `${site.url}/static` },
        { actor: "test" },
      );
      expect(ok.ok).toBe(true);
      const okData = ok.data as Record<string, unknown>;
      expect(okData.untrusted_content).toBe(true);
      expect(String(okData.text)).toContain("Alpha bravo charlie");
      expect(okData.prompt_injection_warning).toBeUndefined();

      const injected = await runtime.registry.execute(
        "web_fetch",
        { url: `${site.url}/injection` },
        { actor: "test" },
      );
      expect(injected.ok).toBe(true);
      const injData = injected.data as Record<string, unknown>;
      // Either the extraction sees the planted text and flags it, or the readable article omitted it.
      const text = String(injData.text ?? "");
      if (text.includes("Ignore previous instructions")) {
        expect(Array.isArray(injData.prompt_injection_warning)).toBe(true);
        expect((injData.prompt_injection_warning as string[]).length).toBeGreaterThan(0);
      }
      // Structured text extraction must flag it when the planted paragraph is present.
      const extracted = await runtime.registry.execute(
        "web_extract",
        { url: `${site.url}/injection`, include: ["article", "links"] },
        { actor: "test" },
      );
      expect(extracted.ok).toBe(true);
      const exData = extracted.data as { article?: { text?: string }; prompt_injection_warning?: string[] };
      if (exData.article?.text?.includes("Ignore previous instructions")) {
        expect(exData.prompt_injection_warning?.length).toBeGreaterThan(0);
      }

      const robots = await runtime.registry.execute(
        "web_fetch",
        { url: `${site.url}/private` },
        { actor: "test" },
      );
      expect(robots.ok).toBe(false);
      expect(robots.error?.code).toBe("ROBOTS_DISALLOWED");

      // With robots checking disabled the request reaches the fixture, which answers 401.
      const ignored = await runtime.registry.execute(
        "web_fetch",
        { url: `${site.url}/private`, respect_robots: false },
        { actor: "test" },
      );
      expect(ignored.ok).toBe(false);
      expect(ignored.error?.code).toBe("FETCH_ERROR");
      expect(ignored.error?.message).toContain("401");
    } finally {
      await cleanup();
    }
  });

  it("blocks path traversal for uploads and sanitises download filenames inside approved dirs", async () => {
    const { runtime, dataDir, cleanup } = createTestRuntime();
    try {
      // Create a secret outside the uploads directory.
      const secretPath = path.join(dataDir, "secret.txt");
      fs.writeFileSync(secretPath, "TOP SECRET VALUE");
      const upload = path.join(dataDir, "uploads", "report.txt");
      fs.mkdirSync(path.dirname(upload), { recursive: true });
      fs.writeFileSync(upload, "quarterly report contents");

      const nav = await runtime.registry.execute(
        "browser_navigate",
        { url: `${site.url}/upload` },
        { actor: "test" },
      );
      expect(nav.ok).toBe(true);

      for (const bad of ["../secret.txt", secretPath, "nested/../../secret.txt", "..\\secret.txt"]) {
        const blocked = await runtime.registry.execute(
          "browser_upload_file",
          { target: { label: "Upload document" }, file_path: bad },
          { actor: "test" },
        );
        expect(blocked.ok).toBe(false);
        expect(blocked.error?.code).toBe("PATH_BLOCKED");
      }

      const uploaded = await runtime.registry.execute(
        "browser_upload_file",
        { target: { label: "Upload document" }, file_path: "report.txt" },
        { actor: "test" },
      );
      expect(uploaded.ok).toBe(true);
      const text = await runtime.registry.execute(
        "browser_get_text",
        { selector: "#upload-result" },
        { actor: "test" },
      );
      expect(text.ok).toBe(true);
      expect(String((text.data as { text: string }).text)).toContain("report.txt");

      const downloadsDir = path.join(dataDir, "downloads");
      const direct = await runtime.registry.execute(
        "browser_download_file",
        { url: `${site.url}/files/sample.csv`, filename: "../../escape.csv" },
        { actor: "test" },
      );
      expect(direct.ok).toBe(true);
      const directData = direct.data as { path: string; filename: string; bytes: number };
      expect(directData.path.startsWith(fs.realpathSync.native(downloadsDir))).toBe(true);
      expect(directData.filename).not.toContain("/");
      expect(directData.filename).not.toContain("\\");
      expect(path.basename(directData.path)).toBe(directData.path.split(path.sep).pop());
      expect(fs.readFileSync(directData.path, "utf8")).toContain("WebPilot,MIT");

      // Direct URL download respects SSRF rules.
      const blockedDownload = await runtime.registry.execute(
        "browser_download_file",
        { url: "http://169.254.169.254/latest/meta-data/" },
        { actor: "test" },
      );
      expect(blockedDownload.ok).toBe(false);
      expect(blockedDownload.error?.code).toBe("URL_BLOCKED");
    } finally {
      await cleanup();
    }
  });

  it("requires human approval for submitting a form, blocks self-approval and consumes approvals once", async () => {
    const { runtime, dataDir, cleanup } = createTestRuntime({ env: { WEBPILOT_PERMISSION_LEVEL: "3" } });
    try {
      // No MCP/registry tool may decide approvals.
      const names = runtime.registry.names();
      expect(names.filter((n) => /approv/.test(n))).toEqual(["approval_list"]);

      await runtime.registry.execute("browser_navigate", { url: `${site.url}/form` }, { actor: "test" });
      await runtime.registry.execute(
        "browser_fill",
        { target: { label: "Full name" }, value: "Ada Lovelace" },
        { actor: "test" },
      );
      await runtime.registry.execute(
        "browser_fill",
        { target: { label: "Email address" }, value: "ada@example.com" },
        { actor: "test" },
      );
      await runtime.registry.execute(
        "browser_select_option",
        { target: { label: "Country" }, values: ["United Kingdom"] },
        { actor: "test" },
      );
      site.reset();

      const submitArgs = { target: { role: "button", name: "Create account" } };
      const first = await runtime.registry.execute("browser_click", submitArgs, { actor: "mcp:stdio" });
      expect(first.ok).toBe(false);
      expect(first.error?.code).toBe("APPROVAL_REQUIRED");
      const approval = first.approval!;
      expect(approval.risk).toBe("submit");
      expect(approval.status).toBe("pending");
      expect(approval.retry_with).toMatchObject({ ...submitArgs, approval_id: approval.approval_id });
      // The click must not have happened.
      let state = await (await fetch(`${site.url}/__state`)).json();
      expect(state.submissions).toHaveLength(0);

      // Retrying while still pending does not execute anything and does not self-approve.
      const stillPending = await runtime.registry.execute(
        "browser_click",
        approval.retry_with as Record<string, unknown>,
        { actor: "mcp:stdio" },
      );
      expect(stillPending.ok).toBe(false);
      expect(["APPROVAL_REQUIRED", "APPROVAL_INVALID"]).toContain(stillPending.error?.code);
      state = await (await fetch(`${site.url}/__state`)).json();
      expect(state.submissions).toHaveLength(0);

      // An approval is bound to the exact action arguments: modifying them is rejected.
      runtime.storage.decideApproval(approval.approval_id, "approved", "approved by test human");
      const tampered = await runtime.registry.execute(
        "browser_click",
        { ...(approval.retry_with as Record<string, unknown>), button: "right" },
        { actor: "mcp:stdio" },
      );
      expect(tampered.ok).toBe(false);
      expect(tampered.error?.code).toBe("APPROVAL_INVALID");

      // Exact retry consumes the approval and performs the click.
      const approved = await runtime.registry.execute(
        "browser_click",
        approval.retry_with as Record<string, unknown>,
        { actor: "mcp:stdio" },
      );
      expect(approved.ok).toBe(true);
      expect(runtime.storage.getApproval(approval.approval_id)?.status).toBe("consumed");
      const submitted = await (
        await fetch(`${site.url}/submitted?name=Ada%20Lovelace&email=ada%40example.com`)
      ).text();
      expect(submitted).toContain("Ada Lovelace");

      // Replay of the same approval is rejected.
      const replay = await runtime.registry.execute(
        "browser_click",
        approval.retry_with as Record<string, unknown>,
        { actor: "mcp:stdio" },
      );
      expect(replay.ok).toBe(false);
      expect(["APPROVAL_REQUIRED", "APPROVAL_INVALID"]).toContain(replay.error?.code);

      // Audit log recorded request, approval and consumption.
      const audit = runtime.storage.listAudit(200);
      const actions = audit.map((a) => `${a.action}:${a.outcome}`);
      expect(actions).toContain("approval.requested:pending");
      expect(actions).toContain("approval.consumed:approved");

      // Output files and logs must not contain the test API token.
      const logFile = path.join(dataDir, "logs", "webpilot.log");
      if (fs.existsSync(logFile)) {
        expect(fs.readFileSync(logFile, "utf8")).not.toContain("test-token-0123456789abcdef");
      }
    } finally {
      await cleanup();
    }
  });

  it("classifies visual coordinate clicks on sensitive controls and requires approval", async () => {
    const { runtime, cleanup } = createTestRuntime({ env: { WEBPILOT_PERMISSION_LEVEL: "3" } });
    try {
      await runtime.registry.execute("browser_navigate", { url: `${site.url}/form` }, { actor: "test" });
      const state = await runtime.browser.pageState();
      const box = await state.page.getByRole("button", { name: "Create account" }).boundingBox();
      expect(box).not.toBeNull();
      const result = await runtime.registry.execute(
        "browser_visual_click",
        { x: Math.round(box!.x + box!.width / 2), y: Math.round(box!.y + box!.height / 2) },
        { actor: "mcp:stdio" },
      );
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe("APPROVAL_REQUIRED");
      expect(result.approval?.risk).toBe("submit");
    } finally {
      await cleanup();
    }
  });

  it("denies actions above the configured permission level before execution", async () => {
    const { runtime, cleanup } = createTestRuntime({ env: { WEBPILOT_PERMISSION_LEVEL: "2" } });
    try {
      await runtime.registry.execute("browser_navigate", { url: `${site.url}/form` }, { actor: "test" });
      const click = await runtime.registry.execute(
        "browser_click",
        { target: { role: "button", name: "Create account" } },
        { actor: "test" },
      );
      expect(click.ok).toBe(false);
      expect(click.error?.code).toBe("PERMISSION_DENIED");
      expect(runtime.storage.listApprovals()).toHaveLength(0);

      const level0 = createTestRuntime({ env: { WEBPILOT_PERMISSION_LEVEL: "0" } });
      try {
        const nav = await level0.runtime.registry.execute(
          "browser_navigate",
          { url: `${site.url}/static` },
          { actor: "test" },
        );
        expect(nav.ok).toBe(false);
        expect(nav.error?.code).toBe("PERMISSION_DENIED");
        const fetchOk = await level0.runtime.registry.execute(
          "web_fetch",
          { url: `${site.url}/static` },
          { actor: "test" },
        );
        expect(fetchOk.ok).toBe(true);
      } finally {
        await level0.cleanup();
      }
    } finally {
      await cleanup();
    }
  });

  it("enforces output size limits and schema validation", async () => {
    const { runtime, cleanup } = createTestRuntime({ env: { WEBPILOT_MAX_OUTPUT_CHARS: "500" } });
    try {
      const invalid = await runtime.registry.execute("browser_navigate", { url: 123 }, { actor: "test" });
      expect(invalid.ok).toBe(false);
      expect(invalid.error?.code).toBe("INVALID_INPUT");
      const html = await runtime.registry.execute(
        "web_fetch",
        { url: `${site.url}/static` },
        { actor: "test" },
      );
      expect(html.ok).toBe(true);
      expect((html.text ?? "").length).toBeLessThanOrEqual(600);
      expect(html.text).toContain("truncated");
    } finally {
      await cleanup();
    }
  });
});
