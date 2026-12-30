export interface EvidenceItem {
  type: string;
  label?: string;
  url?: string;
  text?: string;
  path?: string;
  capturedAt?: string;
}

export interface AgentResult {
  taskId: string;
  status: string;
  goal: string;
  summary: string;
  data?: unknown;
  evidence: EvidenceItem[];
  stepsUsed: number;
  error?: { code: string; message: string };
  approval?: { id: string; status: string; description: string; risk: string } | null;
  startedAt?: string;
  finishedAt?: string;
}

export interface TaskSummary {
  id: string;
  goal: string;
  url: string | null;
  profile: string | null;
  status: string;
  steps_used: number;
  max_steps: number;
  summary: string | null;
  error: string | null;
  approval_id: string | null;
  cancel_requested: boolean;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface TaskStep {
  id: number;
  taskId: string;
  stepIndex: number;
  type: string;
  action?: unknown;
  result?: unknown;
  status: string;
  createdAt: string;
}

export interface Approval {
  id: string;
  task_id: string | null;
  task_goal: string | null;
  tool: string;
  description: string;
  risk: string;
  status: string;
  created_at: string;
  decided_at: string | null;
  decision_note: string | null;
  consumed_at: string | null;
}

export interface TaskDetail {
  task: TaskSummary;
  steps: TaskStep[];
  result: AgentResult;
  approval: Approval | null;
}

export interface PageInfo {
  id: string;
  url: string;
  title: string;
  active: boolean;
}

export interface SessionSummary {
  id: string;
  browser: string;
  headless: boolean;
  persistent: boolean;
  contexts: number;
  pages: PageInfo[];
  createdAt: string;
}

export interface ProfileSummary {
  name: string;
  displayName?: string;
  description?: string;
  browser: string;
  createdAt: string;
  lastUsedAt?: string;
  directory: string;
  open: boolean;
  sessionId: string;
}

export interface ScreenshotRecord {
  id: string;
  taskId?: string;
  session?: string;
  label?: string;
  path: string;
  createdAt: string;
}

export interface SearchRecord {
  id: string;
  query: string;
  provider: string;
  resultCount: number;
  results: Array<{ title?: string; url?: string; snippet?: string; position?: number }>;
  createdAt: string;
}

export interface DatasetRecord {
  id: string;
  name: string;
  description?: string;
  columns: string[];
  createdAt: string;
  updatedAt: string;
  row_count?: number;
}

export interface DatasetRow {
  id?: number;
  data: Record<string, unknown>;
  sourceUrl?: string;
  source_url?: string;
}

export interface DatasetDetail {
  dataset: DatasetRecord;
  row_count: number;
  rows: DatasetRow[];
}

export interface MonitorRecord {
  id: string;
  name: string;
  url: string;
  selector?: string;
  intervalSeconds: number;
  maxChecks?: number;
  checksUsed: number;
  status: string;
  lastCheckedAt?: string;
  lastChangedAt?: string;
  baselineText?: string;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MonitorRun {
  id: number;
  monitorId: string;
  checkedAt: string;
  status: string;
  changed: boolean;
  diffExcerpt?: string;
  contentHash?: string;
  error?: string;
}

export interface WorkflowRecord {
  id: string;
  name: string;
  definition: unknown;
  createdAt: string;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  status: string;
  result?: unknown;
  createdAt: string;
  finishedAt?: string;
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

export interface LogEntry {
  ts?: string;
  level?: string;
  logger?: string;
  message?: string;
  fields?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface StatusData {
  version: string;
  started_at: string;
  uptime_ms: number;
  permission_level: number;
  counts: {
    sessions: number;
    profiles: number;
    datasets: number;
    monitors: number;
    screenshots: number;
    searches: number;
    workflows: number;
    tasks_total: number;
    tasks_running: number;
    tasks_awaiting_approval: number;
    tasks_completed: number;
    tasks_partial: number;
    tasks_blocked: number;
    tasks_failed: number;
    tasks_cancelled: number;
  };
  pending_approvals: Approval[];
  recent_tasks: TaskSummary[];
  recent_audit: AuditRecord[];
  monitors: MonitorRecord[];
}

export interface PublicConfigData {
  dataDir: string;
  apiHost: string;
  apiPort: number;
  allowLocalhost: boolean;
  allowPrivateNetwork: boolean;
  allowedHosts: string[];
  browser: { name: string; headless: boolean; executablePath?: string };
  permissionLevel: number;
  ai: { configured: boolean; provider: string | null; model: string | null };
  search: { provider: string };
  respectRobots: boolean;
  mcpHttpEnabled: boolean;
  platform: string;
  node: string;
  auth?: { mode: string };
  mcp?: { stdio: { command: string; args: string[] }; http_enabled: boolean; http_path: string | null };
}

export interface SecurityData {
  permissionLevel: number;
  levels: Array<{ risk: string; required_level: number; name: string }>;
  level_names: Record<string, string>;
  url_policy: {
    allow_localhost: boolean;
    allow_private_network: boolean;
    allowed_hosts: string[];
    respect_robots: boolean;
    fetch_timeout_ms: number;
    fetch_max_bytes: number;
  };
  limits: { max_output_chars: number; agent_default_max_steps: number; agent_default_timeout_ms: number };
  pending_approvals: Approval[];
  decided_approvals: Approval[];
  recent_audit: AuditRecord[];
}

export interface SettingsData {
  config: PublicConfigData;
  paths: Record<string, string>;
  permission_level: number;
  token_source: string;
  editable: boolean;
  note: string;
}
