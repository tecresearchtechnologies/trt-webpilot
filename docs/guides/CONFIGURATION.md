# Configuration reference

All configuration comes from environment variables (or a `.env` file copied from `.env.example`) loaded at process startup. There is no runtime settings editor: `/api/settings` reports the effective public configuration and paths, and changes require a restart. The CLI `config` command prints the secret-free public configuration as JSON.

## Parsing rules

Defined in `packages/shared/src/config.ts`:

- **Booleans**: `1`, `true`, `yes`, `on` (case-insensitive) are true; an unset or empty value uses the default; any other value is false.
- **Integers**: parsed with base 10; an unset or non-numeric value uses the default.
- **Host lists**: comma-separated, trimmed and lowercased.
- **Permission level**: clamped to the integer range `0-5`.

## Data directory and API

| Variable             | Default                                 | Description                                                                                                                                                                                        |
| -------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEBPILOT_DATA_DIR`  | `./data` (resolved to an absolute path) | Root for SQLite, browser profiles, screenshots, downloads, uploads, exports, logs and the generated API token.                                                                                     |
| `WEBPILOT_API_TOKEN` | unset                                   | Bearer token for the REST API and optional MCP HTTP endpoint. If unset, a random `<uuid>-<uuid>` token is written to `<data-dir>/api-token` with mode `0600` on first start and reused thereafter. |
| `WEBPILOT_API_HOST`  | `127.0.0.1`                             | Interface the API/dashboard binds to. Keep on loopback unless you have network-level protection.                                                                                                   |
| `WEBPILOT_API_PORT`  | `4310`                                  | API/dashboard port. Dashboard at `http://127.0.0.1:4310/`, REST API under `/api`.                                                                                                                  |

Data directory layout created automatically: `webpilot.sqlite`, `profiles/`, `screenshots/`, `downloads/`, `uploads/`, `exports/`, `logs/`, `api-token`.

## Network safety and SSRF guards

| Variable                         | Default | Description                                                                                                                                                                 |
| -------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEBPILOT_ALLOW_LOCALHOST`       | `false` | Permit `localhost`, `*.localhost`, `*.local`, `*.internal` and loopback IPs (`127.0.0.0/8`, `::1`). Enable only for trusted local fixtures.                                 |
| `WEBPILOT_ALLOW_PRIVATE_NETWORK` | `false` | Permit private IP ranges (`10/8`, `172.16-31`, `192.168/16`, `100.64/10`, IPv6 ULA `fc00::/7`) and local hostnames. Implies allowing loopback.                              |
| `WEBPILOT_ALLOWED_HOSTS`         | empty   | Comma-separated host allowlist, e.g. `internal.example.com,staging.example.com`. Exact host or subdomain matches bypass private/link-local address blocking; use with care. |

Link-local / cloud metadata addresses (`169.254.0.0/16`, `fe80::/10`, `metadata.google.internal`) and reserved IP ranges remain blocked unless the host is explicitly listed in `WEBPILOT_ALLOWED_HOSTS`. `UrlGuard` validates every resolved address and every redirect hop; `safeFetch` pins connections to the validated IP to mitigate DNS rebinding.

## Browser engine

| Variable                      | Default    | Description                                                                                                                                                                |
| ----------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEBPILOT_BROWSER`            | `chromium` | Playwright browser to launch: `chromium`, `firefox` or `webkit`. Unknown values fall back to `chromium`. Install additional browsers with `npx playwright install <name>`. |
| `WEBPILOT_HEADLESS`           | `true`     | Run the browser without a visible window. Set `false` for manual sign-in in persistent profiles.                                                                           |
| `WEBPILOT_BROWSER_EXECUTABLE` | unset      | Optional explicit path to a browser executable (e.g. `C:\Program Files\Google\Chrome\Application\chrome.exe`).                                                             |

`npm run install-browsers` installs Playwright Chromium.

## Permission levels

`WEBPILOT_PERMISSION_LEVEL` defaults to `2`. Risk is classified per tool/action (`read`, `navigate`, `interact`, `submit`, `modify_account`, `destructive`). If the configured level is below the required level the action is denied; for sensitive risks at or above the required level, a human approval record is created and the action proceeds only when retried with an approved `approval_id`.

| Level | Name                                   | Meaning                                                                                                         |
| ----- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `0`   | `read_only`                            | Read, extract, snapshot and inspect page content only.                                                          |
| `1`   | `navigate_and_inspect`                 | Level 0 plus navigation, history and page/context lifecycle.                                                    |
| `2`   | `form_interaction_no_submit` (default) | Level 1 plus filling, typing, hovering, scrolling, selecting, uploads and downloads without submitting.         |
| `3`   | `approved_form_submission`             | Level 2 plus form submission / clicking submit-like controls, subject to explicit human approval.               |
| `4`   | `approved_account_modification`        | Level 3 plus account/security/billing changes, subject to explicit human approval.                              |
| `5`   | `approved_restricted_operations`       | Level 4 plus destructive operations (delete, revoke, cancel account, etc.), subject to explicit human approval. |

`read`, `navigate` and `interact` are allowed automatically once the level is high enough; `submit`, `modify_account` and `destructive` always require a human decision via the dashboard or `/api/approvals/:id/decide`. Agents cannot approve their own actions.

