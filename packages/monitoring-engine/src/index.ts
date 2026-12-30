import * as cheerio from "cheerio";
import {
  type AppConfig,
  type Logger,
  WebPilotError,
  createLogger,
  newId,
  sha256,
} from "@trt-services/webpilot-shared";
import type { UrlGuard } from "@trt-services/webpilot-security";
import {
  extractArticle,
  type WebFetcher,
  type WebFetcherOptions,
} from "@trt-services/webpilot-extraction-engine";
import type { MonitorRecord, MonitorRunRecord, Storage } from "@trt-services/webpilot-storage";

export interface MonitorNotifier {
  notify(event: {
    type: "monitor_changed" | "monitor_error";
    monitor: MonitorRecord;
    diffExcerpt?: string;
    error?: string;
  }): Promise<void>;
}

export class WebhookNotifier implements MonitorNotifier {
  constructor(
    private readonly webhookUrl: string | undefined,
    private readonly logger: Logger,
  ) {}

  async notify(event: Parameters<MonitorNotifier["notify"]>[0]): Promise<void> {
    if (!this.webhookUrl) return;
    try {
      await fetch(this.webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...event, monitor: event.monitor, sentAt: new Date().toISOString() }),
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      this.logger.warn("Webhook notification failed", { error: (error as Error).message });
    }
  }
}

export interface MonitorCheckResult {
  monitorId: string;
  status: "changed" | "unchanged" | "baseline" | "error" | "paused";
  changed: boolean;
  diffExcerpt?: string;
  contentHash?: string;
  checksUsed: number;
  checkedAt: string;
  error?: string;
}

export interface MonitorServiceDeps {
  storage: Storage;
  fetcher: WebFetcher;
  urlGuard: UrlGuard;
  fetchOptions: WebFetcherOptions;
  notifier?: MonitorNotifier;
  logger?: Logger;
  config?: Pick<AppConfig, "respectRobots">;
}

function normalizeText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function contentDiffExcerpt(previous: string, current: string, maxChars = 1500): string {
  const prevLines = previous.split("\n");
  const currLines = current.split("\n");
  const removed: string[] = [];
  const added: string[] = [];
  const max = Math.max(prevLines.length, currLines.length);
  for (let i = 0; i < max; i++) {
    if (prevLines[i] === currLines[i]) continue;
    if (prevLines[i] !== undefined && removed.length < 10) removed.push(`- ${prevLines[i].slice(0, 200)}`);
    if (currLines[i] !== undefined && added.length < 10) added.push(`+ ${currLines[i].slice(0, 200)}`);
  }
  return normalizeText([...removed, ...added].join("\n")).slice(0, maxChars);
}

export class MonitorService {
  private readonly logger: Logger;
  private timer?: NodeJS.Timeout;
  private polling = false;

  constructor(private readonly deps: MonitorServiceDeps) {
    this.logger = (deps.logger ?? createLogger("monitoring")).child({ component: "monitoring" });
  }

  async create(input: {
    name: string;
    url: string;
    selector?: string;
    interval_seconds?: number;
    max_checks?: number;
  }): Promise<{ monitor: MonitorRecord; baselineHash: string; baselineTextPreview: string }> {
    const name = input.name.trim();
    if (!name) throw new WebPilotError("INVALID_INPUT", "Monitor name is required");
    await this.deps.urlGuard.assertAllowed(input.url);
    const intervalSeconds = Math.max(5, Math.min(input.interval_seconds ?? 3600, 604800));
    const maxChecks =
      input.max_checks !== undefined ? Math.max(1, Math.min(input.max_checks, 100000)) : undefined;
    const monitor = this.deps.storage.createMonitor({
      id: newId("mon"),
      name: name.slice(0, 200),
      url: input.url,
      selector: input.selector,
      intervalSeconds,
      maxChecks,
    });
    const baseline = await this.fetchContent(monitor);
    this.deps.storage.updateMonitor(monitor.id, {
      baselineHash: baseline.hash,
      baselineText: baseline.text,
      lastCheckedAt: new Date().toISOString(),
      checksUsed: 0,
    });
    this.deps.storage.addMonitorRun({
      monitorId: monitor.id,
      status: "ok",
      changed: false,
      contentHash: baseline.hash,
    });
    return {
      monitor: this.get(monitor.id),
      baselineHash: baseline.hash,
      baselineTextPreview: baseline.text.slice(0, 300),
    };
  }

  get(id: string): MonitorRecord {
    const monitor = this.deps.storage.getMonitor(id);
    if (!monitor) throw new WebPilotError("NOT_FOUND", `Monitor not found: ${id}`);
    return monitor;
  }

  list(): MonitorRecord[] {
    return this.deps.storage.listMonitors();
  }

  runs(id: string, limit = 50): MonitorRunRecord[] {
    this.get(id);
    return this.deps.storage.getMonitorRuns(id, limit);
  }

