import fs from "node:fs";
import type { WebPilotRuntime } from "@trt-services/webpilot-mcp-server";
import type { EvidenceItem } from "@trt-services/webpilot-shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FixtureServer, startFixtureServer } from "../fixtures/server.js";
import { createTestRuntime, type TestRuntime, waitForTerminalTask } from "../helpers.js";

type Json = Record<string, unknown>;

async function call(
  runtime: WebPilotRuntime,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Json> {
  const result = await runtime.registry.execute(name, args, { actor: "test:e2e" });
  expect(result.ok, `${name} failed: ${result.error?.message ?? "unknown error"}`).toBe(true);
  return (result.data ?? {}) as Json;
}

describe("end-to-end goal, form, dataset and workflow flows", () => {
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

  it("runs a natural-language goal through the deterministic agent with evidence and task history", async () => {
    const { runtime } = testRuntime;
    const result = await call(runtime, "web_agent_run", {
      goal: `open ${site.url}/static then read the page content`,
      max_steps: 10,
    });
    const taskId = String(result.taskId);
    expect(taskId).toMatch(/^task_/);
    expect(result.status).toBe("completed");
    expect(result.stepsUsed).toBeGreaterThanOrEqual(2);
    expect(result.summary).toContain("Static");
    expect(result.error).toBeUndefined();

    const evidence = result.evidence as EvidenceItem[];
    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.some((item) => item.type === "url" && item.url === `${site.url}/static`)).toBe(true);
    expect(
      evidence.some((item) => item.type === "text" && item.text?.includes("Alpha bravo charlie delta")),
    ).toBe(true);
    expect(evidence.some((item) => item.type === "screenshot")).toBe(true);

    const extraction = result.data as Json;
    expect(extraction.type).toBe("text");
    expect(String(extraction.text)).toContain("Static Fixture");

    const terminal = await waitForTerminalTask(runtime, taskId, 10_000);
    expect(terminal.status).toBe("completed");

    const status = await call(runtime, "web_agent_status", { task_id: taskId });
    expect(status.status).toBe("completed");

    const storedResult = await call(runtime, "web_agent_get_result", { task_id: taskId });
    expect(storedResult.taskId).toBe(taskId);
    expect((storedResult.evidence as unknown[]).length).toBe(evidence.length);

    const steps = await call(runtime, "web_agent_get_steps", { task_id: taskId });
    expect((steps.steps as unknown[]).length).toBeGreaterThanOrEqual(2);

    const history = await call(runtime, "task_history_list", { status: "completed" });
    expect((history.tasks as Array<{ id: string }>).some((task) => task.id === taskId)).toBe(true);

    const entry = await call(runtime, "task_history_get", { task_id: taskId, include_steps: true });
    expect((entry.task as Json).status).toBe("completed");
    expect((entry.steps as unknown[]).length).toBeGreaterThanOrEqual(2);

    const exported = await call(runtime, "task_history_export", { task_id: taskId, format: "markdown" });
    expect(exported.task_id).toBe(taskId);
    expect(String(exported.content)).toContain(taskId);
    expect(fs.existsSync(String(exported.filePath))).toBe(true);

    const screenshots = await call(runtime, "task_screenshot_list", { task_id: taskId });
    expect(screenshots.count).toBeGreaterThanOrEqual(1);
  });

  it("fills a form from a goal and stops before submitting", async () => {
    const { runtime } = testRuntime;
    site.reset();
    const goal = [
      "fill the form",
      'fill "Full name" with "Ada Lovelace"',
      'fill "Email address" with "ada@example.com"',
      "stop before submitting",
    ].join("; ");
    const result = await call(runtime, "web_agent_run", {
      goal,
      url: `${site.url}/form`,
      max_steps: 10,
    });
    expect(result.status).toBe("completed");
    expect(result.stepsUsed).toBeGreaterThanOrEqual(3);

    const data = result.data as Json;
    expect(data.submitted).toBe(false);
    expect(data.filledFields).toContain("Full name");
    expect(data.filledFields).toContain("Email address");
    expect(site.submissions).toHaveLength(0);

    const steps = await call(runtime, "web_agent_get_steps", { task_id: String(result.taskId) });
    expect(
      (steps.steps as Array<{ type: string; status: string }>).some(
        (s) => s.type === "plan_step" && s.status === "ok",
      ),
    ).toBe(true);
  });

  it("builds a dataset from a fixture page and runs a fixture workflow", async () => {
    const { runtime } = testRuntime;

    const dataset = await call(runtime, "dataset_create", {
      name: "Fixture research",
      description: "Collected from the local fixture server",
      columns: ["License", "Language"],
    });
    const datasetId = String(dataset.id);
    const added = await call(runtime, "dataset_add_website", {
      dataset_id: datasetId,
      url: `${site.url}/research/acme`,
    });
    expect(added.row).not.toBeNull();
    const row = added.row as Json;
    expect(row.sourceUrl).toBe(`${site.url}/research/acme`);
    expect(row.data).toBeDefined();

    const rows = await call(runtime, "dataset_get_rows", { dataset_id: datasetId });
    expect(rows.total).toBe(1);
    const exported = await call(runtime, "dataset_export", { dataset_id: datasetId, format: "json" });
    expect(String(exported.content)).toContain(`${site.url}/research/acme`);
    expect(fs.existsSync(String(exported.filePath))).toBe(true);

    const workflow = await call(runtime, "workflow_create", {
      name: "Fixture report",
      steps: [
        { type: "fetch", url: `${site.url}/research/acme`, extract: "article" },
        { type: "wait", ms: 10 },
      ],
    });
    const workflowId = String(workflow.id);
    const run = await call(runtime, "workflow_run", { workflow_id: workflowId });
    expect(run.status).toBe("completed");
    const stepResults = run.result as Array<{ ok: boolean; type: string; output?: unknown }>;
    expect(stepResults).toHaveLength(2);
    expect(stepResults.every((step) => step.ok)).toBe(true);
    expect(JSON.stringify(stepResults[0]?.output)).toContain("Acme Robotics");

    const runs = await call(runtime, "workflow_runs", { workflow_id: workflowId });
    expect((runs.runs as Array<{ status: string }>).some((item) => item.status === "completed")).toBe(true);
  });
});
