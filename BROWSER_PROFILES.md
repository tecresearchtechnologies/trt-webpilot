# Persistent browser profiles

TRT WebPilot v0.1.2 supports named, persistent local browser profiles so you can sign in to websites yourself in a real browser window and then let the agent reuse that signed-in session — without ever typing passwords or OTPs into a chat prompt.

## How profiles work

- Each profile is a named Playwright `userDataDir` directory under `<data-dir>/profiles/<name>` (`WEBPILOT_DATA_DIR` defaults to `./data`). Browser-managed cookies, local storage and site session state live in that directory.
- Profile metadata is stored in the local SQLite database (`<data-dir>/webpilot.sqlite`, `profiles` table): `name`, `display_name`, `description`, `browser`, `created_at`, `last_used_at`. No credentials are stored there.
- Profile names are 1–41 characters of letters, digits, hyphens or underscores (validated and lowercased by `validateProfileName`). Each profile's browser session ID is `profile:<name>`.
- Profiles use Playwright `launchPersistentContext` with the profile's directory and browser (`chromium`, `firefox` or `webkit`; defaults to `WEBPILOT_BROWSER`, which defaults to `chromium`). `browser_create_context` is not available inside a persistent profile session.
- Starting, listing, inspecting and stopping profiles are exposed through both MCP tools and the REST API; all entry points share the same `ProfileManager` and `BrowserEngine`.

## Manual sign-in in a headed browser window

The global browser default is headless (`WEBPILOT_HEADLESS=true`). Set it to `false` when starting the API/CLI so browser windows are visible, including when an agent auto-opens a profile:

```bash
WEBPILOT_HEADLESS=false npm start
```

Then open your profile in a visible window and sign in yourself — including password, OTP/2FA and consent screens. `browser_profile_open` and `POST /api/profiles/:name/open` default to `headless: false` even when the global setting is headless; pass `headless: true` only for read-only reuse of an already signed-in profile.

Example with MCP tools:

```json
{"name": "browser_profile_create", "arguments": {"name": "research", "display_name": "Research account", "browser": "chromium"}}
{"name": "browser_profile_open", "arguments": {"name": "research", "headless": false}}
```

Sign in directly in the opened browser window, then close the profile (`browser_profile_close`, name `"research"`) so the local browser data is saved cleanly. Afterwards you can reuse the signed-in state with `headless: true` or by passing `"profile": "research"` to `web_agent_run` / `POST /api/tasks`. Never paste site credentials into goals, `inputs`, chat messages or environment variables.

The dashboard (`http://127.0.0.1:4310/` by default) has a **Browser profiles** page for creating, opening, closing and deleting profiles.

## MCP tools

| Tool                     | Arguments                                                 | Risk          | Notes                                                                                                                |
| ------------------------ | --------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `browser_profile_list`   | none                                                      | `read`        | Lists metadata, directory, open state and `profile:<name>` session ID.                                               |
| `browser_profile_create` | `name`, optional `display_name`, `description`, `browser` | `read`        | Creates an empty isolated profile directory and SQLite record.                                                       |
| `browser_profile_open`   | `name`, optional `headless` (default `false`)             | `navigate`    | Opens a persistent session in its own window for manual sign-in.                                                     |
| `browser_profile_close`  | `name`                                                    | `read`        | Closes the session; local profile data is kept.                                                                      |
| `browser_profile_delete` | `name`, `confirm: true`                                   | `destructive` | Permanently deletes local profile data and metadata. Requires confirmation and human approval at permission level 5. |

## REST API routes

All `/api` routes below require `Authorization: Bearer <token>` (or the HttpOnly `webpilot_session` cookie plus `X-WebPilot-CSRF: 1` for mutations). The token is generated at `<data-dir>/api-token` with mode `0600` on first start unless `WEBPILOT_API_TOKEN` is set.

```bash
TOKEN=$(cat data/api-token)
API=http://127.0.0.1:4310/api

# List profiles
curl -H "Authorization: Bearer $TOKEN" "$API/profiles"

# Create a profile
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"research","display_name":"Research account"}' \
  "$API/profiles"

# Open in a visible window for manual sign-in (headless defaults to false)
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"headless":false}' \
  "$API/profiles/research/open"

# Reuse headlessly after sign-in
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"headless":true}' \
  "$API/profiles/research/open"

# Close (keeps profile data)
curl -X POST -H "Authorization: Bearer $TOKEN" "$API/profiles/research/close"

# Delete permanently (explicit confirmation required)
curl -X DELETE -H "Authorization: Bearer $TOKEN" "$API/profiles/research?confirm=true"
```

| Route                            | Description                                                                                                      |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `GET /api/profiles`              | List profiles.                                                                                                   |
| `POST /api/profiles`             | Create a profile (delegates to `browser_profile_create`).                                                        |
| `POST /api/profiles/:name/open`  | Open a profile; `headless` defaults to `false`.                                                                  |
| `POST /api/profiles/:name/close` | Close a profile session.                                                                                         |
| `DELETE /api/profiles/:name`     | Delete a profile; requires `confirm=true` in the query string or body and writes a `profile.delete` audit entry. |

## Session isolation

