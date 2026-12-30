import * as cheerio from "cheerio";
import { safeFetch, type UrlGuardOptions } from "@trt-services/webpilot-security";
import { WebPilotError, redactSecrets } from "@trt-services/webpilot-shared";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  position: number;
  source: string;
}

export interface SearchOptions {
  limit?: number;
  signal?: AbortSignal;
}

export interface SearchProvider {
  readonly name: string;
  search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
}

function normalizeResults(results: SearchResult[], limit: number): SearchResult[] {
  const seen = new Set<string>();
  const cleaned: SearchResult[] = [];
  for (const item of results) {
    if (!/^https?:\/\//i.test(item.url)) continue;
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    cleaned.push({
      ...item,
      title: redactSecrets(item.title).slice(0, 300),
      url: redactSecrets(item.url),
      snippet: redactSecrets(item.snippet).slice(0, 600),
      position: cleaned.length + 1,
    });
    if (cleaned.length >= limit) break;
  }
  return cleaned;
}

/** Parser for DuckDuckGo's free HTML endpoint (exported for unit tests). */
export function parseDuckDuckGoHtml(html: string, limit = 10): SearchResult[] {
  const $ = cheerio.load(html);
  const results: SearchResult[] = [];
  $(".result").each((_, element) => {
    const anchor = $(element).find("a.result__a").first();
    const rawHref = anchor.attr("href") ?? "";
    let href = rawHref;
    try {
      if (rawHref.startsWith("//")) href = new URL(`https:${rawHref}`).toString();
      const parsed = new URL(href, "https://duckduckgo.com");
      const uddg = parsed.searchParams.get("uddg");
      if (uddg) href = uddg;
    } catch {
      return;
    }
    const title = anchor.text().replace(/\s+/g, " ").trim();
    const snippet = $(element).find(".result__snippet").text().replace(/\s+/g, " ").trim();
    if (!title || !/^https?:\/\//i.test(href)) return;
    results.push({ title, url: href, snippet, position: results.length + 1, source: "duckduckgo" });
  });
  return normalizeResults(results, limit);
}

export class DuckDuckGoProvider implements SearchProvider {
  readonly name = "duckduckgo";
  constructor(private readonly guard: UrlGuardOptions) {}

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
    const limit = Math.max(1, Math.min(options.limit ?? 10, 20));
    const response = await safeFetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      ...this.guard,
      timeoutMs: 15000,
      maxBytes: 1_500_000,
      signal: options.signal,
      headers: { accept: "text/html" },
    });
    if (response.status < 200 || response.status >= 400) {
      throw new WebPilotError("SEARCH_ERROR", `DuckDuckGo returned HTTP ${response.status}`);
    }
    return parseDuckDuckGoHtml(response.body.toString("utf8"), limit);
  }
}

export class BraveSearchProvider implements SearchProvider {
  readonly name = "brave";
  constructor(
    private readonly apiKey: string | undefined,
    private readonly guard: UrlGuardOptions,
  ) {}

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
    if (!this.apiKey) throw new WebPilotError("SEARCH_ERROR", "BRAVE_SEARCH_API_KEY is not configured");
    const limit = Math.max(1, Math.min(options.limit ?? 10, 20));
    const response = await safeFetch(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`,
      {
        ...this.guard,
        timeoutMs: 15000,
        headers: { accept: "application/json", "x-subscription-token": this.apiKey },
        signal: options.signal,
      },
    );
    if (response.status !== 200)
      throw new WebPilotError("SEARCH_ERROR", `Brave Search returned HTTP ${response.status}`);
    const data = JSON.parse(response.body.toString("utf8")) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
    };
    const results = (data.web?.results ?? []).map((item, index) => ({
      title: item.title ?? "",
      url: item.url ?? "",
      snippet: (item.description ?? "").replace(/<[^>]+>/g, ""),
      position: index + 1,
      source: "brave",
    }));
    return normalizeResults(results, limit);
  }
}

export class TavilySearchProvider implements SearchProvider {
  readonly name = "tavily";
  constructor(private readonly apiKey: string | undefined) {}

  async search(_query: string, _options: SearchOptions = {}): Promise<SearchResult[]> {
    if (!this.apiKey) throw new WebPilotError("SEARCH_ERROR", "TAVILY_API_KEY is not configured");
    // The safe fetch layer is GET-only by design; Tavily's POST API is intentionally not enabled.
    throw new WebPilotError(
      "SEARCH_ERROR",
      "Tavily requires POST requests and is not enabled in this build; use duckduckgo, brave or searxng",
    );
  }
}

export class SearXNGProvider implements SearchProvider {
  readonly name = "searxng";
  constructor(
    private readonly baseUrl: string | undefined,
    private readonly guard: UrlGuardOptions,
  ) {}

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
    if (!this.baseUrl) throw new WebPilotError("SEARCH_ERROR", "WEBPILOT_SEARXNG_URL is not configured");
    const limit = Math.max(1, Math.min(options.limit ?? 10, 20));
    const base = this.baseUrl.replace(/\/$/, "");
    const response = await safeFetch(`${base}/search?q=${encodeURIComponent(query)}&format=json`, {
      ...this.guard,
      timeoutMs: 20000,
      maxBytes: 2_000_000,
      signal: options.signal,
      headers: { accept: "application/json" },
    });
    if (response.status !== 200)
      throw new WebPilotError("SEARCH_ERROR", `SearXNG returned HTTP ${response.status}`);
    const data = JSON.parse(response.body.toString("utf8")) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    const results = (data.results ?? []).map((item, index) => ({
      title: item.title ?? "",
      url: item.url ?? "",
      snippet: item.content ?? "",
      position: index + 1,
      source: "searxng",
    }));
    return normalizeResults(results, limit);
  }
}

export class SearchService {
  constructor(
    private readonly options: {
      provider: string;
      braveApiKey?: string;
      tavilyApiKey?: string;
      searxngUrl?: string;
      guard: UrlGuardOptions;
      /** Optional custom provider implementations keyed by provider name (used for tests/self-hosted providers). */
      providers?: Record<string, SearchProvider>;
    },
  ) {}

  get providerName(): string {
    return this.options.provider;
  }

  async search(
    query: string,
    options: { limit?: number; provider?: string; signal?: AbortSignal } = {},
  ): Promise<{
    query: string;
    provider: string;
    results: SearchResult[];
  }> {
    const trimmed = query.trim();
    if (!trimmed) throw new WebPilotError("INVALID_INPUT", "Search query must not be empty");
    const providerName = (options.provider ?? this.options.provider).toLowerCase();
    const custom = this.options.providers?.[providerName];
    if (custom) {
      const limit = Math.max(1, Math.min(options.limit ?? 10, 20));
      const raw = await custom.search(trimmed, { limit, signal: options.signal });
      return { query: trimmed, provider: providerName, results: normalizeResults(raw, limit) };
    }
    let provider: SearchProvider;
    switch (providerName) {
      case "duckduckgo":
        provider = new DuckDuckGoProvider(this.options.guard);
        break;
      case "brave":
        provider = new BraveSearchProvider(this.options.braveApiKey, this.options.guard);
        break;
      case "tavily":
        provider = new TavilySearchProvider(this.options.tavilyApiKey);
        break;
      case "searxng":
        provider = new SearXNGProvider(this.options.searxngUrl, this.options.guard);
        break;
      default:
        throw new WebPilotError("INVALID_INPUT", `Unknown search provider: ${providerName}`);
    }
    const results = await provider.search(trimmed, { limit: options.limit ?? 10, signal: options.signal });
    return { query: trimmed, provider: provider.name, results };
  }
}
