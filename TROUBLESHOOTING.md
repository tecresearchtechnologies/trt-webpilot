# Troubleshooting

Practical causes and fixes for TRT WebPilot v0.1.2. All commands below are run from the repository root (`W:\opt\trt-webpilot`). See `docs/guides/CONFIGURATION.md` for every `WEBPILOT_*` variable and `API_REFERENCE.md` for exact HTTP payloads.

## Quick diagnostics

Run these first and note which check fails:

```bash
node -v
npm.cmd run cli -- doctor
npm.cmd run cli -- config
npm.cmd run cli -- version
```

`doctor` prints a JSON report with the Node version, data directory, SQLite `database.ok`, `permissionLevel`, browser name/headless/executablePath/`installedChromiumInPlaywrightCache` (plus Playwright cache directories and an install hint), `networkPolicy`, `search.provider`, `ai.mode` (`deterministic` vs `llm`), `mcp.httpEnabled` and `tools` (87). `config` prints the same secret-free public configuration served by `GET /api/config`.

With the API running (`npm start`):

```bash
curl http://127.0.0.1:4310/api/health
curl http://127.0.0.1:4310/api/ready
# Bearer token: Bash
TOKEN=$(cat data/api-token)
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:4310/api/status
# Bearer token: PowerShell
$Token = (Get-Content data/api-token -Raw).Trim()
Invoke-RestMethod -Headers @{ Authorization = "Bearer $Token" } http://127.0.0.1:4310/api/status
```

In-process diagnostics: `GET /api/logs?limit=200`, `GET /api/audit?limit=100`, `GET /api/settings` (resolved data paths and token source), `GET /api/security` (effective permission level, URL policy and limits). Rotating log file: `<data-dir>/logs/webpilot.log` (rotated at 5 MB to `webpilot.log.1`). Logs are redacted and written to stderr, never to MCP stdio stdout.

## PowerShell blocks `npm` (`npm.ps1` execution policy)

**Symptom:** running `npm install` or `npm test` in PowerShell fails with `npm.ps1 cannot be loaded because running scripts is disabled on this system`.

**Cause:** Windows PowerShell's execution policy blocks the `npm.ps1` shim shipped with Node.js.

**Fix:** invoke the `.cmd` shim explicitly for every npm command:

```powershell
npm.cmd install
npm.cmd run install-browsers
npm.cmd run build:all
npm.cmd test
npm.cmd run cli -- doctor
```

Alternatively set a user-scoped policy (`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`), but `npm.cmd` requires no policy change and is used throughout this repository's docs.

## Node version / `node:sqlite` errors

**Symptom:** `ERR_UNKNOWN_BUILTIN_MODULE` / `Cannot find module 'node:sqlite'`, or `engines` warning during install.

**Cause:** `packages/storage` uses Node's built-in `node:sqlite` (`DatabaseSync`); `package.json` requires Node `>=22.15.0`.

**Fix:**

```bash
node -v
# Install Node 22.15+ or newer (e.g. Node 26 LTS) from nodejs.org or via your version manager, then:
npm.cmd install
npm.cmd run build:all
npm.cmd run cli -- doctor
```

Check `doctor`'s `database.ok` and `GET /api/ready` (`checks.database:true`). If `database.ok` is `false`, confirm `<data-dir>` (default `./data`) is writable and `webpilot.sqlite` is not locked by another process or an older Node runtime.

## Playwright browser missing or won't launch

**Symptom:** `Executable doesn't exist`, `browserType.launch: Executable doesn't exist at ...`, or `BROWSER_ERROR` (`502`).

**Cause:** Playwright's Chromium binary has not been installed, or `WEBPILOT_BROWSER` is set to a browser (`firefox`, `webkit`) that is not installed.

**Fix:**

```bash
npm.cmd run install-browsers     # runs: playwright install chromium
npx playwright install firefox   # only if WEBPILOT_BROWSER=firefox
npm.cmd run cli -- doctor        # check installedChromiumInPlaywrightCache
```

To use an already installed Chrome or Edge instead of downloading Chromium, set `WEBPILOT_BROWSER_EXECUTABLE` to the full executable path:

```powershell
$env:WEBPILOT_BROWSER_EXECUTABLE = "C:\Program Files\Google\Chrome\Application\chrome.exe"
npm.cmd start
```

```bash
WEBPILOT_BROWSER_EXECUTABLE="/usr/bin/google-chrome" npm start
```

`doctor` reports the effective `browser.executablePath` and `browser.name`. For headed manual sign-in in a persistent profile, use `WEBPILOT_HEADLESS=false` and `POST /api/profiles/:name/open` with `{"headless":false}`; no password or cookie vault exists.

## `401 UNAUTHORIZED` and `403 FORBIDDEN`

**Symptom:** `{"ok":false,"error":{"code":"UNAUTHORIZED","message":"Authentication required"}}` with `WWW-Authenticate: Bearer`, or `FORBIDDEN` on a mutation.

**Causes and fixes:**

