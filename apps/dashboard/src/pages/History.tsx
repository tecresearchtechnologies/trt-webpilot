import { useState } from "react";
import { api, errorText } from "../api";
import type { Navigate } from "../nav";
import type { TaskSummary } from "../types";
import { downloadText, ErrorBox, formatTime, Notice, Section, StatusBadge, useAsync } from "../ui";

const STATUSES = [
  "queued",
  "running",
  "awaiting_approval",
  "completed",
  "partial",
  "blocked",
  "failed",
  "cancelled",
];

export function HistoryPage({ navigate }: { navigate: Navigate }) {
  const [status, setStatus] = useState("");
  const tasks = useAsync<{ tasks: TaskSummary[] }>(
    () => api(`/tasks?limit=200${status ? `&status=${encodeURIComponent(status)}` : ""}`),
    [status],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "warn"; text: string } | null>(null);

  const exportTask = async (id: string, format: "markdown" | "json") => {
    setBusy(`${id}:${format}`);
    setMessage(null);
    try {
      const result = await api<{ filePath: string; content: string }>(
        `/tasks/${encodeURIComponent(id)}/export?format=${format}`,
        { method: "GET" },
      );
      downloadText(
        `webpilot-${id}.${format === "json" ? "json" : "md"}`,
        result.content,
        format === "json" ? "application/json" : "text/markdown",
      );
      setMessage({ tone: "success", text: `Exported ${format} to ${result.filePath}` });
    } catch (error) {
      setMessage({ tone: "warn", text: `Export failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const list = tasks.data?.tasks ?? [];
  return (
    <div className="stack">
      <ErrorBox error={tasks.error} />
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <Section
        title={`Task history (${list.length})`}
        subtitle="Every agent task is persisted in SQLite across restarts with its steps, result and evidence."
        actions={
          <>
            <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
              <option value="">All statuses</option>
              {STATUSES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-small" onClick={tasks.reload}>
              Refresh
            </button>
          </>
        }
      >
        {list.length === 0 ? (
          <div className="muted">No tasks match this filter.</div>
        ) : (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>Created</th>
                  <th>Goal</th>
                  <th>Status</th>
                  <th>Result summary</th>
                  <th>Steps</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.map((task) => (
                  <tr key={task.id}>
                    <td className="nowrap small">{formatTime(task.created_at)}</td>
                    <td className="wrap-cell">
                      {task.goal}
                      <div className="muted small mono">{task.id}</div>
                      <div className="muted small">
                        {task.url ?? "no URL"}
                        {task.profile ? ` · profile ${task.profile}` : ""}
                      </div>
                    </td>
                    <td>
                      <StatusBadge status={task.status} />
                    </td>
                    <td className="wrap-cell small">
                      {task.summary ?? <span className="muted">—</span>}
                      {task.error ? <div className="error-text small">{task.error}</div> : null}
                    </td>
                    <td className="nowrap">
                      {task.steps_used}/{task.max_steps}
                    </td>
                    <td className="nowrap">
                      <div className="row gap">
                        <button
                          type="button"
                          className="btn btn-small"
                          onClick={() => navigate("tasks", { id: task.id })}
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          className="btn btn-small"
                          disabled={busy === `${task.id}:markdown`}
                          onClick={() => void exportTask(task.id, "markdown")}
                        >
                          MD
                        </button>
                        <button
                          type="button"
                          className="btn btn-small"
                          disabled={busy === `${task.id}:json`}
                          onClick={() => void exportTask(task.id, "json")}
                        >
                          JSON
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}
