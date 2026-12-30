import fs from "node:fs";
import { type AppConfig, WebPilotError, newId, truncate } from "@trt-services/webpilot-shared";
import { resolveWithin } from "@trt-services/webpilot-security";
import {
  extractArticle,
  extractFieldsFromHtml,
  type WebFetcher,
} from "@trt-services/webpilot-extraction-engine";
import type { SearchResult, SearchService } from "@trt-services/webpilot-search-engine";
import type { DatasetRecord, DatasetRowRecord, Storage } from "@trt-services/webpilot-storage";

export type DatasetFormat = "json" | "csv" | "markdown";

export interface DatasetFieldExtractorInput {
  url: string;
  title: string;
  text: string;
  fields: string[];
}

export type DatasetModelExtractor = (
  input: DatasetFieldExtractorInput,
) => Promise<Record<string, string | null>>;

export interface DatasetServiceDeps {
  storage: Storage;
  fetcher: WebFetcher;
  search: SearchService;
  config: Pick<AppConfig, "paths">;
  modelExtractor?: DatasetModelExtractor;
}

export interface ResearchResult {
  dataset: DatasetRecord;
  rowsInserted: number;
  sources: Array<{ url: string; title: string; ok: boolean; error?: string }>;
  missingByField: Record<string, number>;
}

function normalizeColumns(columns: string[]): string[] {
  const cleaned = columns.map((c) => c.trim()).filter(Boolean);
  if (cleaned.length === 0)
    throw new WebPilotError("INVALID_INPUT", "Dataset columns must contain at least one field");
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const column of cleaned) {
    const key = column.toLowerCase();
    if (seen.has(key)) throw new WebPilotError("INVALID_INPUT", `Duplicate dataset column: ${column}`);
    seen.add(key);
    unique.push(column);
  }
  return unique.slice(0, 50);
}

export class DatasetService {
  constructor(private readonly deps: DatasetServiceDeps) {}

  create(input: { name: string; description?: string; columns: string[] }): DatasetRecord {
    const name = input.name.trim();
    if (!name) throw new WebPilotError("INVALID_INPUT", "Dataset name is required");
    return this.deps.storage.createDataset({
      id: newId("ds"),
      name: name.slice(0, 200),
      description: input.description,
      columns: normalizeColumns(input.columns),
    });
  }

  get(id: string): DatasetRecord {
    const dataset = this.deps.storage.getDataset(id);
    if (!dataset) throw new WebPilotError("NOT_FOUND", `Dataset not found: ${id}`);
    return dataset;
  }

  getRows(id: string, limit = 500): DatasetRowRecord[] {
    this.get(id);
    return this.deps.storage.getDatasetRows(id, limit);
  }

  /**
   * Discover websites for a query, visit each, extract requested fields and store rows
   * with source URLs. Missing values are explicitly null — never fabricated.
   */
  async research(input: {
    query: string;
    columns: string[];
    name?: string;
    description?: string;
    maxWebsites?: number;
    provider?: string;
  }): Promise<ResearchResult> {
    const columns = normalizeColumns(input.columns);
    const maxWebsites = Math.max(1, Math.min(input.maxWebsites ?? 5, 20));
    const dataset = this.create({
      name: input.name ?? `Research: ${input.query.slice(0, 80)}`,
      description: input.description ?? `Web research for "${input.query}"`,
      columns,
    });
    const search = await this.deps.search.search(input.query, {
      limit: maxWebsites,
      provider: input.provider,
    });
    return this.collect(dataset, search.results, columns);
  }

  async addWebsite(
    datasetId: string,
    url: string,
  ): Promise<{ row: DatasetRowRecord | null; error?: string }> {
    const dataset = this.get(datasetId);
    const result = await this.extractFromUrl(url, dataset.columns);
    if (!result.ok) return { row: null, error: result.error };
    const row = this.deps.storage.addDatasetRow({ datasetId, data: result.record, sourceUrl: url });
    this.deps.storage.touchDataset(datasetId);
    return { row };
  }

