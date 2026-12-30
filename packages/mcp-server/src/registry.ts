import { z } from "zod";
import {
  type EvidenceItem,
  type TaskRisk,
  WebPilotError,
  newId,
  redactSecrets,
  redactUnknown,
  truncate,
} from "@trt-services/webpilot-shared";
import { PolicyEngine, authorizeWithApproval, fingerprintAction } from "@trt-services/webpilot-security";
import {
  type AgentInvokeResult,
  type AgentToolInvoker,
  type RiskAssessment,
  type RiskAssessor,
  redactToolArguments,
} from "@trt-services/webpilot-agent-engine";
import type { WebPilotRuntime } from "./context.js";

export interface ToolContext {
  /** Who is calling: "mcp:stdio", "mcp:http", "api", "agent", ... */
  actor: string;
  taskId?: string;
  signal?: AbortSignal;
  /** Agent engine performs its own policy/approval gating for each tool call. */
  skipPolicy?: boolean;
}

export interface ToolExecution {
  data?: unknown;
  text?: string;
  evidence?: EvidenceItem[];
}

export interface ApprovalInfo {
  approval_id: string;
  status: string;
  risk: TaskRisk;
  description: string;
  tool: string;
  retry_with?: Record<string, unknown>;
}

export interface ToolResult {
  ok: boolean;
  data?: unknown;
  text?: string;
  error?: { code: string; message: string };
  evidence?: EvidenceItem[];
  approval?: ApprovalInfo;
}

export interface RegisteredTool {
  name: string;
  title: string;
  description: string;
  schema: z.ZodType;
  jsonSchema: Record<string, unknown>;
  readOnly: boolean;
  destructive: boolean;
  openWorld: boolean;
  llm: boolean;
  timeoutMs: (args: Record<string, unknown>) => number;
  assessRisk: (args: Record<string, unknown>, ctx: ToolContext) => Promise<RiskAssessment>;
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolExecution>;
}

export interface ToolSpec<S extends z.ZodType> {
  name: string;
  title: string;
  description: string;
  schema: S;
  /** Static risk or a classifier. Defaults to "read" when readOnly, otherwise "interact". */
  risk?: TaskRisk | ((args: z.output<S>, ctx: ToolContext) => TaskRisk | Promise<TaskRisk>);
  /** Human-readable description shown in approval prompts. */
  describe?: (args: z.output<S>, risk: TaskRisk) => string;
  readOnly?: boolean;
  destructive?: boolean;
  openWorld?: boolean;
  /** Include in the tool list offered to LLM agents (default true). */
  llm?: boolean;
  timeoutMs?: number | ((args: z.output<S>) => number);
  execute: (args: z.output<S>, ctx: ToolContext) => Promise<ToolExecution>;
}

function buildJsonSchema(schema: z.ZodType): Record<string, unknown> {
  try {
    const json = z.toJSONSchema(schema, {
      target: "draft-07",
      io: "input",
      unrepresentable: "any",
    }) as Record<string, unknown>;
    delete json.$schema;
    return json;
  } catch {
    return { type: "object", additionalProperties: true };
  }
}

export function defineTool<S extends z.ZodType>(spec: ToolSpec<S>): RegisteredTool {
  const readOnly = spec.readOnly ?? false;
  const destructive = spec.destructive ?? false;
  const openWorld = spec.openWorld ?? false;
  const llm = spec.llm ?? true;
  // Every tool accepts the optional approval_id so a human-approved action can be retried
  // with the exact same arguments. Without declaring it here, Zod would strip the field
  // and the approval could never be consumed.
  const schemaWithApproval =
    spec.schema instanceof z.ZodObject
      ? (spec.schema as z.ZodObject).extend({
          approval_id: z
            .string()
            .min(1)
            .max(120)
            .optional()
            .describe("Human approval id from a previous APPROVAL_REQUIRED response for this exact action"),
        })
      : spec.schema;
  const jsonSchema = buildJsonSchema(schemaWithApproval);
  const timeoutFn =
    typeof spec.timeoutMs === "function"
      ? (spec.timeoutMs as (args: z.output<S>) => number)
      : () => (spec.timeoutMs as number | undefined) ?? 60_000;
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    schema: schemaWithApproval,
    jsonSchema,
    readOnly,
    destructive,
    openWorld,
    llm,
    timeoutMs: (args) => Math.max(1000, Math.min(timeoutFn(args as z.output<S>), 30 * 60 * 1000 + 30_000)),
    assessRisk: async (rawArgs, ctx) => {
      const args = rawArgs as z.output<S>;
      let risk: TaskRisk;
      if (typeof spec.risk === "function") risk = await spec.risk(args, ctx);
      else if (spec.risk) risk = spec.risk;
      else risk = readOnly ? "read" : "interact";
      const description = spec.describe ? spec.describe(args, risk) : `${spec.title} (${spec.name})`;
      return { risk, description };
    },
    execute: async (rawArgs, ctx) => spec.execute(rawArgs as z.output<S>, ctx),
  };
}

