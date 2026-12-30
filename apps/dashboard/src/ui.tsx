import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorText } from "./api";
import type { Approval } from "./types";

export function formatTime(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export function formatDuration(ms?: number | null): string {
  if (ms === undefined || ms === null) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  if (minutes < 60) return `${minutes}m ${rest}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function formatBytes(bytes?: number | null): string {
  if (bytes === undefined || bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function shortId(id: string, length = 22): string {
  return id.length > length ? `${id.slice(0, length)}…` : id;
}

/** Trigger a browser download of generated text content (exports, reports). */
export function downloadText(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function StatusBadge({ status }: { status: string }) {
  const key = status.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return <span className={`badge badge-${key}`}>{status.replace(/_/g, " ")}</span>;
}

export function Json({ value }: { value: unknown }) {
  if (value === undefined) return <span className="muted">—</span>;
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  } catch {
    text = String(value);
  }
  if (text === undefined) text = String(value);
  return <pre className="json">{text}</pre>;
}

export function ErrorBox({ error }: { error?: unknown }) {
  if (!error) return null;
  return <div className="alert alert-error">{errorText(error)}</div>;
}

export function Notice({
  children,
  tone = "info",
}: {
  children: React.ReactNode;
  tone?: "info" | "success" | "warn";
}) {
  return <div className={`alert alert-${tone}`}>{children}</div>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Section({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>{title}</h2>
          {subtitle ? <p className="muted small">{subtitle}</p> : null}
        </div>
        {actions ? <div className="row gap">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export interface AsyncState<T> {
  data?: T;
  error?: unknown;
  loading: boolean;
  reload: () => void;
  setData: (updater: (previous: T | undefined) => T | undefined) => void;
}

export function useAsync<T>(loader: () => Promise<T>, deps: unknown[]): AsyncState<T> {
  const [data, setDataState] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    // `tick` is the manual reload signal for this hook.
    void tick;
    let alive = true;
    setLoading(true);
    loaderRef
      .current()
      .then((result) => {
        if (!alive) return;
        setDataState(result);
        setError(undefined);
      })
      .catch((err) => {
        if (!alive) return;
        if ((err as Error)?.name === "AbortError") return;
        setError(err);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((value) => value + 1), []);
  const setData = useCallback(
    (updater: (previous: T | undefined) => T | undefined) => setDataState((prev) => updater(prev)),
    [],
  );
  return { data, error, loading, reload, setData };
}

export function usePolling(callback: () => void, intervalMs: number, enabled = true): void {
  const ref = useRef(callback);
  ref.current = callback;
  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => ref.current(), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, enabled]);
}

/** Approval card used on the Dashboard and Security pages. Decisions happen only here or via the authenticated API. */
export function ApprovalCard({ approval, onChanged }: { approval: Approval; onChanged: () => void }) {
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState<"approved" | "denied" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(undefined);

  const decide = async (decision: "approved" | "denied") => {
    setBusy(true);
    setError(undefined);
    try {
      await api(`/approvals/${encodeURIComponent(approval.id)}/decide`, {
        method: "POST",
        body: { decision, note: note.trim() || undefined },
      });
      setConfirming(null);
      setNote("");
      onChanged();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const pending = approval.status === "pending";
  return (
    <div className={`approval ${pending ? "approval-pending" : ""}`}>
      <div className="approval-main">
        <div className="row gap wrap">
          <StatusBadge status={approval.status} />
          <span className={`badge risk-${approval.risk}`}>{approval.risk} risk</span>
          <span className="mono small">{approval.tool}</span>
          <span className="muted small">{formatTime(approval.created_at)}</span>
        </div>
        <div className="approval-desc">{approval.description}</div>
        {approval.task_goal ? (
          <div className="muted small">
            Task {approval.task_id}: “{approval.task_goal}”
          </div>
        ) : null}
        {approval.decision_note ? <div className="small">Human note: {approval.decision_note}</div> : null}
        {!pending && approval.decided_at ? (
          <div className="muted small">Decided {formatTime(approval.decided_at)}</div>
        ) : null}
        <ErrorBox error={error} />
      </div>
      {pending ? (
        <div className="approval-actions">
          {confirming ? (
            <div className="confirm-box">
              <div className="small">
                {confirming === "approved"
                  ? "Approve this exact action? The agent will continue after approval."
                  : "Deny this action? The agent will be told it was denied."}
              </div>
              <textarea
                placeholder="Optional note for the audit log"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={2}
                maxLength={500}
              />
              <div className="row gap">
                <button
                  type="button"
                  className={confirming === "approved" ? "btn btn-success" : "btn btn-danger"}
                  disabled={busy}
                  onClick={() => void decide(confirming)}
                >
                  {busy ? "Working…" : confirming === "approved" ? "Confirm approval" : "Confirm denial"}
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => setConfirming(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              <button type="button" className="btn btn-success" onClick={() => setConfirming("approved")}>
                Approve
              </button>
              <button type="button" className="btn btn-danger" onClick={() => setConfirming("denied")}>
                Deny
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
