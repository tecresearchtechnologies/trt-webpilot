import {
  type AgentResult,
  type AppConfig,
  type EvidenceItem,
  type Logger,
  type TaskRisk,
  type TaskStatus,
  WebPilotError,
  newId,
  nowIso,
  redactSecrets,
  redactUnknown,
} from "@trt-services/webpilot-shared";
import type { BrowserEngine } from "@trt-services/webpilot-browser-engine";
import type { Storage, TaskRecord } from "@trt-services/webpilot-storage";
import type { ModelProvider, ToolDefinition } from "./providers.js";

export interface AgentInvokeResult {
  ok: boolean;
  data?: unknown;
  error?: { code: string; message: string };
  text?: string;
  evidence?: EvidenceItem[];
}

export type AgentToolInvoker = (
  name: string,
  args: Record<string, unknown>,
  ctx: { taskId: string; signal: AbortSignal },
) => Promise<AgentInvokeResult>;

export interface RiskAssessment {
  risk: TaskRisk;
  description: string;
}

export type RiskAssessor = (
  name: string,
  args: Record<string, unknown>,
  ctx: { taskId: string },
) => Promise<RiskAssessment>;

export interface AgentRunInput {
  goal: string;
  url?: string;
  profile?: string;
  max_steps?: number;
  timeout_ms?: number;
  inputs?: Record<string, unknown>;
  task_id?: string;
}

export interface AgentEngineDeps {
  storage: Storage;
  browser: BrowserEngine;
  config: AppConfig;
  logger?: Logger;
  provider?: ModelProvider | null;
  invokeTool?: AgentToolInvoker;
  toolDefinitions?: ToolDefinition[];
  assessRisk?: RiskAssessor;
  /** Open (if needed) a named browser profile and return its session id. */
  resolveProfileSession?: (profile: string, opts: { taskId: string }) => Promise<string>;
}

export interface RuntimeContext {
  deps: AgentEngineDeps;
  taskId: string;
  signal: AbortSignal;
  deadline: number;
  logger: Logger;
}

export interface StopReason {
  code: "CANCELLED" | "TIMEOUT";
  message: string;
}

export function stopReason(ctx: RuntimeContext): StopReason | null {
  if (ctx.signal.aborted) {
    const reason = ctx.signal.reason as { code?: string; message?: string } | undefined;
    if (reason?.code === "TIMEOUT") return { code: "TIMEOUT", message: reason.message ?? "Task timed out" };
    return { code: "CANCELLED", message: reason?.message ?? "Task was cancelled" };
  }
  if (Date.now() > ctx.deadline) {
    return { code: "TIMEOUT", message: "Task timed out before completion" };
  }
  if (ctx.deps.storage.isCancelRequested(ctx.taskId)) {
    return { code: "CANCELLED", message: "Task was cancelled" };
  }
  return null;
}

/** Persist a step record and increment the task's step counter. Returns the new step count. */
export function nextStep(
  ctx: RuntimeContext,
  type: string,
  action: unknown,
  result: unknown,
  status: "ok" | "error" | "denied" | "awaiting_approval" | "timeout" = "ok",
): number {
  const task = ctx.deps.storage.getTask(ctx.taskId);
  const index = task?.stepsUsed ?? 0;
  ctx.deps.storage.updateTask(ctx.taskId, { stepsUsed: index + 1 });
  ctx.deps.storage.addTaskStep({
    taskId: ctx.taskId,
    stepIndex: index,
    type,
    action: safeRedact(action),
    result: safeRedact(result),
    status,
  });
  return index + 1;
}

export function safeRedact(value: unknown): unknown {
  try {
    return redactUnknown(value);
  } catch {
    return "[unserialisable]";
  }
}

/** Redact arguments before they are logged to task steps or audit records. */
export function redactToolArguments(tool: string, args: Record<string, unknown>): unknown {
  const copied: Record<string, unknown> = { ...args };
  if (tool === "browser_fill" || tool === "browser_type") {
    const targetText = JSON.stringify(copied.target ?? {});
    if (/pass(?:word)?|otp|one[- ]time|secret|token|cvv|cvc|card/i.test(targetText)) {
      if ("value" in copied) copied.value = "[REDACTED]";
      if ("text" in copied) copied.text = "[REDACTED]";
    }
  }
  return safeRedact(copied);
}

export interface FinalizeInput {
  taskId: string;
  status: TaskStatus;
  summary: string;
  data?: unknown;
  evidence: EvidenceItem[];
  error?: { code: string; message: string };
  approval?: { id: string; status: string; description: string; risk: TaskRisk };
  state?: unknown;
  setApprovalId?: boolean;
}

export const TERMINAL_STATUSES: TaskStatus[] = ["completed", "partial", "blocked", "failed", "cancelled"];

export function isTerminalStatus(status: string): boolean {
  return (TERMINAL_STATUSES as string[]).includes(status);
}

