import {
  type AgentResult,
  type EvidenceItem,
  type TaskRisk,
  type TaskStatus,
  WebPilotError,
  newId,
  redactSecrets,
  truncate,
} from "@trt-services/webpilot-shared";
import {
  PolicyEngine,
  authorizeWithApproval,
  classifyElementRisk,
  fingerprintAction,
} from "@trt-services/webpilot-security";
import type { TaskRecord } from "@trt-services/webpilot-storage";
import { buildSystemPrompt } from "@trt-services/webpilot-task-planner";
import type { ChatMessage, ToolCall } from "./providers.js";
import {
  type AgentInvokeResult,
  type RiskAssessment,
  type RuntimeContext,
  type StopReason,
  cleanupAgentSession,
  finalizeTask,
  mergeEvidence,
  nextStep,
  redactToolArguments,
  sanitizeEvidence,
  stopReason,
} from "./runtime.js";

export interface LlmPending {
  call: ToolCall;
  approvalId: string;
  actionHash: string;
  remaining: ToolCall[];
  risk: TaskRisk;
  description: string;
}

export interface LlmState {
  kind: "llm";
  messages: ChatMessage[];
  evidence: EvidenceItem[];
  screenshots: string[];
  pending?: LlmPending;
  summary?: string;
  data?: unknown;
}

export function isLlmState(value: unknown): value is LlmState {
  return Boolean(value && typeof value === "object" && (value as { kind?: string }).kind === "llm");
}

function buildUserPrompt(task: TaskRecord): string {
  const parts = [`Goal: ${task.goal}`];
  if (task.url) parts.push(`Start URL: ${task.url}`);
  if (task.profile) {
    parts.push(
      `Browser profile: "${task.profile}" (persistent, manually signed in by the user if needed; never ask for or print credentials).`,
    );
  }
  if (task.inputs && Object.keys(task.inputs).length > 0) {
    parts.push(`Inputs (JSON): ${JSON.stringify(task.inputs).slice(0, 4000)}`);
  }
  parts.push(
    `Step budget: ${task.maxSteps} tool calls. Use the provided tools. When the goal is done, call finish(status, summary, data, evidence) exactly once.`,
  );
  return parts.join("\n");
}

function summarizeForStep(result: AgentInvokeResult): unknown {
  try {
    const serialized = JSON.stringify(result.data ?? { ok: true });
    return { ok: true, summary: truncate(serialized, 1200) };
  } catch {
    return { ok: true };
  }
}

async function assessCall(ctx: RuntimeContext, call: ToolCall): Promise<RiskAssessment> {
  if (ctx.deps.assessRisk) {
    try {
      return await ctx.deps.assessRisk(call.name, call.arguments, { taskId: ctx.taskId });
    } catch (error) {
      ctx.logger.warn("Risk assessment failed; falling back to static classification", {
        tool: call.name,
        error: (error as Error).message,
      });
    }
  }
  const args = call.arguments;
  const text = String(args.text ?? args.name ?? args.goal ?? "");
  const role = typeof args.role === "string" ? args.role : "";
  const key = typeof args.key === "string" ? args.key : undefined;
  const risk = classifyElementRisk({ tool: call.name, text, role, key });
  return { risk, description: `${call.name}${text ? ` ${JSON.stringify(text)}` : ""}` };
}

async function executeToolCall(ctx: RuntimeContext, call: ToolCall, state: LlmState): Promise<void> {
  if (!ctx.deps.invokeTool) {
    state.messages.push({
      role: "tool",
      tool_call_id: call.id,
      name: call.name,
      content: "ERROR INTERNAL: no tool invoker is configured in this runtime",
    });
    return;
  }
  const loggedArgs = redactToolArguments(call.name, call.arguments);
  let result: AgentInvokeResult;
  try {
    result = await ctx.deps.invokeTool(call.name, call.arguments, { taskId: ctx.taskId, signal: ctx.signal });
  } catch (error) {
    const code = error instanceof WebPilotError ? error.code : "INTERNAL";
    result = { ok: false, error: { code, message: (error as Error).message } };
  }
  if (!result.ok) {
    nextStep(
      ctx,
      "tool_call",
      { tool: call.name, arguments: loggedArgs },
      { ok: false, error: result.error },
      "error",
    );
    const text = `ERROR ${result.error?.code ?? "INTERNAL"}: ${result.error?.message ?? "Tool failed"}`;
    state.messages.push({
      role: "tool",
      tool_call_id: call.id,
      name: call.name,
      content: redactSecrets(truncate(text, 6000)),
    });
    return;
  }
  if (result.evidence) mergeEvidence(state, result.evidence);
  nextStep(ctx, "tool_call", { tool: call.name, arguments: loggedArgs }, summarizeForStep(result), "ok");
  const raw = result.text ?? JSON.stringify(result.data ?? { ok: true });
  const limit = Math.min(ctx.deps.config.maxOutputChars, 12000);
  state.messages.push({
    role: "tool",
    tool_call_id: call.id,
    name: call.name,
    content: redactSecrets(truncate(raw, limit)),
  });
}

