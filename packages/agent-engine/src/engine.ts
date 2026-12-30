import {
  type AgentResult,
  type Logger,
  WebPilotError,
  createLogger,
  newId,
  nowIso,
} from "@trt-services/webpilot-shared";
import type { TaskRecord } from "@trt-services/webpilot-storage";
import { isDeterministicState, runDeterministic } from "./deterministic.js";
import { isLlmState, runLlm } from "./llm.js";
import {
  type AgentEngineDeps,
  type AgentRunInput,
  type RuntimeContext,
  finalizeTask,
  isTerminalStatus,
  loadResult,
} from "./runtime.js";

export interface AgentTaskStatus {
  task_id: string;
  goal: string;
  status: TaskRecord["status"];
  steps_used: number;
  max_steps: number;
  cancel_requested: boolean;
  error: string | null;
  approval: { approval_id: string; status: string; description: string; risk: string } | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export class AgentEngine {
  private readonly logger: Logger;
  private readonly running = new Map<string, AbortController>();

  constructor(private readonly deps: AgentEngineDeps) {
    this.logger = (deps.logger ?? createLogger("agent-engine")).child({ component: "agent-engine" });
  }

  /** Validate input and persist a new queued task record, returning its id. */
  private createTaskRecord(input: AgentRunInput): string {
    const goal = (input.goal ?? "").trim();
    if (!goal) throw new WebPilotError("INVALID_INPUT", "A non-empty goal is required");
    if (goal.length > 4000)
      throw new WebPilotError("INVALID_INPUT", "Goal is too long (max 4000 characters)");
    const maxSteps = Math.max(
      1,
      Math.min(Math.floor(input.max_steps ?? this.deps.config.agentDefaultMaxSteps), 100),
    );
    const id = input.task_id?.trim() || newId("task");
    if (this.deps.storage.getTask(id)) throw new WebPilotError("CONFLICT", `Task already exists: ${id}`);
    this.deps.storage.createTask({
      id,
      goal,
      url: input.url,
      profile: input.profile,
      maxSteps,
      inputs: input.inputs,
    });
    return id;
  }

  /** Create a task and run it to a terminal state, awaiting approval, or failure. */
  async run(input: AgentRunInput): Promise<AgentResult> {
    const id = this.createTaskRecord(input);
    return this.execute(id, input.timeout_ms);
  }

  /**
   * Create a task and execute it in the background. Resolves as soon as the task record
   * exists so long-running goals do not hold an HTTP/MCP request open.
   */
  start(input: AgentRunInput): { task_id: string; status: "queued" } {
    const id = this.createTaskRecord(input);
    void this.execute(id, input.timeout_ms).catch((error) => {
      this.logger.error("Background task execution failed", { taskId: id, error: (error as Error).message });
    });
    return { task_id: id, status: "queued" };
  }

  /** Resume a task in the background (the caller should check existence/running state first). */
  resumeInBackground(taskId: string, timeoutMs?: number): void {
    void this.resume(taskId, { timeout_ms: timeoutMs }).catch((error) => {
      this.logger.warn("Background task resume failed", { taskId, error: (error as Error).message });
    });
  }

  /** Resume a task that paused for approval, was interrupted, or needs another attempt. */
  async resume(taskId: string, options: { timeout_ms?: number } = {}): Promise<AgentResult> {
    const task = this.deps.storage.getTask(taskId);
    if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${taskId}`);
    if (isTerminalStatus(task.status)) return loadResult(this.deps.storage, taskId);
    if (this.running.has(taskId)) throw new WebPilotError("CONFLICT", `Task is already running: ${taskId}`);
    return this.execute(taskId, options.timeout_ms);
  }

  private async execute(taskId: string, timeoutMsInput?: number): Promise<AgentResult> {
    const timeoutMs = Math.max(
      1000,
      Math.min(timeoutMsInput ?? this.deps.config.agentDefaultTimeoutMs, 30 * 60 * 1000),
    );
    const controller = new AbortController();
    this.running.set(taskId, controller);
    const timer = setTimeout(
      () => controller.abort(new WebPilotError("TIMEOUT", `Task timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
    timer.unref?.();
    const started = Date.now();
    try {
      let task = this.deps.storage.getTask(taskId);
      if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${taskId}`);
      this.deps.storage.updateTask(taskId, {
        status: "running",
        startedAt: task.startedAt ?? nowIso(),
        error: null,
        finishedAt: null,
      });
      task = this.deps.storage.getTask(taskId)!;
      const ctx: RuntimeContext = {
        deps: this.deps,
        taskId,
        signal: controller.signal,
        deadline: started + timeoutMs,
        logger: this.logger,
      };
      const priorState = task.state;
      const useLlm =
        isLlmState(priorState) ||
        (!isDeterministicState(priorState) && Boolean(this.deps.provider && this.deps.invokeTool));
      try {
        if (useLlm) return await runLlm(ctx, task, isLlmState(priorState) ? priorState : undefined);
        return await runDeterministic(ctx, task, isDeterministicState(priorState) ? priorState : undefined);
      } catch (error) {
        const latest = this.deps.storage.getTask(taskId);
        if (latest && isTerminalStatus(latest.status)) return loadResult(this.deps.storage, taskId);
        const code = error instanceof WebPilotError ? error.code : "INTERNAL";
        const message = (error as Error).message;
        this.logger.error("Agent run failed unexpectedly", { taskId, code, message });
        return finalizeTask(this.deps.storage, {
          taskId,
          status: code === "CANCELLED" ? "cancelled" : "failed",
          summary: message,
          evidence: [],
          state: latest?.state,
          error: { code, message },
        });
      }
    } finally {
      clearTimeout(timer);
      this.running.delete(taskId);
    }
  }

  async cancel(taskId: string): Promise<{ task_id: string; cancelled: boolean; status: string }> {
    const task = this.deps.storage.getTask(taskId);
    if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${taskId}`);
    if (isTerminalStatus(task.status)) return { task_id: taskId, cancelled: false, status: task.status };
    const controller = this.running.get(taskId);
    if (controller) {
      this.deps.storage.requestCancelTask(taskId);
      controller.abort(new WebPilotError("CANCELLED", "Task cancelled by user"));
      return { task_id: taskId, cancelled: true, status: "cancelling" };
    }
    const priorResult = task.result as AgentResult | undefined;
    const result = finalizeTask(this.deps.storage, {
      taskId,
      status: "cancelled",
      summary: "Task cancelled by user.",
      evidence: priorResult?.evidence ?? [],
      ...(priorResult?.data !== undefined ? { data: priorResult.data } : {}),
      state: task.state,
      error: { code: "CANCELLED", message: "Task cancelled by user" },
    });
    return { task_id: taskId, cancelled: true, status: result.status };
  }

  getStatus(taskId: string): AgentTaskStatus {
    const task = this.deps.storage.getTask(taskId);
    if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${taskId}`);
    let approval: AgentTaskStatus["approval"] = null;
    if (task.approvalId) {
      const record = this.deps.storage.getApproval(task.approvalId);
      if (record)
        approval = {
          approval_id: record.id,
          status: record.status,
          description: record.description,
          risk: record.risk,
        };
    }
    return {
      task_id: task.id,
      goal: task.goal,
      status: task.status,
      steps_used: task.stepsUsed,
      max_steps: task.maxSteps,
      cancel_requested: task.cancelRequested,
      error: task.error ?? null,
      approval,
      created_at: task.createdAt,
      updated_at: task.updatedAt,
      started_at: task.startedAt ?? null,
      finished_at: task.finishedAt ?? null,
    };
  }

  getResult(taskId: string): AgentResult {
    return loadResult(this.deps.storage, taskId);
  }

  getSteps(taskId: string) {
    const task = this.deps.storage.getTask(taskId);
    if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${taskId}`);
    return this.deps.storage.getTaskSteps(taskId);
  }

  isRunning(taskId: string): boolean {
    return this.running.has(taskId);
  }
}
