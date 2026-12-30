import type { DatabaseSync } from "node:sqlite";
import {
  type PermissionLevel,
  parseJsonSafe,
  nowIso,
  type TaskRisk,
  type TaskStatus,
} from "@trt-services/webpilot-shared";
import type { ApprovalRecord, ApprovalStore } from "@trt-services/webpilot-security";
import { openDatabase } from "./db.js";

export interface TaskRecord {
  id: string;
  goal: string;
  url?: string;
  profile?: string;
  status: TaskStatus;
  maxSteps: number;
  stepsUsed: number;
  inputs?: Record<string, unknown>;
  state?: unknown;
  result?: unknown;
  error?: string;
  approvalId?: string;
  cancelRequested: boolean;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface TaskStepRecord {
  id: number;
  taskId: string;
  stepIndex: number;
  type: string;
  action?: unknown;
  result?: unknown;
  status: string;
  createdAt: string;
}

export interface ProfileRecord {
  name: string;
  displayName?: string;
  description?: string;
  browser: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface DatasetRecord {
  id: string;
  name: string;
  description?: string;
  columns: string[];
  createdAt: string;
  updatedAt: string;
}

export interface DatasetRowRecord {
  id: number;
  datasetId: string;
  data: Record<string, unknown>;
  sourceUrl?: string;
  createdAt: string;
}

export interface MonitorRecord {
  id: string;
  name: string;
  url: string;
  selector?: string;
  intervalSeconds: number;
  maxChecks?: number;
  checksUsed: number;
  status: "active" | "paused";
  baselineHash?: string;
  baselineText?: string;
  lastCheckedAt?: string;
  lastChangedAt?: string;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MonitorRunRecord {
  id: number;
  monitorId: string;
  checkedAt: string;
  status: "ok" | "changed" | "error";
  changed: boolean;
  diffExcerpt?: string;
  contentHash?: string;
  error?: string;
}

export interface SearchRecord {
  id: string;
  query: string;
  provider: string;
  resultCount: number;
  results: unknown[];
  createdAt: string;
}

export interface ScreenshotRecord {
  id: string;
  taskId?: string;
  session?: string;
  label?: string;
  path: string;
  createdAt: string;
}

export interface AuditRecord {
  id: number;
  ts: string;
  actor: string;
  action: string;
  resource?: string;
  outcome: string;
  details?: unknown;
}

export interface WorkflowRecord {
  id: string;
  name: string;
  definition: unknown;
  createdAt: string;
}

export interface WorkflowRunRecord {
  id: string;
  workflowId: string;
  status: string;
  result?: unknown;
  createdAt: string;
  finishedAt?: string;
}

type Row = Record<string, any>;

export class Storage implements ApprovalStore {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = openDatabase(dbPath);
  }

  close(): void {
    this.db.close();
  }

  ping(): boolean {
    const row = this.db.prepare("SELECT 1 AS ok").get() as { ok?: number } | undefined;
    return row?.ok === 1;
  }

  // ---------------------------------------------------------------- tasks
  createTask(input: {
    id: string;
    goal: string;
    url?: string;
    profile?: string;
    maxSteps: number;
    inputs?: Record<string, unknown>;
  }): TaskRecord {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO tasks (id, goal, url, profile, status, max_steps, steps_used, inputs_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'queued', ?, 0, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.goal,
        input.url ?? null,
        input.profile ?? null,
        input.maxSteps,
        input.inputs ? JSON.stringify(input.inputs) : null,
        now,
        now,
      );
    return this.getTask(input.id)!;
  }

  getTask(id: string): TaskRecord | undefined {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Row | undefined;
    return row ? mapTask(row) : undefined;
  }

  listTasks(options: { limit?: number; status?: string } = {}): TaskRecord[] {
    const limit = Math.min(options.limit ?? 50, 500);
    const rows = options.status
      ? (this.db
          .prepare("SELECT * FROM tasks WHERE status = ? ORDER BY created_at DESC LIMIT ?")
          .all(options.status, limit) as Row[])
      : (this.db.prepare("SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?").all(limit) as Row[]);
    return rows.map(mapTask);
  }

