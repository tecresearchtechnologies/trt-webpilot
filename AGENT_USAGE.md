# Natural-language web agent usage

Give TRT WebPilot v0.1.2 a goal in plain language and an optional start URL. The agent inspects the page, plans and executes steps under a strict permission policy, collects evidence (source URLs, extracted text, screenshots), and returns a structured result. The same `AgentEngine` powers MCP stdio, optional MCP HTTP, `POST /api/tasks` and the dashboard.

## Starting a task

### MCP: `web_agent_run`

| Field        | Required | Type / bounds                          | Description                                                                                                             |
| ------------ | -------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `goal`       | yes      | string, 1–4000 chars                   | Natural-language goal, e.g. `"Open https://example.com and extract the main text"`.                                     |
| `url`        | no       | absolute `http(s)` URL, max 2048 chars | Optional start URL (validated by `UrlGuard`).                                                                           |
| `profile`    | no       | string, 1–41 chars                     | Optional **browser profile** name; must already exist. Note the parameter is named `profile`, not `browser_profile`.    |
| `max_steps`  | no       | integer 1–100                          | Step budget; default `WEBPILOT_AGENT_MAX_STEPS=30`.                                                                     |
| `timeout_ms` | no       | integer 1000–1800000                   | Time budget in milliseconds; default `WEBPILOT_AGENT_TIMEOUT_MS=180000` (3 minutes).                                    |
| `inputs`     | no       | object (`Record<string, unknown>`)     | Optional structured inputs made available to the agent (passed into the LLM user prompt as JSON, capped at 4000 chars). |

Example MCP tool call:

```json
{
  "name": "web_agent_run",
  "arguments": {
    "goal": "Open https://example.com and extract the main headings",
    "url": "https://example.com",
    "max_steps": 15,
    "timeout_ms": 120000
  }
}
```

`web_agent_run` runs to a terminal state, an approval pause or a failure and returns an `AgentResult` with a short human-readable summary.

### REST API: `POST /api/tasks`

```bash
TOKEN=$(cat data/api-token)
API=http://127.0.0.1:4310/api

curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "goal": "Open https://example.com and extract the main headings",
    "url": "https://example.com",
    "profile": "research",
    "max_steps": 20,
    "timeout_ms": 120000,
    "inputs": {"topic": "release notes"}
  }' \
  "$API/tasks"
```

This starts the task in the background and returns HTTP `202` with `{"ok":true,"data":{"task_id":"task_...","status":"queued"}}`. Check progress with `GET /api/tasks/:id` (includes the task summary, recorded steps, current result and any approval). The `profile` must already exist — see [BROWSER_PROFILES.md](BROWSER_PROFILES.md) for manual sign-in.

## Deterministic planner (default) and optional LLM planner

**Deterministic planner (default, no model or external calls required).** The goal is parsed into intents and directives such as `open`, `new_tab`, `click`, `fill`, `press`, `wait`, `extract_text`, `extract_links`, `extract_tables`, `extract_forms`, `back`, `forward` and `reload`. Use explicit, step-by-step phrasing for best results:

```text
Open https://example.com then extract the page text
Open https://example.com then click "Docs" then extract links
Fill "Search" with "widgets" (do not submit)
```

For search goals without a start URL (for example `search the web for playwright accessibility`), the planner calls `web_search`. At the default permission level (`2`), form filling stops before submitting. If no actionable instruction can be derived from the goal, the task fails with an `INVALID_INPUT` message telling you to phrase explicit steps or configure an AI endpoint.

**Optional LLM tool-calling planner.** Set both `WEBPILOT_AI_BASE_URL` and `WEBPILOT_AI_MODEL` to enable an OpenAI-compatible chat completions endpoint (local or hosted); `WEBPILOT_AI_API_KEY` is optional for local servers, and `WEBPILOT_AI_PROVIDER` defaults to `openai-compatible` when a base URL is set. The model receives the runtime's tool definitions (recursive agent-management tools such as `web_agent_run` are excluded) and proposes tool calls until it calls `finish(status, summary, data, evidence)`. Website content is wrapped as delimited untrusted data and scanned for prompt-injection patterns before reaching the model. Configuration is loaded at startup; `/api/settings` is read-only.

## Observe → decide → act → verify loop

