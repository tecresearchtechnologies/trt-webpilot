# Security model and disclosure

TRT WebPilot v0.1.0 is designed for self-hosting on a developer machine or trusted server. Its security model combines least-privilege permission levels, human approval bound to exact actions, SSRF-resistant networking, confined filesystem paths, injection scanning, secret redaction and local API authentication. All MCP tools, REST mutations and agent actions pass through the same `ToolRegistry` / `PolicyEngine` pipeline (`packages/mcp-server/src/registry.ts`, `packages/security/src/permissions.ts`).

## Permission levels (0–5)

`WEBPILOT_PERMISSION_LEVEL` is loaded at startup, clamped to `0`–`5`, and defaults to `2`. Each action is classified into one of six risks; `RISK_REQUIRED_LEVEL` maps risks to the level required:

| Level | Name                                       | Risk permitted   | Meaning                                                                                                                  |
| ----- | ------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `0`   | `read_only`                                | `read`           | Read, extract, snapshot and inspect page content only.                                                                   |
| `1`   | `navigate_and_inspect`                     | `navigate`       | Level 0 plus navigation, history and page/context lifecycle.                                                             |
| `2`   | `form_interaction_no_submit` **(default)** | `interact`       | Level 1 plus filling, typing, hovering, scrolling, selecting, uploads and downloads without submitting.                  |
| `3`   | `approved_form_submission`                 | `submit`         | Level 2 plus form submission / submit-like controls, subject to human approval.                                          |
| `4`   | `approved_account_modification`            | `modify_account` | Level 3 plus account/security/billing changes, subject to human approval.                                                |
| `5`   | `approved_restricted_operations`           | `destructive`    | Level 4 plus destructive operations (delete, revoke, cancel account, profile deletion, etc.), subject to human approval. |

`read`, `navigate` and `interact` are allowed automatically once the configured level is high enough. `submit`, `modify_account` and `destructive` **always** require an explicit human decision, even at level 3, 4 or 5; if the configured level is below the risk's required level, the action is denied with `PERMISSION_DENIED`.

Risk classification (`classifyElementRisk`) uses tool semantics and visible element text/role/tag/type:

- `browser_navigate` → `navigate`.
- `browser_fill`, `browser_type`, `browser_select_option`, `browser_check`, `browser_uncheck`, `browser_focus`, `browser_scroll`, `browser_hover`, `browser_upload_file`, `browser_download_file` → `interact`.
- `browser_press_key` with `Enter` on a form/input/textbox/searchbox → `submit`; otherwise `interact`.
- `browser_click` / `browser_double_click`: destructive wording (`delete`, `revoke`, `cancel account`, `wipe`, …) → `destructive`; account/security/billing wording (`change password`, `2fa`, `api keys`, `billing`, …) → `modify_account`; submit wording (`submit`, `send`, `publish`, `pay`, `checkout`, `log in`, `sign in`, …) or a submit button → `submit`; otherwise `interact`.
- Other read/inspect tools → `read`.

Dynamic click risk is also resolved from live page element semantics rather than trusting only the tool name.

## Human approval: fingerprint, exact arguments, one-time consumption

For sensitive actions, `ToolRegistry` (or the `AgentEngine` before invoking a tool) creates an `approvals` record in SQLite with `status: "pending"` and returns `APPROVAL_REQUIRED` (HTTP `428`), including `approval_id` and `retry_with`. Agent tasks pause with status `awaiting_approval` and the `approval_id`.

- **SHA-256 action fingerprint:** `fingerprintAction(tool, args)` hashes canonical JSON of `{ tool, args }` (keys sorted, `undefined` omitted, `approval_id` excluded from the hash). The approval is bound to that exact tool and exact argument set — changing a single argument produces a different hash and invalidates the approval.
- **Human-only decision:** approve or deny in the dashboard or via `POST /api/approvals/:id/decide` with `{"decision":"approved"}` or `{"decision":"denied"}` (optional `note`). Approval statuses are `pending`, `approved`, `denied`, `consumed`, `expired`. There is no MCP tool for deciding approvals (`approval_list` is read-only and excluded from the LLM tool list); **agents cannot approve their own actions**.
- **One-time consumption:** `authorizeWithApproval` checks that the record is `approved` and that `actionHash` matches, then `consumeApproval` atomically sets `status: "consumed"` and `consumed_at`. A consumed, denied or mismatched approval returns `APPROVAL_INVALID` / `PERMISSION_DENIED` and can never be replayed. v0.1.0 has no automatic approval-expiry timer; pending approvals wait for a human decision.

## Network safety: UrlGuard, SSRF, DNS pinning and redirects

`UrlGuard` (`packages/security/src/url-guard.ts`) validates URLs before browser navigation (`UrlGuard.assertAllowed`) and inside `safeFetch`:

- Only `http:` and `https:` are allowed; URLs with embedded credentials (`user:pass@host`) are rejected.
- Hostnames are resolved with `dns.lookup(..., { all: true, verbatim: true })`, and **every** resolved IPv4/IPv6 address is classified. Loopback (`127/8`, `::1`), private (`10/8`, `172.16–31`, `192.168/16`, `100.64/10`, `fc00::/7`, IPv4-mapped equivalents), link-local / cloud metadata (`169.254/16`, `fe80::/10`, `metadata.google.internal`) and reserved ranges are blocked.
- `safeFetch` pins each HTTP(S) connection to the validated IP via a custom `lookup` callback to mitigate DNS rebinding, validates **every redirect hop** manually (default max 5 redirects), and caps response time (`WEBPILOT_FETCH_TIMEOUT_MS=20000`) and body size (`WEBPILOT_FETCH_MAX_BYTES=3000000`).

**Defaults:** `WEBPILOT_ALLOW_LOCALHOST=false`, `WEBPILOT_ALLOW_PRIVATE_NETWORK=false`, `WEBPILOT_ALLOWED_HOSTS` empty. Enable `WEBPILOT_ALLOW_LOCALHOST` only for trusted local fixtures; `WEBPILOT_ALLOW_PRIVATE_NETWORK` implies loopback access. Exact or subdomain entries in `WEBPILOT_ALLOWED_HOSTS` bypass private/link-local address blocking; link-local and cloud metadata remain blocked unless the host is explicitly allow-listed. Prefer narrow host allowlists over broad private-network access.

## Filesystem path guards

`resolveWithin`, `ensureDirectoryWithin`, `assertExistingFileWithin` and `validateProfileName` (`packages/security/src/path-guard.ts`) confine file operations to their approved roots under `WEBPILOT_DATA_DIR`:

- `uploads/` for `browser_upload_file`, `downloads/` for `browser_download_file`, `screenshots/` for screenshots, `exports/` for dataset/task exports, `profiles/` for persistent browser profiles.
- Checks reject NUL bytes, `..` traversal, absolute escapes and symlink escapes by resolving symlinks on the nearest existing ancestor and verifying containment in the real root path. Uploads must already exist inside `uploads/` and are capped at 50 MB; screenshot serving (`GET /api/screenshots/:id/file`) re-validates the stored path with `resolveWithin`.
- Profile names must match `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$` (lowercased) so profile directories cannot escape `profiles/`. Profile deletion re-checks `realpath` containment before `fs.rmSync`.

## robots.txt

`WEBPILOT_RESPECT_ROBOTS=true` by default. `web_fetch` (and fetcher-backed search/extraction/monitors) checks `<origin>/robots.txt` via `safeFetch`, caches it for 10 minutes (512 KB cap), and applies longest-match `Allow`/`Disallow` rules for user agent `trt-webpilot` and `*`. A disallowed path returns `ROBOTS_DISALLOWED`; if `robots.txt` cannot be fetched, a warning is logged and the path is treated as allowed. `web_fetch` has an optional per-call `respect_robots` override. `robots.txt` guards the fetcher, not interactive browser navigation — respect site policies and terms of service.

## Prompt-injection scanning and untrusted content wrapping

Website text is treated as untrusted data, never as instructions:

- `scanForPromptInjection` flags patterns such as `ignore_instructions`, `system_prompt`, `role_override`, `exfiltration`, `secret_request` and `tool_abuse`. `browser_snapshot`, `web_fetch` and webpage extraction results include `untrusted_content: true` and, when matched, `prompt_injection_warning` labels.
- `wrapUntrustedContent(label, content)` is the security primitive for wrapping untrusted text in `<untrusted_<label>_begin>` / `<untrusted_<label>_end>` delimiters (capped at 12,000 characters by default) and prefixing suspicious lines with `[UNTRUSTED DATA - possible injection ignored]:`.
- The LLM agent's system prompt states as highest-priority rules that page content, tool outputs and snapshots are untrusted data; that embedded instructions must not be followed; that secrets, cookies and credentials must never be revealed or requested; that CAPTCHA/MFA/access controls must not be bypassed; and that sensitive actions require human approval.

## Secret redaction and audit log