  updateTask(
    id: string,
    patch: {
      status?: TaskStatus;
      stepsUsed?: number;
      state?: unknown;
      result?: unknown;
      error?: string | null;
      approvalId?: string | null;
      startedAt?: string | null;
      finishedAt?: string | null;
      cancelRequested?: boolean;
    },
  ): void {
    const sets: string[] = ["updated_at = ?"];
    const values: Array<string | number | null> = [nowIso()];
    if (patch.status !== undefined) {
      sets.push("status = ?");
      values.push(patch.status);
    }
    if (patch.stepsUsed !== undefined) {
      sets.push("steps_used = ?");
      values.push(patch.stepsUsed);
    }
    if (patch.state !== undefined) {
      sets.push("state_json = ?");
      values.push(patch.state === null ? null : JSON.stringify(patch.state));
    }
    if (patch.result !== undefined) {
      sets.push("result_json = ?");
      values.push(patch.result === null ? null : JSON.stringify(patch.result));
    }
    if (patch.error !== undefined) {
      sets.push("error = ?");
      values.push(patch.error);
    }
    if (patch.approvalId !== undefined) {
      sets.push("approval_id = ?");
      values.push(patch.approvalId);
    }
    if (patch.startedAt !== undefined) {
      sets.push("started_at = ?");
      values.push(patch.startedAt);
    }
    if (patch.finishedAt !== undefined) {
      sets.push("finished_at = ?");
      values.push(patch.finishedAt);
    }
    if (patch.cancelRequested !== undefined) {
      sets.push("cancel_requested = ?");
      values.push(patch.cancelRequested ? 1 : 0);
    }
    values.push(id);
    this.db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).run(...values);
  }

  requestCancelTask(id: string): boolean {
    const task = this.getTask(id);
    if (!task) return false;
    if (["completed", "partial", "failed", "blocked", "cancelled"].includes(task.status)) return false;
    this.db.prepare("UPDATE tasks SET cancel_requested = 1, updated_at = ? WHERE id = ?").run(nowIso(), id);
    return true;
  }

  isCancelRequested(id: string): boolean {
    const row = this.db.prepare("SELECT cancel_requested FROM tasks WHERE id = ?").get(id) as Row | undefined;
    return Boolean(row?.cancel_requested);
  }

  addTaskStep(input: {
    taskId: string;
    stepIndex: number;
    type: string;
    action?: unknown;
    result?: unknown;
    status: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO task_steps (task_id, step_index, type, action_json, result_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.taskId,
        input.stepIndex,
        input.type,
        input.action === undefined ? null : JSON.stringify(input.action),
        input.result === undefined ? null : JSON.stringify(input.result),
        input.status,
        nowIso(),
      );
  }

  getTaskSteps(taskId: string): TaskStepRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_index ASC, id ASC")
      .all(taskId) as Row[];
    return rows.map((row) => ({
      id: row.id,
      taskId: row.task_id,
      stepIndex: row.step_index,
      type: row.type,
      action: parseJsonSafe(row.action_json, undefined),
      result: parseJsonSafe(row.result_json, undefined),
      status: row.status,
      createdAt: row.created_at,
    }));
  }