async function finishLlm(
  ctx: RuntimeContext,
  task: TaskRecord,
  state: LlmState,
  input: { status: TaskStatus; summary: string; data?: unknown; error?: { code: string; message: string } },
): Promise<AgentResult> {
  await cleanupAgentSession(ctx, task, `agent:${task.id}`);
  return finalizeTask(ctx.deps.storage, {
    taskId: task.id,
    status: input.status,
    summary: input.summary,
    ...(input.data !== undefined ? { data: input.data } : {}),
    evidence: state.evidence,
    ...(input.error ? { error: input.error } : {}),
    state,
  });
}

async function finishStoppedLlm(
  ctx: RuntimeContext,
  task: TaskRecord,
  state: LlmState,
  stop: StopReason,
): Promise<AgentResult> {
  await cleanupAgentSession(ctx, task, `agent:${task.id}`);
  const data = state.data;
  if (stop.code === "CANCELLED") {
    return finalizeTask(ctx.deps.storage, {
      taskId: task.id,
      status: "cancelled",
      summary: "Task cancelled by user.",
      evidence: state.evidence,
      state,
      ...(data !== undefined ? { data } : {}),
      error: { code: "CANCELLED", message: stop.message },
    });
  }
  return finalizeTask(ctx.deps.storage, {
    taskId: task.id,
    status: "failed",
    summary: "Task timed out before completion.",
    evidence: state.evidence,
    state,
    ...(data !== undefined ? { data } : {}),
    error: { code: "TIMEOUT", message: stop.message },
  });
}

