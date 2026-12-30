import { describe, expect, it } from "vitest";
import {
  analyzeGoal,
  buildSystemPrompt,
  extractKeyValues,
  extractUrls,
  parseDirective,
  splitDirectives,
} from "@trt-services/webpilot-task-planner";
import {
  SearchService,
  parseDuckDuckGoHtml,
  type SearchProvider,
  type SearchResult,
} from "@trt-services/webpilot-search-engine";
import { workflowDefinitionSchema } from "@trt-services/webpilot-workflow-engine";

describe("task planner", () => {
  it("extracts unique URLs and strips trailing punctuation", () => {
    expect(
      extractUrls("Open https://a.example/x, then https://b.example/y. Also https://a.example/x"),
    ).toEqual(["https://a.example/x", "https://b.example/y"]);
  });

  it("extracts key: value pairs from comma/semicolon separated goals", () => {
    const kv = extractKeyValues(
      "fill form, name: Ada Lovelace, email: ada@example.com, country: United Kingdom",
    );
    expect(kv.name).toBe("Ada Lovelace");
    expect(kv.email).toBe("ada@example.com");
    expect(kv.country).toBe("United Kingdom");
  });

  it("splits directives on then/semicolon/newline", () => {
    expect(splitDirectives("open https://x.example then click Login; wait 500")).toEqual([
      "open https://x.example",
      "click Login",
      "wait 500",
    ]);
  });

  it("parses core directives", () => {
    expect(parseDirective("open https://example.com/page")).toEqual({
      action: "open",
      url: "https://example.com/page",
    });
    expect(parseDirective("open https://example.com/page in new tab")).toEqual({
      action: "new_tab",
      url: "https://example.com/page",
    });
    expect(parseDirective("click the 'Create account' button")).toEqual({
      action: "click",
      text: "Create account",
    });
    expect(parseDirective('fill "Email address" with "ada@example.com"')).toEqual({
      action: "fill",
      field: "Email address",
      value: "ada@example.com",
    });
    expect(parseDirective("wait 2 seconds")).toEqual({ action: "wait", ms: 2000 });
    expect(parseDirective("extract all links")).toEqual({ action: "extract_links" });
    expect(parseDirective("extract tables")).toEqual({ action: "extract_tables" });
    expect(parseDirective("read the page content")).toEqual({ action: "extract_text", target: undefined });
    expect(parseDirective("press Enter")).toEqual({ action: "press", key: "Enter" });
    expect(parseDirective("go back")).toEqual({ action: "back" });
    expect(parseDirective("reload the page")).toEqual({ action: "reload" });
    expect(parseDirective("do a backflip")).toEqual({ action: "unknown", text: "do a backflip" });
  });

  it("classifies goal intent", () => {
    expect(analyzeGoal("fill the signup form with name: Ada").intent).toBe("fill_form");
    expect(analyzeGoal("download the csv report").intent).toBe("download");
    expect(analyzeGoal("monitor the pricing page for changes").intent).toBe("monitor");
    expect(analyzeGoal("search the web for playwright tutorials").intent).toBe("search");
    expect(analyzeGoal("extract the pricing table from https://example.com").intent).toBe("extract_info");
    expect(analyzeGoal("open https://example.com").startUrl).toBe("https://example.com");
  });

  it("builds a security-first system prompt", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toContain("UNTRUSTED DATA");
    expect(prompt).toContain("Never ask for passwords");
    expect(prompt).toContain("require explicit human approval");
    expect(prompt).toContain("Never invent data");
  });
});

describe("search engine", () => {
  it("parses DuckDuckGo HTML results and decodes redirect URLs", () => {
    const html = `
      <div class="result">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fplaywright.dev%2Fdocs&amp;rut=abc">Playwright <b>Docs</b></a>
        <a class="result__snippet">Browser automation documentation.</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://example.com/dup">Duplicate</a>
        <a class="result__snippet">dup</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://example.com/dup">Duplicate again</a>
        <a class="result__snippet">dup</a>
      </div>
      <div class="result">
        <a class="result__a" href="javascript:alert(1)">Bad</a>
        <a class="result__snippet">bad</a>
      </div>`;
    const results = parseDuckDuckGoHtml(html, 10);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      title: "Playwright Docs",
      url: "https://playwright.dev/docs",
      position: 1,
      source: "duckduckgo",
    });
    expect(results[1].url).toBe("https://example.com/dup");
  });

  it("uses a custom injected provider and normalises/dedupes results", async () => {
    const calls: Array<{ q: string; limit?: number }> = [];
    const provider: SearchProvider = {
      name: "fixture",
      async search(query, options): Promise<SearchResult[]> {
        calls.push({ q: query, limit: options?.limit });
        return [
          { title: "One", url: "https://one.example/", snippet: "first", position: 9, source: "fixture" },
          { title: "Dup", url: "https://one.example/", snippet: "dup", position: 9, source: "fixture" },
          {
            title: "Two",
            url: "https://two.example/?token=abc123secret",
            snippet: "second",
            position: 9,
            source: "fixture",
          },
          { title: "Ftp", url: "ftp://bad.example/", snippet: "bad", position: 9, source: "fixture" },
        ];
      },
    };
    const service = new SearchService({
      provider: "fixture",
      guard: { allowLocalhost: true },
      providers: { fixture: provider },
    });
    const response = await service.search("test query", { limit: 5, provider: "fixture" });
    expect(calls).toEqual([{ q: "test query", limit: 5 }]);
    expect(response.provider).toBe("fixture");
    expect(response.results).toHaveLength(2);
    expect(response.results.map((r) => r.position)).toEqual([1, 2]);
    expect(response.results[1].url).not.toContain("abc123secret");
  });

  it("rejects unknown providers and reports missing API keys clearly", async () => {
    const service = new SearchService({
      provider: "duckduckgo",
      guard: { allowLocalhost: true },
      providers: {},
    });
    await expect(service.search("x", { provider: "nope" as never })).rejects.toThrowError(
      /not available|Unknown|unsupported/i,
    );
    await expect(service.search("x", { provider: "brave" })).rejects.toThrowError(/BRAVE_SEARCH_API_KEY/);
  });
});

describe("workflow definition schema", () => {
  it("accepts valid step types and rejects invalid definitions", () => {
    const valid = workflowDefinitionSchema.safeParse({
      name: "research flow",
      steps: [
        { type: "search", query: "playwright" },
        { type: "fetch", url: "https://example.com", extract: "links" },
        { type: "agent", goal: "extract the title", url: "https://example.com" },
        { type: "wait", ms: 10 },
      ],
    });
    expect(valid.success).toBe(true);
    const invalid = workflowDefinitionSchema.safeParse({
      name: "",
      steps: [{ type: "shell", command: "rm -rf /" }],
    });
    expect(invalid.success).toBe(false);
    const empty = workflowDefinitionSchema.safeParse({ name: "x", steps: [] });
    expect(empty.success).toBe(false);
  });
});
