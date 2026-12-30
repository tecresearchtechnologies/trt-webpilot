import { useState } from "react";
import { api } from "../api";
import type { Navigate } from "../nav";
import type { ScreenshotRecord } from "../types";
import { ErrorBox, formatTime, Notice, Section, useAsync } from "../ui";

export function ScreenshotsPage({ navigate }: { navigate: Navigate }) {
  const shots = useAsync<{ screenshots: ScreenshotRecord[] }>(() => api("/screenshots?limit=300"), []);
  const [filter, setFilter] = useState("");
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const query = filter.trim().toLowerCase();
  const list = (shots.data?.screenshots ?? []).filter(
    (shot) =>
      !query ||
      (shot.label ?? "").toLowerCase().includes(query) ||
      (shot.taskId ?? "").toLowerCase().includes(query) ||
      shot.id.toLowerCase().includes(query),
  );

  return (
    <div className="stack">
      <ErrorBox error={shots.error} />
      <Section
        title={`Screenshots & evidence (${list.length})`}
        subtitle="PNG screenshots captured by the browser_screenshot tools and agent evidence. Files are served only through the authenticated API."
        actions={
          <>
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter by label, task or id"
              aria-label="Filter screenshots"
            />
            <button type="button" className="btn btn-small" onClick={shots.reload}>
              Refresh
            </button>
          </>
        }
      >
        {list.length === 0 ? (
          <div className="muted">
            No screenshots yet. Ask the agent to take a screenshot (for example “Open https://example.com and
            take a screenshot”) or use the browser_screenshot MCP tool.
          </div>
        ) : (
          <div className="shot-grid">
            {list.map((shot) => (
              <div key={shot.id} className="shot-card">
                {broken[shot.id] ? (
                  <Notice tone="warn">
                    Image file could not be loaded (it may have been removed from the data directory).
                  </Notice>
                ) : (
                  <a
                    href={`/api/screenshots/${encodeURIComponent(shot.id)}/file`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <img
                      src={`/api/screenshots/${encodeURIComponent(shot.id)}/file`}
                      alt={shot.label ?? shot.id}
                      loading="lazy"
                      onError={() => setBroken((prev) => ({ ...prev, [shot.id]: true }))}
                    />
                  </a>
                )}
                <div className="shot-meta">
                  <strong>{shot.label ?? "Screenshot"}</strong>
                  <div className="muted small">{formatTime(shot.createdAt)}</div>
                  <div className="muted small">
                    Session: <span className="mono">{shot.session ?? "—"}</span>
                  </div>
                  {shot.taskId ? (
                    <button
                      type="button"
                      className="link-btn small mono"
                      onClick={() => navigate("tasks", { id: shot.taskId })}
                    >
                      Task {shot.taskId}
                    </button>
                  ) : (
                    <div className="muted small">Not linked to a task</div>
                  )}
                  <div className="mono small muted wrap-cell">{shot.path}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
