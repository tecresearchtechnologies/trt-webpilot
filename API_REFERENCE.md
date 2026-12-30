# REST API reference

TRT WebPilot exposes an Express 5 REST API under `/api`, implemented in `apps/api/src/server.ts`. It shares the same `WebPilotRuntime`, `ToolRegistry`, permission policy and human approval gate as the MCP transports and the React dashboard.

- **Base URL:** `http://127.0.0.1:4310/api` (defaults: `WEBPILOT_API_HOST=127.0.0.1`, `WEBPILOT_API_PORT=4310`)
- **Content type:** `application/json`; request body limit `2mb`. Malformed JSON returns `400 INVALID_INPUT`, oversized bodies return `413 INVALID_INPUT`.
- **Security headers on every response:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, plus a restrictive `Content-Security-Policy`. `x-powered-by` is disabled and `trust proxy` is `false`.
- **Dashboard:** built React files are served at `/` with an SPA fallback (excluding `/api` and `/mcp`). If `apps/dashboard/dist/index.html` is missing, `GET /` returns the plain-text hint `Dashboard build not found — run \`npm run build:dashboard\` (or use the Docker image).`

## Authentication

| Method                             | How it works                                                                                                                                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bearer token (default for scripts) | `Authorization: Bearer <token>`. The token is read from `WEBPILOT_API_TOKEN`, or generated as `<uuid>-<uuid>` on first start and written to `<data-dir>/api-token` with mode `0600` (default data dir `./data`). |
| Session cookie (dashboard)         | `POST /api/auth/login` with `{"token":"<token>"}` sets `webpilot_session` (HttpOnly, `SameSite=Strict`, `Secure=false`, path `/`, 7 days).                                                                       |

Token comparison uses `constantTimeEqual`. Public routes (registered before the authentication middleware): `GET /api/health`, `GET /api/ready`, `POST /api/auth/login`, `POST /api/auth/logout` (clears the cookie). Every other `/api` route requires a valid bearer token or `webpilot_session` cookie; failures return `401 UNAUTHORIZED` with `WWW-Authenticate: Bearer realm="trt-webpilot"`.

**CSRF rule:** cookie-authenticated requests with methods other than `GET`, `HEAD` or `OPTIONS` must include `X-WebPilot-CSRF: 1`; otherwise the API returns `403 FORBIDDEN`. Bearer-authenticated requests do not need the CSRF header.

```bash
TOKEN=$(cat data/api-token)
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:4310/api/status

# Cookie-based session (for example from a browser or dashboard script)
curl -c cookies.txt -H "Content-Type: application/json" \
  -d "{\"token\":\"$TOKEN\"}" http://127.0.0.1:4310/api/auth/login
curl -b cookies.txt -H "X-WebPilot-CSRF: 1" -H "Content-Type: application/json" \
  -d '{"goal":"Summarize the main headings","url":"https://example.com"}' \
  http://127.0.0.1:4310/api/tasks
```

When `WEBPILOT_MCP_HTTP_ENABLED=true`, an authenticated MCP Streamable HTTP endpoint is also mounted at `/mcp` using the same bearer token. It is off by default; stdio MCP is always available.

## Response envelope

Successful JSON responses use `{"ok":true,"data":...}`. Routes that delegate to `ToolRegistry` may also include `"evidence":[...]`. `GET /api/screenshots/:id/file` is the only binary response (`image/png`).

Errors always use:

```json
{
  "ok": false,
  "error": { "code": "INVALID_INPUT", "message": "goal must be a non-empty string" }
}
```

`WebPilotError` instances may also include an optional `details` field in `error`. Failed tool executions that triggered an approval gate include an extra top-level `approval` object with `approval_id`, `status`, `risk`, `description`, `tool` and (for new requests) `retry_with`.

### Status codes and error codes

