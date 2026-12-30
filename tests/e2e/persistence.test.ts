import fs from "node:fs";
import path from "node:path";
import { WebPilotRuntime } from "@trt-services/webpilot-mcp-server";
import { describe, expect, it } from "vitest";
import { type FixtureServer, startFixtureServer } from "../fixtures/server.js";
import { makeTestEnv, waitForTerminalTask } from "../helpers.js";

describe("persistence across application restart (acceptance TEST I)", () => {
  it("keeps permitted task history, profile metadata and the API token in the data directory", async () => {
    const site: FixtureServer = await startFixtureServer();
    const { env, dataDir } = makeTestEnv();
    let runtime: WebPilotRuntime | undefined;
    try {
      runtime = new WebPilotRuntime({ env, provider: null });
      const started = await runtime.agent.start({
        goal: `open ${site.url}/static then read the page content`,
        max_steps: 10,
      });
      const taskId = String(started.task_id ?? started.taskId);
      await waitForTerminalTask(runtime, taskId, 10_000);

      const profile = await runtime.registry.execute(
        "browser_profile_create",
        { name: "persisted_profile", display_name: "Persisted Profile" },
        { actor: "test:persistence" },
      );
      expect(profile.ok, profile.error?.message).toBe(true);
      await runtime.shutdown();
      runtime = undefined;

      // Reopen with the exact same data directory (simulating restart).
      runtime = new WebPilotRuntime({ env, provider: null });
      const task = runtime.storage.getTask(taskId);
      expect(task?.status).toBe("completed");
      expect(runtime.storage.getTaskSteps(taskId).length).toBeGreaterThanOrEqual(2);
      const profiles = runtime.profiles.list();
      expect(
        profiles.some((p) => p.name === "persisted_profile" && p.displayName === "Persisted Profile"),
      ).toBe(true);
      expect(runtime.config.apiToken).toBe("test-token-0123456789abcdef");
      expect(fs.existsSync(path.join(dataDir, "webpilot.sqlite"))).toBe(true);
    } finally {
      if (runtime) await runtime.shutdown();
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
      await site.close();
    }
  });
});