export function finalizeTask(storage: Storage, input: FinalizeInput): AgentResult {
  const task = storage.getTask(input.taskId);
  if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${input.taskId}`);
  const terminal = isTerminalStatus(input.status);
  const finishedAt = terminal ? nowIso() : undefined;
  const result: AgentResult = {
    taskId: task.id,
    status: input.status,
    goal: task.goal,
    summary: redactSecrets(input.summary),
    ...(input.data !== undefined ? { data: safeRedact(input.data) } : {}),
    evidence: input.evidence,
    stepsUsed: task.stepsUsed,
    ...(input.error
      ? { error: { code: input.error.code, message: redactSecrets(input.error.message) } }
      : {}),
    ...(input.approval ? { approval: input.approval } : {}),
    startedAt: task.startedAt ?? task.createdAt,
    ...(finishedAt ? { finishedAt } : {}),
  };
  storage.updateTask(task.id, {
    status: input.status,
    result,
    error: input.error ? `${input.error.code}: ${redactSecrets(input.error.message)}` : null,
    ...(input.state !== undefined ? { state: input.state } : {}),
    ...(terminal ? { finishedAt } : {}),
    ...(input.setApprovalId && input.approval ? { approvalId: input.approval.id } : {}),
  });
  return result;
}

function parseStoredError(error: string | undefined): { code: string; message: string } | undefined {
  if (!error) return undefined;
  const index = error.indexOf(": ");
  if (index > 0 && /^[A-Z_]+$/.test(error.slice(0, index))) {
    return { code: error.slice(0, index), message: error.slice(index + 2) };
  }
  return { code: "INTERNAL", message: error };
}

/** Build an AgentResult view for any task state (result may be partial while running/awaiting approval). */
export function loadResult(storage: Storage, taskId: string): AgentResult {
  const task = storage.getTask(taskId);
  if (!task) throw new WebPilotError("NOT_FOUND", `Task not found: ${taskId}`);
  const stored = (task.result ?? undefined) as AgentResult | undefined;
  if (stored && isTerminalStatus(task.status)) {
    return { ...stored, stepsUsed: task.stepsUsed };
  }
  let approval: AgentResult["approval"];
  if (task.approvalId) {
    const record = storage.getApproval(task.approvalId);
    if (record)
      approval = { id: record.id, status: record.status, description: record.description, risk: record.risk };
  }
  let fallbackSummary = stored?.summary ?? "No result yet";
  if (!stored?.summary) {
    if (task.status === "queued") fallbackSummary = "Task is queued";
    else if (task.status === "running") fallbackSummary = "Task is running";
    else if (task.status === "awaiting_approval") {
      fallbackSummary = `Waiting for approval${approval ? `: ${approval.description}` : ""}`;
    }
  }
  return {
    taskId: task.id,
    status: task.status,
    goal: task.goal,
    summary: fallbackSummary,
    ...(stored?.data !== undefined ? { data: stored.data } : {}),
    evidence: stored?.evidence ?? [],
    stepsUsed: task.stepsUsed,
    ...(parseStoredError(task.error) ? { error: parseStoredError(task.error) } : {}),
    ...(approval ? { approval } : {}),
    startedAt: task.startedAt ?? task.createdAt,
    ...(task.finishedAt ? { finishedAt: task.finishedAt } : {}),
  };
}

export interface EvidenceCarrier {
  evidence: EvidenceItem[];
  screenshots: string[];
}

export function mergeEvidence(carrier: EvidenceCarrier, items: EvidenceItem[] | undefined): void {
  if (!items) return;
  for (const item of items) {
    const clean = sanitizeEvidence(item);
    if (!clean) continue;
    const key = `${clean.type}|${clean.path ?? ""}|${clean.url ?? ""}|${clean.label ?? ""}|${(clean.text ?? "").slice(0, 80)}`;
    const duplicate = carrier.evidence.some(
      (existing) =>
        `${existing.type}|${existing.path ?? ""}|${existing.url ?? ""}|${existing.label ?? ""}|${(existing.text ?? "").slice(0, 80)}` ===
        key,
    );
    if (duplicate) continue;
    carrier.evidence.push(clean);
    if (clean.type === "screenshot" && clean.path && !carrier.screenshots.includes(clean.path)) {
      carrier.screenshots.push(clean.path);
    }
    if (carrier.evidence.length > 80) carrier.evidence.splice(0, carrier.evidence.length - 80);
  }
}

const EVIDENCE_TYPES = new Set(["url", "text", "screenshot", "element", "file", "search"]);

export function sanitizeEvidence(item: unknown): EvidenceItem | null {
  if (!item || typeof item !== "object") return null;
  const raw = item as Record<string, unknown>;
  const type =
    typeof raw.type === "string" && EVIDENCE_TYPES.has(raw.type)
      ? (raw.type as EvidenceItem["type"])
      : "text";
  const out: EvidenceItem = {
    type,
    capturedAt: typeof raw.capturedAt === "string" ? raw.capturedAt : nowIso(),
  };
  if (typeof raw.label === "string") out.label = redactSecrets(raw.label).slice(0, 200);
  if (typeof raw.url === "string" && /^https?:\/\//i.test(raw.url)) out.url = raw.url.slice(0, 1000);
  if (typeof raw.text === "string") out.text = redactSecrets(raw.text).slice(0, 2000);
  if (typeof raw.path === "string") out.path = raw.path.slice(0, 1000);
  if (!out.label && !out.url && !out.text && !out.path) return null;
  return out;
}

export async function captureScreenshot(
  ctx: RuntimeContext,
  taskId: string,
  sessionId: string,
  pageId: string | undefined,
  label: string,
  carrier: EvidenceCarrier,
): Promise<string | undefined> {
  try {
    const shot = await ctx.deps.browser.screenshot(sessionId, pageId, { label });
    const id = newId("shot");
    ctx.deps.storage.addScreenshot({ id, taskId, session: sessionId, label, path: shot.path });
    mergeEvidence(carrier, [{ type: "screenshot", label, path: shot.path, capturedAt: nowIso() }]);
    return shot.path;
  } catch (error) {
    ctx.logger.warn("Evidence screenshot failed", { error: (error as Error).message });
    return undefined;
  }
}

export async function cleanupAgentSession(
  ctx: RuntimeContext,
  task: TaskRecord,
  sessionId: string | undefined,
): Promise<void> {
  if (!sessionId || task.profile) return;
  try {
    await ctx.deps.browser.closeSession(sessionId);
  } catch (error) {
    ctx.logger.warn("Failed to close agent browser session", { sessionId, error: (error as Error).message });
  }
}