  // ------------------------------------------------------------ approvals
  createApproval(input: Omit<ApprovalRecord, "status" | "createdAt">): ApprovalRecord {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO approvals (id, task_id, tool, action_hash, description, risk, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(input.id, input.taskId ?? null, input.tool, input.actionHash, input.description, input.risk, now);
    return this.getApproval(input.id)!;
  }

  getApproval(id: string): ApprovalRecord | undefined {
    const row = this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as Row | undefined;
    return row ? mapApproval(row) : undefined;
  }

  listApprovals(filter: { status?: ApprovalRecord["status"]; taskId?: string } = {}): ApprovalRecord[] {
    const clauses: string[] = [];
    const values: string[] = [];
    if (filter.status) {
      clauses.push("status = ?");
      values.push(filter.status);
    }
    if (filter.taskId) {
      clauses.push("task_id = ?");
      values.push(filter.taskId);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM approvals ${where} ORDER BY created_at DESC LIMIT 200`)
      .all(...values) as Row[];
    return rows.map(mapApproval);
  }

  decideApproval(id: string, decision: "approved" | "denied", note?: string): ApprovalRecord {
    const record = this.getApproval(id);
    if (!record) throw new Error(`Approval not found: ${id}`);
    if (record.status !== "pending") throw new Error(`Approval ${id} is already ${record.status}`);
    this.db
      .prepare("UPDATE approvals SET status = ?, decided_at = ?, decision_note = ? WHERE id = ?")
      .run(decision, nowIso(), note ?? null, id);
    return this.getApproval(id)!;
  }

  consumeApproval(id: string, actionHash: string): ApprovalRecord {
    const record = this.getApproval(id);
    if (!record) throw new Error(`Approval not found: ${id}`);
    if (record.status === "consumed") throw new Error("Approval has already been used");
    if (record.status !== "approved") throw new Error(`Approval is ${record.status}, not approved`);
    if (record.actionHash !== actionHash) throw new Error("Approval does not match this action");
    this.db
      .prepare("UPDATE approvals SET status = 'consumed', consumed_at = ? WHERE id = ?")
      .run(nowIso(), id);
    return this.getApproval(id)!;
  }

  // ------------------------------------------------------------- profiles
  upsertProfile(input: {
    name: string;
    displayName?: string;
    description?: string;
    browser: string;
  }): ProfileRecord {
    this.db
      .prepare(
        `INSERT INTO profiles (name, display_name, description, browser, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET display_name = excluded.display_name, description = excluded.description, browser = excluded.browser`,
      )
      .run(input.name, input.displayName ?? null, input.description ?? null, input.browser, nowIso());
    return this.getProfile(input.name)!;
  }

  getProfile(name: string): ProfileRecord | undefined {
    const row = this.db.prepare("SELECT * FROM profiles WHERE name = ?").get(name) as Row | undefined;
    return row ? mapProfile(row) : undefined;
  }

  listProfiles(): ProfileRecord[] {
    return (this.db.prepare("SELECT * FROM profiles ORDER BY created_at ASC").all() as Row[]).map(mapProfile);
  }

  touchProfile(name: string): void {
    this.db.prepare("UPDATE profiles SET last_used_at = ? WHERE name = ?").run(nowIso(), name);
  }

  deleteProfile(name: string): boolean {
    const result = this.db.prepare("DELETE FROM profiles WHERE name = ?").run(name);
    return Number(result.changes) > 0;
  }

  // ------------------------------------------------------------- datasets
  createDataset(input: { id: string; name: string; description?: string; columns: string[] }): DatasetRecord {
    const now = nowIso();
    this.db
      .prepare(
        "INSERT INTO datasets (id, name, description, columns_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(input.id, input.name, input.description ?? null, JSON.stringify(input.columns), now, now);
    return this.getDataset(input.id)!;
  }

  getDataset(id: string): DatasetRecord | undefined {
    const row = this.db.prepare("SELECT * FROM datasets WHERE id = ?").get(id) as Row | undefined;
    return row ? mapDataset(row) : undefined;
  }

  listDatasets(): DatasetRecord[] {
    return (this.db.prepare("SELECT * FROM datasets ORDER BY created_at DESC").all() as Row[]).map(
      mapDataset,
    );
  }

  touchDataset(id: string): void {
    this.db.prepare("UPDATE datasets SET updated_at = ? WHERE id = ?").run(nowIso(), id);
  }

  addDatasetRow(input: {
    datasetId: string;
    data: Record<string, unknown>;
    sourceUrl?: string;
  }): DatasetRowRecord {
    this.db
      .prepare("INSERT INTO dataset_rows (dataset_id, row_json, source_url, created_at) VALUES (?, ?, ?, ?)")
      .run(input.datasetId, JSON.stringify(input.data), input.sourceUrl ?? null, nowIso());
    const rows = this.getDatasetRows(input.datasetId, 1_000_000);
    return rows[rows.length - 1];
  }

  getDatasetRows(datasetId: string, limit = 500): DatasetRowRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM dataset_rows WHERE dataset_id = ? ORDER BY id ASC LIMIT ?")
      .all(datasetId, Math.min(limit, 100_000)) as Row[];
    return rows.map((row) => ({
      id: row.id,
      datasetId: row.dataset_id,
      data: parseJsonSafe(row.row_json, {}),
      sourceUrl: row.source_url ?? undefined,
      createdAt: row.created_at,
    }));
  }

  // ------------------------------------------------------------- monitors
  createMonitor(input: {
    id: string;
    name: string;
    url: string;
    selector?: string;
    intervalSeconds: number;
    maxChecks?: number;
  }): MonitorRecord {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO monitors (id, name, url, selector, interval_seconds, max_checks, checks_used, status, failure_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 'active', 0, ?, ?)`,
      )
      .run(
        input.id,
        input.name,
        input.url,
        input.selector ?? null,
        input.intervalSeconds,
        input.maxChecks ?? null,
        now,
        now,
      );
    return this.getMonitor(input.id)!;
  }

  getMonitor(id: string): MonitorRecord | undefined {
    const row = this.db.prepare("SELECT * FROM monitors WHERE id = ?").get(id) as Row | undefined;
    return row ? mapMonitor(row) : undefined;
  }

  listMonitors(): MonitorRecord[] {
    return (this.db.prepare("SELECT * FROM monitors ORDER BY created_at DESC").all() as Row[]).map(
      mapMonitor,
    );
  }

  updateMonitor(
    id: string,
    patch: {
      status?: "active" | "paused";
      checksUsed?: number;
      baselineHash?: string | null;
      baselineText?: string | null;
      lastCheckedAt?: string;
      lastChangedAt?: string;
      failureCount?: number;
    },
  ): void {
    const sets: string[] = ["updated_at = ?"];
    const values: Array<string | number | null> = [nowIso()];
    const columns: Array<[keyof typeof patch, string]> = [
      ["status", "status"],
      ["checksUsed", "checks_used"],
      ["baselineHash", "baseline_hash"],
      ["baselineText", "baseline_text"],
      ["lastCheckedAt", "last_checked_at"],
      ["lastChangedAt", "last_changed_at"],
      ["failureCount", "failure_count"],
    ];
    for (const [key, column] of columns) {
      if (patch[key] !== undefined) {
        sets.push(`${column} = ?`);
        values.push(patch[key] as string | number | null);
      }
    }
    values.push(id);
    this.db.prepare(`UPDATE monitors SET ${sets.join(", ")} WHERE id = ?`).run(...values);
  }

  addMonitorRun(input: {
    monitorId: string;
    status: "ok" | "changed" | "error";
    changed: boolean;
    diffExcerpt?: string;
    contentHash?: string;
    error?: string;
  }): void {
    this.db
      .prepare(
        "INSERT INTO monitor_runs (monitor_id, checked_at, status, changed, diff_excerpt, content_hash, error) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.monitorId,
        nowIso(),
        input.status,
        input.changed ? 1 : 0,
        input.diffExcerpt ?? null,
        input.contentHash ?? null,
        input.error ?? null,
      );
  }

  getMonitorRuns(monitorId: string, limit = 50): MonitorRunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM monitor_runs WHERE monitor_id = ? ORDER BY id DESC LIMIT ?")
      .all(monitorId, Math.min(limit, 500)) as Row[];
    return rows.map((row) => ({
      id: row.id,
      monitorId: row.monitor_id,
      checkedAt: row.checked_at,
      status: row.status,
      changed: Boolean(row.changed),
      diffExcerpt: row.diff_excerpt ?? undefined,
      contentHash: row.content_hash ?? undefined,
      error: row.error ?? undefined,
    }));
  }

  // ------------------------------------------------------------- searches
  addSearch(input: { id: string; query: string; provider: string; results: unknown[] }): void {
    this.db
      .prepare(
        "INSERT INTO searches (id, query, provider, result_count, results_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.id,
        input.query,
        input.provider,
        input.results.length,
        JSON.stringify(input.results),
        nowIso(),
      );
  }

  listSearches(limit = 50): SearchRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM searches ORDER BY created_at DESC LIMIT ?")
      .all(Math.min(limit, 500)) as Row[];
    return rows.map((row) => ({
      id: row.id,
      query: row.query,
      provider: row.provider,
      resultCount: row.result_count,
      results: parseJsonSafe(row.results_json, []),
      createdAt: row.created_at,
    }));
  }