function errorMessage(error: unknown): { code: string; message: string } {
  if (error instanceof WebPilotError) return { code: error.code, message: error.message };
  const err = error as { name?: string; message?: string; code?: string };
  if (err?.name === "AbortError" || err?.name === "TimeoutError") {
    return { code: "TIMEOUT", message: err.message || "Operation timed out" };
  }
  return {
    code: typeof err?.code === "string" && /^[A-Z_]+$/.test(err.code) ? err.code : "INTERNAL",
    message: err.message || String(error),
  };
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.length ? issue.path.join(".") : "(root)"}: ${issue.message}`)
    .join("; ");
}

/**
 * Central registry for every TRT WebPilot tool. Handles schema validation, permission
 * policy, human approval binding/consumption, timeouts, redaction, output limits and audit.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>();
  private readonly policy: PolicyEngine;

  constructor(
    private readonly runtime: Pick<WebPilotRuntime, "config" | "storage" | "logger">,
    tools: RegisteredTool[],
  ) {
    for (const tool of tools) {
      if (this.tools.has(tool.name)) throw new Error(`Duplicate tool registration: ${tool.name}`);
      this.tools.set(tool.name, tool);
    }
    this.policy = new PolicyEngine(runtime.config.permissionLevel);
  }

  list(): RegisteredTool[] {
    return Array.from(this.tools.values());
  }

  names(): string[] {
    return Array.from(this.tools.keys());
  }

  get(name: string): RegisteredTool | undefined {
    return this.tools.get(name);
  }

  /** Risk classification without executing (used by the LLM agent before policy checks). */
  assess: RiskAssessor = async (name, args, ctx) => {
    const tool = this.tools.get(name);
    if (!tool) return { risk: "read", description: `Unknown tool ${name}` };
    const parsed = tool.schema.safeParse(args);
    const candidate = parsed.success ? (parsed.data as Record<string, unknown>) : args;
    return tool.assessRisk(candidate, { actor: "agent", taskId: ctx.taskId, skipPolicy: true });
  };

  /** Tool invoker handed to the agent engine; policy and approvals are enforced by the engine itself. */
  invokeForAgent: AgentToolInvoker = async (name, args, ctx) =>
    this.execute(name, args, { actor: "agent", taskId: ctx.taskId, signal: ctx.signal, skipPolicy: true });

  /** OpenAI-compatible tool definitions for the LLM agent (never exposes recursive agent tools). */
  llmDefinitions() {
    return this.list()
      .filter((tool) => tool.llm)
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.jsonSchema,
      }));
  }

  private audit(
    actor: string,
    action: string,
    outcome: string,
    resource: string | undefined,
    details: Record<string, unknown>,
  ): void {
    try {
      this.runtime.storage.addAudit({ actor, action, resource, outcome, details: redactUnknown(details) });
    } catch (error) {
      this.runtime.logger.warn("Failed to write audit log", { error: (error as Error).message });
    }
  }

  async execute(name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolResult> {
    const started = Date.now();
    const tool = this.tools.get(name);
    if (!tool) {
      return { ok: false, error: { code: "NOT_FOUND", message: `Unknown tool: ${name}` } };
    }
    const parsed = tool.schema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const message = `Invalid arguments for ${name}: ${formatZodIssues(parsed.error)}`;
      this.audit(ctx.actor, `tool.${name}`, "invalid_input", ctx.taskId, { error: message });
      return { ok: false, error: { code: "INVALID_INPUT", message } };
    }
    const args = parsed.data as Record<string, unknown>;
    const loggedArgs = redactToolArguments(name, args);

    let assessment: RiskAssessment;
    try {
      assessment = await tool.assessRisk(args, ctx);
    } catch (error) {
      const mapped = errorMessage(error);
      this.audit(ctx.actor, `tool.${name}`, "rejected", ctx.taskId, { arguments: loggedArgs, error: mapped });
      return { ok: false, error: mapped };
    }

    if (ctx.signal?.aborted) {
      return {
        ok: false,
        error:
          ctx.signal.reason instanceof WebPilotError
            ? { code: ctx.signal.reason.code, message: ctx.signal.reason.message }
            : { code: "CANCELLED", message: "Operation was cancelled" },
      };
    }

    if (!ctx.skipPolicy) {
      const decision = this.policy.evaluate({
        tool: name,
        risk: assessment.risk,
        description: assessment.description,
      });
      if (decision.decision === "denied") {
        this.audit(ctx.actor, `tool.${name}`, "policy_denied", ctx.taskId, {
          arguments: loggedArgs,
          risk: assessment.risk,
          reason: decision.reason,
        });
        return { ok: false, error: { code: "PERMISSION_DENIED", message: decision.reason } };
      }
      if (decision.decision === "approval_required") {
        const { approval_id: suppliedApprovalId, ...actionArgs } = args;
        const actionHash = fingerprintAction(name, actionArgs);
        if (typeof suppliedApprovalId === "string" && suppliedApprovalId.trim()) {
          try {
            authorizeWithApproval(this.runtime.storage, suppliedApprovalId.trim(), actionHash);
            this.audit(ctx.actor, "approval.consumed", "approved", ctx.taskId, {
              approval_id: suppliedApprovalId,
              tool: name,
            });
          } catch (error) {
            const mapped = errorMessage(error);
            this.audit(ctx.actor, `tool.${name}`, "approval_rejected", ctx.taskId, {
              arguments: loggedArgs,
              approval_id: suppliedApprovalId,
              error: mapped,
            });
            return {
              ok: false,
              error: mapped,
              approval: {
                approval_id: suppliedApprovalId,
                status: this.runtime.storage.getApproval(suppliedApprovalId)?.status ?? "missing",
                risk: assessment.risk,
                description: assessment.description,
                tool: name,
              },
            };
          }
        } else {
          const existing = this.runtime.storage
            .listApprovals({ status: "pending" })
            .find(
              (record) =>
                record.tool === name &&
                record.actionHash === actionHash &&
                (record.taskId ?? undefined) === (ctx.taskId ?? undefined),
            );
          const approval =
            existing ??
            this.runtime.storage.createApproval({
              id: newId("apr"),
              taskId: ctx.taskId,
              tool: name,
              actionHash,
              description: assessment.description,
              risk: assessment.risk,
            });
          this.audit(ctx.actor, "approval.requested", "pending", ctx.taskId, {
            approval_id: approval.id,
            tool: name,
            arguments: loggedArgs,
            risk: assessment.risk,
            description: assessment.description,
          });
          return {
            ok: false,
            error: {
              code: "APPROVAL_REQUIRED",
              message: `${assessment.description} requires explicit human approval. A human must approve approval ${approval.id} in the TRT WebPilot dashboard or API, then retry the exact same call with approval_id="${approval.id}". Agents must never approve their own actions.`,
            },
            approval: {
              approval_id: approval.id,
              status: approval.status,
              risk: assessment.risk,
              description: assessment.description,
              tool: name,
              retry_with: { ...actionArgs, approval_id: approval.id },
            },
          };
        }
      }
    }

    const timeoutMs = tool.timeoutMs(args);
    const execController = new AbortController();
    const timer = setTimeout(
      () => execController.abort(new WebPilotError("TIMEOUT", `${name} timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
    timer.unref?.();
    const onParentAbort = () => execController.abort(ctx.signal?.reason);
    if (ctx.signal) {
      if (ctx.signal.aborted) execController.abort(ctx.signal.reason);
      else ctx.signal.addEventListener("abort", onParentAbort, { once: true });
    }
    try {
      const timeoutError = new Promise<never>((_, reject) => {
        execController.signal.addEventListener(
          "abort",
          () => {
            const reason = execController.signal.reason;
            reject(
              reason instanceof Error
                ? reason
                : new WebPilotError("TIMEOUT", `${name} timed out after ${timeoutMs}ms`),
            );
          },
          { once: true },
        );
      });
      const raw = await Promise.race([
        tool.execute(args, { ...ctx, signal: execController.signal }),
        timeoutError,
      ]);
      let data: unknown = raw.data;
      let text: string;
      try {
        data = raw.data === undefined ? undefined : redactUnknown(raw.data);
      } catch {
        data = "[unserialisable]";
      }
      if (raw.text !== undefined) {
        text = redactSecrets(raw.text);
      } else if (raw.data !== undefined) {
        text = JSON.stringify({ ok: true, data }, null, 2);
      } else {
        text = JSON.stringify({ ok: true }, null, 2);
      }
      const maxChars = this.runtime.config.maxOutputChars;
      if (text.length > maxChars) text = truncate(text, maxChars);
      this.audit(ctx.actor, `tool.${name}`, "ok", ctx.taskId, {
        arguments: loggedArgs,
        durationMs: Date.now() - started,
      });
      const evidence = raw.evidence ? (redactUnknown(raw.evidence) as EvidenceItem[]) : undefined;
      return {
        ok: true,
        ...(data !== undefined ? { data } : {}),
        text,
        ...(evidence && evidence.length > 0 ? { evidence } : {}),
      };
    } catch (error) {
      const mapped = errorMessage(error);
      this.audit(ctx.actor, `tool.${name}`, "error", ctx.taskId, {
        arguments: loggedArgs,
        durationMs: Date.now() - started,
        error: mapped,
      });
      return { ok: false, error: mapped };
    } finally {
      clearTimeout(timer);
      ctx.signal?.removeEventListener("abort", onParentAbort);
    }
  }
}

export type { AgentInvokeResult };