- Every profile has its own directory, its own persistent browser context and its own session ID (`profile:<name>`). Cookies and local storage are not shared between profiles or with ephemeral browser sessions.
- Ephemeral agent sessions (`agent:<task_id>`) and default sessions are separate and are closed when the task finishes. The agent engine does **not** close a profile session when a task specifies `profile`.
- When a task specifies an existing profile and that profile is not open, the runtime opens it using `WEBPILOT_HEADLESS` (default `true`); if you need to see the window, run with `WEBPILOT_HEADLESS=false`. Use separate profiles per site or identity to isolate logins.
- Closing a profile ends the in-memory browser session but keeps the on-disk data; reopening restores the browser state from that directory.

## Deletion requires explicit confirmation

Deleting a profile is irreversible: it closes the session, checks via `realpath` that the directory is still inside `<data-dir>/profiles`, removes the entire directory (cookies, local storage and cached site data), and deletes the SQLite record.

- The `browser_profile_delete` MCP tool requires `confirm: true`, has `destructive` risk, and requires `WEBPILOT_PERMISSION_LEVEL=5` plus an explicit human approval decision (dashboard or `POST /api/approvals/:id/decide`) bound to the exact tool arguments. Approval is one-time and cannot be self-granted by an agent.
- `DELETE /api/profiles/:name` returns `CONFIRMATION_REQUIRED` unless `confirm=true` is supplied (query or body).
- The dashboard asks you to type the profile name before deleting.

## Session expiration

WebPilot does not manage, refresh or expire website login sessions itself, and there is no built-in session TTL for profiles. Cookie and session lifetimes are set by each website; a site can expire or invalidate its cookies at any time. When that happens, reopen the profile in a headed window and sign in manually again. Open profile sessions exist in the running process's memory and end on `browser_profile_close` or server shutdown/restart, while the persisted data under `<data-dir>/profiles/<name>` remains on disk.

Task human-approval records have statuses `pending`, `approved`, `denied`, `consumed` and `expired`, but v0.1.2 has no automatic approval-expiry timer; pending approvals wait for a human decision.

## What is and is not stored

**Stored locally**

- SQLite `profiles` metadata (name, display name, description, browser, creation and last-used timestamps).
- Browser-managed site state inside `<data-dir>/profiles/<name>` (cookies, local storage, cache). This directory is sensitive — it can contain active login sessions.
- Task results, redacted steps, evidence, screenshots and audit entries in `<data-dir>` when tasks use the profile.

**Not stored**

- No credential vault, password manager, OTP/2FA code storage, or cookie export into SQLite or chat prompts.
- The agent system prompt explicitly forbids asking for, printing, storing or transmitting secrets, cookies, tokens or session data, and instructs the agent to stop and request manual sign-in when authentication is needed.
- Tool arguments, outputs, task goals, steps, evidence, exports, audit entries and logs pass through pattern-based secret redaction (`redactSecrets` / `redactUnknown`), which strips private keys, JWTs, API/GitHub/AWS keys, Bearer tokens, credential query parameters and `password=`/`token=`-style values. Sensitive `browser_fill`/`browser_type` values are masked in step records.

Redaction is defense-in-depth, not a mathematical guarantee; treat profile directories, screenshots and exports as sensitive data.

## Security best practices

1. Keep `WEBPILOT_API_HOST=127.0.0.1` (the default) on a single-user machine; if exposing it, use TLS, a reverse proxy, firewall rules and a strong `WEBPILOT_API_TOKEN`.
2. Never commit `.env`, `<data-dir>/api-token` or `<data-dir>/profiles` to version control (`.gitignore` excludes local data). Restrict OS permissions and backups on `<data-dir>`.
3. Use a separate profile per site or identity, ideally with a dedicated low-privilege account rather than your primary admin account.
4. Open profiles headed only for sign-in, then close them when finished; reuse signed-in profiles headlessly for read-only work.
5. Start with `WEBPILOT_PERMISSION_LEVEL=2` and review every approval prompt before allowing form submission, account changes or destructive operations.
6. Leave `WEBPILOT_ALLOW_LOCALHOST` and `WEBPILOT_ALLOW_PRIVATE_NETWORK` at `false` unless you specifically need local fixtures, and keep `WEBPILOT_RESPECT_ROBOTS=true`.
7. Review `/api/audit` and `/api/logs` periodically, and avoid sharing exported tasks or screenshots that may contain private page content.

## Honest limits

- **No CAPTCHA, MFA or bot-check bypass.** WebPilot has no stealth mode, anti-detection, fingerprint spoofing or proxy rotation. When the deterministic agent detects a human-verification / CAPTCHA / anti-bot challenge (for example "verify you are human", "complete the captcha" or a Cloudflare challenge), it captures a screenshot and stops with status `blocked` and an explicit message that manual action is required.
- **Tasks pause for human sign-in and approval.** Sign-in / log-in and submit-like actions are classified as `submit` risk; sensitive actions pause a task with status `awaiting_approval` and an `approval_id` until a human decides through the dashboard or `/api/approvals/:id/decide`. Agents cannot approve their own actions.
- A signed-in profile does not grant blanket permission to act on your behalf: form submissions, account/security/billing changes and destructive actions still require the configured permission level and explicit human approval.
