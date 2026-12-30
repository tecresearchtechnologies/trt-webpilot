import { useEffect, useState } from "react";
import { api, errorText } from "../api";
import type { Navigate } from "../nav";
import type { ProfileSummary, TaskDetail, TaskSummary } from "../types";
import {
  ApprovalCard,
  downloadText,
  ErrorBox,
  formatTime,
  Json,
  Notice,
  Section,
  StatusBadge,
  useAsync,
  usePolling,
} from "../ui";

const ACTIVE_STATUSES = new Set(["queued", "running", "awaiting_approval"]);

export function TasksPage({ params, navigate }: { params: URLSearchParams; navigate: Navigate }) {
  const selectedId = params.get("id");
  const tasks = useAsync<{ tasks: TaskSummary[] }>(() => api("/tasks?limit=100"), []);
  const profiles = useAsync<{ profiles: ProfileSummary[] }>(() => api("/profiles"), []);
  const detail = useAsync<TaskDetail | null>(
    () => (selectedId ? api<TaskDetail>(`/tasks/${encodeURIComponent(selectedId)}`) : Promise.resolve(null)),
    [selectedId],
  );

  const [goal, setGoal] = useState("");
  const [url, setUrl] = useState("");
  const [profile, setProfile] = useState("");
  const [maxSteps, setMaxSteps] = useState("30");
  const [timeoutSeconds, setTimeoutSeconds] = useState("180");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "warn" | "info"; text: string } | null>(null);

  usePolling(tasks.reload, 5000);
  usePolling(detail.reload, 2000, Boolean(selectedId));

  // When a task reaches a terminal state (or approval state), refresh the list too.
  const detailStatus = detail.data?.task.status;
  useEffect(() => {
    if (detailStatus) tasks.reload();
  }, [detailStatus, tasks.reload]);

  const startTask = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("start");
    setMessage(null);
    try {
      const steps = Number.parseInt(maxSteps, 10);
      const seconds = Number.parseInt(timeoutSeconds, 10);
      const started = await api<{ task_id: string }>("/tasks", {
        method: "POST",
        body: {
          goal: goal.trim(),
          url: url.trim() || undefined,
          profile: profile || undefined,
          max_steps: Number.isFinite(steps) && steps > 0 ? steps : undefined,
          timeout_ms: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined,
        },
      });
      setMessage({ tone: "success", text: `Task ${started.task_id} started.` });
      setGoal("");
      tasks.reload();
      navigate("tasks", { id: started.task_id });
    } catch (error) {
      setMessage({ tone: "warn", text: `Could not start task — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const cancelTask = async (id: string) => {
    setBusy(`cancel:${id}`);
    setMessage(null);
    try {
      await api(`/tasks/${encodeURIComponent(id)}/cancel`, { method: "POST" });
      setMessage({ tone: "info", text: "Cancellation requested." });
      detail.reload();
      tasks.reload();
    } catch (error) {
      setMessage({ tone: "warn", text: `Cancel failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const resumeTask = async (id: string) => {
    setBusy(`resume:${id}`);
    setMessage(null);
    try {
      await api(`/tasks/${encodeURIComponent(id)}/resume`, { method: "POST" });
      setMessage({
        tone: "info",
        text: "Task resumed. If an approval is still pending it will pause again.",
      });
      window.setTimeout(() => {
        detail.reload();
        tasks.reload();
      }, 400);
    } catch (error) {
      setMessage({ tone: "warn", text: `Resume failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const exportTask = async (id: string, format: "markdown" | "json") => {
    setBusy(`export:${format}`);
    setMessage(null);
    try {
      const result = await api<{ format: string; filePath: string; content: string }>(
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

  const selected = detail.data?.task.id === selectedId ? detail.data : null;
  const task = selected?.task;
  const result = selected?.result;
  const approval = selected?.approval;
  const steps = selected?.steps ?? [];

  return (
    <div className="stack">
      <ErrorBox error={tasks.error} />
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      <Section
        title="Start a web agent task"
        subtitle="Describe the goal in natural language. Without a configured model the deterministic planner handles open/extract/fill/search goals; with a free OpenAI-compatible or local model endpoint an LLM tool-calling agent is used. Sensitive actions pause for human approval."
      >
        <form className="stack" onSubmit={startTask}>
          <label>
            Goal
            <textarea
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              rows={3}
              required
              maxLength={4000}
              placeholder='e.g. "Open https://example.com, extract the main text" or "Go to https://example.com/signup, fill the form with name Ada Lovelace and email ada@example.com, stop before submitting"'
            />
          </label>
          <div className="form-grid">
            <label>
              Start URL (optional)
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com"
                maxLength={2048}
              />
            </label>
            <label>
              Profile (optional)
              <select value={profile} onChange={(e) => setProfile(e.target.value)}>
                <option value="">No profile (fresh agent session)</option>
                {(profiles.data?.profiles ?? []).map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.displayName || item.name} {item.open ? "(open)" : "(will open headless)"}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Max steps
              <input
                type="number"
                min={1}
                max={100}
                value={maxSteps}
                onChange={(e) => setMaxSteps(e.target.value)}
              />
            </label>
            <label>
              Timeout (seconds)
              <input
                type="number"
                min={1}
                max={1800}
                value={timeoutSeconds}
                onChange={(e) => setTimeoutSeconds(e.target.value)}
              />
            </label>
          </div>
          <div className="row gap">
            <button type="submit" className="btn btn-primary" disabled={busy === "start" || !goal.trim()}>
              {busy === "start" ? "Starting…" : "Run task"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                tasks.reload();
                if (selectedId) detail.reload();
              }}
            >
              Refresh
            </button>
          </div>
        </form>
      </Section>

      <div className="grid-2-wide">
        <Section
          title={`Tasks (${tasks.data?.tasks.length ?? 0})`}
          subtitle="Newest first. Click a task to inspect its steps and result."
        >
          {tasks.data && tasks.data.tasks.length > 0 ? (
            <table className="table">
              <thead>
                <tr>
                  <th>Goal</th>
                  <th>Status</th>
                  <th>Steps</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {tasks.data.tasks.map((item) => (
                  <tr
                    key={item.id}
                    className={`clickable ${item.id === selectedId ? "row-selected" : ""}`}
                    onClick={() => navigate("tasks", { id: item.id })}
                  >
                    <td className="wrap-cell">
                      {item.goal}
                      <div className="muted small mono">{item.id}</div>
                    </td>
                    <td>
                      <StatusBadge status={item.status} />
                    </td>
                    <td className="nowrap">
                      {item.steps_used}/{item.max_steps}
                    </td>
                    <td className="nowrap small">{formatTime(item.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="muted">No tasks yet.</div>
          )}
        </Section>

        <Section
          title={task ? `Task ${task.id}` : "Task detail"}
          subtitle={
            task
              ? `Created ${formatTime(task.created_at)} · Updated ${formatTime(task.updated_at)}`
              : "Select a task from the list."
          }
          actions={
            task ? (
              <>
                {ACTIVE_STATUSES.has(task.status) && task.status !== "awaiting_approval" ? (
                  <button
                    type="button"
                    className="btn btn-danger btn-small"
                    disabled={busy === `cancel:${task.id}`}
                    onClick={() => void cancelTask(task.id)}
                  >
                    {busy === `cancel:${task.id}` ? "Cancelling…" : "Cancel task"}
                  </button>
                ) : null}
                {ACTIVE_STATUSES.has(task.status) && task.status !== "running" ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-small"
                    disabled={busy === `resume:${task.id}`}
                    onClick={() => void resumeTask(task.id)}
                  >
                    {busy === `resume:${task.id}` ? "Resuming…" : "Resume task"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={busy === "export:markdown"}
                  onClick={() => void exportTask(task.id, "markdown")}
                >
                  Export MD
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={busy === "export:json"}
                  onClick={() => void exportTask(task.id, "json")}
                >
                  Export JSON
                </button>
              </>
            ) : null
          }
        >
          <ErrorBox error={detail.error} />
          {!task ? (
            <div className="muted">
              Select a task to see its goal, approval state, result, evidence and recorded steps.
            </div>
          ) : (
            <div className="stack">
              <div className="row gap wrap">
                <StatusBadge status={task.status} />
                <span className="muted small">
                  Steps {task.steps_used}/{task.max_steps} · Task {task.id}
                </span>
                {task.cancel_requested ? <span className="badge badge-warn">cancel requested</span> : null}
              </div>
              <div className="goal-box">{task.goal}</div>
              <div className="kv">
                <div>
                  <span className="muted">Start URL</span>
                  <span className="mono small">{task.url ?? "—"}</span>
                </div>
                <div>
                  <span className="muted">Profile</span>
                  <span>{task.profile ?? "—"}</span>
                </div>
                <div>
                  <span className="muted">Started</span>
                  <span>{formatTime(task.started_at)}</span>
                </div>
                <div>
                  <span className="muted">Finished</span>
                  <span>{formatTime(task.finished_at)}</span>
                </div>
              </div>

              {task.status === "awaiting_approval" ? (
                <Notice tone="warn">
                  This task is paused for a human decision. Review the request below and approve or deny it.
                  After approval, click <strong>Resume task</strong>; if denied, resume so the agent can adapt
                  or finish.
                </Notice>
              ) : null}
              {approval ? (
                <ApprovalCard
                  approval={approval}
                  onChanged={() => {
                    detail.reload();
                    tasks.reload();
                  }}
                />
              ) : null}

              {task.error ? <div className="alert alert-error">{task.error}</div> : null}

              {result ? (
                <>
                  <div>
                    <h3>Result summary</h3>
                    <p className="result-summary">{result.summary}</p>
                    {result.error ? (
                      <div className="alert alert-error">
                        {result.error.code}: {result.error.message}
                      </div>
                    ) : null}
                  </div>
                  <details open>
                    <summary>Structured result data</summary>
                    <Json value={result.data ?? null} />
                  </details>
                  <div>
                    <h3>Evidence ({result.evidence?.length ?? 0})</h3>
                    {result.evidence && result.evidence.length > 0 ? (
                      <div className="stack">
                        {result.evidence.map((item) => (
                          <div key={JSON.stringify(item)} className="evidence-item">
                            <div className="row gap wrap small">
                              <span className="badge">{item.type}</span>
                              <strong>{item.label ?? ""}</strong>
                              {item.url ? <span className="mono muted wrap-cell">{item.url}</span> : null}
                              <span className="muted">{formatTime(item.capturedAt)}</span>
                            </div>
                            {item.text ? <div className="evidence-text">{item.text}</div> : null}
                            {item.path ? <div className="mono small muted wrap-cell">{item.path}</div> : null}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="muted small">No evidence items were recorded for this result.</div>
                    )}
                  </div>
                </>
              ) : (
                <div className="muted small">No result recorded yet.</div>
              )}

              <div>
                <h3>Steps ({steps.length})</h3>
                {steps.length === 0 ? (
                  <div className="muted small">No steps recorded yet.</div>
                ) : (
                  <ol className="step-list">
                    {steps.map((step) => (
                      <li key={step.id}>
                        <div className="row gap wrap small">
                          <span className="muted">#{step.stepIndex + 1}</span>
                          <StatusBadge status={step.status} />
                          <strong>{step.type}</strong>
                          <span className="muted">{formatTime(step.createdAt)}</span>
                        </div>
                        <details>
                          <summary className="small muted">Action &amp; result</summary>
                          <Json value={{ action: step.action, result: step.result }} />
                        </details>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </div>
          )}
        </Section>
      </div>
    </div>
  );
}
