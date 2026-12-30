import { useState } from "react";
import { api, errorText } from "../api";
import type { WorkflowRecord, WorkflowRun } from "../types";
import { ErrorBox, formatTime, Json, Notice, Section, StatusBadge, useAsync } from "../ui";

const EXAMPLE_STEPS = `[
  { "type": "fetch", "url": "https://example.com", "extract": "metadata" },
  { "type": "agent", "goal": "Open https://example.com and extract the main text", "max_steps": 10 }
]`;

export function WorkflowsPage() {
  const workflows = useAsync<{ workflows: WorkflowRecord[] }>(() => api("/workflows"), []);
  const runs = useAsync<{ runs: WorkflowRun[] }>(() => api("/workflow-runs?limit=50"), []);
  const [name, setName] = useState("");
  const [stepsText, setStepsText] = useState(EXAMPLE_STEPS);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "warn" | "info"; text: string } | null>(null);
  const [lastRun, setLastRun] = useState<WorkflowRun | null>(null);

  const createWorkflow = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("create");
    setMessage(null);
    try {
      let steps: unknown;
      try {
        steps = JSON.parse(stepsText);
      } catch {
        throw new Error("Steps must be valid JSON (an array of step objects)");
      }
      if (!Array.isArray(steps)) throw new Error("Steps must be a JSON array");
      const workflow = await api<WorkflowRecord>("/workflows", {
        method: "POST",
        body: { name: name.trim(), steps },
      });
      setMessage({ tone: "success", text: `Workflow "${workflow.name}" created (${workflow.id}).` });
      setName("");
      workflows.reload();
    } catch (error) {
      setMessage({ tone: "warn", text: `Create failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const runWorkflow = async (id: string) => {
    setBusy(`run:${id}`);
    setMessage(null);
    setLastRun(null);
    try {
      const run = await api<WorkflowRun>(`/workflows/${encodeURIComponent(id)}/run`, { method: "POST" });
      setLastRun(run);
      setMessage({
        tone:
          run.status === "completed" || run.status === "ok"
            ? "success"
            : run.status === "failed"
              ? "warn"
              : "info",
        text: `Workflow run finished with status "${run.status}".`,
      });
      runs.reload();
    } catch (error) {
      setMessage({ tone: "warn", text: `Run failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const list = workflows.data?.workflows ?? [];
  return (
    <div className="stack">
      <ErrorBox error={workflows.error} />
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      <Section
        title="Create a workflow"
        subtitle='Steps run sequentially: { "type": "agent", goal, url?, max_steps? }, { "type": "fetch", url, extract: "article"|"links"|"tables"|"metadata" }, { "type": "search", query, limit? }, { "type": "monitor_check", monitor_id }, { "type": "wait", ms }.'
      >
        <form className="stack" onSubmit={createWorkflow}>
          <label>
            Workflow name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Example fetch + agent workflow"
              required
              maxLength={200}
            />
          </label>
          <label>
            Steps (JSON array)
            <textarea
              value={stepsText}
              onChange={(e) => setStepsText(e.target.value)}
              rows={8}
              className="mono"
              spellCheck={false}
            />
          </label>
          <div>
            <button type="submit" className="btn btn-primary" disabled={busy === "create" || !name.trim()}>
              {busy === "create" ? "Creating…" : "Create workflow"}
            </button>
          </div>
        </form>
      </Section>

      <Section
        title={`Workflows (${list.length})`}
        subtitle="Nested agent tasks still pause for human approval; the workflow stops at the first failed step."
      >
        {list.length === 0 ? (
          <div className="muted">No workflows yet.</div>
        ) : (
          <div className="stack">
            {list.map((workflow) => (
              <div key={workflow.id} className="item-card">
                <div className="row between wrap gap">
                  <div>
                    <strong>{workflow.name}</strong> <span className="mono muted small">{workflow.id}</span>
                    <div className="muted small">Created {formatTime(workflow.createdAt)}</div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-small"
                    disabled={busy === `run:${workflow.id}`}
                    onClick={() => void runWorkflow(workflow.id)}
                  >
                    {busy === `run:${workflow.id}` ? "Running…" : "Run workflow"}
                  </button>
                </div>
                <details>
                  <summary className="small muted">Definition</summary>
                  <Json value={workflow.definition} />
                </details>
              </div>
            ))}
          </div>
        )}
      </Section>

      {lastRun ? (
        <Section title={`Latest run: ${lastRun.id}`}>
          <div className="row gap wrap">
            <StatusBadge status={lastRun.status} />
            <span className="muted small">
              Workflow {lastRun.workflowId} · started {formatTime(lastRun.createdAt)} · finished{" "}
              {formatTime(lastRun.finishedAt)}
            </span>
          </div>
          <Json value={lastRun.result} />
        </Section>
      ) : null}

      <Section
        title={`Recent workflow runs (${runs.data?.runs.length ?? 0})`}
        actions={
          <button
            type="button"
            className="btn btn-small"
            onClick={() => {
              workflows.reload();
              runs.reload();
            }}
          >
            Refresh
          </button>
        }
      >
        {runs.data && runs.data.runs.length > 0 ? (
          <table className="table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Workflow</th>
                <th>Status</th>
                <th>Created</th>
                <th>Finished</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {runs.data.runs.map((run) => (
                <tr key={run.id}>
                  <td className="mono small">{run.id}</td>
                  <td className="mono small">{run.workflowId}</td>
                  <td>
                    <StatusBadge status={run.status} />
                  </td>
                  <td className="nowrap small">{formatTime(run.createdAt)}</td>
                  <td className="nowrap small">{formatTime(run.finishedAt)}</td>
                  <td>
                    <details>
                      <summary className="small">View</summary>
                      <Json value={run.result} />
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="muted">No workflow runs yet.</div>
        )}
      </Section>
    </div>
  );
}
