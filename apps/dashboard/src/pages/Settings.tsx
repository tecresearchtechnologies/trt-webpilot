import { api } from "../api";
import type { SettingsData } from "../types";
import { ErrorBox, Json, Notice, Section, useAsync } from "../ui";

export function SettingsPage() {
  const settings = useAsync<SettingsData>(() => api("/settings"), []);
  const data = settings.data;

  return (
    <div className="stack">
      <ErrorBox error={settings.error} />
      {!data ? (
        <div className="muted">Loading settings…</div>
      ) : (
        <>
          <Notice tone="info">{data.note}</Notice>

          <Section
            title="Runtime configuration"
            subtitle="Secrets (API keys, tokens) are never returned by the API."
          >
            <div className="kv">
              <div>
                <span className="muted">Permission level</span>
                <span>{data.permission_level}</span>
              </div>
              <div>
                <span className="muted">API host / port</span>
                <span>
                  {data.config.apiHost}:{data.config.apiPort}
                </span>
              </div>
              <div>
                <span className="muted">API token source</span>
                <span>{data.token_source}</span>
              </div>
              <div>
                <span className="muted">Browser</span>
                <span>
                  {data.config.browser.name} · {data.config.browser.headless ? "headless" : "visible"}
                </span>
              </div>
              <div>
                <span className="muted">Allow localhost / private network</span>
                <span>
                  {data.config.allowLocalhost ? "yes" : "no"} /{" "}
                  {data.config.allowPrivateNetwork ? "yes" : "no"}
                </span>
              </div>
              <div>
                <span className="muted">Allowed hosts override</span>
                <span className="mono small">
                  {data.config.allowedHosts.length ? data.config.allowedHosts.join(", ") : "—"}
                </span>
              </div>
              <div>
                <span className="muted">Respect robots.txt</span>
                <span>{data.config.respectRobots ? "yes" : "no"}</span>
              </div>
              <div>
                <span className="muted">Search provider</span>
                <span>{data.config.search.provider}</span>
              </div>
              <div>
                <span className="muted">AI model endpoint</span>
                <span>
                  {data.config.ai.configured
                    ? `${data.config.ai.provider ?? "openai-compatible"} · ${data.config.ai.model}`
                    : "not configured — deterministic planner is used"}
                </span>
              </div>
              <div>
                <span className="muted">MCP Streamable HTTP</span>
                <span>
                  {data.config.mcpHttpEnabled ? "enabled at /mcp (Bearer auth required)" : "disabled"}
                </span>
              </div>
              <div>
                <span className="muted">Platform</span>
                <span>
                  {data.config.platform} · Node {data.config.node}
                </span>
              </div>
            </div>
          </Section>

          <Section
            title="Data directories"
            subtitle="Uploads, downloads and exports are restricted to these approved directories."
          >
            <table className="table">
              <thead>
                <tr>
                  <th>Purpose</th>
                  <th>Path</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(data.paths).map(([key, value]) => (
                  <tr key={key}>
                    <td className="mono small">{key}</td>
                    <td className="mono small wrap-cell">{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <Section
            title="Connect an MCP client (OpenCode, Claude Desktop, Cursor…)"
            subtitle="The stdio transport needs no network port. See docs/guides/MCP_SETUP.md and docs/guides/OPENCODE_SETUP.md."
          >
            <p className="small muted">
              Local CLI check (prints the token file path, never commit the token):
            </p>
            <Json
              value={`$env:WEBPILOT_DATA_DIR = "${data.paths.data_dir}"\nGet-Content "${data.paths.data_dir}\\api-token"   # local API/dashboard token`}
            />
            <p className="small muted">Example MCP client entry (stdio):</p>
            <Json
              value={{
                mcp: {
                  "trt-webpilot": {
                    type: "local",
                    command: "npx",
                    args: ["-y", "@trt-services/trt-webpilot", "mcp"],
                    environment: {
                      WEBPILOT_DATA_DIR: data.paths.data_dir,
                      WEBPILOT_PERMISSION_LEVEL: String(data.permission_level),
                    },
                  },
                },
              }}
            />
            <p className="small muted">
              Streamable HTTP (only when <code>WEBPILOT_MCP_HTTP_ENABLED=true</code>): endpoint{" "}
              <code>/mcp</code> with header <code>Authorization: Bearer &lt;API token&gt;</code>.
            </p>
          </Section>

          <Section title="Environment variables" subtitle="Restart the server after changing configuration.">
            <table className="table">
              <thead>
                <tr>
                  <th>Variable</th>
                  <th>Purpose</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="mono small">WEBPILOT_DATA_DIR</td>
                  <td>
                    Data directory (SQLite DB, profiles, screenshots, uploads, downloads, exports, logs)
                  </td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_API_HOST / WEBPILOT_API_PORT</td>
                  <td>API bind address (default 127.0.0.1:4310)</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_API_TOKEN</td>
                  <td>Explicit API/MCP bearer token (otherwise generated in data/api-token)</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_PERMISSION_LEVEL</td>
                  <td>0–5 permission level (default 2)</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_HEADLESS</td>
                  <td>true (default) or false to show browser windows</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_BROWSER</td>
                  <td>chromium (default), firefox or webkit</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_ALLOW_LOCALHOST</td>
                  <td>Allow loopback URLs (default false; needed for local test fixtures)</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_ALLOW_PRIVATE_NETWORK</td>
                  <td>Allow private/LAN addresses (default false)</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_ALLOWED_HOSTS</td>
                  <td>Comma-separated host allowlist override</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_RESPECT_ROBOTS</td>
                  <td>Respect robots.txt for fetch/extract/monitors (default true)</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_SEARCH_PROVIDER</td>
                  <td>duckduckgo (default), brave, searxng, tavily</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_AI_BASE_URL / _MODEL / _API_KEY</td>
                  <td>Optional free OpenAI-compatible or local model endpoint for the LLM agent</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_MCP_HTTP_ENABLED</td>
                  <td>Enable the authenticated Streamable HTTP MCP endpoint at /mcp</td>
                </tr>
                <tr>
                  <td className="mono small">WEBPILOT_MAX_OUTPUT_CHARS</td>
                  <td>Maximum tool output characters (default 60000)</td>
                </tr>
              </tbody>
            </table>
          </Section>
        </>
      )}
    </div>
  );
}
