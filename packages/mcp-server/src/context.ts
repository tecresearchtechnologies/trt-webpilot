import fs from "node:fs";
import {
  type AppConfig,
  type Logger,
  type LogSink,
  createLogger,
  createMemoryLogSink,
  ensureDataDirs,
  loadConfig,
  nowIso,
} from "@trt-services/webpilot-shared";
import { UrlGuard, validateProfileName } from "@trt-services/webpilot-security";
import { Storage } from "@trt-services/webpilot-storage";
import { BrowserEngine } from "@trt-services/webpilot-browser-engine";
import { ProfileManager } from "@trt-services/webpilot-browser-profiles";
import { SearchService, type SearchProvider } from "@trt-services/webpilot-search-engine";
import {
  WebFetcher,
  extractArticle,
  extractLinks,
  extractMetadata,
  extractTables,
} from "@trt-services/webpilot-extraction-engine";
import { DatasetService } from "@trt-services/webpilot-dataset-engine";
import { MonitorService, WebhookNotifier } from "@trt-services/webpilot-monitoring-engine";
import { WorkflowService } from "@trt-services/webpilot-workflow-engine";
import {
  AgentEngine,
  type ModelProvider,
  createModelProvider,
} from "@trt-services/webpilot-agent-engine";
import { ToolRegistry } from "./registry.js";
import { createAgentTools } from "./tools/agent.js";
import { createBrowserTools } from "./tools/browser.js";
import { createDataTools } from "./tools/data.js";
import { createProfileTools } from "./tools/profiles.js";
import { createWebTools } from "./tools/web.js";

export interface RuntimeOptions {
  /** Fully resolved configuration; when omitted it is loaded from `env`. */
  config?: AppConfig;
  env?: NodeJS.ProcessEnv;
  logger?: Logger;
  /** Explicit model provider (pass null to disable AI even if configured). */
  provider?: ModelProvider | null;
  /** Custom search provider implementations keyed by provider name (tests / self-hosted). */
  searchProviders?: Record<string, SearchProvider>;
}

const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024;

