import { api } from "../api";
import type { SecurityData } from "../types";
import {
  ApprovalCard,
  ErrorBox,
  formatTime,
  Notice,
  Section,
  StatusBadge,
  useAsync,
  usePolling,
} from "../ui";

const LEVEL_DESCRIPTIONS: Record<number, string> = {
  0: "Read-only inspection: snapshots, text, screenshots, search and fetch.",
  1: "Navigation and inspection: open URLs and move around pages.",
  2: "Form interaction without submission: type, fill, select, check, scroll, hover. Default level.",
  3: "Approved form submission: clicking submit buttons or pressing Enter in a form requires explicit human approval.",
  4: "Approved account modification: account, password or billing changes require explicit human approval.",
  5: "Approved restricted / destructive operations: irreversible actions such as deleting a profile require explicit human approval.",
};

export function SecurityPage() {
  const security = useAsync<SecurityData>(() => api("/security"), []);
  usePolling(security.reload, 5000);
  const data = security.data;

  return (
    <div className="stack">
      <ErrorBox error={security.error} />
      {!data ? (
        <div className="muted">Loading security settings…</div>
      ) : (
        <>
          <Notice tone="info">
            Current permission level: <strong>{data.permissionLevel}</strong> —{" "}
            <strong>{data.level_names[String(data.permissionLevel)] ?? "unknown"}</strong>. Sensitive actions
            do not execute automatically: they create an approval request that pauses the task until a human
            approves or denies it here (or via the authenticated API). Agents and MCP callers cannot approve
            their own requests. Change the level with the <code>WEBPILOT_PERMISSION_LEVEL</code> environment
            variable and restart.
          </Notice>

          <Section
            title="Permission levels"
            subtitle="Risk is classified per action from the tool, element role and visible label."
          >
            <table className="table">
              <thead>
                <tr>
                  <th>Level</th>
                  <th>Name</th>
                  <th>What it allows</th>
                </tr>
              </thead>
              <tbody>
                {[0, 1, 2, 3, 4, 5].map((level) => (
                  <tr key={level} className={level === data.permissionLevel ? "row-selected" : ""}>
                    <td>
                      <strong>{level}</strong>
                      {level === data.permissionLevel ? (
                        <span className="badge badge-active"> current</span>
                      ) : null}
                    </td>
                    <td className="mono small">{data.level_names[String(level)] ?? "—"}</td>
                    <td className="wrap-cell">{LEVEL_DESCRIPTIONS[level]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <h3>Risk requirements</h3>
            <table className="table">
              <thead>
                <tr>
                  <th>Risk</th>
                  <th>Required level</th>
                  <th>Behaviour</th>
                </tr>
              </thead>
              <tbody>
                {data.levels.map((item) => (
                  <tr key={item.risk}>
                    <td>
                      <span className={`badge risk-${item.risk}`}>{item.risk}</span>
                    </td>
                    <td>
                      {item.required_level} · <span className="mono small">{item.name}</span>
                    </td>
                    <td className="wrap-cell">
                      {item.required_level > data.permissionLevel
                        ? "Denied at the current permission level"
                        : item.required_level >= 3
                          ? "Allowed only with explicit human approval (single-use, bound to the exact action)"
                          : "Allowed automatically"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <Section
            title={`Pending approvals (${data.pending_approvals.length})`}
            subtitle="Review the exact action, then approve or deny. Approvals are single-use and bound to the action fingerprint."
          >
            {data.pending_approvals.length === 0 ? (
              <div className="muted">Nothing is waiting for human approval.</div>
            ) : (
              <div className="stack">
                {data.pending_approvals.map((approval) => (
                  <ApprovalCard key={approval.id} approval={approval} onChanged={security.reload} />
                ))}
              </div>
            )}
          </Section>

          <Section title="URL, network and resource policy">
            <div className="kv">
              <div>
                <span className="muted">Allow localhost / loopback</span>
                <span>{data.url_policy.allow_localhost ? "allowed" : "blocked"}</span>
              </div>
              <div>
                <span className="muted">Allow private networks</span>
                <span>{data.url_policy.allow_private_network ? "allowed" : "blocked"}</span>
              </div>
              <div>
                <span className="muted">Allowed hosts override</span>
                <span className="mono small">
                  {data.url_policy.allowed_hosts.length ? data.url_policy.allowed_hosts.join(", ") : "—"}
                </span>
              </div>
              <div>
                <span className="muted">Respect robots.txt</span>
                <span>{data.url_policy.respect_robots ? "yes" : "no"}</span>
              </div>
              <div>
                <span className="muted">Fetch timeout / size limit</span>
                <span>
                  {data.url_policy.fetch_timeout_ms} ms / {Math.round(data.url_policy.fetch_max_bytes / 1024)}{" "}
                  KB
                </span>
              </div>
              <div>
                <span className="muted">Output limit</span>
                <span>{data.limits.max_output_chars} chars</span>
              </div>
              <div>
                <span className="muted">Agent budget defaults</span>
                <span>
                  {data.limits.agent_default_max_steps} steps /{" "}
                  {Math.round(data.limits.agent_default_timeout_ms / 1000)} s
                </span>
              </div>
            </div>
            <p className="muted small">
              DNS is resolved for every URL and private, loopback, link-local, multicast and cloud-metadata
              addresses are blocked by default. File uploads and downloads are restricted to the approved data
              directories. Secrets are redacted from logs, step records and tool output.
            </p>
          </Section>

          <Section title={`Decided approvals (${data.decided_approvals.length})`}>
            {data.decided_approvals.length === 0 ? (
              <div className="muted">No decided approvals yet.</div>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Decided</th>
                    <th>Status</th>
                    <th>Risk</th>
                    <th>Tool</th>
                    <th>Description</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {data.decided_approvals.map((approval) => (
                    <tr key={approval.id}>
                      <td className="nowrap small">{formatTime(approval.decided_at)}</td>
                      <td>
                        <StatusBadge status={approval.status} />
                      </td>
                      <td>
                        <span className={`badge risk-${approval.risk}`}>{approval.risk}</span>
                      </td>
                      <td className="mono small">{approval.tool}</td>
                      <td className="wrap-cell">{approval.description}</td>
                      <td className="wrap-cell small">{approval.decision_note ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>

          <Section
            title={`Audit log (latest ${data.recent_audit.length})`}
            subtitle="Every tool call, policy decision, approval and profile deletion is recorded."
          >
            {data.recent_audit.length === 0 ? (
              <div className="muted">No audit entries yet.</div>
            ) : (
              <div className="table-scroll">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Actor</th>
                      <th>Action</th>
                      <th>Outcome</th>
                      <th>Resource</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recent_audit.map((entry) => (
                      <tr key={entry.id}>
                        <td className="nowrap small">{formatTime(entry.ts)}</td>
                        <td className="small">{entry.actor}</td>
                        <td className="mono small">{entry.action}</td>
                        <td>
                          <StatusBadge status={entry.outcome} />
                        </td>
                        <td className="mono small wrap-cell">{entry.resource ?? "—"}</td>
                        <td className="wrap-cell">
                          {entry.details ? (
                            <code className="small">{JSON.stringify(entry.details)}</code>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
