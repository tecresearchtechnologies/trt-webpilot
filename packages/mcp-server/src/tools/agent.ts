import fs from "node:fs";
import { z } from "zod";
import {
  type AgentResult,
  type TaskStatus,
  APP_VERSION,
  WebPilotError,
  newId,
  nowIso,
  redactSecrets,
  truncate,
} from "@trt-services/webpilot-shared";
import { resolveWithin } from "@trt-services/webpilot-security";
import type { TaskRecord, TaskStepRecord } from "@trt-services/webpilot-storage";
import type { WebPilotRuntime } from "../context.js";
import { type RegisteredTool, defineTool } from "../registry.js";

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

function formatAgentResult(result: AgentResult): string {
  const lines = [
    `status: ${result.status}`,
    `task_id: ${result.taskId}`,
    `summary: ${result.summary}`,
    `steps_used: ${result.stepsUsed}`,
  ];
  if (result.approval) {
    lines.push(
      `approval: ${result.approval.id} (${result.approval.status}) risk=${result.approval.risk} — ${result.approval.description}`,
    );
    if (result.approval.status === "pending") {
      lines.push(
        "next: a human must approve or deny this request in the TRT WebPilot dashboard/API. Agents cannot self-approve. After approval, call web_agent_resume.",
      );
    }
  }
  if (result.error) lines.push(`error: ${result.error.code}: ${result.error.message}`);
  if (result.evidence.length > 0) lines.push(`evidence: ${result.evidence.length} item(s)`);
  return redactSecrets(lines.join("\n"));
}

function markdownExport(task: TaskRecord, steps: TaskStepRecord[], result: unknown): string {
  const summary = taskSummary(task);
  const lines: string[] = [
    `# TRT WebPilot task ${task.id}`,
    "",
    `- **Goal:** ${summary.goal}`,
    `- **Status:** ${task.status}`,
    `- **URL:** ${task.url ?? "(none)"}`,
    `- **Profile:** ${task.profile ?? "(none)"}`,
    `- **Steps used:** ${task.stepsUsed} / ${task.maxSteps}`,
    `- **Created:** ${task.createdAt}`,
    `- **Finished:** ${task.finishedAt ?? "(not finished)"}`,
    `- **Exported:** ${nowIso()}`,
    "",
    "## Result",
    "",
    "```json",
    JSON.stringify(result ?? null, null, 2),
    "```",
    "",
    "## Steps",
    "",
  ];
  for (const step of steps) {
    lines.push(`### ${step.stepIndex + 1}. ${step.type} — ${step.status}`);
    lines.push("");
    lines.push("```json");
    lines.push(JSON.stringify({ action: step.action ?? null, result: step.result ?? null }, null, 2));
    lines.push("```");
    lines.push("");
  }
  return redactSecrets(lines.join("\n"));
}