| HTTP  | Error codes                                                                          | Meaning                                                                                                             |
| ----- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `400` | `INVALID_INPUT`, `CONFIRMATION_REQUIRED`                                             | Invalid/missing body fields, invalid JSON, or profile deletion without `confirm=true`.                              |
| `401` | `UNAUTHORIZED`                                                                       | Missing or wrong bearer token / session cookie, or bad token on `/api/auth/login`.                                  |
| `403` | `FORBIDDEN`, `PERMISSION_DENIED`, `URL_BLOCKED`, `ROBOTS_DISALLOWED`, `PATH_BLOCKED` | Missing CSRF header on cookie mutation; denied by permission level; SSRF, robots.txt or filesystem guard rejection. |
| `404` | `NOT_FOUND`                                                                          | Unknown route or resource id (task, approval, session, screenshot, etc.).                                           |
| `409` | `CONFLICT`, `APPROVAL_INVALID`                                                       | Task already running, approval already decided, or approval replay / hash mismatch.                                 |
| `413` | `INVALID_INPUT`                                                                      | JSON request body exceeds `2mb`.                                                                                    |
| `428` | `APPROVAL_REQUIRED`                                                                  | Human approval is required before this exact action can run.                                                        |
| `429` | `LIMIT_REACHED`                                                                      | A configured limit (for example file size) was exceeded.                                                            |
| `500` | `INTERNAL`, `STORAGE_ERROR`, `TARGET_NOT_FOUND`, `TARGET_STALE`, `CANCELLED`         | Unhandled or internal error; `sendError` returns `500` for codes not explicitly mapped.                             |
| `502` | `BROWSER_ERROR`, `FETCH_ERROR`, `SEARCH_ERROR`, `MODEL_ERROR`                        | Browser, fetch, search or model provider failure.                                                                   |
| `504` | `TIMEOUT`                                                                            | Operation exceeded its timeout.                                                                                     |

## Endpoint index

Query parameter limits are clamped by `parsePositiveInt` to the maxima shown below. Unknown `/api` routes return `404 NOT_FOUND` (`API route not found: <METHOD> <path>`).

### Public and auth

| Method | Path                | Purpose                                                                              |
| ------ | ------------------- | ------------------------------------------------------------------------------------ |
| `GET`  | `/api/health`       | Liveness: status, service name, version, uptime.                                     |
| `GET`  | `/api/ready`        | Readiness: SQLite ping; `503` with `checks.database:false` if not ready.             |
| `POST` | `/api/auth/login`   | Exchange the API token for an HttpOnly `webpilot_session` cookie.                    |
| `POST` | `/api/auth/logout`  | Clear the session cookie.                                                            |
| `GET`  | `/api/auth/session` | Report whether authentication succeeded and via which method (`bearer` or `cookie`). |

### Overview and configuration

| Method | Path            | Purpose                                                                                             |
| ------ | --------------- | --------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/config`   | Secret-free public configuration plus `auth.mode` and MCP stdio/HTTP details.                       |
| `GET`  | `/api/status`   | Dashboard overview: counts, pending approvals, recent tasks, recent audit, monitors.                |
| `GET`  | `/api/settings` | Read-only public config, resolved data paths, permission level and token source (`editable:false`). |
| `GET`  | `/api/security` | Permission levels, URL/fetch policy, output limits, pending and decided approvals, recent audit.    |

### Browser sessions and profiles

| Method   | Path                        | Purpose                                                                                                        |
| -------- | --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/sessions`             | List live Playwright browser sessions.                                                                         |
| `POST`   | `/api/sessions`             | Launch a session via `browser_launch` (`session_id`, `browser`, `headless`).                                   |
| `GET`    | `/api/sessions/:id`         | Session status plus page list; `404` if the session does not exist.                                            |
| `DELETE` | `/api/sessions/:id`         | Close a session; returns `{closed:true}` in `data`.                                                            |
| `GET`    | `/api/profiles`             | List persistent local browser profiles.                                                                        |
| `POST`   | `/api/profiles`             | Create a profile via `browser_profile_create` (for example `name`, `display_name`, `description`, `browser`).  |
| `POST`   | `/api/profiles/:name/open`  | Open a profile via `browser_profile_open`; `headless` defaults to `false` here so a human can sign in.         |
| `POST`   | `/api/profiles/:name/close` | Close a profile session via `browser_profile_close` (keeps local profile data).                                |
| `DELETE` | `/api/profiles/:name`       | Permanently delete a profile; requires `confirm=true` in query or JSON body, else `400 CONFIRMATION_REQUIRED`. |

### Agent tasks and approvals

