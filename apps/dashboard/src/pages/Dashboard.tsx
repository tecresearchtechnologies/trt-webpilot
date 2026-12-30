import { api } from "../api";
import type { Navigate } from "../nav";
import type { StatusData } from "../types";
import {
  ApprovalCard,
  ErrorBox,
  formatDuration,
  formatTime,
  Section,
  StatusBadge,
  useAsync,
  usePolling,
} from "../ui";

export function DashboardPage({ navigate }: { navigate: Navigate }) {
  const status = useAsync<StatusData>(() => api<StatusData>("/status"), []);
  usePolling(status.reload, 5000);
  const data = status.data;
  const counts = data?.counts;

  return (
    <div className="stack">
      <ErrorBox error={status.error} />
      {!data || !counts ? (
        <div className="muted">Loading overview…</div>
      ) : (
        <>
          <div className="stat-grid">
            <Stat
              label="Browser sessions"
              value={counts.sessions}
              hint="Live Playwright sessions"
              onClick={() => navigate("sessions")}
            />
            <Stat
              label="Profiles"
              value={counts.profiles}
              hint="Persistent isolated logins"
              onClick={() => navigate("profiles")}
            />
            <Stat
              label="Agent tasks"
              value={counts.tasks_total}
              hint={`${counts.tasks_running} running · ${counts.tasks_completed} completed`}
              onClick={() => navigate("history")}
            />
            <Stat
              label="Awaiting approval"
              value={counts.tasks_awaiting_approval}
              hint="Paused for a human decision"
              tone={counts.tasks_awaiting_approval > 0 ? "warn" : undefined}
              onClick={() => navigate("security")}
            />
            <Stat
              label="Datasets"
              value={counts.datasets}
              hint="Structured research tables"
              onClick={() => navigate("datasets")}
            />
            <Stat
              label="Monitors"
              value={counts.monitors}
              hint="Website change watchers"
              onClick={() => navigate("monitors")}
            />
            <Stat
              label="Screenshots"
              value={counts.screenshots}
              hint="Captured evidence"
              onClick={() => navigate("screenshots")}
            />
            <Stat
              label="Searches"
              value={counts.searches}
              hint="Recent web searches"
              onClick={() => navigate("searches")}
            />
          </div>

          <div className="row gap wrap small muted">
            <span>Version {data.version}</span>
            <span>·</span>
            <span>Uptime {formatDuration(data.uptime_ms)}</span>
            <span>·</span>
            <span>
              Permission level <strong>{data.permission_level}</strong>
            </span>
            <span>·</span>
            <span>Data refreshes every 5 seconds</span>
          </div>

          <Section
            title="Human approvals"
            subtitle="Sensitive actions requested by agents or MCP clients pause here until a human decides. Agents can never approve themselves."
            actions={
              <button type="button" className="btn" onClick={status.reload}>
                Refresh
              </button>
            }
          >
            {data.pending_approvals.length === 0 ? (
              <div className="muted">No actions are waiting for approval.</div>
            ) : (
              <div className="stack">
                {data.pending_approvals.map((approval) => (
                  <ApprovalCard key={approval.id} approval={approval} onChanged={status.reload} />
                ))}
              </div>
            )}
          </Section>

          <div className="grid-2">
            <Section
              title="Recent agent tasks"
              actions={
                <button type="button" className="btn btn-small" onClick={() => navigate("tasks")}>
                  Open agent tasks
                </button>
              }
            >
              {data.recent_tasks.length === 0 ? (
                <div className="muted">No tasks yet. Start one from the Agent tasks page.</div>
              ) : (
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
                    {data.recent_tasks.map((task) => (
                      <tr
                        key={task.id}
                        className="clickable"
                        onClick={() => navigate("tasks", { id: task.id })}
                      >
                        <td className="wrap-cell">{task.goal}</td>
                        <td>
                          <StatusBadge status={task.status} />
                        </td>
                        <td>
                          {task.steps_used}/{task.max_steps}
                        </td>
                        <td className="nowrap">{formatTime(task.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Section>

            <Section
              title="Website monitors"
              actions={
                <button type="button" className="btn btn-small" onClick={() => navigate("monitors")}>
                  Manage monitors
                </button>
              }
            >
              {data.monitors.length === 0 ? (
                <div className="muted">No website monitors configured.</div>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Status</th>
                      <th>Checks</th>
                      <th>Last change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.monitors.map((monitor) => (
                      <tr key={monitor.id}>
                        <td className="wrap-cell">{monitor.name}</td>
                        <td>
                          <StatusBadge status={monitor.status} />
                        </td>
                        <td>{monitor.checksUsed}</td>
                        <td className="nowrap">{formatTime(monitor.lastChangedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Section>
          </div>

          <Section
            title="Recent audit activity"
            subtitle="Latest permission, approval and tool audit entries."
          >
            {data.recent_audit.length === 0 ? (
              <div className="muted">No audit entries yet.</div>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Outcome</th>
                    <th>Resource</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recent_audit.map((entry) => (
                    <tr key={entry.id}>
                      <td className="nowrap">{formatTime(entry.ts)}</td>
                      <td>{entry.actor}</td>
                      <td className="mono">{entry.action}</td>
                      <td>
                        <StatusBadge status={entry.outcome} />
                      </td>
                      <td className="mono small">{entry.resource ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
        </>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
  onClick,
}: {
  label: string;
  value: number;
  hint?: string;
  tone?: "warn";
  onClick?: () => void;
}) {
  return (
    <button type="button" className={`stat ${tone === "warn" ? "stat-warn" : ""}`} onClick={onClick}>
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
      {hint ? <div className="stat-hint">{hint}</div> : null}
    </button>
  );
}
