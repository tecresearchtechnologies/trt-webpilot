import { api } from "../api";
import type { Navigate } from "../nav";
import type { SessionSummary, TaskDetail, TaskSummary } from "../types";
import { ErrorBox, formatTime, Json, Section, StatusBadge, useAsync, usePolling } from "../ui";

interface LiveData {
  sessions: SessionSummary[];
  tasks: TaskSummary[];
  active: TaskDetail[];
  refreshedAt: string;
}

async function loadLive(): Promise<LiveData> {
  const [sessionData, taskData] = await Promise.all([
    api<{ sessions: SessionSummary[] }>("/sessions"),
    api<{ tasks: TaskSummary[] }>("/tasks?limit=30"),
  ]);
  const activeTasks = taskData.tasks
    .filter((task) => ["running", "queued", "awaiting_approval"].includes(task.status))
    .slice(0, 5);
  const details = await Promise.all(
    activeTasks.map((task) => api<TaskDetail>(`/tasks/${encodeURIComponent(task.id)}`).catch(() => null)),
  );
  return {
    sessions: sessionData.sessions,
    tasks: taskData.tasks.slice(0, 10),
    active: details.filter((detail): detail is TaskDetail => detail !== null),
    refreshedAt: new Date().toISOString(),
  };
}

export function LiveActivityPage({ navigate }: { navigate: Navigate }) {
  const live = useAsync<LiveData>(loadLive, []);
  usePolling(live.reload, 3000);
  const data = live.data;

  return (
    <div className="stack">
      <ErrorBox error={live.error} />
      <div className="row between wrap gap">
        <div className="muted small">
          Auto-refreshes every 3 seconds{data ? ` · Last updated ${formatTime(data.refreshedAt)}` : ""}
        </div>
        <button type="button" className="btn btn-small" onClick={live.reload}>
          Refresh now
        </button>
      </div>

      {!data ? (
        <div className="muted">Loading live activity…</div>
      ) : (
        <>
          <Section
            title={`Open browser sessions (${data.sessions.length})`}
            subtitle="Pages currently open in each live Playwright session."
          >
            {data.sessions.length === 0 ? (
              <div className="muted">No browser sessions are open right now.</div>
            ) : (
              <div className="stack">
                {data.sessions.map((session) => (
                  <div key={session.id} className="item-card">
                    <div className="row gap wrap">
                      <strong className="mono">{session.id}</strong>
                      <span className="badge">{session.browser}</span>
                      {session.headless ? (
                        <span className="badge">headless</span>
                      ) : (
                        <span className="badge badge-warn">visible</span>
                      )}
                      {session.persistent ? <span className="badge">persistent</span> : null}
                    </div>
                    {session.pages.length === 0 ? (
                      <div className="muted small">No open pages.</div>
                    ) : (
                      <div className="page-list">
                        {session.pages.map((page) => (
                          <div key={page.id} className={`page-row ${page.active ? "page-active" : ""}`}>
                            <span className="mono small">{page.id}</span>
                            <span className="page-title">{page.title || "(untitled)"}</span>
                            <span className="mono small muted wrap-cell">{page.url || "about:blank"}</span>
                            {page.active ? <span className="badge badge-active">active</span> : null}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Section>

          <Section
            title={`Active agent tasks (${data.active.length})`}
            subtitle="Running, queued and awaiting-approval tasks with their recorded steps (newest first)."
          >
            {data.active.length === 0 ? (
              <div className="muted">No active agent tasks.</div>
            ) : (
              <div className="stack">
                {data.active.map((detail) => (
                  <div key={detail.task.id} className="item-card">
                    <div className="row between wrap gap">
                      <div>
                        <div className="row gap wrap">
                          <StatusBadge status={detail.task.status} />
                          <span className="mono small">{detail.task.id}</span>
                          <span className="muted small">
                            Step {detail.task.steps_used}/{detail.task.max_steps}
                          </span>
                        </div>
                        <div>{detail.task.goal}</div>
                        {detail.approval ? (
                          <div className="small">
                            Waiting for approval: <strong>{detail.approval.description}</strong> (
                            {detail.approval.risk} risk)
                          </div>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        className="btn btn-small"
                        onClick={() => navigate("tasks", { id: detail.task.id })}
                      >
                        Open
                      </button>
                    </div>
                    {detail.steps.length === 0 ? (
                      <div className="muted small">No steps recorded yet.</div>
                    ) : (
                      <ol className="step-list">
                        {[...detail.steps]
                          .reverse()
                          .slice(0, 6)
                          .map((step) => (
                            <li key={step.id}>
                              <div className="row gap wrap small">
                                <StatusBadge status={step.status} />
                                <strong>{step.type}</strong>
                                <span className="muted">{formatTime(step.createdAt)}</span>
                              </div>
                              <div className="step-detail">
                                <Json value={{ action: step.action, result: step.result }} />
                              </div>
                            </li>
                          ))}
                      </ol>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Section>

          <Section title="Recent tasks" subtitle="Latest 10 tasks regardless of status.">
            <table className="table">
              <thead>
                <tr>
                  <th>Goal</th>
                  <th>Status</th>
                  <th>Steps</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {data.tasks.map((task) => (
                  <tr key={task.id} className="clickable" onClick={() => navigate("tasks", { id: task.id })}>
                    <td className="wrap-cell">{task.goal}</td>
                    <td>
                      <StatusBadge status={task.status} />
                    </td>
                    <td>
                      {task.steps_used}/{task.max_steps}
                    </td>
                    <td className="nowrap">{formatTime(task.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
        </>
      )}
    </div>
  );
}