| Method | Path                        | Purpose                                                                                                                                       |
| ------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/tasks`                | List task summaries; optional `limit` (default `100`, max `500`) and `status`.                                                                |
| `POST` | `/api/tasks`                | Start a background agent task; returns `202` with `task_id`.                                                                                  |
| `GET`  | `/api/tasks/:id`            | Task summary, `steps`, structured `result` and pending `approval` (or `null`).                                                                |
| `GET`  | `/api/tasks/:id/steps`      | Step log for a task.                                                                                                                          |
| `POST` | `/api/tasks/:id/resume`     | Resume a paused/awaiting-approval task (`202`); optional `timeout_ms` (1000–1800000). Terminal tasks return their existing result with `200`. |
| `POST` | `/api/tasks/:id/cancel`     | Request cancellation of a task.                                                                                                               |
| `GET`  | `/api/tasks/:id/export`     | Export task history via `task_history_export`; `?format=json` or `markdown` (default).                                                        |
| `GET`  | `/api/approvals`            | List approvals; optional `status` and `task_id`.                                                                                              |
| `GET`  | `/api/approvals/:id`        | Inspect one approval.                                                                                                                         |
| `POST` | `/api/approvals/:id/decide` | Human decision: `{"decision":"approved"                                                                                                       | "denied","note"?:string}`. |

### Screenshots, searches, datasets, monitors and workflows

| Method | Path                            | Purpose                                                                          |
| ------ | ------------------------------- | -------------------------------------------------------------------------------- |
| `GET`  | `/api/screenshots`              | List screenshot records; optional `task_id`, `limit` (default `200`, max `500`). |
| `GET`  | `/api/screenshots/:id/file`     | Serve the PNG binary from the approved screenshots directory (`image/png`).      |
| `GET`  | `/api/searches`                 | List saved searches; optional `limit` (default `100`, max `500`).                |
| `POST` | `/api/searches`                 | Run `web_search` (`query`, `limit`, `provider`).                                 |
| `GET`  | `/api/datasets`                 | List datasets with `row_count`.                                                  |
| `POST` | `/api/datasets`                 | Create a dataset via `dataset_create`.                                           |
| `POST` | `/api/datasets/research`        | Research and populate a dataset via `dataset_research`.                          |
| `GET`  | `/api/datasets/:id`             | Dataset metadata, `row_count` and all `rows`.                                    |
| `GET`  | `/api/datasets/:id/rows`        | Paginated rows; `limit` (default `200`, max `1000`), `offset` (default `0`).     |
| `POST` | `/api/datasets/:id/add-website` | Fetch one URL and append a row via `dataset_add_website` (`{"url":"..."}`).      |
| `GET`  | `/api/datasets/:id/export`      | Export via `dataset_engine`; `?format=json                                       | csv | markdown`(default`json`). |
| `GET`  | `/api/monitors`                 | List website change monitors.                                                    |
| `POST` | `/api/monitors`                 | Create a monitor via `website_monitor_create`.                                   |
| `GET`  | `/api/monitors/:id`             | Monitor detail plus last 50 runs.                                                |
| `GET`  | `/api/monitors/:id/runs`        | Monitor check history; `limit` (default `50`, max `500`).                        |
| `POST` | `/api/monitors/:id/check`       | Run an immediate check via `website_monitor_check`.                              |
| `POST` | `/api/monitors/:id/pause`       | Pause a monitor via `website_monitor_pause`.                                     |
| `POST` | `/api/monitors/:id/resume`      | Resume a monitor via `website_monitor_resume`.                                   |
| `GET`  | `/api/workflows`                | List stored workflows.                                                           |
| `POST` | `/api/workflows`                | Create a workflow via `workflow_create`.                                         |
| `GET`  | `/api/workflows/:id`            | Get a workflow definition.                                                       |
| `POST` | `/api/workflows/:id/run`        | Execute a workflow via `workflow_run`.                                           |
| `GET`  | `/api/workflow-runs`            | List workflow runs; optional `workflow_id`, `limit` (default `50`, max `200`).   |

### Logs and audit

| Method | Path         | Purpose                                                                      |
| ------ | ------------ | ---------------------------------------------------------------------------- |
| `GET`  | `/api/audit` | Redacted audit entries; `limit` (default `100`, max `500`).                  |
| `GET`  | `/api/logs`  | Recent redacted structured log entries; `limit` (default `200`, max `1000`). |

## Request and response examples

All examples assume `TOKEN=$(cat data/api-token)` and `BASE=http://127.0.0.1:4310/api`. Values are illustrative; timestamps, ids and counters come from the running instance.

### `GET /api/health`, `GET /api/ready` (public)