- Missing or wrong token. Read the generated token from `<data-dir>/api-token` (created on first start, mode `0600`) or use the value of `WEBPILOT_API_TOKEN`, and send `Authorization: Bearer <token>`. In PowerShell strip the trailing newline: `(Get-Content data/api-token -Raw).Trim()`.
- If `WEBPILOT_API_TOKEN` was changed, the server and client must both use the new value; restart the server after changing environment variables.
- Cookie-authenticated mutations (`POST`/`PUT`/`PATCH`/`DELETE` using `webpilot_session` from `POST /api/auth/login`) require `X-WebPilot-CSRF: 1`. Without it the API returns `403 FORBIDDEN` with `Cookie-authenticated requests must send the x-webpilot-csrf: 1 header`. Bearer requests do not need this header.
- `GET /api/health`, `GET /api/ready`, `POST /api/auth/login` and `POST /api/auth/logout` are public; every other `/api` route requires authentication. Bad credentials on login return `401 UNAUTHORIZED` (`Invalid API token`) and are recorded in `audit_log` as `auth.login` / `denied`.
- Optional MCP HTTP at `/mcp` (`WEBPILOT_MCP_HTTP_ENABLED=true`) requires the same bearer token; stdio MCP (`npm.cmd run cli -- mcp`) needs no HTTP token.

## `APPROVAL_REQUIRED`, `PERMISSION_DENIED`, `APPROVAL_INVALID`

**Symptom:** a tool/API call fails with `428 APPROVAL_REQUIRED`, `403 PERMISSION_DENIED`, or `409 APPROVAL_INVALID`, often while an agent task is `awaiting_approval`.

**Causes and fixes:**

- `APPROVAL_REQUIRED`: the action was classified as `submit`, `modify_account` or `destructive` (permission levels 3, 4, 5). The response includes `approval.approval_id` and `approval.retry_with`. A human must decide via the dashboard or `POST /api/approvals/:id/decide` with `{"decision":"approved"|"denied"}`; then retry the **exact same tool arguments** with `approval_id` added. For agent tasks, resume via `POST /api/tasks/:id/resume` after approving. Agents never approve their own actions.
- `PERMISSION_DENIED`: `WEBPILOT_PERMISSION_LEVEL` is below the risk's required level (default `2` allows read/navigate/interact but not submit), or the human denied the approval (`"This action was denied by the approver"`). Change `WEBPILOT_PERMISSION_LEVEL` (0–5) and restart only if you are prepared to review approval prompts; otherwise rephrase the goal to avoid submitting.
- `APPROVAL_INVALID`: the approval was not found, already consumed (one-time use), or `fingerprintAction(tool, args)` does not match — including when any argument changed between the original call and the retry. Retry with identical arguments and the new `approval_id` from a fresh `APPROVAL_REQUIRED` response.
- `409 CONFLICT` on `/api/approvals/:id/decide` means the approval has already been decided (check `GET /api/approvals/:id`).
- Inspect pending items with `GET /api/approvals?status=pending` or `GET /api/security`, and decisions in `GET /api/audit` (`approval.requested`, `approval.decide`, `approval.consumed`).

## `URL_BLOCKED` / SSRF errors and localhost fixtures

**Symptom:** `403 URL_BLOCKED` with messages like `Local hostname is blocked by policy`, `Cloud metadata hostname is blocked`, `Only http and https URLs are allowed`, `URLs containing embedded credentials are not allowed`, or `Hostname did not resolve`.

**Cause:** `UrlGuard` rejects non-http(s) schemes, embedded credentials, loopback/private/link-local/reserved IPv4 and IPv6 addresses and cloud metadata hostnames by default, and validates every resolved address and redirect hop. `safeFetch` additionally pins DNS on connect to mitigate DNS rebinding.

**Fix:**

- Only allow loopback for trusted local test fixtures:

```bash
WEBPILOT_ALLOW_LOCALHOST=true npm start
```

This permits `localhost`, `*.localhost`, `*.local`, `*.internal`, `127.0.0.0/8` and `::1`. For private LAN ranges (`10/8`, `172.16-31`, `192.168/16`, `100.64/10`, `fc00::/7`), use `WEBPILOT_ALLOW_PRIVATE_NETWORK=true` (implies loopback) or a narrow `WEBPILOT_ALLOWED_HOSTS=internal.example.com,staging.example.com`. Link-local / cloud metadata addresses remain blocked unless explicitly allow-listed via `WEBPILOT_ALLOWED_HOSTS`.

- Use absolute `http://` or `https://` URLs without `user:pass@`.
- Check `GET /api/security` → `url_policy` or `npm.cmd run cli -- doctor` → `networkPolicy` to confirm the effective policy. Turn these flags off again after fixture testing.

## `ROBOTS_DISALLOWED`

**Symptom:** `403 ROBOTS_DISALLOWED` when calling `web_fetch` or a monitor check.

**Cause:** `WEBPILOT_RESPECT_ROBOTS` defaults to `true`; `web_fetch` and website monitors obey the target site's `robots.txt` rules for the configured user agent.