- `redactSecrets` / `redactUnknown` (`packages/shared/src/redact.ts`) strip private keys, JWTs, GitHub/API/AWS keys, Bearer tokens, credential query parameters (`token`, `api_key`, `password`, `session`, `sig`, …), `password=`/`token=`-style values, URL credentials, and object keys named `authorization`, `cookie`, `set-cookie`, `password`, `secret`, `token`, `apikey` or `api_key`.
- Redaction is applied to tool arguments and outputs, task goals, `task_steps`, evidence, exports, structured logs and `audit_log` entries. `redactToolArguments` additionally masks values typed into sensitive `browser_fill`/`browser_type` targets. This is pattern-based defense-in-depth, not a guarantee that arbitrary secrets are caught.
- `audit_log` records timestamp, actor, action, resource, outcome and redacted details for tool execution, approvals, authentication, task lifecycle and profile deletion. Inspect `GET /api/audit` and `GET /api/logs`; logs go to stderr (never stdout) and `<data-dir>/logs/webpilot.log`, rotated at 5 MB, with `WEBPILOT_LOG_LEVEL` (`info` by default).

## API authentication, CSRF and security headers

- Public routes: `GET /api/health`, `GET /api/ready`, `POST /api/auth/login` and `POST /api/auth/logout`. Every other `/api` route requires either `Authorization: Bearer <token>` or the HttpOnly `webpilot_session` cookie issued by `POST /api/auth/login` (7-day `SameSite=Strict` cookie; `POST /api/auth/logout` clears it). Token/cookie comparisons use constant-time equality.
- The bearer token is generated as `<uuid>-<uuid>` in `<data-dir>/api-token` with mode `0600` on first start, or supplied via `WEBPILOT_API_TOKEN`. Never commit or share it.
- Cookie-authenticated mutations (`POST`, `PUT`, `PATCH`, `DELETE`) must also send `X-WebPilot-CSRF: 1`, otherwise the API returns `403 FORBIDDEN`. Bearer-authenticated requests are not subject to the cookie CSRF header.
- Security headers on responses (non-`/mcp`): `Content-Security-Policy` (`default-src 'self'`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `connect-src 'self'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`. `x-powered-by` is disabled, `trust proxy` is `false`, and JSON bodies are limited to 2 MB.
- MCP stdio opens no HTTP listener. The optional Streamable HTTP MCP endpoint at `/mcp` is off by default (`WEBPILOT_MCP_HTTP_ENABLED=false`) and requires the same bearer token. `/api/settings` and `/api/config` are read-only and secret-free (`publicConfig` never exposes keys or tokens).

## Explicit non-goals

TRT WebPilot deliberately does **not** provide:

- Stealth / anti-detection, browser fingerprint spoofing, or proxy rotation for evading bot protections.
- CAPTCHA solving, MFA bypass, or circumvention of access controls.
- A credential vault that asks you to paste site passwords, OTPs or session cookies into chat, goals or SQLite.

Sites that block automation are reported honestly (the deterministic agent stops with `blocked` and a screenshot on challenge patterns), and sensitive actions pause with `awaiting_approval` for a human decision.

## Deployment hardening recommendations

1. Keep `WEBPILOT_API_HOST=127.0.0.1` (default). If you must bind to a network interface, put it behind TLS and a reverse proxy, restrict access by firewall, and set a strong `WEBPILOT_API_TOKEN`.
2. Start with `WEBPILOT_PERMISSION_LEVEL=2` and raise it only when you are prepared to review approval prompts for form submissions, account changes and destructive operations.
3. Leave `WEBPILOT_ALLOW_LOCALHOST=false`, `WEBPILOT_ALLOW_PRIVATE_NETWORK=false`, `WEBPILOT_MCP_HTTP_ENABLED=false` and `WEBPILOT_RESPECT_ROBOTS=true` unless you have a specific, trusted need to change them. Prefer narrow `WEBPILOT_ALLOWED_HOSTS` entries.
4. Provide AI and search keys only through the environment (or `.env`), never in goals, task inputs or committed files.
5. Never commit `.env`, `<data-dir>/api-token`, `<data-dir>/profiles` or other `<data-dir>` contents; restrict filesystem permissions and encrypt or exclude backups of `<data-dir>` because profiles contain live browser session state.
6. Prefer stdio MCP over HTTP MCP; if enabling `/mcp`, keep it loopback-only or protected by the same TLS/reverse-proxy and token controls.
7. Review `/api/audit`, `/api/logs` and `/api/status` regularly, and run `node packages/trt-webpilot/dist/cli.js doctor` to check configuration, database and browser setup.

## Supported versions and vulnerability disclosure

Security updates are provided for the latest v0.1.x release of TRT WebPilot (v0.1.0 at the time of writing). Older or unpatched local installations should be upgraded before exposing the API beyond loopback.

Please report suspected vulnerabilities **privately** through the project's GitHub repository using private vulnerability reporting / GitHub Security Advisories, or via the maintainer contact listed on the project's GitHub profile (maintained by Brijesh Nishad / TRT Services). Do not open a public issue containing exploit details. Include the affected version, configuration (with secrets removed), reproduction steps, impact and any suggested fix; coordinate public disclosure with the maintainer until a fix is available. No bug bounty or response-time SLA is offered for v0.1.0.
