import type http from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  createMcpHttpRouter,
  createMcpServer,
  type RegisteredTool,
  toCallToolResult,
} from "@trt-services/webpilot-mcp-server";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FixtureServer, startFixtureServer } from "../fixtures/server.js";
import { createTestRuntime, makeTestEnv, type TestRuntime } from "../helpers.js";

type Json = Record<string, unknown>;

function asJson(value: unknown): Json {
  return (value ?? {}) as Json;
}

describe("WebPilotRuntime tool registry and MCP server", () => {
  let site: FixtureServer;
  let testRuntime: TestRuntime;

  beforeAll(async () => {
    site = await startFixtureServer();
    testRuntime = createTestRuntime();
  });

  afterAll(async () => {
    await testRuntime.cleanup();
    await site.close();
  });

  it("registers 87 unique tools with schemas and hides recursive/approval tools from LLM definitions", () => {
    const { registry } = testRuntime.runtime;
    const names = registry.names();
    expect(names).toHaveLength(87);
    expect(new Set(names).size).toBe(87);
    expect(registry.list().length).toBe(87);

    for (const tool of registry.list() as RegisteredTool[]) {
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.description, tool.name).toBeTruthy();
      expect(asJson(tool.jsonSchema).type, tool.name).toBe("object");
      expect(tool.timeoutMs({}), tool.name).toBeGreaterThanOrEqual(1000);
      expect(asJson(asJson(tool.jsonSchema).properties).approval_id, tool.name).toBeDefined();
    }

    const llmNames = registry.llmDefinitions().map((def) => def.name);
    expect(llmNames.length).toBeLessThan(87);
    expect(llmNames).toContain("web_extract");
    expect(llmNames).toContain("browser_navigate");
    expect(llmNames).not.toContain("web_agent_run");
    expect(llmNames).not.toContain("web_agent_resume");
    expect(llmNames).not.toContain("approval_list");
    expect(registry.get("web_agent_run")?.llm).toBe(false);
  });

  it("validates tool schemas, rejects unknown tools and audits invalid input", async () => {
    const { runtime } = testRuntime;
    const invalidUrl = await runtime.registry.execute(
      "browser_navigate",
      { url: 123 },
      { actor: "mcp:test" },
    );
    expect(invalidUrl.ok).toBe(false);
    expect(invalidUrl.error?.code).toBe("INVALID_INPUT");
    expect(invalidUrl.error?.message).toContain("browser_navigate");

    const badExtract = await runtime.registry.execute(
      "web_extract",
      { url: "not-a-url" },
      { actor: "mcp:test" },
    );
    expect(badExtract.ok).toBe(false);
    expect(badExtract.error?.code).toBe("INVALID_INPUT");

    const missingArgs = await runtime.registry.execute("web_agent_get_steps", {}, { actor: "mcp:test" });
    expect(missingArgs.ok).toBe(false);
    expect(missingArgs.error?.code).toBe("INVALID_INPUT");

    const unknown = await runtime.registry.execute("does_not_exist", {}, { actor: "mcp:test" });
    expect(unknown.ok).toBe(false);
    expect(unknown.error?.code).toBe("NOT_FOUND");

    const audit = runtime.storage.listAudit(50);
    expect(
      audit.some((entry) => entry.action === "tool.browser_navigate" && entry.outcome === "invalid_input"),
    ).toBe(true);
  });

  it("executes safe profile, web extraction and dataset tools", async () => {
    const { runtime } = testRuntime;
    const profiles = await runtime.registry.execute("browser_profile_list", {}, { actor: "mcp:test" });
    expect(profiles.ok).toBe(true);
    expect(asJson(profiles.data).profiles).toEqual([]);

    const extracted = await runtime.registry.execute(
      "web_extract",
      { url: `${site.url}/static`, include: ["article", "metadata"] },
      { actor: "mcp:test" },
    );
    expect(extracted.ok).toBe(true);
    const extractData = asJson(extracted.data);
    expect(extractData.untrusted_content).toBe(true);
    expect(String(asJson(extractData.article).text)).toContain("Alpha bravo charlie delta");
    expect(asJson(extractData.metadata)).toBeDefined();
    expect(extracted.evidence?.length).toBeGreaterThan(0);
    expect(extracted.text).toContain("Alpha bravo charlie delta");

    const created = await runtime.registry.execute(
      "dataset_create",
      { name: "Fixture research", columns: ["License", "Language"] },
      { actor: "mcp:test" },
    );
    expect(created.ok).toBe(true);
    const datasetId = String(asJson(created.data).id);
    expect(datasetId).toMatch(/^ds_/);

    const listed = await runtime.registry.execute("dataset_list", {}, { actor: "mcp:test" });
    expect(listed.ok).toBe(true);
    expect((asJson(listed.data).datasets as Json[]).some((d) => d.id === datasetId)).toBe(true);
  });

  it("exposes the full catalogue through a connected MCP client", async () => {
    const { runtime } = testRuntime;
    const server = createMcpServer(runtime, { actor: "mcp:test" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "registry-test-client", version: "0.1" }, { capabilities: {} });
    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const listing = await client.listTools();
      expect(listing.tools).toHaveLength(87);
      expect(listing.tools.map((t) => t.name)).toContain("browser_launch");

      const profiles = await client.callTool({ name: "browser_profile_list", arguments: {} });
      expect(profiles.isError).toBeFalsy();
      expect(asJson(profiles.structuredContent)).toMatchObject({ ok: true, data: { profiles: [] } });

      const extract = await client.callTool({
        name: "web_extract",
        arguments: { url: `${site.url}/static`, include: ["article"] },
      });
      expect(extract.isError).toBeFalsy();
      expect(JSON.stringify(extract.content)).toContain("Alpha bravo charlie delta");

      const invalid = await client.callTool({ name: "browser_navigate", arguments: { url: 42 } });
      expect(invalid.isError).toBe(true);

      const audit = runtime.storage.listAudit(50);
      expect(
        audit.some((entry) => entry.action === "tool.browser_profile_list" && entry.outcome === "ok"),
      ).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("converts tool results to MCP CallToolResult with redaction, structured content and truncation", () => {
    const ok = toCallToolResult(
      {
        ok: true,
        data: { note: "Bearer sk-abcdefghijklmnopqrstuvwx" },
        evidence: [{ type: "url", label: "Fixture", url: "http://127.0.0.1" }],
      },
      10_000,
    );
    expect(ok.isError).toBe(false);
    expect(ok.content[0]?.type).toBe("text");
    const text = ok.content[0]?.type === "text" ? ok.content[0].text : "";
    expect(text).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    expect(text).toContain("[REDACTED_API_KEY]");
    expect(asJson(ok.structuredContent).ok).toBe(true);
    expect((asJson(ok.structuredContent).evidence as unknown[]).length).toBe(1);

    const failure = toCallToolResult(
      { ok: false, error: { code: "INVALID_INPUT", message: "bad arguments" } },
      10_000,
    );
    expect(failure.isError).toBe(true);
    expect(asJson(failure.structuredContent).error).toMatchObject({ code: "INVALID_INPUT" });
    expect(failure.content[0]?.type === "text" && failure.content[0].text).toContain("INVALID_INPUT");

    const clipped = toCallToolResult({ ok: true, text: "x".repeat(500) }, 120);
    const clippedText = clipped.content[0]?.type === "text" ? clipped.content[0].text : "";
    expect(clippedText.length).toBeLessThanOrEqual(120);
    expect(clippedText).toContain("[truncated]");
  });

  it("requires bearer auth on the Streamable HTTP MCP transport when enabled", async () => {
    const token = "test-token-0123456789abcdef";
    const { env, dataDir } = makeTestEnv({ WEBPILOT_MCP_HTTP_ENABLED: "true" });
    const local = createTestRuntime({ env });
    let server: http.Server | undefined;
    const handle = createMcpHttpRouter(local.runtime, { token, actor: "mcp:http" });
    try {
      expect(local.runtime.config.mcpHttpEnabled).toBe(true);
      const app = express();
      app.use("/mcp", handle.router);
      server = await new Promise<http.Server>((resolve) => {
        const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
      });
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

      const initialize = {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "mcp-http-test", version: "0.1" },
        },
      };
      const post = (body: unknown, headers: Record<string, string> = {}, auth: string | null = token) =>
        fetch(url, {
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

      const unauthenticated = await post(initialize, {}, null);
      expect(unauthenticated.status).toBe(401);
      expect(unauthenticated.headers.get("www-authenticate")).toContain("Bearer");
      expect((asJson(await unauthenticated.json()).error as Json).code).toBe("UNAUTHORIZED");

      const wrongToken = await post(initialize, {}, "wrong-token");
      expect(wrongToken.status).toBe(401);

      const badOrigin = await post(initialize, { Origin: "https://evil.example" });
      expect(badOrigin.status).toBe(403);
      expect((asJson(await badOrigin.json()).error as Json).code).toBe("FORBIDDEN");

      const initialized = await post(initialize);
      expect(initialized.status).toBe(200);
      const sessionId = initialized.headers.get("mcp-session-id");
      expect(sessionId).toBeTruthy();
      expect(handle.activeSessions()).toBe(1);

      const callResponse = await post(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "browser_profile_list", arguments: {} },
        },
        { "mcp-session-id": sessionId! },
      );
      expect(callResponse.status).toBe(200);
      expect(await callResponse.text()).toContain('"profiles":[]');

      const terminated = await fetch(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, "mcp-session-id": sessionId! },
      });
      expect(terminated.status).toBe(200);
      expect(handle.activeSessions()).toBe(0);
    } finally {
      await handle.close();
      if (server) {
        await new Promise<void>((resolve) => {
          server!.closeAllConnections?.();
          server!.close(() => resolve());
        });
      }
      await local.cleanup();
      // local.cleanup removes env.WEBPILOT_DATA_DIR; makeTestEnv produced the same path.
      expect(env.WEBPILOT_DATA_DIR).toBe(dataDir);
    }
  });
});
