# Architecture

TRT WebPilot is an npm workspaces monorepo with 15 packages under `packages/` and two applications under `apps/`. All entry points share one composition root, `WebPilotRuntime`, so MCP clients, the REST API, the dashboard and tests exercise identical behaviour.

## Package dependency layers

```
Layer 0 (foundations):   shared, security, storage
Layer 1 (engines):       browser-engine, page-understanding, browser-profiles,
                         search-engine, extraction-engine, dataset-engine,
                         monitoring-engine, workflow-engine, task-planner,
                         agent-engine
Layer 2 (surface):       mcp-server (WebPilotRuntime + ToolRegistry + MCP transports)
Layer 3 (applications):  apps/api (Express REST + dashboard host + MCP HTTP),
                         apps/dashboard (React + Vite),
                         packages/trt-webpilot (published CLI / MCP bin)
```

- **shared**: `loadConfig`, `ensureDataDirs`, `publicConfig`, `resolveApiToken`, structured redacting logger, error types, secret redaction and ID/time helpers. Depends only on Node built-ins.
- **security**: `UrlGuard`, `safeFetch`, `PolicyEngine`, `classifyElementRisk`, approval fingerprints, `resolveWithin` path guards and prompt-injection scanning.
- **storage**: `node:sqlite` (`DatabaseSync`) with WAL mode, versioned migrations and typed repositories for tasks, steps, approvals, profiles, datasets, monitors, searches, screenshots, workflows, settings and audit entries.
- **browser-engine**: Playwright session/context/page lifecycle, navigation, input, screenshots, downloads, console/page-error/network capture.
- **page-understanding**: accessibility-oriented snapshots with stable element refs (`data-webpilot-ref`), DOM/text/link/form/table/metadata extraction and locator resolution.
- **browser-profiles**: named persistent `userDataDir` profiles under `<data-dir>/profiles`, stored in SQLite; supports headed manual sign-in without putting credentials in prompts.
- **search-engine / extraction-engine**: DuckDuckGo HTML, Brave, Tavily and SearXNG search providers; DNS-pinned `safeFetch`, `robots.txt` checks, Readability (`@mozilla/readability` + `linkedom`) and Cheerio extraction.
- **dataset-engine / monitoring-engine / workflow-engine / task-planner**: structured dataset rows and research, page-change monitors and webhooks, declarative multi-step workflows and planning helpers.
- **agent-engine**: goal execution with a deterministic planner by default and an optional OpenAI-compatible LLM tool-calling loop.
- **mcp-server**: `WebPilotRuntime`, `ToolRegistry` and 87 tool specifications, plus stdio and Streamable HTTP MCP transports.
- **apps/api / apps/dashboard / packages/trt-webpilot**: network entry points and published CLI package.

## Runtime and tool registry

`WebPilotRuntime` (`packages/mcp-server/src/context.ts`) constructs all services from `AppConfig`, creates the data directories, attaches an in-memory + rotating-file redacting log sink, opens SQLite, instantiates `UrlGuard`, `BrowserEngine`, `ProfileManager`, `SearchService`, `WebFetcher`, `DatasetService`, `MonitorService`, `WorkflowService` and the optional `ModelProvider`, then builds `ToolRegistry` and `AgentEngine`.

`ToolRegistry` (`packages/mcp-server/src/registry.ts`) is the central gate for all 87 tools across five groups: browser, profiles, web, agent and data. Every tool has a Zod schema (extended with an optional `approval_id`), a risk assessment function, metadata (`readOnly`, `destructive`, `openWorld`, `llm`), a timeout and an executor. `ToolRegistry.execute`:

1. Validates arguments against the Zod schema.
2. Redacts secrets from arguments for logging.
3. Assesses risk (statically or dynamically from element text/role/tag).
4. Runs `PolicyEngine` and, when needed, verifies or creates a human approval bound to `fingerprintAction(tool, args)`.
5. Executes with an `AbortSignal` and per-tool timeout.
6. Redacts output, truncates to `WEBPILOT_MAX_OUTPUT_CHARS`, audits the outcome and returns `ToolResult` with optional evidence.

`llmDefinitions()` exposes JSON Schema tool definitions to the LLM agent; recursive agent-management tools are excluded from the LLM tool list.

## Entry points

- **CLI / packages/trt-webpilot**: `cli.js start` starts the API server; `mcp` runs MCP stdio; `doctor`, `config`, `version` and `help` provide diagnostics. `mcp.js` is an alias bin for stdio MCP.
- **MCP stdio** (`packages/mcp-server/src/stdio.ts`): JSON-RPC over stdin/stdout using `@modelcontextprotocol/sdk`; logs go to stderr. No HTTP listener is opened.
- **MCP HTTP** (`packages/mcp-server/src/http.ts`): optional Streamable HTTP router mounted at `/mcp` only when `WEBPILOT_MCP_HTTP_ENABLED=true`; requires same bearer token as the API.
- **REST API** (`apps/api/src/server.ts`): Express 5 under `/api`, with security headers (CSP, `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Cross-Origin-Resource-Policy`), 2 MB JSON body limit, public `/health` and `/ready`, and token authentication via `Authorization: Bearer` or the HttpOnly `webpilot_session` cookie. Cookie mutations require `X-WebPilot-CSRF: 1`. Routes cover status, sessions, profiles, tasks, approvals, screenshots, searches, datasets, monitors, workflows, audit, logs, security and settings. Most mutating routes delegate to `ToolRegistry` so they inherit the same policy and approval rules.
- **Dashboard** (`apps/dashboard`): React + Vite SPA built to `apps/dashboard/dist` and served by the Express app at `/` (with SPA fallback). In development, Vite proxies `/api` and `/mcp` to `WEBPILOT_API_URL`.

