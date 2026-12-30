import { useState } from "react";
import { api, errorText } from "../api";
import type { Navigate } from "../nav";
import type { MonitorRecord, MonitorRun } from "../types";
import { ErrorBox, formatTime, Notice, Section, StatusBadge, useAsync, usePolling } from "../ui";

interface CheckResult {
  monitorId: string;
  status: string;
  changed: boolean;
  diffExcerpt?: string;
  checksUsed: number;
  checkedAt: string;
  error?: string;
}

export function MonitorsPage({ params, navigate }: { params: URLSearchParams; navigate: Navigate }) {
  const selectedId = params.get("id");
  const monitors = useAsync<{ monitors: MonitorRecord[] }>(() => api("/monitors"), []);
  const detail = useAsync<{ monitor: MonitorRecord; runs: MonitorRun[] } | null>(
    () => (selectedId ? api(`/monitors/${encodeURIComponent(selectedId)}`) : Promise.resolve(null)),
    [selectedId],
  );
  usePolling(monitors.reload, 10000);
  usePolling(detail.reload, 5000, Boolean(selectedId));

  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [selector, setSelector] = useState("");
  const [intervalSeconds, setIntervalSeconds] = useState("3600");
  const [maxChecks, setMaxChecks] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "warn" | "info"; text: string } | null>(null);
  const [lastCheck, setLastCheck] = useState<CheckResult | null>(null);

  const refreshAll = () => {
    monitors.reload();
    if (selectedId) detail.reload();
  };

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("create");
    setMessage(null);
    try {
      const interval = Number.parseInt(intervalSeconds, 10);
      const max = Number.parseInt(maxChecks, 10);
      const monitor = await api<MonitorRecord>("/monitors", {
        method: "POST",
        body: {
          name: name.trim(),
          url: url.trim(),
          selector: selector.trim() || undefined,
          interval_seconds: Number.isFinite(interval) && interval > 0 ? interval : undefined,
          max_checks: Number.isFinite(max) && max > 0 ? max : undefined,
        },
      });
      setMessage({ tone: "success", text: `Monitor "${monitor.name}" created with its baseline snapshot.` });
      setName("");
      setUrl("");
      setSelector("");
      setMaxChecks("");
      monitors.reload();
      navigate("monitors", { id: monitor.id });
    } catch (error) {
      setMessage({ tone: "warn", text: `Create failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const runAction = async (id: string, action: "check" | "pause" | "resume") => {
    setBusy(`${action}:${id}`);
    setMessage(null);
    if (action === "check") setLastCheck(null);
    try {
      const result = await api<CheckResult | MonitorRecord>(`/monitors/${encodeURIComponent(id)}/${action}`, {
        method: "POST",
      });
      if (action === "check") {
        const check = result as CheckResult;
        setLastCheck(check);
        setMessage({
          tone: check.status === "error" ? "warn" : "success",
          text: `Check finished: ${check.status}${check.changed ? " (content changed)" : ""}${check.error ? ` — ${check.error}` : ""}`,
        });
      } else {
        setMessage({ tone: "success", text: `Monitor ${action === "pause" ? "paused" : "resumed"}.` });
      }
      refreshAll();
    } catch (error) {
      setMessage({ tone: "warn", text: `${action} failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const list = monitors.data?.monitors ?? [];
  return (
    <div className="stack">
      <ErrorBox error={monitors.error} />
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      <Section
        title="Create a website monitor"
        subtitle="Fetches the page (or a CSS selector's text), stores a baseline, and compares later checks. Requests respect robots.txt and the URL/SSRF policy."
      >
        <form className="form-grid" onSubmit={create}>
          <label>
            Name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Pricing page"
              required
              maxLength={200}
            />
          </label>
          <label>
            URL
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              type="url"
              placeholder="https://example.com/pricing"
              required
            />
          </label>
          <label>
            CSS selector (optional)
            <input
              value={selector}
              onChange={(e) => setSelector(e.target.value)}
              placeholder=".pricing-table"
              maxLength={500}
            />
          </label>
          <label>
            Interval (seconds)
            <input
              type="number"
              min={5}
              max={604800}
              value={intervalSeconds}
              onChange={(e) => setIntervalSeconds(e.target.value)}
            />
          </label>
          <label>
            Max checks (optional)
            <input
              type="number"
              min={1}
              value={maxChecks}
              onChange={(e) => setMaxChecks(e.target.value)}
              placeholder="unlimited"
            />
          </label>
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={busy === "create"}>
              {busy === "create" ? "Creating baseline…" : "Create monitor"}
            </button>
            <button type="button" className="btn" onClick={refreshAll}>
              Refresh
            </button>
          </div>
        </form>
      </Section>

      <Section
        title={`Monitors (${list.length})`}
        subtitle="Click a monitor to see its details and check history."
      >
        {list.length === 0 ? (
          <div className="muted">No website monitors yet.</div>
        ) : (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>URL</th>
                  <th>Status</th>
                  <th>Checks</th>
                  <th>Last checked</th>
                  <th>Last changed</th>
                  <th>Failures</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.map((monitor) => (
                  <tr key={monitor.id} className={monitor.id === selectedId ? "row-selected" : ""}>
                    <td>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => navigate("monitors", { id: monitor.id })}
                      >
                        <strong>{monitor.name}</strong>
                      </button>
                      <div className="muted small mono">{monitor.id}</div>
                    </td>
                    <td className="wrap-cell mono small">{monitor.url}</td>
                    <td>
                      <StatusBadge status={monitor.status} />
                    </td>
                    <td className="nowrap">
                      {monitor.checksUsed}
                      {monitor.maxChecks ? ` / ${monitor.maxChecks}` : ""}
                      <div className="muted small">every {monitor.intervalSeconds}s</div>
                    </td>
                    <td className="nowrap small">{formatTime(monitor.lastCheckedAt)}</td>
                    <td className="nowrap small">{formatTime(monitor.lastChangedAt)}</td>
                    <td>{monitor.failureCount}</td>
                    <td className="nowrap">
                      <div className="row gap">
                        <button
                          type="button"
                          className="btn btn-small"
                          disabled={busy === `check:${monitor.id}`}
                          onClick={() => void runAction(monitor.id, "check")}
                        >
                          {busy === `check:${monitor.id}` ? "Checking…" : "Check now"}
                        </button>
                        {monitor.status === "active" ? (
                          <button
                            type="button"
                            className="btn btn-small"
                            disabled={busy === `pause:${monitor.id}`}
                            onClick={() => void runAction(monitor.id, "pause")}
                          >
                            Pause
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-small btn-primary"
                            disabled={busy === `resume:${monitor.id}`}
                            onClick={() => void runAction(monitor.id, "resume")}
                          >
                            Resume
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {lastCheck ? (
        <Section title="Latest check result">
          <div className="row gap wrap">
            <StatusBadge status={lastCheck.status} />
            <span className="muted small">{formatTime(lastCheck.checkedAt)}</span>
            <span className="muted small">checks used: {lastCheck.checksUsed}</span>
          </div>
          {lastCheck.diffExcerpt ? <pre className="json">{lastCheck.diffExcerpt}</pre> : null}
          {lastCheck.error ? <div className="alert alert-error">{lastCheck.error}</div> : null}
        </Section>
      ) : null}

      {selectedId ? (
        <Section
          title={detail.data ? `Monitor: ${detail.data.monitor.name}` : "Monitor detail"}
          subtitle={
            detail.data
              ? `${detail.data.monitor.url}${detail.data.monitor.selector ? ` · selector ${detail.data.monitor.selector}` : ""}`
              : undefined
          }
        >
          <ErrorBox error={detail.error} />
          {!detail.data ? (
            <div className="muted">Loading monitor…</div>
          ) : (
            <div className="stack">
              <div className="kv">
                <div>
                  <span className="muted">Status</span>
                  <span>
                    <StatusBadge status={detail.data.monitor.status} />
                  </span>
                </div>
                <div>
                  <span className="muted">Interval</span>
                  <span>{detail.data.monitor.intervalSeconds}s</span>
                </div>
                <div>
                  <span className="muted">Created</span>
                  <span>{formatTime(detail.data.monitor.createdAt)}</span>
                </div>
                <div>
                  <span className="muted">Last changed</span>
                  <span>{formatTime(detail.data.monitor.lastChangedAt)}</span>
                </div>
              </div>
              {detail.data.monitor.baselineText ? (
                <details>
                  <summary>Baseline content snapshot</summary>
                  <pre className="json">{detail.data.monitor.baselineText}</pre>
                </details>
              ) : null}
              <h3>Check history ({detail.data.runs.length})</h3>
              {detail.data.runs.length === 0 ? (
                <div className="muted">No checks recorded yet.</div>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Checked</th>
                      <th>Status</th>
                      <th>Changed</th>
                      <th>Diff excerpt / error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.data.runs.map((run) => (
                      <tr key={run.id}>
                        <td className="nowrap small">{formatTime(run.checkedAt)}</td>
                        <td>
                          <StatusBadge status={run.status} />
                        </td>
                        <td>{run.changed ? "yes" : "no"}</td>
                        <td className="wrap-cell">
                          {run.error ? <span className="error-text small">{run.error}</span> : null}
                          {run.diffExcerpt ? <pre className="json">{run.diffExcerpt}</pre> : null}
                          {!run.error && !run.diffExcerpt ? <span className="muted">—</span> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </Section>
      ) : null}
    </div>
  );
}
