import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type PermissionLevel = 0 | 1 | 2 | 3 | 4 | 5;
export type BrowserName = "chromium" | "firefox" | "webkit";

export interface AppConfig {
  dataDir: string;
  apiHost: string;
  apiPort: number;
  apiToken?: string;
  allowLocalhost: boolean;
  allowPrivateNetwork: boolean;
  allowedHosts: string[];
  browser: {
    name: BrowserName;
    headless: boolean;
    executablePath?: string;
    args: string[];
  };
  permissionLevel: PermissionLevel;
  ai: {
    provider?: string;
    baseUrl?: string;
    apiKey?: string;
    model?: string;
  };
  search: {
    provider: string;
    braveApiKey?: string;
    tavilyApiKey?: string;
    searxngUrl?: string;
  };
  respectRobots: boolean;
  mcpHttpEnabled: boolean;
  maxOutputChars: number;
  fetchTimeoutMs: number;
  fetchMaxBytes: number;
  agentDefaultMaxSteps: number;
  agentDefaultTimeoutMs: number;
  paths: {
    db: string;
    profiles: string;
    screenshots: string;
    downloads: string;
    uploads: string;
    exports: string;
    logs: string;
    apiToken: string;
  };
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function list(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const dataDir = path.resolve(env.WEBPILOT_DATA_DIR || path.join(process.cwd(), "data"));
  const paths = {
    db: path.join(dataDir, "webpilot.sqlite"),
    profiles: path.join(dataDir, "profiles"),
    screenshots: path.join(dataDir, "screenshots"),
    downloads: path.join(dataDir, "downloads"),
    uploads: path.join(dataDir, "uploads"),
    exports: path.join(dataDir, "exports"),
    logs: path.join(dataDir, "logs"),
    apiToken: path.join(dataDir, "api-token"),
  };
  const browserName = (env.WEBPILOT_BROWSER || "chromium").toLowerCase();
  const levelRaw = int(env.WEBPILOT_PERMISSION_LEVEL, 2);
  const permissionLevel = Math.max(0, Math.min(5, levelRaw)) as PermissionLevel;
  return {
    dataDir,
    apiHost: env.WEBPILOT_API_HOST || "127.0.0.1",
    apiPort: int(env.WEBPILOT_API_PORT, 4310),
    apiToken: env.WEBPILOT_API_TOKEN || undefined,
    allowLocalhost: bool(env.WEBPILOT_ALLOW_LOCALHOST, false),
    allowPrivateNetwork: bool(env.WEBPILOT_ALLOW_PRIVATE_NETWORK, false),
    allowedHosts: list(env.WEBPILOT_ALLOWED_HOSTS),
    browser: {
      name: (["chromium", "firefox", "webkit"].includes(browserName)
        ? browserName
        : "chromium") as BrowserName,
      headless: bool(env.WEBPILOT_HEADLESS, true),
      executablePath: env.WEBPILOT_BROWSER_EXECUTABLE || undefined,
      args: [],
    },
    permissionLevel,
    ai: {
      provider: env.WEBPILOT_AI_PROVIDER || (env.WEBPILOT_AI_BASE_URL ? "openai-compatible" : undefined),
      baseUrl: env.WEBPILOT_AI_BASE_URL || undefined,
      apiKey: env.WEBPILOT_AI_API_KEY || undefined,
      model: env.WEBPILOT_AI_MODEL || undefined,
    },
    search: {
      provider: (env.WEBPILOT_SEARCH_PROVIDER || "duckduckgo").toLowerCase(),
      braveApiKey: env.BRAVE_SEARCH_API_KEY || undefined,
      tavilyApiKey: env.TAVILY_API_KEY || undefined,
      searxngUrl: env.WEBPILOT_SEARXNG_URL || undefined,
    },
    respectRobots: bool(env.WEBPILOT_RESPECT_ROBOTS, true),
    mcpHttpEnabled: bool(env.WEBPILOT_MCP_HTTP_ENABLED, false),
    maxOutputChars: int(env.WEBPILOT_MAX_OUTPUT_CHARS, 60000),
    fetchTimeoutMs: int(env.WEBPILOT_FETCH_TIMEOUT_MS, 20000),
    fetchMaxBytes: int(env.WEBPILOT_FETCH_MAX_BYTES, 3_000_000),
    agentDefaultMaxSteps: int(env.WEBPILOT_AGENT_MAX_STEPS, 30),
    agentDefaultTimeoutMs: int(env.WEBPILOT_AGENT_TIMEOUT_MS, 180000),
    paths,
  };
}

export function ensureDataDirs(config: AppConfig): void {
  for (const dir of [
    config.dataDir,
    config.paths.profiles,
    config.paths.screenshots,
    config.paths.downloads,
    config.paths.uploads,
    config.paths.exports,
    config.paths.logs,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/** Public, secret-free view of the configuration for API/dashboard display. */
export function publicConfig(config: AppConfig) {
  return {
    dataDir: config.dataDir,
    apiHost: config.apiHost,
    apiPort: config.apiPort,
    allowLocalhost: config.allowLocalhost,
    allowPrivateNetwork: config.allowPrivateNetwork,
    allowedHosts: config.allowedHosts,
    browser: config.browser,
    permissionLevel: config.permissionLevel,
    ai: {
      configured: Boolean(config.ai.baseUrl && config.ai.model),
      provider: config.ai.provider ?? null,
      model: config.ai.model ?? null,
    },
    search: { provider: config.search.provider },
    respectRobots: config.respectRobots,
    mcpHttpEnabled: config.mcpHttpEnabled,
    platform: os.platform(),
    node: process.version,
  };
}

/** Resolve or create the local API token file. Never log the token itself. */
export function resolveApiToken(config: AppConfig): string {
  if (config.apiToken) return config.apiToken;
  ensureDataDirs(config);
  if (fs.existsSync(config.paths.apiToken)) {
    const existing = fs.readFileSync(config.paths.apiToken, "utf8").trim();
    if (existing) return existing;
  }
  const token = `${crypto.randomUUID()}-${crypto.randomUUID()}`;
  fs.writeFileSync(config.paths.apiToken, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  return token;
}