## Storage and data directory layout

`ensureDataDirs` creates, under `WEBPILOT_DATA_DIR` (default `./data`):

```
data/
  webpilot.sqlite     # WAL-mode SQLite with schema_migrations (v1 initial_schema)
  api-token           # generated bearer token, mode 0600 (unless WEBPILOT_API_TOKEN is set)
  profiles/           # persistent browser profile directories
  screenshots/        # PNG captures recorded in the screenshots table
  downloads/          # browser downloads
  uploads/            # files accepted by browser_upload_file
  exports/            # dataset and task exports
  logs/               # webpilot.log (rotated at 5 MB to webpilot.log.1)
```

Core tables: `tasks`, `task_steps`, `approvals`, `profiles`, `datasets`, `dataset_rows`, `monitors`, `monitor_runs`, `searches`, `screenshots`, `audit_log`, `settings`, `workflows`, `workflow_runs` and `schema_migrations`.

## Browser, profile and page-understanding pipeline

1. `BrowserEngine` launches a Playwright browser (`BrowserName` + optional `executablePath`) and tracks sessions, contexts and pages in memory. Every navigation first passes through `UrlGuard.assertAllowed`.
2. `ProfileManager` maps a named profile to a persistent Playwright `userDataDir` and session id (`ProfileManager.sessionIdFor(name)`). Headed mode (`WEBPILOT_HEADLESS=false`) lets a human sign in directly; no password/cookie vault exists.
3. `page-understanding` takes a structured snapshot: visible text, headings, frames, dialogs and interactive elements with stable `data-webpilot-ref` attributes, ARIA labels/roles and bounding hints. Locators resolve either by ref, CSS/text selector or accessibility metadata.
4. Tools expose snapshots, text/HTML, accessibility tree, element queries, clicks, typing, uploads/downloads, screenshots, console logs, page errors and network summaries. `BrowserEngine` records console/network/dialog entries per page for inspection and evidence.

## Agent engine (deterministic + LLM)

`AgentEngine` accepts `{ goal, url?, profile?, max_steps?, timeout_ms?, inputs? }`, creates a persisted task record and runs an observe -> decide -> act -> verify loop under an `AbortController` with step and time budgets:

- **Deterministic planner** (default, no model needed): breaks the goal into steps using URL/page context and element matching, then executes specific browser/fetch tools.
- **LLM planner** (when both `WEBPILOT_AI_BASE_URL` and `WEBPILOT_AI_MODEL` are set): calls an OpenAI-compatible chat completions endpoint with the runtime's tool definitions, wraps page content as delimited untrusted data, and executes tool calls proposed by the model.

Before each tool call, the engine asks `ToolRegistry.assess` for a risk assessment, then enforces the permission policy itself (with `skipPolicy` on registry invocation to avoid double gating). Evidence, steps, screenshots and results are persisted in SQLite.

## Security pipeline

| Layer             | Implementation                                                     | Purpose                                                                                                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| URL / SSRF        | `UrlGuard`, `safeFetch`                                            | Allow only http/https, reject embedded credentials, validate hostnames and all resolved IPv4/IPv6 addresses, block loopback/private/link-local/reserved ranges unless configured, pin DNS on connect, validate every redirect, cap timeout and bytes. |
| Permissions       | `PolicyEngine`, `classifyElementRisk`                              | Map each action to `read`/`navigate`/`interact`/`submit`/`modify_account`/`destructive`; enforce `WEBPILOT_PERMISSION_LEVEL` 0-5.                                                                                                                     |
| Approvals         | `fingerprintAction`, `authorizeWithApproval`                       | Hash canonical tool+arguments (excluding `approval_id`); create a pending approval and require a human decision and exact-argument retry. One-time consumption tracked in SQLite.                                                                     |
| Filesystem        | `resolveWithin`, `assertExistingFileWithin`, `validateProfileName` | Confine uploads/downloads/screenshots/exports to approved directories; block `..`, NUL bytes, absolute escapes and symlink escapes; validate profile names.                                                                                           |
| Injection         | `scanForPromptInjection`, `wrapUntrustedContent`                   | Flag prompt-injection patterns in web content, neutralise suspicious lines and wrap untrusted text in delimiters before it reaches a model.                                                                                                           |
| Redaction & audit | `redactSecrets`, `redactUnknown`, `audit_log`                      | Strip keys, tokens, passwords, private keys, JWTs and credential query params from outputs, goals, logs and audit entries; record actor, action, outcome and resource.                                                                                |
| Transport         | API token auth, CSRF header, security headers                      | Loopback bind by default, constant-time bearer/cookie comparison, HttpOnly cookie, CSP and no proxy trust.                                                                                                                                            |

Explicit non-goals: no stealth/anti-detection, fingerprint spoofing, proxy rotation for evading bot protections, CAPTCHA solving, or credential vault that asks users to paste site secrets into chat.

## Task lifecycle

1. `queued` / `running`: task created via `POST /api/tasks` (background) or `web_agent_run`, or resumed via `/api/tasks/:id/resume` / `web_agent_resume`.
2. Each step is appended to `task_steps` with action, result and status; screenshots and evidence are stored alongside.
3. A sensitive action pauses the task with status `awaiting_approval` and an `approval_id`. A human approves or denies via the dashboard or `POST /api/approvals/:id/decide`; on approval, the task is retried with the exact `approval_id`.
4. Terminal states are `completed`, `partial`, `blocked`, `failed` and `cancelled`, each with a structured `AgentResult` (summary, evidence, source URLs, error information). `cancel_requested` and the abort signal allow cancellation at step boundaries; timeouts produce `failed` or partial results with a timeout error.
