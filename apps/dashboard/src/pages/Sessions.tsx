import { useState } from "react";
import { api, errorText } from "../api";
import type { SessionSummary } from "../types";
import { ErrorBox, formatTime, Notice, Section, useAsync } from "../ui";

export function SessionsPage() {
  const sessions = useAsync<{ sessions: SessionSummary[] }>(() => api("/sessions"), []);
  const [sessionId, setSessionId] = useState("default");
  const [browser, setBrowser] = useState("chromium");
  const [headless, setHeadless] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const launch = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("launch");
    setMessage(null);
    try {
      const result = await api<{ sessionId: string; pageId: string; reused: boolean }>("/sessions", {
        method: "POST",
        body: { session_id: sessionId.trim() || undefined, browser, headless },
      });
      setMessage(
        result.reused
          ? `Session "${result.sessionId}" was already running (reused).`
          : `Launched session "${result.sessionId}" with page ${result.pageId}.`,
      );
      sessions.reload();
    } catch (error) {
      setMessage(`Launch failed — ${errorText(error)}`);
    } finally {
      setBusy(null);
    }
  };

  const close = async (id: string) => {
    if (!window.confirm(`Close browser session "${id}"? Its tabs and in-memory state will be lost.`)) return;
    setBusy(`close:${id}`);
    setMessage(null);
    try {
      await api(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
      setMessage(`Closed session "${id}".`);
      sessions.reload();
    } catch (error) {
      setMessage(`Close failed — ${errorText(error)}`);
    } finally {
      setBusy(null);
    }
  };

  const list = sessions.data?.sessions ?? [];
  return (
    <div className="stack">
      <ErrorBox error={sessions.error} />
      {message ? <Notice tone={message.includes("failed") ? "warn" : "success"}>{message}</Notice> : null}

      <Section
        title="Launch a browser session"
        subtitle="Sessions are isolated Playwright browser instances. The default session is used when tools omit session_id."
      >
        <form className="form-grid" onSubmit={launch}>
          <label>
            Session id
            <input
              value={sessionId}
              onChange={(e) => setSessionId(e.target.value)}
              placeholder="default"
              maxLength={80}
            />
          </label>
          <label>
            Browser
            <select value={browser} onChange={(e) => setBrowser(e.target.value)}>
              <option value="chromium">Chromium</option>
              <option value="firefox">Firefox (must be installed)</option>
              <option value="webkit">WebKit (must be installed)</option>
            </select>
          </label>
          <label className="checkbox-label">
            <input type="checkbox" checked={headless} onChange={(e) => setHeadless(e.target.checked)} />
            Headless (no visible window)
          </label>
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={busy === "launch"}>
              {busy === "launch" ? "Launching…" : "Launch session"}
            </button>
            <button type="button" className="btn" onClick={sessions.reload}>
              Refresh
            </button>
          </div>
        </form>
      </Section>

      <Section
        title={`Live sessions (${list.length})`}
        subtitle="Profile sessions appear as profile:<name> and are managed from the Profiles page."
      >
        {list.length === 0 ? (
          <div className="muted">No browser sessions are running.</div>
        ) : (
          <div className="stack">
            {list.map((session) => (
              <div key={session.id} className="item-card">
                <div className="row between wrap gap">
                  <div>
                    <div className="row gap wrap">
                      <strong className="mono">{session.id}</strong>
                      <span className="badge">{session.browser}</span>
                      {session.headless ? (
                        <span className="badge">headless</span>
                      ) : (
                        <span className="badge badge-warn">visible</span>
                      )}
                      {session.persistent ? <span className="badge">persistent profile</span> : null}
                      <span className="muted small">
                        {session.pages.length} page(s) · {session.contexts} context(s)
                      </span>
                    </div>
                    <div className="muted small">Created {formatTime(session.createdAt)}</div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger btn-small"
                    disabled={busy === `close:${session.id}`}
                    onClick={() => void close(session.id)}
                  >
                    {busy === `close:${session.id}` ? "Closing…" : "Close session"}
                  </button>
                </div>
                {session.pages.length > 0 ? (
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Page</th>
                        <th>Title</th>
                        <th>URL</th>
                        <th>Active</th>
                      </tr>
                    </thead>
                    <tbody>
                      {session.pages.map((page) => (
                        <tr key={page.id}>
                          <td className="mono small">{page.id}</td>
                          <td>{page.title || <span className="muted">(untitled)</span>}</td>
                          <td className="mono small wrap-cell">{page.url || "about:blank"}</td>
                          <td>{page.active ? <span className="badge badge-active">active</span> : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
