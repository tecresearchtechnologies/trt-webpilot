import { safeFetch, type SafeFetchOptions } from "@trt-services/webpilot-security";
import { WebPilotError, nowIso } from "@trt-services/webpilot-shared";
import { checkRobots } from "./robots.js";

export interface WebFetcherOptions {
  allowLocalhost: boolean;
  allowPrivateNetwork: boolean;
  allowedHosts: string[];
  respectRobots: boolean;
  timeoutMs: number;
  maxBytes: number;
  userAgent?: string;
  logger?: { warn(msg: string, fields?: Record<string, unknown>): void };
}

export interface FetchedPage {
  url: string;
  status: number;
  contentType: string;
  html: string;
  fetchedAt: string;
}

const TEXT_TYPES = [
  "text/html",
  "application/xhtml+xml",
  "text/plain",
  "application/json",
  "application/xml",
  "text/xml",
  "application/ld+json",
];

export class WebFetcher {
  constructor(private readonly options: WebFetcherOptions) {}

  private safeOptions(): SafeFetchOptions {
    return {
      allowLocalhost: this.options.allowLocalhost,
      allowPrivateNetwork: this.options.allowPrivateNetwork,
      allowedHosts: this.options.allowedHosts,
      timeoutMs: this.options.timeoutMs,
      maxBytes: this.options.maxBytes,
    };
  }

  async fetch(
    rawUrl: string,
    opts: { respectRobots?: boolean; signal?: AbortSignal } = {},
  ): Promise<FetchedPage> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new WebPilotError("URL_BLOCKED", `Invalid URL: ${rawUrl}`);
    }
    const respect = opts.respectRobots ?? this.options.respectRobots;
    if (respect) {
      const robots = await checkRobots(parsed, {
        ...this.safeOptions(),
        userAgent: this.options.userAgent ?? "trt-webpilot",
        logger: this.options.logger,
      });
      if (!robots.allowed)
        throw new WebPilotError("ROBOTS_DISALLOWED", robots.reason ?? "Blocked by robots.txt");
    }
    const response = await safeFetch(rawUrl, {
      ...this.safeOptions(),
      signal: opts.signal,
      headers: { accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5" },
    });
    if (response.status >= 400) {
      throw new WebPilotError("FETCH_ERROR", `HTTP ${response.status} while fetching ${response.url}`);
    }
    const contentType = response.contentType.split(";")[0].trim().toLowerCase();
    if (
      contentType &&
      !TEXT_TYPES.some(
        (type) => contentType === type || contentType.endsWith("+json") || contentType.endsWith("+xml"),
      )
    ) {
      throw new WebPilotError("FETCH_ERROR", `Unsupported content type: ${contentType}`);
    }
    const charsetMatch = /charset\s*=\s*["']?([\w-]+)/i.exec(response.contentType);
    let charset = charsetMatch?.[1]?.toLowerCase();
    if (!charset) {
      const head = response.body.subarray(0, 4096).toString("latin1");
      const metaCharset = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head);
      charset = metaCharset?.[1]?.toLowerCase();
    }
    let html: string;
    try {
      html = new TextDecoder(charset || "utf-8").decode(response.body);
    } catch {
      html = new TextDecoder("utf-8").decode(response.body);
    }
    return {
      url: response.url,
      status: response.status,
      contentType: contentType || "text/html",
      html,
      fetchedAt: nowIso(),
    };
  }
}