```bash
curl "$BASE/health"
curl "$BASE/ready"
```

```json
{ "ok": true, "status": "healthy", "service": "trt-webpilot", "version": "0.1.0", "uptime_seconds": 42 }
```

```json
{ "ok": true, "status": "ready", "checks": { "database": true } }
```

When SQLite is unavailable, `/api/ready` returns HTTP `503` with `{"ok":false,"status":"not_ready","checks":{"database":false}}`.

### `POST /api/auth/login` (public)

```bash
curl -c cookies.txt -H "Content-Type: application/json" \
  -d "{\"token\":\"$TOKEN\"}" "$BASE/auth/login"
```

```json
{ "ok": true, "data": { "authenticated": true, "via": "cookie" } }
```

### `GET /api/status`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/status"
```

```json
{
  "ok": true,
  "data": {
    "version": "0.1.0",
    "started_at": "2026-12-30T10:00:00.000Z",
    "uptime_ms": 12000,
    "permission_level": 2,
    "counts": {
      "sessions": 0,
      "profiles": 1,
      "datasets": 2,
      "monitors": 0,
      "screenshots": 3,
      "searches": 1,
      "workflows": 1,
      "tasks_total": 4,
      "tasks_running": 0,
      "tasks_awaiting_approval": 0,
      "tasks_completed": 3,
      "tasks_partial": 0,
      "tasks_blocked": 0,
      "tasks_failed": 1,
      "tasks_cancelled": 0
    },
    "pending_approvals": [],
    "recent_tasks": [
      {
        "id": "task_01J...",
        "goal": "Summarize the main headings",
        "url": "https://example.com",
        "profile": null,
        "status": "completed",
        "steps_used": 3,
        "max_steps": 30,
        "summary": "The page lists example domains...",
        "error": null,
        "approval_id": null,
        "cancel_requested": false,
        "created_at": "2026-12-30T10:00:01.000Z",
        "updated_at": "2026-12-30T10:00:05.000Z",
        "started_at": "2026-12-30T10:00:01.000Z",
        "finished_at": "2026-12-30T10:00:05.000Z"
      }
    ],
    "recent_audit": [],
    "monitors": []
  }
}
```

### `GET /api/config`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/config"
```

```json
{
  "ok": true,
  "data": {
    "dataDir": "W:\\opt\\trt-webpilot\\data",
    "apiHost": "127.0.0.1",
    "apiPort": 4310,
    "allowLocalhost": false,
    "allowPrivateNetwork": false,
    "allowedHosts": [],
    "browser": "chromium",
    "permissionLevel": 2,
    "ai": { "configured": false, "provider": null, "model": null },
    "search": { "provider": "duckduckgo" },
    "respectRobots": true,
    "mcpHttpEnabled": false,
    "platform": "win32",
    "node": "v22.15.0",
    "auth": { "mode": "local-token" },
    "mcp": {
      "stdio": { "command": "npx", "args": ["-y", "@trt-services/trt-webpilot", "mcp"] },
      "http_enabled": false,
      "http_path": null
    }
  }
}
```

No API keys, model keys or bearer tokens are included in `/api/config`, `/api/settings` or `cli config`.

### `GET /api/settings`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/settings"
```

```json
{
  "ok": true,
  "data": {
    "config": {
      "dataDir": "W:\\opt\\trt-webpilot\\data",
      "apiHost": "127.0.0.1",
      "apiPort": 4310,
      "allowLocalhost": false,
      "allowPrivateNetwork": false,
      "allowedHosts": [],
      "browser": "chromium",
      "permissionLevel": 2,
      "ai": { "configured": false, "provider": null, "model": null },
      "search": { "provider": "duckduckgo" },
      "respectRobots": true,
      "mcpHttpEnabled": false,
      "platform": "win32",
      "node": "v22.15.0"
    },
    "paths": {
      "data_dir": "W:\\opt\\trt-webpilot\\data",
      "uploads": "W:\\opt\\trt-webpilot\\data\\uploads",
      "downloads": "W:\\opt\\trt-webpilot\\data\\downloads",
      "screenshots": "W:\\opt\\trt-webpilot\\data\\screenshots",
      "exports": "W:\\opt\\trt-webpilot\\data\\exports",
      "logs": "W:\\opt\\trt-webpilot\\data\\logs",
      "database": "W:\\opt\\trt-webpilot\\data\\webpilot.sqlite",
      "profiles": "W:\\opt\\trt-webpilot\\data\\profiles"
    },
    "permission_level": 2,
    "token_source": "file (data/api-token)",
    "editable": false,
    "note": "Settings are read-only here and loaded from environment variables / .env. Update WEBPILOT_* variables and restart the server to change them."
  }
}
```

`token_source` is `environment (WEBPILOT_API_TOKEN)` when that variable is set.

### `GET` / `POST` / `DELETE /api/sessions`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/sessions"
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"session_id":"api-session","browser":"chromium","headless":true}' "$BASE/sessions"
curl -H "Authorization: Bearer $TOKEN" "$BASE/sessions/api-session"
curl -X DELETE -H "Authorization: Bearer $TOKEN" "$BASE/sessions/api-session"
```