1. **Observe:** take a structured snapshot (`browser_snapshot`, accessibility tree, DOM/text extraction) with stable element refs (`e1`, `e2`, … via `data-webpilot-ref`), ARIA labels/roles, headings, dialogs and visible text.
2. **Decide:** choose the next directive or tool call within the policy and budget; for sensitive actions, request human approval instead of executing.
3. **Act:** run the browser/fetch tool through `ToolRegistry` with risk assessment and an `AbortSignal`; each step is appended to `task_steps` with redacted action and result.
4. **Verify:** re-inspect the page after important actions, recover from stale refs with a fresh snapshot, and attach evidence (source URLs, extracted snippets, screenshots) before finishing.

**Budgets:** `max_steps` counts recorded steps (1–100, default 30); `timeout_ms` is enforced by an `AbortController` and timer (1000–1800000 ms, default 180000 ms; the executor clamps to 30 minutes). Cancellation is checked at step boundaries. Timeouts produce `failed` with `TIMEOUT`; an exhausted LLM step budget produces `partial` with `LIMIT_REACHED`.

## Task statuses

| Status              | Meaning                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `queued`            | Task record created; background execution pending.                                                                         |
| `running`           | Actively executing the plan.                                                                                               |
| `awaiting_approval` | Paused on a `submit`, `modify_account` or `destructive` action with an `approval_id`; a human must decide.                 |
| `completed`         | Terminal: the goal was achieved.                                                                                           |
| `partial`           | Terminal: some work succeeded, but the goal was only partially achieved (e.g. step budget exhausted or some steps failed). |
| `blocked`           | Terminal: stopped by an anti-bot/CAPTCHA challenge or a denied approval with no alternative path.                          |
| `failed`            | Terminal: unrecoverable error, timeout or no actionable instruction.                                                       |
| `cancelled`         | Terminal: cancelled by the user.                                                                                           |

`completed`, `partial`, `blocked`, `failed` and `cancelled` are terminal. `web_agent_cancel` can transiently report `cancelling` before the task finishes.

## Evidence, screenshots and source URLs

An `AgentResult` contains `taskId`, `status`, `goal`, `summary`, optional `data`, `stepsUsed`, `evidence`, optional `error`, optional `approval`, `startedAt` and `finishedAt`. Evidence items have a `type` (`url`, `text`, `screenshot`, `element`, `file`, `search`), optional `label`, `url`, `text`, `path`, and `capturedAt` — redacted, deduplicated and capped at 80 items. Source URLs are recorded as `url` evidence alongside extracted text; screenshots are PNGs saved under `<data-dir>/screenshots` and recorded in the `screenshots` table.

```bash
# List screenshots for a task, then fetch one by id
curl -H "Authorization: Bearer $TOKEN" "$API/screenshots?task_id=task_..."
curl -H "Authorization: Bearer $TOKEN" "$API/screenshots/shot_.../file"
```

MCP equivalents include `task_screenshot_list` and `web_agent_get_result`.

## Resume, cancel, history and export

After a human approves or denies a pending request in the dashboard or via `POST /api/approvals/:id/decide`, resume the task:

```bash
# Approve (human decision only)
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"decision":"approved","note":"Reviewed"}' \
  "$API/approvals/apr_.../decide"

# Resume the paused task
curl -X POST -H "Authorization: Bearer $TOKEN" "$API/tasks/task_.../resume"

# Cancel a running, queued or awaiting-approval task
curl -X POST -H "Authorization: Bearer $TOKEN" "$API/tasks/task_.../cancel"

# Export the task (markdown default, or ?format=json)
curl -H "Authorization: Bearer $TOKEN" "$API/tasks/task_.../export?format=markdown"
```

| MCP tool               | Purpose                                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `web_agent_run`        | Run a goal (schema above).                                                                                                                   |
| `web_agent_resume`     | Resume a task (`task_id`, optional `timeout_ms`); stays `awaiting_approval` if the approval is still pending.                                |
| `web_agent_status`     | Status, step usage, error and current approval state.                                                                                        |
| `web_agent_cancel`     | Request cancellation.                                                                                                                        |
| `web_agent_get_result` | Structured `AgentResult` with evidence.                                                                                                      |
| `web_agent_get_steps`  | Recorded execution steps (redacted).                                                                                                         |
| `task_history_list`    | Newest-first task list (`limit` 1–200, default 50; optional `status` filter).                                                                |
| `task_history_get`     | Full history entry (`task_id`, `include_steps` default `true`).                                                                              |
| `task_history_export`  | Write redacted JSON or Markdown (default `markdown`) to `<data-dir>/exports/task-<export-id>.<ext>` (generated export ID, `.json` or `.md`). |
| `task_screenshot_list` | List evidence screenshots (optional `task_id`, `limit` 1–500).                                                                               |
| `approval_list`        | List human approval requests (read-only; no MCP tool can decide approvals).                                                                  |

