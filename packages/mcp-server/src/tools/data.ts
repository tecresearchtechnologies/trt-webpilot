import { z } from "zod";
import { truncate } from "@trt-services/webpilot-shared";
import { workflowStepSchema } from "@trt-services/webpilot-workflow-engine";
import type { WebPilotRuntime } from "../context.js";
import { type RegisteredTool, defineTool } from "../registry.js";

const datasetId = z
  .string()
  .min(1)
  .max(80)
  .describe("Dataset id returned by dataset_create or dataset_research");
const monitorId = z
  .string()
  .min(1)
  .max(80)
  .describe("Monitor id returned by website_monitor_create or website_monitor_list");

export function createDataTools(runtime: WebPilotRuntime): RegisteredTool[] {
  const tools: RegisteredTool[] = [];
  const tool = <S extends z.ZodType>(spec: Parameters<typeof defineTool<S>>[0]) => {
    tools.push(defineTool<S>(spec));
  };

  // -------------------------------------------------------------- datasets
  tool({
    name: "dataset_create",
    title: "Create dataset",
    description:
      "Create an empty structured dataset with named columns. Rows are added by research or dataset_add_website.",
    schema: z.object({
      name: z.string().min(1).max(200),
      description: z.string().max(1000).optional(),
      columns: z
        .array(z.string().min(1).max(80))
        .min(1)
        .max(50)
        .describe('Column names, e.g. ["company", "pricing"]'),
    }),
    risk: "read",
    readOnly: false,
    execute: async (args) => ({ data: runtime.datasets.create(args) }),
  });

  tool({
    name: "dataset_list",
    title: "List datasets",
    description: "List all datasets with their columns and row counts.",
    schema: z.object({}),
    risk: "read",
    readOnly: true,
    execute: async () => ({
      data: {
        datasets: runtime.storage.listDatasets().map((dataset) => ({
          ...dataset,
          row_count: runtime.storage.getDatasetRows(dataset.id, 100_000).length,
        })),
      },
    }),
  });

  tool({
    name: "dataset_get",
    title: "Get dataset",
    description: "Get a dataset's metadata (name, description, columns, timestamps) and row count.",
    schema: z.object({ dataset_id: datasetId }),
    risk: "read",
    readOnly: true,
    execute: async (args) => {
      const dataset = runtime.datasets.get(args.dataset_id);
      return { data: { dataset, row_count: runtime.storage.getDatasetRows(dataset.id, 100_000).length } };
    },
  });

  tool({
    name: "dataset_get_rows",
    title: "Get dataset rows",
    description:
      "Get rows of a dataset. Each row includes its source URL. Missing values are stored as null and are never fabricated.",
    schema: z.object({
      dataset_id: datasetId,
      limit: z.number().int().min(1).max(1000).optional(),
      offset: z.number().int().min(0).max(1_000_000).optional(),
    }),
    risk: "read",
    readOnly: true,
    execute: async (args) => {
      const dataset = runtime.datasets.get(args.dataset_id);
      const limit = args.limit ?? 100;
      const offset = args.offset ?? 0;
      const rows = runtime.datasets.getRows(args.dataset_id, 100_000);
      return {
        data: {
          dataset_id: dataset.id,
          name: dataset.name,
          columns: dataset.columns,
          total: rows.length,
          offset,
          limit,
          rows: rows.slice(offset, offset + limit),
        },
      };
    },
  });

  tool({
    name: "dataset_research",
    title: "Research and build dataset",
    description:
      "Create a dataset by searching the web for a query, visiting the top websites, extracting the requested fields and storing one row per source with its URL. Uses heuristic extraction (and the configured free AI endpoint when available). Fields that cannot be found stay null.",
    schema: z.object({
      query: z
        .string()
        .min(1)
        .max(300)
        .describe("What to research, e.g. 'open source browser automation tools'"),
      columns: z
        .array(z.string().min(1).max(80))
        .min(1)
        .max(30)
        .describe("Fields to extract for each website"),
      name: z.string().min(1).max(200).optional(),
      description: z.string().max(1000).optional(),
      max_websites: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe("How many search results to visit (default 5)"),
      provider: z.enum(["duckduckgo", "brave", "searxng", "tavily"]).optional(),
    }),
    risk: "read",
    readOnly: false,
    openWorld: true,
    timeoutMs: 240_000,
    describe: (args) =>
      `Research "${truncate(args.query, 120)}" into dataset columns ${args.columns.join(", ")}`,
    execute: async (args) => ({
      data: await runtime.datasets.research({
        query: args.query,
        columns: args.columns,
        name: args.name,
        description: args.description,
        maxWebsites: args.max_websites,
        provider: args.provider,
      }),
    }),
  });

  tool({
    name: "dataset_add_website",
    title: "Add website to dataset",
    description:
      "Fetch one URL, extract the dataset's columns from it and append a row with its source URL. Missing values are null.",
    schema: z.object({ dataset_id: datasetId, url: z.string().url().max(2048) }),
    risk: "read",
    readOnly: false,
    openWorld: true,
    timeoutMs: 60_000,
    execute: async (args) => ({ data: await runtime.datasets.addWebsite(args.dataset_id, args.url) }),
  });

  tool({
    name: "dataset_export",
    title: "Export dataset",
    description:
      "Export a dataset as JSON, CSV or Markdown into the approved exports directory and return the exported content.",
    schema: z.object({
      dataset_id: datasetId,
      format: z.enum(["json", "csv", "markdown"]).optional().describe("Default json"),
    }),
    risk: "read",
    readOnly: false,
    timeoutMs: 30_000,
    execute: async (args) => {
      const exported = runtime.datasets.export(args.dataset_id, args.format ?? "json");
      const limit = runtime.config.maxOutputChars;
      const content = exported.content;
      return {
        data: {
          dataset_id: exported.dataset.id,
          format: exported.format,
          filePath: exported.filePath,
          rows: exported.rows,
          bytes: Buffer.byteLength(content, "utf8"),
          truncated: content.length > limit,
          content: truncate(content, limit),
        },
      };
    },
  });

  // -------------------------------------------------------------- monitors
  tool({
    name: "website_monitor_create",
    title: "Create website monitor",
    description:
      "Create a website change monitor: fetches the URL (optionally a CSS selector's text), stores a baseline, and later checks report diffs. Requests respect robots.txt and SSRF rules.",
    schema: z.object({
      name: z.string().min(1).max(200),
      url: z.string().url().max(2048),
      selector: z.string().max(500).optional().describe("Optional CSS selector to monitor a specific region"),
      interval_seconds: z
        .number()
        .int()
        .min(5)
        .max(604800)
        .optional()
        .describe("Scheduler interval (default 3600)"),
      max_checks: z
        .number()
        .int()
        .min(1)
        .max(100000)
        .optional()
        .describe("Automatic pause after this many checks"),
    }),
    risk: "read",
    readOnly: false,
    openWorld: true,
    timeoutMs: 60_000,
    describe: (args) => `Create website monitor "${args.name}" for ${args.url}`,
    execute: async (args) => ({ data: await runtime.monitors.create(args) }),
  });

  tool({
    name: "website_monitor_list",
    title: "List website monitors",
    description: "List website monitors with their status, last check, change time and failure count.",
    schema: z.object({}),
    risk: "read",
    readOnly: true,
    execute: async () => ({ data: { monitors: runtime.monitors.list() } }),
  });

  tool({
    name: "website_monitor_check",
    title: "Check website monitor now",
    description:
      "Run a monitor check immediately. Returns whether content changed, a diff excerpt, the new hash and check count. Changed content also triggers the configured notifier.",
    schema: z.object({ monitor_id: monitorId }),
    risk: "read",
    readOnly: false,
    openWorld: true,
    timeoutMs: 60_000,
    execute: async (args) => ({ data: await runtime.monitors.check(args.monitor_id) }),
  });

  tool({
    name: "website_monitor_pause",
    title: "Pause website monitor",
    description: "Pause a monitor so scheduled and manual checks do nothing until resumed.",
    schema: z.object({ monitor_id: monitorId }),
    risk: "read",
    readOnly: false,
    execute: async (args) => ({ data: runtime.monitors.pause(args.monitor_id) }),
  });

  tool({
    name: "website_monitor_resume",
    title: "Resume website monitor",
    description: "Resume a paused monitor (fails if its max_checks limit is exhausted).",
    schema: z.object({ monitor_id: monitorId }),
    risk: "read",
    readOnly: false,
    execute: async (args) => ({ data: runtime.monitors.resume(args.monitor_id) }),
  });

  tool({
    name: "website_monitor_runs",
    title: "List monitor runs",
    description: "List the check history of a monitor (newest first).",
    schema: z.object({ monitor_id: monitorId, limit: z.number().int().min(1).max(500).optional() }),
    risk: "read",
    readOnly: true,
    execute: async (args) => ({ data: { runs: runtime.monitors.runs(args.monitor_id, args.limit ?? 50) } }),
  });

  // -------------------------------------------------------------- workflows
  tool({
    name: "workflow_create",
    title: "Create workflow",
    description:
      "Create a stored workflow that runs steps sequentially. Step types: agent {goal,url?,max_steps?}, fetch {url,extract}, search {query,limit?}, monitor_check {monitor_id}, wait {ms}.",
    schema: z.object({
      name: z.string().min(1).max(200),
      steps: z.array(workflowStepSchema).min(1).max(50),
    }),
    risk: "read",
    readOnly: false,
    execute: async (args) => ({ data: runtime.workflows.create({ name: args.name, steps: args.steps }) }),
  });

  tool({
    name: "workflow_list",
    title: "List workflows",
    description: "List stored workflows.",
    schema: z.object({}),
    risk: "read",
    readOnly: true,
    execute: async () => ({ data: { workflows: runtime.workflows.list() } }),
  });

  tool({
    name: "workflow_get",
    title: "Get workflow",
    description: "Get a stored workflow definition.",
    schema: z.object({ workflow_id: z.string().min(1).max(80) }),
    risk: "read",
    readOnly: true,
    execute: async (args) => ({ data: runtime.workflows.get(args.workflow_id) }),
  });

  tool({
    name: "workflow_run",
    title: "Run workflow",
    description:
      "Execute a stored workflow sequentially and return the run record with each step's output. Every nested action (agent task, fetch, search, monitor check) is subject to the same permission policy and approval gates. Stops at the first failed step.",
    schema: z.object({ workflow_id: z.string().min(1).max(80) }),
    risk: "read",
    readOnly: false,
    openWorld: true,
    llm: false,
    timeoutMs: 10 * 60_000,
    execute: async (args) => ({ data: await runtime.workflows.execute(args.workflow_id) }),
  });

  tool({
    name: "workflow_runs",
    title: "List workflow runs",
    description: "List workflow runs with their per-step results (newest first).",
    schema: z.object({
      workflow_id: z.string().min(1).max(80).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    risk: "read",
    readOnly: true,
    execute: async (args) => ({ data: { runs: runtime.workflows.runs(args.workflow_id, args.limit ?? 50) } }),
  });

  return tools;
}