export function createAgentTools(runtime: WebPilotRuntime): RegisteredTool[] {
  const tools: RegisteredTool[] = [];
  const tool = <S extends z.ZodType>(spec: Parameters<typeof defineTool<S>>[0]) => {
    tools.push(defineTool<S>(spec));
  };

  const agentTimeout = (timeoutMs?: number) =>
    Math.min(timeoutMs ?? runtime.config.agentDefaultTimeoutMs, 30 * 60 * 1000) + 20_000;

  tool({
    name: "web_agent_run",
    title: "Run web agent task",
    description:
      "Run an autonomous web-agent task from a natural-language goal and return the structured result with evidence. Uses the deterministic planner by default; if a free OpenAI-compatible/local model endpoint is configured (WEBPILOT_AI_BASE_URL + WEBPILOT_AI_MODEL), an LLM tool-calling agent is used for open-ended goals. Every browser/system action is gated by the permission policy; sensitive actions pause with status awaiting_approval and must be approved by a human (then call web_agent_resume).",
    schema: z.object({
      goal: z
        .string()
        .min(1)
        .max(4000)
        .describe("Natural-language goal, e.g. 'Open https://example.com and extract the main text'"),
      url: z.string().url().max(2048).optional().describe("Optional start URL"),
      profile: z
        .string()
        .min(1)
        .max(41)
        .optional()
        .describe("Optional browser profile name (must already exist)"),
      max_steps: z.number().int().min(1).max(100).optional(),
      timeout_ms: z.number().int().min(1000).max(1800000).optional(),
      inputs: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Optional structured inputs available to the agent"),
    }),
    risk: "read",
    readOnly: false,
    openWorld: true,
    llm: false,
    timeoutMs: (args) => agentTimeout(args.timeout_ms),
    describe: (args) => `Run web agent task: "${truncate(args.goal, 160)}"`,
    execute: async (args, ctx) => {
      const result = await runtime.agent.run({
        goal: args.goal,
        url: args.url,
        profile: args.profile,
        max_steps: args.max_steps,
        timeout_ms: args.timeout_ms,
        inputs: args.inputs,
      });
      void ctx;
      return { data: result, text: formatAgentResult(result), evidence: result.evidence };
    },
  });

  tool({
    name: "web_agent_resume",
    title: "Resume web agent task",
    description:
      "Resume a task that is awaiting human approval (after a human approved or denied it in the dashboard/API) or that was interrupted. If the approval is still pending, the task stays awaiting_approval.",
    schema: z.object({
      task_id: z.string().min(1).max(80),
      timeout_ms: z.number().int().min(1000).max(1800000).optional(),
    }),
    risk: "read",
    readOnly: false,
    openWorld: true,
    llm: false,
    timeoutMs: (args) => agentTimeout(args.timeout_ms),
    execute: async (args) => {
      const result = await runtime.agent.resume(args.task_id, { timeout_ms: args.timeout_ms });
      return { data: result, text: formatAgentResult(result), evidence: result.evidence };
    },
  });

  tool({
    name: "web_agent_status",
    title: "Get agent task status",
    description: "Get the status, step usage, error and current approval state of a task.",
    schema: z.object({ task_id: z.string().min(1).max(80) }),
    risk: "read",
    readOnly: true,
    execute: async (args) => ({ data: runtime.agent.getStatus(args.task_id) }),
  });

  tool({
    name: "web_agent_cancel",
    title: "Cancel agent task",
    description: "Request cancellation of a running, queued or awaiting-approval task.",
    schema: z.object({ task_id: z.string().min(1).max(80) }),
    risk: "read",
    readOnly: false,
    execute: async (args) => ({ data: await runtime.agent.cancel(args.task_id) }),
  });

  tool({
    name: "web_agent_get_result",
    title: "Get agent task result",
    description: "Get the structured result (status, summary, data, evidence, error, approval) of a task.",
    schema: z.object({ task_id: z.string().min(1).max(80) }),
    risk: "read",
    readOnly: true,
    execute: async (args) => {
      const result = runtime.agent.getResult(args.task_id);
      return { data: result, text: formatAgentResult(result), evidence: result.evidence };
    },
  });

  tool({
    name: "web_agent_get_steps",
    title: "Get agent task steps",
    description: "List the recorded execution steps of a task with redacted actions and results.",
    schema: z.object({ task_id: z.string().min(1).max(80) }),
    risk: "read",
    readOnly: true,
    execute: async (args) => ({
      data: { task_id: args.task_id, steps: runtime.agent.getSteps(args.task_id) },
    }),
  });

  tool({
    name: "task_history_list",
    title: "List task history",
    description: "List previous agent tasks, newest first.",
    schema: z.object({
      limit: z.number().int().min(1).max(200).optional(),
      status: z
        .enum([
          "queued",
          "running",
          "awaiting_approval",
          "completed",
          "partial",
          "blocked",
          "failed",
          "cancelled",
        ])
        .optional(),
    }),
    risk: "read",
    readOnly: true,
    execute: async (args) => ({
      data: {
        tasks: runtime.storage
          .listTasks({ limit: args.limit ?? 50, status: args.status as TaskStatus | undefined })
          .map(taskSummary),
      },
    }),
  });

  tool({
    name: "task_history_get",
    title: "Get task history entry",
    description: "Get a full task record from history, optionally including its steps and stored result.",
    schema: z.object({
      task_id: z.string().min(1).max(80),
      include_steps: z.boolean().optional().describe("Include recorded steps (default true)"),
    }),
    risk: "read",
    readOnly: true,
    execute: async (args) => {
      const task = runtime.storage.getTask(args.task_id);
      if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${args.task_id}`);
      const includeSteps = args.include_steps ?? true;
      const payload: Record<string, unknown> = { task: taskSummary(task) };
      if (includeSteps) payload.steps = runtime.storage.getTaskSteps(task.id);
      payload.result = runtime.agent.getResult(task.id);
      return { data: payload };
    },
  });

  tool({
    name: "task_history_export",
    title: "Export task history entry",
    description:
      "Export a task (record, steps, result) as JSON or Markdown into the approved exports directory.",
    schema: z.object({
      task_id: z.string().min(1).max(80),
      format: z.enum(["json", "markdown"]).optional().describe("Default markdown"),
    }),
    risk: "read",
    readOnly: false,
    timeoutMs: 30_000,
    execute: async (args) => {
      const task = runtime.storage.getTask(args.task_id);
      if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${args.task_id}`);
      const format = args.format ?? "markdown";
      const steps = runtime.storage.getTaskSteps(task.id);
      const result = runtime.agent.getResult(task.id);
      const content =
        format === "json"
          ? JSON.stringify(
              {
                app: "TRT WebPilot",
                version: APP_VERSION,
                exportedAt: nowIso(),
                task: taskSummary(task),
                steps,
                result,
              },
              null,
              2,
            )
          : markdownExport(task, steps, result);
      const extension = format === "json" ? "json" : "md";
      const filePath = resolveWithin(runtime.config.paths.exports, `task-${newId("exp")}.${extension}`);
      fs.writeFileSync(filePath, redactSecrets(content), "utf8");
      const limit = runtime.config.maxOutputChars;
      return {
        data: {
          task_id: task.id,
          format,
          filePath,
          bytes: Buffer.byteLength(content, "utf8"),
          truncated: content.length > limit,
          content: truncate(redactSecrets(content), limit),
        },
      };
    },
  });

  tool({
    name: "task_screenshot_list",
    title: "List task screenshots",
    description: "List screenshots captured as evidence (optionally filtered by task id).",
    schema: z.object({
      task_id: z.string().min(1).max(80).optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    risk: "read",
    readOnly: true,
    execute: async (args) => {
      const screenshots = runtime.storage.listScreenshots(args.task_id, args.limit ?? 200);
      return { data: { count: screenshots.length, screenshots } };
    },
  });

  tool({
    name: "approval_list",
    title: "List approval requests",
    description:
      "List human approval requests and their status. Approval decisions can only be made by a human via the local dashboard or authenticated API, never through MCP tools.",
    schema: z.object({
      status: z.enum(["pending", "approved", "denied", "consumed", "expired"]).optional(),
      task_id: z.string().min(1).max(80).optional(),
    }),
    risk: "read",
    readOnly: true,
    llm: false,
    execute: async (args) => ({
      data: {
        approvals: runtime.storage
          .listApprovals({ status: args.status, taskId: args.task_id })
          .map((record) => ({
            id: record.id,
            task_id: record.taskId ?? null,
            tool: record.tool,
            description: record.description,
            risk: record.risk,
            status: record.status,
            created_at: record.createdAt,
            decided_at: record.decidedAt ?? null,
            decision_note: record.decisionNote ?? null,
            consumed_at: record.consumedAt ?? null,
          })),
      },
    }),
  });

  return tools;
}