REST history/audit routes: `GET /api/tasks`, `GET /api/tasks/:id`, `GET /api/tasks/:id/steps`, `GET /api/tasks/:id/export`, `GET /api/approvals`, `GET /api/audit`, `GET /api/logs`.

## Interaction strategy order

Use the most reliable, least brittle targeting method first:

1. **Accessibility / semantic locators first.** Call `browser_snapshot` to obtain stable refs (`e1`, `e2`, …) and ARIA roles/names, then use `browser_click` / `browser_fill` with the ref or semantic target (role+name, label, placeholder, text). Prefer refs over CSS; never guess coordinates when a semantic target exists.
2. **DOM / text / CSS fallbacks.** Use `browser_get_elements`, `browser_find_element`, `browser_get_text`, `browser_get_html`, `browser_get_links`, `browser_get_forms` and `browser_get_tables`; resolve locators by text/label/placeholder/test-id and use CSS selectors only when semantic information is insufficient.
3. **`browser_visual_click` only as a last resort** for canvas or custom widgets with no reliable semantic or DOM locator. It captures before/after screenshots, clicks viewport coordinates (`x`, `y`), can type text into the focused target, and reports whether the rendered page changed. Provide `reason` explaining why semantic locators were insufficient.

After each important action, inspect the page again to verify the intended outcome rather than repeating a failed action blindly.

## Troubleshooting

| Symptom                                            | What to check                                                                                                                                                                                                                       |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID_INPUT: No actionable instruction in goal` | Phrase explicit steps (`Open <url> then extract ...`) or configure an OpenAI-compatible endpoint (`WEBPILOT_AI_BASE_URL` + `WEBPILOT_AI_MODEL`) for open-ended goals.                                                               |
| `TARGET_NOT_FOUND`                                 | Take a fresh `browser_snapshot`; the ref may be stale or the element may load dynamically / live in a frame. Avoid repeating the same click.                                                                                        |
| Status `blocked` with CAPTCHA/anti-bot message     | Automated bypass is not supported. Sign in or complete the challenge manually in a headed profile, capture a screenshot as evidence, and retry.                                                                                     |
| `awaiting_approval` / `PERMISSION_DENIED`          | A human must approve via the dashboard or `/api/approvals/:id/decide`; agents cannot self-approve. Raise `WEBPILOT_PERMISSION_LEVEL` only if you intend to review approval prompts for sensitive actions.                           |
| `TIMEOUT`                                          | Increase `timeout_ms` (up to 1800000), split the goal into smaller tasks, or check slow pages/network.                                                                                                                              |
| `partial` with `LIMIT_REACHED`                     | Raise `max_steps` (up to 100) or narrow the goal.                                                                                                                                                                                   |
| `URL_BLOCKED`                                      | Only `http`/`https` without embedded credentials are allowed; `localhost`, private networks and metadata addresses are blocked by default (`WEBPILOT_ALLOW_LOCALHOST`, `WEBPILOT_ALLOW_PRIVATE_NETWORK`, `WEBPILOT_ALLOWED_HOSTS`). |
| `ROBOTS_DISALLOWED` on `web_fetch`                 | `WEBPILOT_RESPECT_ROBOTS=true` by default; `web_fetch` accepts an optional `respect_robots` override, but respect site policies and terms.                                                                                          |
| Authentication required                            | Do not supply credentials to the agent. Open a persistent browser profile headed and sign in manually, then pass `profile` to the task.                                                                                             |
| Unexpected policy or runtime behavior              | Inspect `GET /api/tasks/:id` (steps + approval), `GET /api/logs`, `GET /api/audit`, and run `node packages/trt-webpilot/dist/cli.js doctor` and `config`.                                                                           |