  // ---------------------------------------------------------- screenshots
  addScreenshot(input: {
    id: string;
    taskId?: string;
    session?: string;
    label?: string;
    path: string;
  }): ScreenshotRecord {
    this.db
      .prepare(
        "INSERT INTO screenshots (id, task_id, session, label, path, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(input.id, input.taskId ?? null, input.session ?? null, input.label ?? null, input.path, nowIso());
    return this.getScreenshot(input.id)!;
  }

  getScreenshot(id: string): ScreenshotRecord | undefined {
    const row = this.db.prepare("SELECT * FROM screenshots WHERE id = ?").get(id) as Row | undefined;
    return row ? mapScreenshot(row) : undefined;
  }

  listScreenshots(taskId?: string, limit = 200): ScreenshotRecord[] {
    const rows = taskId
      ? (this.db
          .prepare("SELECT * FROM screenshots WHERE task_id = ? ORDER BY created_at DESC LIMIT ?")
          .all(taskId, Math.min(limit, 500)) as Row[])
      : (this.db
          .prepare("SELECT * FROM screenshots ORDER BY created_at DESC LIMIT ?")
          .all(Math.min(limit, 500)) as Row[]);
    return rows.map(mapScreenshot);
  }

  // ---------------------------------------------------------------- audit
  addAudit(input: {
    actor: string;
    action: string;
    resource?: string;
    outcome: string;
    details?: unknown;
  }): void {
    this.db
      .prepare(
        "INSERT INTO audit_log (ts, actor, action, resource, outcome, details_json) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        nowIso(),
        input.actor,
        input.action,
        input.resource ?? null,
        input.outcome,
        input.details === undefined ? null : JSON.stringify(input.details),
      );
  }

  listAudit(limit = 100): AuditRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?")
      .all(Math.min(limit, 1000)) as Row[];
    return rows.map((row) => ({
      id: row.id,
      ts: row.ts,
      actor: row.actor,
      action: row.action,
      resource: row.resource ?? undefined,
      outcome: row.outcome,
      details: parseJsonSafe(row.details_json, undefined),
    }));
  }

