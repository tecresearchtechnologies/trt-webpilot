import { WebPilotError, nowIso, type TaskRisk } from "@trt-services/webpilot-shared";

export interface ApprovalRecord {
  id: string;
  taskId?: string;
  tool: string;
  actionHash: string;
  description: string;
  risk: TaskRisk;
  status: "pending" | "approved" | "denied" | "consumed" | "expired";
  createdAt: string;
  decidedAt?: string;
  decisionNote?: string;
  consumedAt?: string;
}

export interface ApprovalStore {
  createApproval(input: Omit<ApprovalRecord, "status" | "createdAt">): ApprovalRecord;
  getApproval(id: string): ApprovalRecord | undefined;
  listApprovals(filter?: { status?: ApprovalRecord["status"]; taskId?: string }): ApprovalRecord[];
  decideApproval(id: string, decision: "approved" | "denied", note?: string): ApprovalRecord;
  consumeApproval(id: string, actionHash: string): ApprovalRecord;
}

/**
 * Validate that an approval id can authorise exactly this action. Approved records are
 * consumed atomically by the store so one approval can never be replayed.
 */
export function authorizeWithApproval(
  store: ApprovalStore,
  approvalId: string,
  actionHash: string,
): ApprovalRecord {
  const record = store.getApproval(approvalId);
  if (!record) throw new WebPilotError("APPROVAL_INVALID", `Approval not found: ${approvalId}`);
  if (record.status === "denied")
    throw new WebPilotError("PERMISSION_DENIED", "This action was denied by the approver");
  if (record.status === "consumed") {
    throw new WebPilotError("APPROVAL_INVALID", "Approval has already been consumed and cannot be reused");
  }
  if (record.status !== "approved") {
    throw new WebPilotError("APPROVAL_REQUIRED", `Approval ${approvalId} is ${record.status}, not approved`);
  }
  if (record.actionHash !== actionHash) {
    throw new WebPilotError("APPROVAL_INVALID", "Approval does not match this exact action");
  }
  try {
    return store.consumeApproval(approvalId, actionHash);
  } catch (error) {
    throw new WebPilotError(
      "APPROVAL_INVALID",
      `Approval could not be consumed: ${(error as Error).message}`,
    );
  }
}

export function approvalDescription(tool: string, args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const key of ["name", "text", "label", "url", "goal"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) parts.push(`${key}="${value.slice(0, 120)}"`);
  }
  return `${tool}${parts.length ? ` ${parts.join(", ")}` : ""}`;
}

export function newApprovalRecord(
  id: string,
  tool: string,
  actionHash: string,
  description: string,
  risk: TaskRisk,
  taskId?: string,
): ApprovalRecord {
  return { id, tool, actionHash, description, risk, taskId, status: "pending", createdAt: nowIso() };
}
