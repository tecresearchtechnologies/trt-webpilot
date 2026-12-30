import { useState } from "react";
import { api, errorText } from "../api";
import type { SearchRecord } from "../types";
import { ErrorBox, formatTime, Notice, Section, useAsync } from "../ui";

interface SearchResponse {
  query: string;
  provider: string;
  count: number;
  results: Array<{ title: string; url: string; snippet?: string }>;
}

export function SearchesPage() {
  const searches = useAsync<{ searches: SearchRecord[] }>(() => api("/searches?limit=100"), []);
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState("");
  const [limit, setLimit] = useState("10");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "warn"; text: string } | null>(null);

  const runSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const parsedLimit = Number.parseInt(limit, 10);
      const result = await api<SearchResponse>("/searches", {
        method: "POST",
        body: {
          query: query.trim(),
          provider: provider || undefined,
          limit: Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 20) : undefined,
        },
      });
      setMessage({ tone: "success", text: `Found ${result.count} result(s) via ${result.provider}.` });
      setQuery("");
      searches.reload();
    } catch (error) {
      setMessage({ tone: "warn", text: `Search failed — ${errorText(error)}` });
    } finally {
      setBusy(false);
    }
  };

  const list = searches.data?.searches ?? [];
  return (
    <div className="stack">
      <ErrorBox error={searches.error} />
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      <Section
        title="Run a web search"
        subtitle="DuckDuckGo (free, no API key) is the default provider. Brave, a self-hosted SearXNG instance or Tavily can be selected when configured."
      >
        <form className="form-grid" onSubmit={runSearch}>
          <label>
            Query
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. open source browser automation"
              required
              maxLength={500}
            />
          </label>
          <label>
            Provider
            <select value={provider} onChange={(e) => setProvider(e.target.value)}>
              <option value="">Configured default</option>
              <option value="duckduckgo">DuckDuckGo</option>
              <option value="brave">Brave Search</option>
              <option value="searxng">SearXNG</option>
              <option value="tavily">Tavily</option>
            </select>
          </label>
          <label>
            Max results
            <input type="number" min={1} max={20} value={limit} onChange={(e) => setLimit(e.target.value)} />
          </label>
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={busy || !query.trim()}>
              {busy ? "Searching…" : "Search"}
            </button>
            <button type="button" className="btn" onClick={searches.reload}>
              Refresh
            </button>
          </div>
        </form>
      </Section>

      <Section
        title={`Search history (${list.length})`}
        subtitle="Searches performed through the dashboard and the web_search MCP tool."
      >
        {list.length === 0 ? (
          <div className="muted">No searches recorded yet.</div>
        ) : (
          <div className="stack">
            {list.map((record) => (
              <div key={record.id} className="item-card">
                <div className="row gap wrap small">
                  <strong>{record.query}</strong>
                  <span className="badge">{record.provider}</span>
                  <span className="muted">
                    {record.resultCount} result(s) · {formatTime(record.createdAt)}
                  </span>
                </div>
                {record.results.length > 0 ? (
                  <ol className="result-list">
                    {record.results.slice(0, 8).map((result) => (
                      <li key={`${record.id}-${result.url}`}>
                        <a href={result.url} target="_blank" rel="noreferrer noopener">
                          {result.title || result.url}
                        </a>
                        <div className="muted small wrap-cell">{result.url}</div>
                        {result.snippet ? <div className="small">{result.snippet}</div> : null}
                      </li>
                    ))}
                  </ol>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