`POST` delegates to `browser_launch`:

```json
{ "ok": true, "data": { "sessionId": "api-session", "browser": "chromium", "reused": false } }
```

`GET /api/sessions` returns `{"ok":true,"data":{"sessions":[...]}}`; `GET /api/sessions/:id` returns `{"ok":true,"data":{...status,"pages":[...]}}`; `DELETE` returns `{"ok":true,"data":{"closed":true}}`.

### `GET` / `POST` / `DELETE /api/profiles`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/profiles"
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"personal","display_name":"Personal","browser":"chromium"}' "$BASE/profiles"
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"headless":false}' "$BASE/profiles/personal/open"
curl -X POST -H "Authorization: Bearer $TOKEN" "$BASE/profiles/personal/close"
curl -X DELETE -H "Authorization: Bearer $TOKEN" "$BASE/profiles/personal?confirm=true"
```

- Profile names are 1–41 characters of letters, digits, hyphens or underscores.
- `POST /api/profiles` delegates to `browser_profile_create`; `POST /:name/open` to `browser_profile_open`; `POST /:name/close` to `browser_profile_close`.
- `DELETE /api/profiles/:name` returns `{"ok":true,"data":{"name":"personal","deleted":true}}` when confirmed; without confirmation it returns HTTP `400` with `CONFIRMATION_REQUIRED`.

### `GET` / `POST /api/tasks`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/tasks?limit=20&status=completed"
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"goal":"Summarize the main headings","url":"https://example.com","max_steps":10,"timeout_ms":120000}' \
  "$BASE/tasks"
```

`POST` validates `goal` (required non-empty string, max 4000), `url` (max 2048, checked by `UrlGuard.assertAllowed`), `profile` (max 41), `max_steps` (1–100), `timeout_ms` (1000–1800000) and optional `inputs` object. It starts the task in the background and returns HTTP `202`:

```json
{ "ok": true, "data": { "task_id": "task_...", "status": "queued" } }
```

`GET /api/tasks/:id` returns:

```json
{
  "ok": true,
  "data": {
    "task": {
      "id": "task_...",
      "goal": "Summarize the main headings",
      "url": "https://example.com",
      "profile": null,
      "status": "completed",
      "steps_used": 3,
      "max_steps": 10,
      "summary": "The page lists example domains...",
      "error": null,
      "approval_id": null,
      "cancel_requested": false,
      "created_at": "2026-12-30T10:00:01.000Z",
      "updated_at": "2026-12-30T10:00:05.000Z",
      "started_at": "2026-12-30T10:00:01.000Z",
      "finished_at": "2026-12-30T10:00:05.000Z"
    },
    "steps": [],
    "result": { "status": "completed", "summary": "The page lists example domains...", "evidence": [] },
    "approval": null
  }
}
```

Task statuses: `queued`, `running`, `awaiting_approval`, `completed`, `partial`, `blocked`, `failed`, `cancelled`. `POST /api/tasks/:id/resume` returns `202 {"ok":true,"data":{"task_id":"...","status":"resuming"}}`; `POST /api/tasks/:id/cancel` returns `{"ok":true,"data":<cancel result>}`; `GET /api/tasks/:id/export?format=json` returns `{"ok":true,"data":{"content":"...",...}}`.

### `POST /api/approvals/:id/decide`

An action classified as `submit`, `modify_account` or `destructive` (at permission levels 3, 4 and 5 respectively) pauses with `APPROVAL_REQUIRED` and creates a pending approval bound to a SHA-256 fingerprint of the exact tool arguments.

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/approvals?status=pending"
curl -H "Authorization: Bearer $TOKEN" "$BASE/approvals/apr_..."
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"decision":"approved","note":"Reviewed and approved by operator"}' \
  "$BASE/approvals/apr_.../decide"