**Fix:** respect the site's instructions; do not disable `WEBPILOT_RESPECT_ROBOTS` to scrape disallowed content. Use a site that permits automation or a provided API/feed. `GET /api/security` reports `url_policy.respect_robots`.

## Output truncation and size caps

**Symptom:** long tool output or fetched page content is cut off; large uploads or downloads fail with `429 LIMIT_REACHED` or `403 PATH_BLOCKED`.

**Causes and defaults (see `docs/guides/CONFIGURATION.md`):**

- `WEBPILOT_MAX_OUTPUT_CHARS=60000` — maximum characters of text returned by a tool (truncation is applied after secret redaction in `ToolRegistry`).
- `WEBPILOT_FETCH_MAX_BYTES=3000000` — maximum `safeFetch` response body size; `WEBPILOT_FETCH_TIMEOUT_MS=20000` — fetch timeout.
- The API JSON body limit is `2mb` (oversized bodies return `413 INVALID_INPUT`).
- Upload/download/screenshot/export paths are confined to their approved `<data-dir>` subdirectories with traversal and symlink checks (`LIMIT_REACHED` for oversized files, `PATH_BLOCKED` for invalid paths).

**Fix:** narrow the request (CSS selector, `max_chars`, dataset `limit`/`offset`, task `?format=` export) instead of raising global caps; raise `WEBPILOT_MAX_OUTPUT_CHARS` or `WEBPILOT_FETCH_MAX_BYTES` deliberately and restart if your workload requires it. For tasks, `max_steps` is 1–100 per request (default 30) and `timeout_ms` is 1000–1800000 (default 180000).

## Browser session hangs and timeouts

**Symptom:** `504 TIMEOUT`, `502 BROWSER_ERROR`, or an agent task stuck in `running` / `awaiting_approval` / `queued`.

**Causes and fixes:**

- Check whether the task is actually waiting on a human: `GET /api/tasks/:id` (`approval` field) and `GET /api/approvals?status=pending`. Approve/deny and call `POST /api/tasks/:id/resume` (optional `{"timeout_ms":...}`).
- Cancel a stuck task explicitly with `POST /api/tasks/:id/cancel`; cancellation is honoured at step boundaries via an `AbortController`. `POST /api/tasks/:id/resume` returns `409 CONFLICT` if the task is already running.
- Inspect live sessions with `GET /api/sessions` and `GET /api/sessions/:id`, then close orphaned ones with `DELETE /api/sessions/:id`. Every Playwright tool has a per-tool timeout (default 60s; `browser_visual_click` 45s; clamped to 1s–30m30s), and a timed-out call reports `TIMEOUT`.
- Slow pages or heavy dynamic sites: raise the task's `timeout_ms` (up to `1800000`), split the goal into smaller steps via `max_steps`, or use a deterministic goal with `open`/`wait` steps instead of open-ended LLM planning.
- Check `<data-dir>/logs/webpilot.log` and `GET /api/logs` for `browser_*` or `tool.*` error entries; `GET /api/audit` records action outcomes and durations.
- Confirm the browser binary launches (`npm.cmd run cli -- doctor`, `npm.cmd run test:browser`). If a profile window is left open, close it with `POST /api/profiles/:name/close` before launching again.

## Dashboard says "Dashboard build not found"

**Symptom:** `GET http://127.0.0.1:4310/` returns plain text: `TRT WebPilot API is running. Dashboard build not found — run \`npm run build:dashboard\` (or use the Docker image).`

**Cause:** `apps/dashboard/dist/index.html` does not exist. The API still runs normally; only static dashboard hosting is skipped.

**Fix:**

```bash
npm.cmd run build:dashboard     # or npm.cmd run build:all to build packages + dashboard
npm.cmd run typecheck:dashboard
```

Then reload `http://127.0.0.1:4310/`. For frontend development run `npm.cmd run dev:dashboard` and open `http://127.0.0.1:5173` (Vite proxies `/api` and `/mcp` to `WEBPILOT_API_URL`, default `http://127.0.0.1:4310`) while the API runs with `npm start`.

## Docker unavailable

**Note:** `Dockerfile`, `docker-compose.yml` and `.github/workflows/` are prepared in this repository, but **Docker is not installed in the local build environment**, so the image and Compose stack cannot be built or run here. Use the native Node.js quick start (`npm.cmd install`, `npm.cmd run install-browsers`, `npm.cmd run build:all`, `npm start`) on this machine; on a host with Docker, follow `docker-compose.yml` and pass `WEBPILOT_API_TOKEN` through the environment rather than committing it. `docs/BUILD_STATUS.md` records the local delivery status.

## Still stuck?

Collect `npm.cmd run cli -- doctor`, `GET /api/health`, `GET /api/ready`, the relevant `GET /api/logs` / `GET /api/audit` entries and the last lines of `<data-dir>/logs/webpilot.log`, with all tokens and credentials redacted. See `API_REFERENCE.md` for route/payload details and `docs/ARCHITECTURE.md` for the security and task pipelines.