  private async extractFromUrl(
    url: string,
    columns: string[],
  ): Promise<{ ok: true; record: Record<string, string | null> } | { ok: false; error: string }> {
    try {
      const page = await this.deps.fetcher.fetch(url);
      const record = extractFieldsFromHtml(page.html, page.url, columns);
      if (this.deps.modelExtractor) {
        const article = extractArticle(page.html, page.url);
        try {
          const modelResult = await this.deps.modelExtractor({
            url: page.url,
            title: article.title,
            text: truncate(article.textContent, 8000),
            fields: columns,
          });
          for (const field of columns) {
            const modelValue = modelResult[field];
            if (
              (record[field] === null || record[field] === undefined) &&
              typeof modelValue === "string" &&
              modelValue.trim()
            ) {
              record[field] = truncate(modelValue.trim(), 1000);
            } else if (modelValue === null && record[field] === undefined) {
              record[field] = null;
            }
          }
        } catch {
          // Model extraction is best-effort; heuristic results remain valid.
        }
      }
      for (const field of columns) {
        if (!(field in record)) record[field] = null;
        else if (typeof record[field] === "string") record[field] = truncate(record[field] as string, 1000);
      }
      return { ok: true, record };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }

  private async collect(
    dataset: DatasetRecord,
    results: SearchResult[],
    columns: string[],
  ): Promise<ResearchResult> {
    const sources: ResearchResult["sources"] = [];
    const missingByField: Record<string, number> = Object.fromEntries(columns.map((c) => [c, 0]));
    let rowsInserted = 0;
    for (const result of results) {
      const extracted = await this.extractFromUrl(result.url, columns);
      if (!extracted.ok) {
        sources.push({ url: result.url, title: result.title, ok: false, error: extracted.error });
        continue;
      }
      const row: Record<string, string | null> = {};
      for (const column of columns) {
        const value = extracted.record[column];
        row[column] = value ?? null;
        if (value === null || value === undefined || value === "") missingByField[column]++;
      }
      this.deps.storage.addDatasetRow({ datasetId: dataset.id, data: row, sourceUrl: result.url });
      rowsInserted++;
      sources.push({ url: result.url, title: result.title, ok: true });
    }
    this.deps.storage.touchDataset(dataset.id);
    return { dataset: this.get(dataset.id), rowsInserted, sources, missingByField };
  }

  export(
    id: string,
    format: DatasetFormat = "json",
  ): { dataset: DatasetRecord; format: DatasetFormat; filePath: string; content: string; rows: number } {
    const dataset = this.get(id);
    const rows = this.getRows(id, 100_000);
    const content = formatDataset(dataset, rows, format);
    const exportsDir = resolveWithin(this.deps.config.paths.exports, ".");
    const filePath = resolveWithin(exportsDir, `${dataset.id}.${format === "markdown" ? "md" : format}`);
    fs.writeFileSync(filePath, content, "utf8");
    return { dataset, format, filePath, content, rows: rows.length };
  }
}

export function formatDataset(
  dataset: DatasetRecord,
  rows: DatasetRowRecord[],
  format: DatasetFormat,
): string {
  if (format === "json") {
    return JSON.stringify(
      {
        id: dataset.id,
        name: dataset.name,
        description: dataset.description ?? null,
        columns: dataset.columns,
        rows: rows.map((row) => ({ ...row.data, source_url: row.sourceUrl ?? null })),
        exportedAt: new Date().toISOString(),
      },
      null,
      2,
    );
  }
  if (format === "csv") {
    const escapeCsvCell = (value: unknown): string => {
      const text = value === null || value === undefined ? "" : String(value);
      return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = [["source_url", ...dataset.columns].map(escapeCsvCell).join(",")];
    for (const row of rows) {
      lines.push(
        [row.sourceUrl ?? "", ...dataset.columns.map((c) => row.data[c])].map(escapeCsvCell).join(","),
      );
    }
    return `${lines.join("\n")}\n`;
  }
  const escapeMd = (value: unknown) =>
    (value === null || value === undefined ? "" : String(value)).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const lines = [
    `# ${dataset.name}`,
    "",
    dataset.description ?? "",
    "",
    `| Source | ${dataset.columns.map(escapeMd).join(" | ")} |`,
    `| --- | ${dataset.columns.map(() => "---").join(" | ")} |`,
  ];
  for (const row of rows) {
    lines.push(
      `| ${escapeMd(row.sourceUrl ?? "")} | ${dataset.columns.map((c) => escapeMd(row.data[c])).join(" | ")} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