```

```json
{
  "ok": true,
  "data": {
    "id": "apr_...",
    "task_id": "task_...",
    "task_goal": "Fill and submit the sign-up form",
    "tool": "browser_click",
    "description": "Click button \"Create account\"",
    "risk": "submit",
    "status": "approved",
    "created_at": "2026-12-30T10:00:04.000Z",
    "decided_at": "2026-12-30T10:00:12.000Z",
    "decision_note": "Reviewed and approved by operator",
    "consumed_at": null
  }
}
```

Invalid decision values return `400 INVALID_INPUT`; deciding a non-pending approval returns `409 CONFLICT`. A denied approval yields `PERMISSION_DENIED` when the action is retried. Approvals are one-time: after a successful retry the record has `status:"consumed"` and `consumed_at` set.

### `GET /api/screenshots` and `GET /api/screenshots/:id/file`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/screenshots?limit=50"
curl -H "Authorization: Bearer $TOKEN" "$BASE/screenshots/shot_.../file" -o capture.png
```

The list returns `{"ok":true,"data":{"screenshots":[...]}}` with records containing `id`, `session`, `label`, `path`, `createdAt` (and optional `taskId`). The `/file` route validates the stored path with `resolveWithin` against `<data-dir>/screenshots` and responds with `Content-Type: image/png` and `Cache-Control: private, max-age=60`; a missing record or file returns `404 NOT_FOUND`.

### `GET` / `POST /api/searches`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/searches"
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"query":"playwright accessibility snapshot","limit":5,"provider":"duckduckgo"}' \
  "$BASE/searches"
```

`POST` delegates to `web_search` (providers: `duckduckgo`, `brave`, `searxng`, `tavily`; `limit` 1–20, default 10) and returns `{"ok":true,"data":{"id":"srch_...","query":"...","provider":"duckduckgo","count":5,"results":[...],"untrusted_content":true}}` plus an `evidence` entry. `GET` returns `{"ok":true,"data":{"searches":[...]}}`.

### `GET` / `POST /api/datasets`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/datasets"
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Fixture companies","columns":["License","Language"]}' "$BASE/datasets"
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"query":"open source browser automation tools","columns":["License","Language"],"max_websites":5}' \
  "$BASE/datasets/research"
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"url":"https://example.com"}' "$BASE/datasets/ds_.../add-website"
curl -H "Authorization: Bearer $TOKEN" "$BASE/datasets/ds_.../rows?limit=50&offset=0"
curl -H "Authorization: Bearer $TOKEN" "$BASE/datasets/ds_.../export?format=csv"
```

`POST /api/datasets` (`dataset_create`) returns `{"ok":true,"data":{"id":"ds_...","name":"Fixture companies","columns":["License","Language"],...}}`. `GET /api/datasets` returns `{"ok":true,"data":{"datasets":[{"id":"ds_...","row_count":1,...}]}}`. `GET /api/datasets/:id/rows` returns:

```json
{
  "ok": true,
  "data": {
    "dataset_id": "ds_...",
    "name": "Fixture companies",
    "columns": ["License", "Language"],
    "total": 1,
    "offset": 0,
    "limit": 200,
    "rows": [{ "sourceUrl": "https://example.com", "License": "MIT", "Language": "TypeScript" }]
  }
}
```

`GET /api/datasets/:id/export` returns `{"ok":true,"data":{"dataset_id":"ds_...","name":"...","format":"csv","filePath":"...","rows":[...],"content":"..."}}`. Unsupported formats return `400 INVALID_INPUT` (`format must be json, csv or markdown`).

### `GET` / `POST /api/monitors`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/monitors"
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Docs changelog","url":"https://example.com/changelog","selector":"main","interval_seconds":3600,"max_checks":100}' \
  "$BASE/monitors"
