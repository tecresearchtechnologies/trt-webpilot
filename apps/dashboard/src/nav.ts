export type PageId =
  | "dashboard"
  | "sessions"
  | "profiles"
  | "live"
  | "tasks"
  | "history"
  | "screenshots"
  | "searches"
  | "datasets"
  | "monitors"
  | "workflows"
  | "logs"
  | "security"
  | "settings";

export interface PageDef {
  id: PageId;
  label: string;
  group: string;
  title: string;
}

export const PAGES: PageDef[] = [
  { id: "dashboard", label: "Dashboard", group: "Overview", title: "Dashboard" },
  { id: "live", label: "Live browser activity", group: "Overview", title: "Live browser activity" },
  { id: "sessions", label: "Browser sessions", group: "Browser", title: "Browser sessions" },
  { id: "profiles", label: "Browser profiles", group: "Browser", title: "Browser profiles" },
  { id: "tasks", label: "Agent tasks", group: "Automation", title: "Agent tasks" },
  { id: "history", label: "Task history", group: "Automation", title: "Task history" },
  { id: "workflows", label: "Workflows", group: "Automation", title: "Workflows" },
  { id: "datasets", label: "Datasets", group: "Data", title: "Datasets" },
  { id: "monitors", label: "Website monitors", group: "Data", title: "Website monitors" },
  { id: "searches", label: "Search history", group: "Data", title: "Search history" },
  { id: "screenshots", label: "Screenshots & evidence", group: "Data", title: "Screenshots & evidence" },
  { id: "logs", label: "Logs", group: "System", title: "Logs" },
  { id: "security", label: "Security & permissions", group: "System", title: "Security & permissions" },
  { id: "settings", label: "Settings", group: "System", title: "Settings" },
];

const PAGE_IDS = new Set<string>(PAGES.map((page) => page.id));

export interface Route {
  page: PageId;
  params: URLSearchParams;
}

export function parseHash(hash: string): Route {
  const cleaned = hash.replace(/^#\/?/, "");
  const [rawPath, rawQuery] = cleaned.split("?", 2);
  const candidate = rawPath.split("/")[0] ?? "";
  const page = (PAGE_IDS.has(candidate) ? candidate : "dashboard") as PageId;
  return { page, params: new URLSearchParams(rawQuery ?? "") };
}

export function buildHash(page: PageId, params?: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== "") query.set(key, value);
    }
  }
  const suffix = query.toString();
  return `#/${page}${suffix ? `?${suffix}` : ""}`;
}

export type Navigate = (page: PageId, params?: Record<string, string | undefined>) => void;
