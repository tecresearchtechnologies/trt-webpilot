export * from "./config.js";
export * from "./errors.js";
export * from "./logger.js";
export * from "./redact.js";
export * from "./utils.js";

export type TaskStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "partial"
  | "blocked"
  | "failed"
  | "cancelled";

export type TaskRisk = "read" | "navigate" | "interact" | "submit" | "modify_account" | "destructive";

export interface EvidenceItem {
  type: "url" | "text" | "screenshot" | "element" | "file" | "search";
  label?: string;
  url?: string;
  text?: string;
  path?: string;
  capturedAt?: string;
}

export interface ApprovalSummary {
  id: string;
  status: string;
  description: string;
  risk: TaskRisk;
}

export interface AgentResult {
  taskId: string;
  status: TaskStatus;
  goal: string;
  summary: string;
  data?: unknown;
  evidence: EvidenceItem[];
  stepsUsed: number;
  error?: { code: string; message: string };
  approval?: ApprovalSummary;
  startedAt: string;
  finishedAt?: string;
}

export interface FormFieldInfo {
  label: string;
  name?: string;
  type: string;
  required?: boolean;
  value?: string;
  placeholder?: string;
  options?: string[];
}

export interface FormInfo {
  index: number;
  action?: string;
  method?: string;
  fields: FormFieldInfo[];
  buttons: Array<{ text: string; type?: string; ref?: string }>;
}

export interface TableInfo {
  index: number;
  caption?: string;
  headers: string[];
  rows: string[][];
}

export interface ElementInfo {
  ref: string;
  role: string;
  name: string;
  tag: string;
  type?: string;
  value?: string;
  href?: string;
  placeholder?: string;
  checked?: boolean;
  disabled?: boolean;
}

export interface PageSnapshot {
  url: string;
  title: string;
  text: string;
  headings: string[];
  elements: ElementInfo[];
  dialogs: string[];
  frames: number;
  truncated: boolean;
}
