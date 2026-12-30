import { z } from "zod";
import { WebPilotError, newId } from "@trt-services/webpilot-shared";
import type { Storage, WorkflowRecord, WorkflowRunRecord } from "@trt-services/webpilot-storage";

export const workflowStepSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.string().min(1).max(80).optional(),
    type: z.literal("agent"),
    goal: z.string().min(1),
    url: z.string().url().optional(),
    max_steps: z.number().int().min(1).max(100).optional(),
  }),
  z.object({
    id: z.string().min(1).max(80).optional(),
    type: z.literal("fetch"),
    url: z.string().url(),
    extract: z.enum(["article", "links", "tables", "metadata"]).default("article"),
  }),
  z.object({
    id: z.string().min(1).max(80).optional(),
    type: z.literal("search"),
    query: z.string().min(1),
    limit: z.number().int().min(1).max(20).optional(),
  }),
  z.object({
    id: z.string().min(1).max(80).optional(),
    type: z.literal("monitor_check"),
    monitor_id: z.string().min(1),
  }),
  z.object({
    id: z.string().min(1).max(80).optional(),
    type: z.literal("wait"),
    ms: z.number().int().min(0).max(30000),
  }),
]);

export const workflowDefinitionSchema = z.object({
  name: z.string().min(1).max(200),
  steps: z.array(workflowStepSchema).min(1).max(50),
});

export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;
export type WorkflowStep = z.infer<typeof workflowStepSchema>;

export type WorkflowStepExecutor = (
  step: Record<string, unknown>,
  context: { runId: string; workflowId: string; previous: unknown[] },
) => Promise<unknown>;

export class WorkflowService {
  private readonly executors = new Map<string, WorkflowStepExecutor>();

  constructor(private readonly storage: Storage) {}

  register(type: string, executor: WorkflowStepExecutor): this {
    this.executors.set(type, executor);
    return this;
  }

  create(input: unknown): WorkflowRecord {
    const parsed = workflowDefinitionSchema.parse(input);
    if (!this.executors.has("agent") && parsed.steps.some((s) => s.type === "agent")) {
      // Executors can be registered after creation; validate only shape here.
    }
    return this.storage.createWorkflow({ id: newId("wf"), name: parsed.name, definition: parsed });
  }

  get(id: string): WorkflowRecord {
    const workflow = this.storage.getWorkflow(id);
    if (!workflow) throw new WebPilotError("NOT_FOUND", `Workflow not found: ${id}`);
    return workflow;
  }

  list(): WorkflowRecord[] {
    return this.storage.listWorkflows();
  }

  /**
   * Execute a workflow sequentially. Each step result is stored; optional `stopOnError`
   * semantics: any thrown error marks the run failed with completed step results preserved.
   */
  async execute(id: string): Promise<WorkflowRunRecord> {
    const record = this.get(id);
    const definition = workflowDefinitionSchema.parse(record.definition);
    const run = this.storage.createWorkflowRun({ id: newId("wfr"), workflowId: id });
    const results: Array<Record<string, unknown>> = [];
    try {
      for (let index = 0; index < definition.steps.length; index++) {
        const step = definition.steps[index];
        const executor = this.executors.get(step.type);
        if (!executor)
          throw new WebPilotError(
            "INVALID_INPUT",
            `No executor registered for workflow step type: ${step.type}`,
          );
        const startedAt = new Date().toISOString();
        try {
          const output = await executor(step as unknown as Record<string, unknown>, {
            runId: run.id,
            workflowId: id,
            previous: results.map((r) => r.output),
          });
          results.push({ index, type: step.type, stepId: step.id ?? null, ok: true, output, startedAt });
        } catch (error) {
          results.push({
            index,
            type: step.type,
            stepId: step.id ?? null,
            ok: false,
            error: {
              code: error instanceof WebPilotError ? error.code : "INTERNAL",
              message: (error as Error).message,
            },
            startedAt,
          });
          return this.storage.updateWorkflowRun(run.id, "failed", results);
        }
      }
      return this.storage.updateWorkflowRun(run.id, "completed", results);
    } catch (error) {
      return this.storage.updateWorkflowRun(run.id, "failed", {
        results,
        error: (error as Error).message,
      });
    }
  }

  runs(workflowId?: string, limit = 50): WorkflowRunRecord[] {
    return this.storage.listWorkflowRuns(workflowId, limit);
  }
}