export async function runLlm(ctx: RuntimeContext, task: TaskRecord, prior?: LlmState): Promise<AgentResult> {
  const { storage, config } = ctx.deps;
  const state: LlmState =
    prior ??
    ({
      kind: "llm",
      messages: [
        {
          role: "system",
          content: `${buildSystemPrompt()}\n\nRuntime context: permission_level=${config.permissionLevel}; max_steps=${task.maxSteps}; current_date=${new Date().toISOString().slice(0, 10)}.`,
        },
        { role: "user", content: buildUserPrompt(task) },
      ],
      evidence: [],
      screenshots: [],
    } satisfies LlmState);
  const policy = new PolicyEngine(config.permissionLevel);
  const queue: ToolCall[] = [];

  // Resume a tool call that paused for human approval.
  if (state.pending) {
    const pending = state.pending;
    const record = storage.getApproval(pending.approvalId);
    if (record && record.status === "pending") {
      return finalizeTask(storage, {
        taskId: task.id,
        status: "awaiting_approval",
        summary: `Approval required before: ${pending.description}`,
        evidence: state.evidence,
        state,
        approval: {
          id: pending.approvalId,
          status: record.status,
          description: pending.description,
          risk: pending.risk,
        },
        setApprovalId: true,
      });
    }
    state.pending = undefined;
    if (
      !record ||
      record.status === "denied" ||
      record.status === "expired" ||
      record.status === "consumed"
    ) {
      const content =
        record?.status === "denied"
          ? "The human DENIED approval for this action. It was NOT executed. Do not retry it; choose another approach or call finish with status blocked."
          : `The approval for this action is ${record?.status ?? "missing"}; it was NOT executed.`;
      nextStep(
        ctx,
        "approval_denied",
        {
          tool: pending.call.name,
          arguments: redactToolArguments(pending.call.name, pending.call.arguments),
        },
        { approval_id: pending.approvalId, status: record?.status ?? "missing" },
        "denied",
      );
      state.messages.push({ role: "tool", tool_call_id: pending.call.id, name: pending.call.name, content });
    } else {
      let consumed = false;
      try {
        authorizeWithApproval(storage, pending.approvalId, pending.actionHash);
        consumed = true;
      } catch (error) {
        const message = (error as Error).message;
        nextStep(
          ctx,
          "approval_denied",
          {
            tool: pending.call.name,
            arguments: redactToolArguments(pending.call.name, pending.call.arguments),
          },
          { approval_id: pending.approvalId, error: message },
          "denied",
        );
        state.messages.push({
          role: "tool",
          tool_call_id: pending.call.id,
          name: pending.call.name,
          content: `The approval could not be used: ${message}. The action was NOT executed.`,
        });
      }
      if (consumed) {
        // The human approved this exact action. Execute it now as a normal tool call.
        await executeToolCall(ctx, pending.call, state);
      }
    }
    queue.push(...pending.remaining);
  }

  while (true) {
    const stop = stopReason(ctx);
    if (stop) return finishStoppedLlm(ctx, task, state, stop);

    while (queue.length > 0) {
      const call = queue.shift() as ToolCall;
      if (call.name === "finish") {
        const args = call.arguments;
        const rawStatus = typeof args.status === "string" ? args.status.toLowerCase() : "completed";
        const status = (
          ["completed", "partial", "blocked", "failed"].includes(rawStatus) ? rawStatus : "completed"
        ) as TaskStatus;
        const summary =
          typeof args.summary === "string" && args.summary.trim() ? args.summary.trim() : "Task finished";
        const data = args.data;
        if (Array.isArray(args.evidence)) {
          const items = args.evidence
            .map((item) => sanitizeEvidence(item))
            .filter((item): item is EvidenceItem => item !== null);
          mergeEvidence(state, items);
        }
        state.summary = summary;
        state.data = data;
        nextStep(
          ctx,
          "finish",
          { status, summary: truncate(summary, 500) },
          { ok: true, evidence_count: state.evidence.length },
          status === "failed" ? "error" : "ok",
        );
        return finishLlm(ctx, task, state, {
          status,
          summary,
          ...(data !== undefined ? { data } : {}),
          ...(status === "failed" ? { error: { code: "FAILED", message: summary } } : {}),
        });
      }

      const current = storage.getTask(ctx.taskId);
      if ((current?.stepsUsed ?? 0) >= task.maxSteps) {
        const summary = `Step budget exhausted (${task.maxSteps} steps) before the goal was fully completed.`;
        return finishLlm(ctx, task, state, {
          status: "partial",
          summary,
          ...(state.data !== undefined ? { data: state.data } : {}),
          error: { code: "LIMIT_REACHED", message: summary },
        });
      }

      const assessment = await assessCall(ctx, call);
      const loggedArgs = redactToolArguments(call.name, call.arguments);
      const decision = policy.evaluate({
        tool: call.name,
        risk: assessment.risk,
        description: assessment.description,
      });
      if (decision.decision === "denied") {
        nextStep(
          ctx,
          "policy_denied",
          { tool: call.name, arguments: loggedArgs },
          { reason: decision.reason, risk: assessment.risk },
          "denied",
        );
        state.messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.name,
          content: `DENIED by permission policy (level ${config.permissionLevel}): ${decision.reason}. The action was NOT executed and must not be retried. Continue with permitted actions or call finish with an honest status (blocked or partial).`,
        });
        continue;
      }
      if (decision.decision === "approval_required") {
        const actionHash = fingerprintAction(call.name, call.arguments);
        const approvalId = newId("apr");
        storage.createApproval({
          id: approvalId,
          taskId: ctx.taskId,
          tool: call.name,
          actionHash,
          description: assessment.description,
          risk: assessment.risk,
        });
        state.pending = {
          call,
          approvalId,
          actionHash,
          remaining: [...queue],
          risk: assessment.risk,
          description: assessment.description,
        };
        queue.length = 0;
        nextStep(
          ctx,
          "approval_requested",
          { tool: call.name, arguments: loggedArgs },
          { approval_id: approvalId, risk: assessment.risk, description: assessment.description },
          "awaiting_approval",
        );
        const record = storage.getApproval(approvalId);
        return finalizeTask(storage, {
          taskId: task.id,
          status: "awaiting_approval",
          summary: `Approval required before: ${assessment.description}`,
          evidence: state.evidence,
          state,
          approval: {
            id: approvalId,
            status: record?.status ?? "pending",
            description: assessment.description,
            risk: assessment.risk,
          },
          setApprovalId: true,
        });
      }
      await executeToolCall(ctx, call, state);
    }

    if (!ctx.deps.provider) {
      return finishLlm(ctx, task, state, {
        status: "failed",
        summary: "No AI model provider is configured.",
        error: { code: "MODEL_ERROR", message: "No AI model provider is configured" },
      });
    }

    let response: Awaited<ReturnType<NonNullable<RuntimeContext["deps"]["provider"]>["chat"]>>;
    try {
      response = await ctx.deps.provider.chat(state.messages, ctx.deps.toolDefinitions ?? [], {
        signal: ctx.signal,
      });
    } catch (error) {
      const afterStop = stopReason(ctx);
      if (afterStop) return finishStoppedLlm(ctx, task, state, afterStop);
      const message = (error as Error).message;
      return finishLlm(ctx, task, state, {
        status: "failed",
        summary: `AI provider error: ${message}`,
        error: { code: error instanceof WebPilotError ? error.code : "MODEL_ERROR", message },
      });
    }

    const assistantMessage: ChatMessage = {
      role: "assistant",
      content: response.content || "",
      ...(response.toolCalls.length > 0 ? { tool_calls: response.toolCalls } : {}),
    };
    state.messages.push(assistantMessage);

    if (response.toolCalls.length === 0) {
      const summary = response.content.trim() || "The model returned no content.";
      state.summary = summary;
      nextStep(ctx, "assistant_message", {}, { content: truncate(summary, 500) }, "ok");
      return finishLlm(ctx, task, state, {
        status: "completed",
        summary,
        ...(state.data !== undefined ? { data: state.data } : {}),
      });
    }
    queue.push(...response.toolCalls);
  }
}