function createFileSink(logFile: string): LogSink {
  return (entry) => {
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > MAX_LOG_FILE_BYTES) {
        fs.renameSync(logFile, `${logFile}.1`);
      }
      fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`, "utf8");
    } catch {
      // Log file failures must never break tool execution.
    }
  };
}

/**
 * Shared runtime wiring every TRT WebPilot entry point (MCP stdio, MCP HTTP, REST API,
 * CLI and tests) around the same storage, browser, agent and tool registry instances.
 */
export class WebPilotRuntime {
  readonly config: AppConfig;
  readonly logger: Logger;
  readonly logs: ReturnType<typeof createMemoryLogSink>;
  readonly storage: Storage;
  readonly urlGuard: UrlGuard;
  readonly browser: BrowserEngine;
  readonly profiles: ProfileManager;
  readonly search: SearchService;
  readonly fetcher: WebFetcher;
  readonly datasets: DatasetService;
  readonly monitors: MonitorService;
  readonly workflows: WorkflowService;
  readonly provider: ModelProvider | null;
  readonly registry: ToolRegistry;
  readonly agent: AgentEngine;
  readonly startedAt = nowIso();
  private closed = false;

  constructor(options: RuntimeOptions = {}) {
    this.config = options.config ?? loadConfig(options.env ?? process.env);
    ensureDataDirs(this.config);
    this.logs = createMemoryLogSink(1000);
    const sinks: LogSink[] = [this.logs.sink, createFileSink(`${this.config.paths.logs}/webpilot.log`)];
    this.logger = (options.logger ?? createLogger("webpilot", { sinks })).child({ component: "runtime" });
    this.storage = new Storage(this.config.paths.db);
    this.urlGuard = new UrlGuard({
      allowLocalhost: this.config.allowLocalhost,
      allowPrivateNetwork: this.config.allowPrivateNetwork,
      allowedHosts: this.config.allowedHosts,
    });
    this.browser = new BrowserEngine({
      config: this.config,
      urlGuard: this.urlGuard,
      logger: this.logger.child({ component: "browser" }),
    });
    this.profiles = new ProfileManager({
      engine: this.browser,
      storage: this.storage,
      config: this.config,
      logger: this.logger.child({ component: "profiles" }),
    });
    const guardOptions = {
      allowLocalhost: this.config.allowLocalhost,
      allowPrivateNetwork: this.config.allowPrivateNetwork,
      allowedHosts: this.config.allowedHosts,
    };
    this.search = new SearchService({
      provider: this.config.search.provider,
      braveApiKey: this.config.search.braveApiKey,
      tavilyApiKey: this.config.search.tavilyApiKey,
      searxngUrl: this.config.search.searxngUrl,
      guard: guardOptions,
      providers: options.searchProviders,
    });
    this.fetcher = new WebFetcher({
      ...guardOptions,
      respectRobots: this.config.respectRobots,
      timeoutMs: this.config.fetchTimeoutMs,
      maxBytes: this.config.fetchMaxBytes,
      userAgent: "trt-webpilot/0.1",
      logger: this.logger.child({ component: "fetcher" }),
    });
    this.datasets = new DatasetService({
      storage: this.storage,
      fetcher: this.fetcher,
      search: this.search,
      config: this.config,
    });
    const webhookUrl = (options.env ?? process.env).WEBPILOT_WEBHOOK_URL;
    this.monitors = new MonitorService({
      storage: this.storage,
      fetcher: this.fetcher,
      urlGuard: this.urlGuard,
      fetchOptions: {
        ...guardOptions,
        respectRobots: this.config.respectRobots,
        timeoutMs: this.config.fetchTimeoutMs,
        maxBytes: this.config.fetchMaxBytes,
        userAgent: "trt-webpilot/0.1",
        logger: this.logger.child({ component: "monitoring" }),
      },
      notifier: new WebhookNotifier(webhookUrl, this.logger.child({ component: "notifications" })),
      logger: this.logger.child({ component: "monitoring" }),
      config: this.config,
    });
    this.workflows = new WorkflowService(this.storage);
    this.provider = options.provider !== undefined ? options.provider : createModelProvider(this.config.ai);

    this.registry = new ToolRegistry(this, [
      ...createBrowserTools(this),
      ...createProfileTools(this),
      ...createWebTools(this),
      ...createAgentTools(this),
      ...createDataTools(this),
    ]);

    this.agent = new AgentEngine({
      storage: this.storage,
      browser: this.browser,
      config: this.config,
      logger: this.logger.child({ component: "agent" }),
      provider: this.provider,
      invokeTool: this.registry.invokeForAgent,
      toolDefinitions: this.registry.llmDefinitions(),
      assessRisk: this.registry.assess,
      resolveProfileSession: async (profile) => {
        const name = validateProfileName(profile);
        this.profiles.get(name);
        const sessionId = ProfileManager.sessionIdFor(name);
        if (this.browser.hasSession(sessionId)) return sessionId;
        await this.profiles.open({ name, headless: this.config.browser.headless });
        return sessionId;
      },
    });

    this.registerWorkflowExecutors();
    this.logger.info("TRT WebPilot runtime ready", {
      dataDir: this.config.dataDir,
      permissionLevel: this.config.permissionLevel,
      aiConfigured: Boolean(this.provider),
      tools: this.registry.names().length,
    });
  }

  private registerWorkflowExecutors(): void {
    this.workflows
      .register("agent", async (step) => {
        return this.agent.run({
          goal: String(step.goal ?? ""),
          url: typeof step.url === "string" ? step.url : undefined,
          max_steps: typeof step.max_steps === "number" ? step.max_steps : undefined,
        });
      })
      .register("fetch", async (step) => {
        const page = await this.fetcher.fetch(String(step.url ?? ""));
        const extract = String(step.extract ?? "article");
        if (extract === "links") return { url: page.url, links: extractLinks(page.html, page.url, 200) };
        if (extract === "tables") return { url: page.url, tables: extractTables(page.html) };
        if (extract === "metadata") return extractMetadata(page.html, page.url);
        return extractArticle(page.html, page.url);
      })
      .register("search", async (step) => {
        return this.search.search(String(step.query ?? ""), {
          limit: typeof step.limit === "number" ? step.limit : 10,
        });
      })
      .register("monitor_check", async (step) => {
        return this.monitors.check(String(step.monitor_id ?? ""));
      })
      .register("wait", async (step) => {
        const ms = Math.max(0, Math.min(Number(step.ms ?? 0) || 0, 30_000));
        await new Promise((resolve) => setTimeout(resolve, ms));
        return { waitedMs: ms };
      });
  }

  /** Start the background monitor scheduler (used by the long-running API server). */
  startBackgroundJobs(): void {
    const pollMs = Number(process.env.WEBPILOT_MONITOR_POLL_MS ?? 60_000);
    this.monitors.startScheduler(Number.isFinite(pollMs) ? pollMs : 60_000);
  }

  recentLogs(limit = 200): Record<string, unknown>[] {
    return this.logs.recent().slice(-Math.max(1, Math.min(limit, 1000)));
  }

  async shutdown(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.monitors.stopScheduler();
    try {
      await this.browser.closeAll();
    } catch (error) {
      this.logger.warn("Error closing browsers during shutdown", { error: (error as Error).message });
    }
    try {
      this.storage.close();
    } catch {
      // already closed
    }
  }
}