## AI provider (optional)

Without an AI model configured, the agent uses the deterministic goal planner (no external calls).

| Variable               | Default                                                | Description                                                                                                                                           |
| ---------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEBPILOT_AI_BASE_URL` | unset                                                  | Base URL of any OpenAI-compatible chat completions endpoint (local or hosted). Together with `WEBPILOT_AI_MODEL`, this enables LLM tool-calling mode. |
| `WEBPILOT_AI_API_KEY`  | unset                                                  | API key for that endpoint; optional for local servers.                                                                                                |
| `WEBPILOT_AI_MODEL`    | unset                                                  | Model identifier to request.                                                                                                                          |
| `WEBPILOT_AI_PROVIDER` | `openai-compatible` when `WEBPILOT_AI_BASE_URL` is set | Provider label; only `openai-compatible` is implemented in v0.1.                                                                                      |

## Search providers

| Variable                   | Default      | Description                                                                                                                                     |
| -------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEBPILOT_SEARCH_PROVIDER` | `duckduckgo` | Default search provider: `duckduckgo` (free HTML endpoint, no key), `brave`, `tavily` or `searxng`. Individual tools may override the provider. |
| `BRAVE_SEARCH_API_KEY`     | unset        | Required when using the `brave` provider.                                                                                                       |
| `TAVILY_API_KEY`           | unset        | Required when using the `tavily` provider.                                                                                                      |
| `WEBPILOT_SEARXNG_URL`     | unset        | Base URL of a self-hosted SearXNG instance; required for the `searxng` provider.                                                                |

## Fetch, limits and monitoring

| Variable                    | Default   | Description                                                                                                                                                                        |
| --------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEBPILOT_RESPECT_ROBOTS`   | `true`    | Check and obey `robots.txt` for `web_fetch` requests.                                                                                                                              |
| `WEBPILOT_MCP_HTTP_ENABLED` | `false`   | Mount the authenticated MCP Streamable HTTP endpoint at `/mcp` (requires the API bearer token). Stdio MCP is always available.                                                     |
| `WEBPILOT_MAX_OUTPUT_CHARS` | `60000`   | Maximum character length of a tool's text output returned to callers.                                                                                                              |
| `WEBPILOT_FETCH_TIMEOUT_MS` | `20000`   | Timeout in milliseconds for safe HTTP fetches.                                                                                                                                     |
| `WEBPILOT_FETCH_MAX_BYTES`  | `3000000` | Maximum response body size in bytes for safe HTTP fetches.                                                                                                                         |
| `WEBPILOT_AGENT_MAX_STEPS`  | `30`      | Default step budget for agent tasks (API allows 1-100 per task).                                                                                                                   |
| `WEBPILOT_AGENT_TIMEOUT_MS` | `180000`  | Default timeout in milliseconds for agent tasks (API allows 1000-1800000 per task).                                                                                                |
| `WEBPILOT_LOG_LEVEL`        | `info`    | Minimum structured log level: `debug`, `info`, `warn`, `error`. Logs are redacted and written to stderr (never stdout), plus `<data-dir>/logs/webpilot.log` with rotation at 5 MB. |
| `WEBPILOT_MONITOR_POLL_MS`  | `60000`   | Background scheduler interval in milliseconds for active website monitors (API server only).                                                                                       |
| `WEBPILOT_WEBHOOK_URL`      | unset     | Optional destination for monitor change notifications.                                                                                                                             |

## Dashboard development proxy

| Variable           | Default                 | Description                                                                                                                                      |
| ------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `WEBPILOT_API_URL` | `http://127.0.0.1:4310` | Target used by the Vite dev server (`apps/dashboard/vite.config.ts`) to proxy `/api` and `/mcp`. Used only when running `npm run dev:dashboard`. |

## Authentication and security recommendations

1. Keep `WEBPILOT_API_HOST=127.0.0.1` on a single-user machine. If exposing the API on a network interface, place it behind TLS and a reverse proxy, restrict access by firewall, and set a strong `WEBPILOT_API_TOKEN`.
2. Do not commit `.env`, `<data-dir>/api-token`, or browser profile directories. They hold credentials and live sessions; `.gitignore` excludes local data.
3. Leave `WEBPILOT_ALLOW_LOCALHOST` and `WEBPILOT_ALLOW_PRIVATE_NETWORK` off unless you specifically need local test fixtures, and prefer narrow `WEBPILOT_ALLOWED_HOSTS` entries over broad private-network access.
4. Start with `WEBPILOT_PERMISSION_LEVEL=2` and raise it only when you are prepared to review approval prompts for form submission and account changes. Keep `WEBPILOT_RESPECT_ROBOTS=true` by default.
5. Keep `WEBPILOT_MCP_HTTP_ENABLED=false` unless a remote MCP client needs HTTP access; stdio MCP avoids opening an additional network listener.
6. Provide AI/search keys through the environment only. Secrets are redacted from logs, audit entries and tool output, and `/api/config` and `cli config` never expose them.

See `.env.example` for a minimal starting template and [ARCHITECTURE.md](../ARCHITECTURE.md) for the security pipeline.