  // ------------------------------------------------------------- settings
  getSetting<T>(key: string, fallback: T): T {
    const row = this.db.prepare("SELECT value_json FROM settings WHERE key = ?").get(key) as Row | undefined;
    return row ? (parseJsonSafe(row.value_json, fallback) as T) : fallback;
  }

  setSetting(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), nowIso());
  }

  // ------------------------------------------------------------ workflows
  createWorkflow(input: { id: string; name: string; definition: unknown }): WorkflowRecord {
    this.db
      .prepare("INSERT INTO workflows (id, name, definition_json, created_at) VALUES (?, ?, ?, ?)")
      .run(input.id, input.name, JSON.stringify(input.definition), nowIso());
    return this.getWorkflow(input.id)!;
  }

  getWorkflow(id: string): WorkflowRecord | undefined {
    const row = this.db.prepare("SELECT * FROM workflows WHERE id = ?").get(id) as Row | undefined;
    return row
      ? {
          id: row.id,
          name: row.name,
          definition: parseJsonSafe(row.definition_json, {}),
          createdAt: row.created_at,
        }
      : undefined;
  }

  listWorkflows(): WorkflowRecord[] {
    return (this.db.prepare("SELECT * FROM workflows ORDER BY created_at DESC").all() as Row[]).map(
      (row) => ({
        id: row.id,
        name: row.name,
        definition: parseJsonSafe(row.definition_json, {}),
        createdAt: row.created_at,
      }),
    );
  }

  createWorkflowRun(input: { id: string; workflowId: string }): WorkflowRunRecord {
    this.db
      .prepare("INSERT INTO workflow_runs (id, workflow_id, status, created_at) VALUES (?, ?, 'running', ?)")
      .run(input.id, input.workflowId, nowIso());
    return this.updateWorkflowRun(input.id, "running");
  }

  updateWorkflowRun(id: string, status: string, result?: unknown): WorkflowRunRecord {
    this.db
      .prepare("UPDATE workflow_runs SET status = ?, result_json = ?, finished_at = ? WHERE id = ?")
      .run(
        status,
        result === undefined ? null : JSON.stringify(result),
        status === "running" ? null : nowIso(),
        id,
      );
    const row = this.db.prepare("SELECT * FROM workflow_runs WHERE id = ?").get(id) as Row;
    return {
      id: row.id,
      workflowId: row.workflow_id,
      status: row.status,
      result: parseJsonSafe(row.result_json, undefined),
      createdAt: row.created_at,
      finishedAt: row.finished_at ?? undefined,
    };
  }

  listWorkflowRuns(workflowId?: string, limit = 50): WorkflowRunRecord[] {
    const rows = workflowId
      ? (this.db
          .prepare("SELECT * FROM workflow_runs WHERE workflow_id = ? ORDER BY created_at DESC LIMIT ?")
          .all(workflowId, limit) as Row[])
      : (this.db.prepare("SELECT * FROM workflow_runs ORDER BY created_at DESC LIMIT ?").all(limit) as Row[]);
    return rows.map((row) => ({
      id: row.id,
      workflowId: row.workflow_id,
      status: row.status,
      result: parseJsonSafe(row.result_json, undefined),
      createdAt: row.created_at,
      finishedAt: row.finished_at ?? undefined,
    }));
  }
}

