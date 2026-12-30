import { useState } from "react";
import { api } from "../api";
import type { LogEntry } from "../types";
import { ErrorBox, Notice, Section, StatusBadge, useAsync, usePolling } from "../ui";

const KNOWN_KEYS = new Set(["ts", "level", "logger", "component", "message"]);

function extraFields(entry: LogEntry): Record<string, unknown> | null {
  const extras: Record<string, unknown> = {};
  let found = false;
  for (const [key, value] of Object.entries(entry)) {
    if (!KNOWN_KEYS.has(key)) {
      extras[key] = value;
      found = true;
    }
  }
  return found ? extras : null;
}

export function LogsPage() {
  const logs = useAsync<{ logs: LogEntry[] }>(() => api("/logs?limit=400"), []);
  usePolling(logs.reload, 5000);
  const [level, setLevel] = useState("");
  const [filter, setFilter] = useState("");

  const entries = [...(logs.data?.logs ?? [])].reverse();
  const query = filter.trim().toLowerCase();
  const filtered = entries.filter((entry) => {
    if (level && entry.level !== level) return false;
    if (!query) return true;
    return JSON.stringify(entry).toLowerCase().includes(query);
  });

  return (
    <div className="stack">
      <ErrorBox error={logs.error} />
      <Notice tone="info">
        Structured logs from the running server (newest first, secrets redacted). Log entries are also written
        to the <code>logs/webpilot.log</code> file inside the data directory. Audit events are on the Security
        &amp; permissions page.
      </Notice>
      <Section
        title={`Runtime logs (${filtered.length} of ${entries.length})`}
        subtitle="Auto-refreshes every 5 seconds."
        actions={
          <>
            <select value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Filter by level">
              <option value="">All levels</option>
              <option value="debug">debug</option>
              <option value="info">info</option>
              <option value="warn">warn</option>
              <option value="error">error</option>
            </select>
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Search logs…"
              aria-label="Search logs"
            />
            <button type="button" className="btn btn-small" onClick={logs.reload}>
              Refresh
            </button>
          </>
        }
      >
        {filtered.length === 0 ? (
          <div className="muted">No log entries match.</div>
        ) : (
          <div className="table-scroll">
            <table className="table logs-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Level</th>
                  <th>Component</th>
                  <th>Message</th>
                  <th>Fields</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((entry) => {
                  const extras = extraFields(entry);
                  return (
                    <tr key={JSON.stringify(entry)}>
                      <td className="nowrap small mono">
                        {entry.ts ? new Date(String(entry.ts)).toLocaleTimeString() : "—"}
                      </td>
                      <td>
                        <StatusBadge status={String(entry.level ?? "info")} />
                      </td>
                      <td className="small">
                        {String(entry.logger ?? "webpilot")}
                        {entry.component ? <div className="muted">{String(entry.component)}</div> : null}
                      </td>
                      <td className="wrap-cell">{String(entry.message ?? "")}</td>
                      <td className="wrap-cell">
                        {extras ? (
                          <code className="small">{JSON.stringify(extras)}</code>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}
