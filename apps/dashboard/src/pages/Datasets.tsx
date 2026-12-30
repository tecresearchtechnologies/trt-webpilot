import { useState } from "react";
import { api, errorText } from "../api";
import type { Navigate } from "../nav";
import type { DatasetDetail, DatasetRecord } from "../types";
import { downloadText, ErrorBox, formatTime, Json, Notice, Section, StatusBadge, useAsync } from "../ui";

interface ResearchResult {
  dataset: DatasetRecord;
  rowsInserted: number;
  sources: Array<{ url: string; title: string; ok: boolean; error?: string }>;
  missingByField: Record<string, number>;
}

function splitColumns(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function cell(value: unknown) {
  if (value === null || value === undefined) return <span className="muted null-cell">null</span>;
  if (typeof value === "object") return <span className="mono small">{JSON.stringify(value)}</span>;
  return <span>{String(value)}</span>;
}

export function DatasetsPage({ params, navigate }: { params: URLSearchParams; navigate: Navigate }) {
  const selectedId = params.get("id");
  const datasets = useAsync<{ datasets: DatasetRecord[] }>(() => api("/datasets"), []);
  const detail = useAsync<DatasetDetail | null>(
    () =>
      selectedId ? api<DatasetDetail>(`/datasets/${encodeURIComponent(selectedId)}`) : Promise.resolve(null),
    [selectedId],
  );

  const [name, setName] = useState("");
  const [columns, setColumns] = useState("");
  const [description, setDescription] = useState("");

  const [query, setQuery] = useState("");
  const [researchColumns, setResearchColumns] = useState("");
  const [maxWebsites, setMaxWebsites] = useState("5");

  const [websiteUrl, setWebsiteUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "warn" | "info"; text: string } | null>(null);
  const [researchResult, setResearchResult] = useState<ResearchResult | null>(null);

  const refreshAll = () => {
    datasets.reload();
    if (selectedId) detail.reload();
  };

  const createDataset = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("create");
    setMessage(null);
    try {
      const dataset = await api<DatasetRecord>("/datasets", {
        method: "POST",
        body: {
          name: name.trim(),
          description: description.trim() || undefined,
          columns: splitColumns(columns),
        },
      });
      setMessage({
        tone: "success",
        text: `Dataset "${dataset.name}" created with columns ${dataset.columns.join(", ")}.`,
      });
      setName("");
      setDescription("");
      setColumns("");
      datasets.reload();
      navigate("datasets", { id: dataset.id });
    } catch (error) {
      setMessage({ tone: "warn", text: `Create failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const research = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("research");
    setMessage(null);
    setResearchResult(null);
    try {
      const websites = Number.parseInt(maxWebsites, 10);
      const result = await api<ResearchResult>("/datasets/research", {
        method: "POST",
        body: {
          query: query.trim(),
          columns: splitColumns(researchColumns),
          name: name.trim() || undefined,
          max_websites: Number.isFinite(websites) && websites > 0 ? Math.min(websites, 20) : undefined,
        },
      });
      setResearchResult(result);
      setMessage({
        tone: "success",
        text: `Research finished: dataset "${result.dataset.name}" now has ${result.rowsInserted} new row(s) from ${result.sources.length} source(s). Missing values are stored as null.`,
      });
      datasets.reload();
      navigate("datasets", { id: result.dataset.id });
    } catch (error) {
      setMessage({ tone: "warn", text: `Research failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const addWebsite = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedId) return;
    setBusy("add");
    setMessage(null);
    try {
      const result = await api<{ row?: unknown }>(`/datasets/${encodeURIComponent(selectedId)}/add-website`, {
        method: "POST",
        body: { url: websiteUrl.trim() },
      });
      setMessage({ tone: "success", text: "Website fetched and row added." });
      void result;
      setWebsiteUrl("");
      refreshAll();
    } catch (error) {
      setMessage({ tone: "warn", text: `Add website failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const exportDataset = async (id: string, format: "csv" | "json" | "markdown") => {
    setBusy(`export:${format}`);
    setMessage(null);
    try {
      const result = await api<{ format: string; filePath: string; content: string; rows: number }>(
        `/datasets/${encodeURIComponent(id)}/export?format=${format}`,
        { method: "GET" },
      );
      const extension = format === "markdown" ? "md" : format;
      const mime = format === "csv" ? "text/csv" : format === "json" ? "application/json" : "text/markdown";
      downloadText(`dataset-${id}.${extension}`, result.content, mime);
      setMessage({
        tone: "success",
        text: `Exported ${result.rows} row(s) as ${format} to ${result.filePath}`,
      });
    } catch (error) {
      setMessage({ tone: "warn", text: `Export failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const list = datasets.data?.datasets ?? [];
  const selected = detail.data;

  return (
    <div className="stack">
      <ErrorBox error={datasets.error} />
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      <div className="grid-2">
        <Section
          title="Create an empty dataset"
          subtitle="Define the columns; add rows by researching a query or adding individual websites."
        >
          <form className="stack" onSubmit={createDataset}>
            <label>
              Name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Browser automation tools"
                required
                maxLength={200}
              />
            </label>
            <label>
              Columns (comma separated)
              <input
                value={columns}
                onChange={(e) => setColumns(e.target.value)}
                placeholder="name, license, language, stars"
                required
              />
            </label>
            <label>
              Description (optional)
              <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} />
            </label>
            <div>
              <button
                type="submit"
                className="btn"
                disabled={busy === "create" || splitColumns(columns).length === 0}
              >
                {busy === "create" ? "Creating…" : "Create dataset"}
              </button>
            </div>
          </form>
        </Section>

        <Section
          title="Research a dataset"
          subtitle="Searches the web (DuckDuckGo by default), visits the top results, extracts the requested fields with its source URL. Values that cannot be found stay null — never fabricated."
        >
          <form className="stack" onSubmit={research}>
            <label>
              Research query
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="open source browser automation frameworks"
                required
                maxLength={300}
              />
            </label>
            <label>
              Columns (comma separated)
              <input
                value={researchColumns}
                onChange={(e) => setResearchColumns(e.target.value)}
                placeholder="name, license, pricing, description"
                required
              />
            </label>
            <label>
              Max websites to visit
              <input
                type="number"
                min={1}
                max={20}
                value={maxWebsites}
                onChange={(e) => setMaxWebsites(e.target.value)}
              />
            </label>
            <div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy === "research" || splitColumns(researchColumns).length === 0}
              >
                {busy === "research" ? "Researching (may take a minute)…" : "Research dataset"}
              </button>
            </div>
          </form>
          {researchResult ? (
            <div className="detail-box">
              <div className="small">
                <strong>{researchResult.dataset.name}</strong> · {researchResult.dataset.id}
              </div>
              <div className="small muted">Missing values per field:</div>
              <Json value={researchResult.missingByField} />
              <div className="small muted">Sources:</div>
              <ul className="plain-list small">
                {researchResult.sources.map((source) => (
                  <li key={source.url}>
                    <StatusBadge status={source.ok ? "ok" : "error"} />{" "}
                    <span className="mono wrap-cell">{source.url}</span>
                    {source.error ? <span className="muted"> — {source.error}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Section>
      </div>

      <Section
        title={`Datasets (${list.length})`}
        subtitle="Click a dataset to view its rows."
        actions={
          <button type="button" className="btn btn-small" onClick={datasets.reload}>
            Refresh
          </button>
        }
      >
        {list.length === 0 ? (
          <div className="muted">No datasets yet.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Columns</th>
                <th>Rows</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {list.map((dataset) => (
                <tr
                  key={dataset.id}
                  className={`clickable ${dataset.id === selectedId ? "row-selected" : ""}`}
                  onClick={() => navigate("datasets", { id: dataset.id })}
                >
                  <td>
                    <strong>{dataset.name}</strong>
                    <div className="muted small mono">{dataset.id}</div>
                  </td>
                  <td className="small">{dataset.columns.join(", ")}</td>
                  <td>{dataset.row_count ?? "—"}</td>
                  <td className="nowrap small">{formatTime(dataset.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      {selectedId ? (
        <Section
          title={selected ? `Dataset: ${selected.dataset.name}` : "Dataset detail"}
          subtitle={
            selected
              ? `${selected.row_count} row(s) · columns: ${selected.dataset.columns.join(", ")} · updated ${formatTime(selected.dataset.updatedAt)}${selected.dataset.description ? ` · ${selected.dataset.description}` : ""}`
              : undefined
          }
          actions={
            <>
              <button
                type="button"
                className="btn btn-small"
                disabled={busy === "export:csv"}
                onClick={() => void exportDataset(selectedId, "csv")}
              >
                Export CSV
              </button>
              <button
                type="button"
                className="btn btn-small"
                disabled={busy === "export:json"}
                onClick={() => void exportDataset(selectedId, "json")}
              >
                Export JSON
              </button>
              <button
                type="button"
                className="btn btn-small"
                disabled={busy === "export:markdown"}
                onClick={() => void exportDataset(selectedId, "markdown")}
              >
                Export Markdown
              </button>
            </>
          }
        >
          <ErrorBox error={detail.error} />
          {!selected ? (
            <div className="muted">Loading dataset…</div>
          ) : (
            <div className="stack">
              <form className="inline-form" onSubmit={addWebsite}>
                <input
                  value={websiteUrl}
                  onChange={(e) => setWebsiteUrl(e.target.value)}
                  placeholder="https://example.com/page to extract this dataset's columns from"
                  type="url"
                  required
                />
                <button type="submit" className="btn" disabled={busy === "add"}>
                  {busy === "add" ? "Extracting…" : "Add website"}
                </button>
                <button type="button" className="btn" onClick={refreshAll}>
                  Reload rows
                </button>
              </form>
              {selected.rows.length === 0 ? (
                <div className="muted">This dataset has no rows yet.</div>
              ) : (
                <div className="table-scroll">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>#</th>
                        {selected.dataset.columns.map((column) => (
                          <th key={column}>{column}</th>
                        ))}
                        <th>Source URL</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selected.rows.map((row, index) => (
                        <tr key={row.id ?? index}>
                          <td className="muted">{index + 1}</td>
                          {selected.dataset.columns.map((column) => (
                            <td key={column} className="wrap-cell">
                              {cell(row.data[column])}
                            </td>
                          ))}
                          <td className="wrap-cell mono small">
                            {row.sourceUrl ? (
                              <a href={row.sourceUrl} target="_blank" rel="noreferrer noopener">
                                {row.sourceUrl}
                              </a>
                            ) : (
                              "—"
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </Section>
      ) : null}
    </div>
  );
}
