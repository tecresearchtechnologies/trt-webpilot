import { useCallback, useEffect, useState } from "react";
import { errorText, hasSession, login, logout } from "./api";
import { buildHash, PAGES, parseHash, type Navigate, type Route } from "./nav";
import { DashboardPage } from "./pages/Dashboard";
import { DatasetsPage } from "./pages/Datasets";
import { HistoryPage } from "./pages/History";
import { LiveActivityPage } from "./pages/LiveActivity";
import { LogsPage } from "./pages/Logs";
import { MonitorsPage } from "./pages/Monitors";
import { ProfilesPage } from "./pages/Profiles";
import { ScreenshotsPage } from "./pages/Screenshots";
import { SearchesPage } from "./pages/Searches";
import { SecurityPage } from "./pages/Security";
import { SessionsPage } from "./pages/Sessions";
import { SettingsPage } from "./pages/Settings";
import { TasksPage } from "./pages/Tasks";
import { WorkflowsPage } from "./pages/Workflows";

type AuthState = "checking" | "anon" | "authed";

function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    if (!window.location.hash) window.location.hash = buildHash("dashboard");
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

function LoginView({ onAuthed }: { onAuthed: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(token.trim());
      setToken("");
      onAuthed();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-screen">
      <form className="login-card" onSubmit={submit}>
        <div className="brand-row">
          <span className="brand-mark">WP</span>
          <div>
            <h1>TRT WebPilot</h1>
            <div className="muted small">Universal AI browser automation &amp; web agent dashboard</div>
          </div>
        </div>
        <p className="small">
          This dashboard runs on your machine and is protected by the local API token. The token is stored in{" "}
          <code>&lt;data dir&gt;/api-token</code> (or the <code>WEBPILOT_API_TOKEN</code> environment variable when set).
        </p>
        <label>
          API token
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="Paste your local API token"
            autoComplete="off"
            autoFocus
            required
          />
        </label>
        {error ? <div className="alert alert-error">{error}</div> : null}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy || !token.trim()}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <div className="muted small login-foot">
          The token is exchanged for an HttpOnly, SameSite=Strict session cookie. It is never stored in browser storage.
          <br />
          Developed by Brijesh Nishad | Full Stack Engineer
        </div>
      </form>
    </div>
  );
}

function renderPage(route: Route, navigate: Navigate) {
  switch (route.page) {
    case "dashboard":
      return <DashboardPage navigate={navigate} />;
    case "live":
      return <LiveActivityPage navigate={navigate} />;
    case "sessions":
      return <SessionsPage />;
    case "profiles":
      return <ProfilesPage />;
    case "tasks":
      return <TasksPage params={route.params} navigate={navigate} />;
    case "history":
      return <HistoryPage navigate={navigate} />;
    case "workflows":
      return <WorkflowsPage />;
    case "datasets":
      return <DatasetsPage params={route.params} navigate={navigate} />;
    case "monitors":
      return <MonitorsPage params={route.params} navigate={navigate} />;
    case "searches":
      return <SearchesPage />;
    case "screenshots":
      return <ScreenshotsPage navigate={navigate} />;
    case "logs":
      return <LogsPage />;
    case "security":
      return <SecurityPage />;
    case "settings":
      return <SettingsPage />;
    default:
      return null;
  }
}

export function App() {
  const [auth, setAuth] = useState<AuthState>("checking");
  const route = useRoute();

  useEffect(() => {
    let alive = true;
    hasSession().then((ok) => {
      if (alive) setAuth(ok ? "authed" : "anon");
    });
    return () => {
      alive = false;
    };
  }, []);

  const navigate = useCallback<Navigate>((page, params) => {
    const target = buildHash(page, params);
    if (window.location.hash !== target) window.location.hash = target;
    window.scrollTo({ top: 0 });
  }, []);

  if (auth === "checking") {
    return <div className="login-screen muted">Checking session…</div>;
  }
  if (auth === "anon") {
    return <LoginView onAuthed={() => setAuth("authed")} />;
  }

  const current = PAGES.find((page) => page.id === route.page) ?? PAGES[0];
  const groups = Array.from(new Set(PAGES.map((page) => page.group)));

  const signOut = async () => {
    await logout();
    setAuth("anon");
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-row">
          <span className="brand-mark">WP</span>
          <div>
            <div className="brand-name">TRT WebPilot</div>
            <div className="brand-sub">Universal web agent</div>
          </div>
        </div>
        <nav className="nav">
          {groups.map((group) => (
            <div key={group} className="nav-group">
              <div className="nav-group-label">{group}</div>
              {PAGES.filter((page) => page.group === group).map((page) => (
                <a
                  key={page.id}
                  href={buildHash(page.id)}
                  className={`nav-link ${page.id === route.page ? "nav-link-active" : ""}`}
                  onClick={(event) => {
                    event.preventDefault();
                    navigate(page.id);
                  }}
                >
                  {page.label}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          Developed by Brijesh Nishad
          <br />
          Full Stack Engineer
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div>
            <h1 className="page-title">{current.title}</h1>
            <div className="muted small">Local control plane · all tools free and self-hostable</div>
          </div>
          <div className="row gap">
            <a className="btn btn-small" href="/api/health" target="_blank" rel="noreferrer">
              Health
            </a>
            <button type="button" className="btn btn-small" onClick={() => window.location.reload()}>
              Refresh
            </button>
            <button type="button" className="btn btn-small" onClick={() => void signOut()}>
              Sign out
            </button>
          </div>
        </header>
        <div className="content">{renderPage(route, navigate)}</div>
      </main>
    </div>
  );
}