  async check(id: string): Promise<MonitorCheckResult> {
    const monitor = this.get(id);
    const checkedAt = new Date().toISOString();
    if (monitor.status === "paused") {
      return { monitorId: id, status: "paused", changed: false, checksUsed: monitor.checksUsed, checkedAt };
    }
    if (monitor.maxChecks !== undefined && monitor.checksUsed >= monitor.maxChecks) {
      this.deps.storage.updateMonitor(id, { status: "paused" });
      throw new WebPilotError(
        "LIMIT_REACHED",
        `Monitor ${id} reached its max_checks limit (${monitor.maxChecks})`,
      );
    }
    const checksUsed = monitor.checksUsed + 1;
    try {
      const content = await this.fetchContent(monitor);
      const firstBaseline = !monitor.baselineHash;
      const changed = !firstBaseline && content.hash !== monitor.baselineHash;
      let diffExcerpt: string | undefined;
      if (changed) diffExcerpt = contentDiffExcerpt(monitor.baselineText ?? "", content.text);
      const reachedLimit = monitor.maxChecks !== undefined && checksUsed >= monitor.maxChecks;
      this.deps.storage.updateMonitor(id, {
        checksUsed,
        baselineHash: content.hash,
        baselineText: content.text,
        lastCheckedAt: checkedAt,
        ...(changed ? { lastChangedAt: checkedAt } : {}),
        failureCount: 0,
        ...(firstBaseline || changed ? {} : {}),
        ...(reachedLimit ? { status: "paused" as const } : {}),
      });
      this.deps.storage.addMonitorRun({
        monitorId: id,
        status: changed ? "changed" : "ok",
        changed,
        diffExcerpt,
        contentHash: content.hash,
      });
      if (changed && this.deps.notifier) {
        await this.deps.notifier
          .notify({ type: "monitor_changed", monitor: this.get(id), diffExcerpt })
          .catch(() => undefined);
      }
      return {
        monitorId: id,
        status: firstBaseline ? "baseline" : changed ? "changed" : "unchanged",
        changed,
        diffExcerpt,
        contentHash: content.hash,
        checksUsed,
        checkedAt,
      };
    } catch (error) {
      const message = (error as Error).message;
      this.deps.storage.updateMonitor(id, {
        checksUsed,
        lastCheckedAt: checkedAt,
        failureCount: monitor.failureCount + 1,
        ...(monitor.maxChecks !== undefined && checksUsed >= monitor.maxChecks
          ? { status: "paused" as const }
          : {}),
      });
      this.deps.storage.addMonitorRun({ monitorId: id, status: "error", changed: false, error: message });
      if (this.deps.notifier) {
        await this.deps.notifier
          .notify({ type: "monitor_error", monitor: this.get(id), error: message })
          .catch(() => undefined);
      }
      return { monitorId: id, status: "error", changed: false, checksUsed, checkedAt, error: message };
    }
  }

  pause(id: string): MonitorRecord {
    this.get(id);
    this.deps.storage.updateMonitor(id, { status: "paused" });
    return this.get(id);
  }

  resume(id: string): MonitorRecord {
    const monitor = this.get(id);
    if (monitor.maxChecks !== undefined && monitor.checksUsed >= monitor.maxChecks) {
      throw new WebPilotError("LIMIT_REACHED", `Monitor ${id} has exhausted its max_checks limit`);
    }
    this.deps.storage.updateMonitor(id, { status: "active" });
    return this.get(id);
  }

  /** In-process scheduler for due active monitors; bounded by poll interval and max_checks. */
  startScheduler(pollMs = 60000): void {
    if (this.timer) return;
    const effective = Math.max(5000, pollMs);
    this.timer = setInterval(() => {
      void this.runDueChecks();
    }, effective);
    this.timer.unref?.();
  }

  stopScheduler(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async runDueChecks(): Promise<MonitorCheckResult[]> {
    if (this.polling) return [];
    this.polling = true;
    const results: MonitorCheckResult[] = [];
    try {
      for (const monitor of this.list()) {
        if (monitor.status !== "active") continue;
        const last = monitor.lastCheckedAt ? Date.parse(monitor.lastCheckedAt) : 0;
        if (Date.now() - last < monitor.intervalSeconds * 1000) continue;
        try {
          results.push(await this.check(monitor.id));
        } catch (error) {
          this.logger.warn("Scheduled monitor check failed", {
            monitorId: monitor.id,
            error: (error as Error).message,
          });
        }
      }
    } finally {
      this.polling = false;
    }
    return results;
  }

  private async fetchContent(monitor: MonitorRecord): Promise<{ text: string; hash: string }> {
    const page = await this.deps.fetcher.fetch(monitor.url);
    let text: string;
    if (monitor.selector) {
      const $ = cheerio.load(page.html);
      text = normalizeText($(monitor.selector).first().text());
      if (!text)
        throw new WebPilotError("FETCH_ERROR", `Selector did not match any content: ${monitor.selector}`);
    } else {
      const article = extractArticle(page.html, page.url);
      text = normalizeText(article.textContent || "");
    }
    return { text: text.slice(0, 50_000), hash: sha256(text) };
  }
}