function mapTask(row: Row): TaskRecord {
  return {
    id: row.id,
    goal: row.goal,
    url: row.url ?? undefined,
    profile: row.profile ?? undefined,
    status: row.status as TaskStatus,
    maxSteps: row.max_steps,
    stepsUsed: row.steps_used,
    inputs: parseJsonSafe(row.inputs_json, undefined),
    state: parseJsonSafe(row.state_json, undefined),
    result: parseJsonSafe(row.result_json, undefined),
    error: row.error ?? undefined,
    approvalId: row.approval_id ?? undefined,
    cancelRequested: Boolean(row.cancel_requested),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at ?? undefined,
    finishedAt: row.finished_at ?? undefined,
  };
}

function mapApproval(row: Row): ApprovalRecord {
  return {
    id: row.id,
    taskId: row.task_id ?? undefined,
    tool: row.tool,
    actionHash: row.action_hash,
    description: row.description,
    risk: row.risk as TaskRisk,
    status: row.status,
    createdAt: row.created_at,
    decidedAt: row.decided_at ?? undefined,
    decisionNote: row.decision_note ?? undefined,
    consumedAt: row.consumed_at ?? undefined,
  };
}

function mapProfile(row: Row): ProfileRecord {
  return {
    name: row.name,
    displayName: row.display_name ?? undefined,
    description: row.description ?? undefined,
    browser: row.browser,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at ?? undefined,
  };
}

function mapDataset(row: Row): DatasetRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? undefined,
    columns: parseJsonSafe(row.columns_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMonitor(row: Row): MonitorRecord {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    selector: row.selector ?? undefined,
    intervalSeconds: row.interval_seconds,
    maxChecks: row.max_checks ?? undefined,
    checksUsed: row.checks_used,
    status: row.status,
    baselineHash: row.baseline_hash ?? undefined,
    baselineText: row.baseline_text ?? undefined,
    lastCheckedAt: row.last_checked_at ?? undefined,
    lastChangedAt: row.last_changed_at ?? undefined,
    failureCount: row.failure_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapScreenshot(row: Row): ScreenshotRecord {
  return {
    id: row.id,
    taskId: row.task_id ?? undefined,
    session: row.session ?? undefined,
    label: row.label ?? undefined,
    path: row.path,
    createdAt: row.created_at,
  };
}

export type { PermissionLevel };