curl -X POST -H "Authorization: Bearer $TOKEN" "$BASE/monitors/mon_.../check"
curl -X POST -H "Authorization: Bearer $TOKEN" "$BASE/monitors/mon_.../pause"
curl -X POST -H "Authorization: Bearer $TOKEN" "$BASE/monitors/mon_.../resume"
```

`POST /api/monitors` delegates to `website_monitor_create` (`name`, `url`, optional `selector`, `interval_seconds` 5–604800, `max_checks` 1–100000). `GET /api/monitors/:id` returns `{"ok":true,"data":{"monitor":{...},"runs":[...]}}`; `GET /api/monitors/:id/runs` returns `{"ok":true,"data":{"monitor_id":"mon_...","runs":[...]}}`. Checks respect `UrlGuard` and robots.txt; the API server runs a background scheduler at `WEBPILOT_MONITOR_POLL_MS` (default `60000`).

### `GET` / `POST /api/workflows` and `GET /api/workflow-runs`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/workflows"
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Daily digest","steps":[{"type":"search","query":"browser automation news","limit":5},{"type":"fetch","url":"https://example.com","extract":"article"}]}' \
  "$BASE/workflows"
curl -X POST -H "Authorization: Bearer $TOKEN" "$BASE/workflows/wf_.../run"
curl -H "Authorization: Bearer $TOKEN" "$BASE/workflow-runs?workflow_id=wf_...&limit=50"
```

Supported workflow step types: `agent` (`goal`, optional `url`, `max_steps`), `fetch` (`url`, `extract`), `search` (`query`, optional `limit`), `monitor_check` (`monitor_id`), `wait` (`ms`). A workflow has 1–50 steps; each nested action inherits the permission policy and approval gates. `GET /api/workflows/:id` returns `{"ok":true,"data":<workflow>}`.

`GET /api/workflow-runs` (and `POST /api/workflows/:id/run`, which returns the new run record in `data`) uses this shape:

```json
{
  "ok": true,
  "data": {
    "runs": [
      {
        "id": "wfr_...",
        "workflowId": "wf_...",
        "status": "completed",
        "result": [
          {
            "index": 0,
            "type": "search",
            "stepId": null,
            "ok": true,
            "output": { "count": 5 },
            "startedAt": "2026-12-30T10:00:02.000Z"
          }
        ],
        "createdAt": "2026-12-30T10:00:01.000Z",
        "finishedAt": "2026-12-30T10:00:05.000Z"
      }
    ]
  }
}
```

### `GET /api/audit`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/audit?limit=100"
```

```json
{
  "ok": true,
  "data": {
    "audit": [
      {
        "id": 12,
        "ts": "2026-12-30T10:00:01.000Z",
        "actor": "api",
        "action": "task.start",
        "resource": "task_...",
        "outcome": "ok",
        "details": { "url": "https://example.com", "profile": null }
      }
    ]
  }
}
```

### `GET /api/logs`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/logs?limit=200"
```

```json
{
  "ok": true,
  "data": {
    "logs": [
      {
        "time": "2026-12-30T10:00:01.000Z",
        "level": "info",
        "message": "API listening on http://127.0.0.1:4310"
      }
    ]
  }
}
```

Log lines are redacted before being kept in memory and written to `<data-dir>/logs/webpilot.log`.

### `GET /api/security`

```bash
curl -H "Authorization: Bearer $TOKEN" "$BASE/security"
```

```json
{
  "ok": true,
  "data": {
    "permissionLevel": 2,
    "levels": [
      { "risk": "read", "required_level": 0, "name": "read_only" },
      { "risk": "navigate", "required_level": 1, "name": "navigate_and_inspect" },
      { "risk": "interact", "required_level": 2, "name": "form_interaction_no_submit" },
      { "risk": "submit", "required_level": 3, "name": "approved_form_submission" },
      { "risk": "modify_account", "required_level": 4, "name": "approved_account_modification" },
      { "risk": "destructive", "required_level": 5, "name": "approved_restricted_operations" }
    ],
    "level_names": {
      "0": "read_only",
      "1": "navigate_and_inspect",
      "2": "form_interaction_no_submit",
      "3": "approved_form_submission",
      "4": "approved_account_modification",
      "5": "approved_restricted_operations"
    },
    "url_policy": {
      "allow_localhost": false,
      "allow_private_network": false,
      "allowed_hosts": [],
      "respect_robots": true,
      "fetch_timeout_ms": 20000,
      "fetch_max_bytes": 3000000
    },
    "limits": {
      "max_output_chars": 60000,
      "agent_default_max_steps": 30,
      "agent_default_timeout_ms": 180000
    },
    "pending_approvals": [],
    "decided_approvals": [],
    "recent_audit": []
  }
}
```
