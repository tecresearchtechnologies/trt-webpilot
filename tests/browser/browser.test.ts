import fs from "node:fs";
import type { WebPilotRuntime } from "@trt-services/webpilot-mcp-server";
import type { ElementInfo } from "@trt-services/webpilot-shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FixtureServer, startFixtureServer } from "../fixtures/server.js";
import { createTestRuntime, type TestRuntime } from "../helpers.js";

async function call(
  runtime: WebPilotRuntime,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const result = await runtime.registry.execute(name, args, { actor: "test:browser" });
  expect(result.ok, `${name} failed: ${result.error?.message ?? "unknown error"}`).toBe(true);
  return (result.data ?? {}) as Record<string, unknown>;
}

describe("browser tools through the registry (real Chromium)", () => {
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

  it("launches, opens a tab, navigates, snapshots, clicks, screenshots and closes", async () => {
    const { runtime, dataDir } = testRuntime;
    const sessionId = "browser-basic";

    const launched = await call(runtime, "browser_launch", {
      session_id: sessionId,
      browser: "chromium",
      headless: true,
    });
    expect(launched.sessionId).toBe(sessionId);
    expect(launched.browser).toBe("chromium");
    expect(launched.reused).toBe(false);

    const created = await call(runtime, "browser_new_page", { session_id: sessionId });
    expect(created.pages).toBe(2);
    const pageId = String(created.pageId);
    expect(pageId).toBeTruthy();

    const listed = await call(runtime, "browser_list_pages", { session_id: sessionId });
    expect((listed.pages as unknown[]).length).toBe(2);

    const navigated = await call(runtime, "browser_navigate", {
      session_id: sessionId,
      page_id: pageId,
      url: `${site.url}/static`,
    });
    expect(navigated.url).toBe(`${site.url}/static`);
    expect(navigated.title).toBe("Static Fixture Page");

    const title = await call(runtime, "browser_get_title", { session_id: sessionId, page_id: pageId });
    expect(title.title).toBe("Static Fixture Page");
    const url = await call(runtime, "browser_get_url", { session_id: sessionId, page_id: pageId });
    expect(url.url).toBe(`${site.url}/static`);

    const text = await call(runtime, "browser_get_text", {
      session_id: sessionId,
      page_id: pageId,
      selector: "#static-text",
    });
    expect(String(text.text)).toContain("Alpha bravo charlie delta");
    expect(text.untrusted_content).toBe(true);

    const snapshot = await call(runtime, "browser_snapshot", { session_id: sessionId, page_id: pageId });
    expect(snapshot.title).toBe("Static Fixture Page");
    expect(snapshot.untrusted_content).toBe(true);
    expect(snapshot.headings).toContain("Static Fixture");
    const elements = snapshot.elements as ElementInfo[];
    const button = elements.find((el) => el.name === "Change heading");
    expect(button).toBeDefined();

    await call(runtime, "browser_click", {
      session_id: sessionId,
      page_id: pageId,
      target: { ref: button!.ref },
    });
    const heading = await call(runtime, "browser_get_text", {
      session_id: sessionId,
      page_id: pageId,
      selector: "#static-heading",
    });
    expect(String(heading.text)).toBe("Changed by click");

    const screenshot = await call(runtime, "browser_screenshot", {
      session_id: sessionId,
      page_id: pageId,
      label: "Static fixture after click",
    });
    expect(screenshot.bytes).toBeGreaterThan(100);
    expect(String(screenshot.url)).toBe(`${site.url}/static`);
    expect(fs.existsSync(String(screenshot.path))).toBe(true);
    expect(String(screenshot.path).startsWith(dataDir)).toBe(true);
    const header = fs.readFileSync(String(screenshot.path)).subarray(0, 8).toString("hex");
    expect(header).toBe("89504e470d0a1a0a");

    const sessions = await call(runtime, "browser_list");
    expect((sessions.sessions as Array<{ id: string }>).map((s) => s.id)).toContain(sessionId);

    const closed = await call(runtime, "browser_close", { session_id: sessionId });
    expect(closed.closed).toBe(true);
    expect(runtime.browser.hasSession(sessionId)).toBe(false);
  });

  it("fills form fields and waits for client-side rendering", async () => {
    const { runtime } = testRuntime;
    const sessionId = "browser-form-spa";

    await call(runtime, "browser_launch", { session_id: sessionId, headless: true });
    await call(runtime, "browser_navigate", { session_id: sessionId, url: `${site.url}/form` });

    await call(runtime, "browser_fill", {
      session_id: sessionId,
      target: { label: "Full name" },
      value: "Ada Lovelace",
    });
    await call(runtime, "browser_fill", {
      session_id: sessionId,
      target: { label: "Email address" },
      value: "ada@example.com",
    });
    await call(runtime, "browser_select_option", {
      session_id: sessionId,
      target: { label: "Country" },
      values: ["United Kingdom"],
    });

    const formSnapshot = await call(runtime, "browser_snapshot", { session_id: sessionId });
    const formElements = formSnapshot.elements as ElementInfo[];
    expect(formElements.find((el) => el.name === "Full name")?.value).toBe("Ada Lovelace");
    expect(formElements.find((el) => el.name === "Email address")?.value).toBe("ada@example.com");

    // Navigating to /spa exercises real JavaScript execution and waiting for DOM updates.
    await call(runtime, "browser_navigate", { session_id: sessionId, url: `${site.url}/spa` });
    await call(runtime, "browser_wait", {
      session_id: sessionId,
      selector: "#spa-heading",
      timeout_ms: 5000,
    });
    const spaText = await call(runtime, "browser_get_text", {
      session_id: sessionId,
      selector: "#spa-text",
    });
    expect(String(spaText.text)).toContain("SPA content rendered by client-side JavaScript");

    await call(runtime, "browser_click", {
      session_id: sessionId,
      target: { role: "button", name: "SPA Action" },
    });
    const resultText = await call(runtime, "browser_get_text", {
      session_id: sessionId,
      selector: "#spa-result",
    });
    expect(String(resultText.text)).toBe("SPA button clicked");

    const closed = await call(runtime, "browser_close", { session_id: sessionId });
    expect(closed.closed).toBe(true);
  });

  it("uses the visual coordinate fallback on a canvas widget with before/after evidence", async () => {
    const { runtime, dataDir } = testRuntime;
    const sessionId = "browser-visual";

    await call(runtime, "browser_launch", { session_id: sessionId, headless: true });
    await call(runtime, "browser_navigate", { session_id: sessionId, url: `${site.url}/canvas` });

    const state = await runtime.browser.pageState(sessionId);
    const box = await state.page.locator("#visual-widget").boundingBox();
    expect(box).not.toBeNull();
    const x = Math.round(box!.x + 60);
    const y = Math.round(box!.y + 40);

    const result = await call(runtime, "browser_visual_click", {
      session_id: sessionId,
      x,
      y,
      reason: "Canvas widget has no semantic DOM elements",
    });
    expect(result.visualChanged).toBe(true);
    expect(String(result.beforeScreenshot).startsWith(dataDir)).toBe(true);
    expect(String(result.afterScreenshot).startsWith(dataDir)).toBe(true);
    expect(fs.existsSync(String(result.beforeScreenshot))).toBe(true);
    expect(fs.existsSync(String(result.afterScreenshot))).toBe(true);

    const status = await call(runtime, "browser_get_text", {
      session_id: sessionId,
      selector: "#canvas-status",
    });
    expect(String(status.text)).toBe("clicked at 60,40");

    const closed = await call(runtime, "browser_close", { session_id: sessionId });
    expect(closed.closed).toBe(true);
  });
});
