# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.2] - 2026-12-31

### Fixed

- **Release workflow idempotency:** `release.yml` now checks for an existing GitHub Release before creating one, safely handles concurrent creation races, and fails on genuine GitHub API or permission errors. Existing releases and their assets are never overwritten.
- **Single publishing path:** removed the `workflow_call` publisher invocation; `publish.yml` triggers only on `release: published`, with per-tag concurrency controls, tag/version verification, npm registry error checks, GHCR existing-tag checks, and preserved npm provenance and GHCR tags.

### Changed

- Bumped root, API and all 15 publishable workspace packages (plus dependency references, lockfile, runtime `APP_VERSION` and MCP user-agent strings) to `0.1.2`.
- Added `tests/unit/release-workflows.test.ts` covering duplicate, missing, concurrent-race and API-error release scenarios, and updated README/CONTRIBUTING/BUILD_STATUS/release docs to describe the verified single publishing path.

## [0.1.1] - 2026-12-31

### Added

- `trt-webpilot setup` wizard for first-time local setup: Node/npm checks, Playwright Chromium detection, data directory creation, local API token creation (never printed), optional MCP config merge for OpenCode/Claude Desktop (backup `.bak`, preserves other MCP entries), doctor summary, and next-step guidance.
- Non-interactive setup flags (`--yes`, `--non-interactive`, `--data-dir`, `--client`, `--config-path`, `--install-browser`, `--skip-browser-install`, `--print-config`).

### Changed

- Bumped workspace and publishable package versions to `0.1.1` and aligned runtime version/constants and user-agent strings.
- Updated README/installation/MCP/OpenCode/agent/security/troubleshooting docs for v0.1.1 commands and setup flow.
- Normalized public attribution to: `Developed by Brijesh Nishad | Full Stack Engineer`.

### Security

- Setup does not print secrets/tokens, does not overwrite unrelated MCP config entries, and creates a backup before writing config files.

## [0.1.0] - 2026-12-30

Initial self-hosted release of TRT WebPilot, an MIT-licensed TypeScript monorepo combining a real Playwright browser engine, MCP tools, a goal-based agent, a REST API and a local SQLite store. Developed by Brijesh Nishad | Full Stack Engineer.

### Added

- **Monorepo foundation:** npm workspaces with 15 packages under `packages/` and two applications under `apps/api` and `apps/dashboard`, TypeScript project-reference builds, Biome lint/format configuration, Vitest suites, `.env.example`, MIT `LICENSE`, `THIRD_PARTY_NOTICES.md`, `Dockerfile`, `docker-compose.yml` and GitHub Actions CI/publish/release workflows (prepared locally; no packages published or releases tagged).
- **Playwright browser engine:** Chromium by default (Firefox/WebKit where installed), isolated sessions, context and page management, accessibility-oriented snapshots with stable `data-webpilot-ref` element references, DOM/text/link/form/table/metadata extraction, locator resolution, screenshots, downloads and console/page-error/network capture.
- **87 MCP tools** across browser, profiles, web, agent and data groups, exposed over MCP stdio and optional authenticated Streamable HTTP (`WEBPILOT_MCP_HTTP_ENABLED=false` by default), including `browser_visual_click` as a last-resort screenshot-based coordinate fallback with before/after evidence for canvas or custom widgets where semantic locators are unavailable.
- **Goal-based agent engine:** deterministic planner by default with no external model required, plus optional OpenAI-compatible LLM tool-calling mode when `WEBPILOT_AI_BASE_URL` and `WEBPILOT_AI_MODEL` are configured. Step and time budgets, cancellation, resume after approval, structured task statuses (`queued`, `running`, `awaiting_approval`, `completed`, `partial`, `blocked`, `failed`, `cancelled`) and persisted evidence.
- **Persistent browser profiles:** named isolated `userDataDir` profiles under `<data-dir>/profiles` for manual sign-in in a real browser window; no credential vault or site secrets in chat prompts.
- **Search, safe fetch and extraction:** DuckDuckGo HTML by default with optional Brave, Tavily and SearXNG providers; DNS-pinned `safeFetch` with `robots.txt` checks, Readability article extraction, link/table/metadata/JSON-LD extraction, and prompt-injection scanning of untrusted page content.
- **Datasets, monitors and workflows:** structured dataset rows and web research with null (never fabricated) missing values and JSON/CSV/Markdown export; website change monitors with baseline hashing, diffing, background polling and optional webhook notifications; declarative sequential workflows (`agent`, `fetch`, `search`, `monitor_check`, `wait`) with run history.
- **REST API and dashboard:** Express 5 API at `http://127.0.0.1:4310/api` with bearer token or HttpOnly cookie authentication, CSRF header for cookie mutations, security headers, 2 MB JSON body limit, and routes for status, config, settings, sessions, profiles, tasks, approvals, screenshots, searches, datasets, monitors, workflows, workflow runs, audit, logs and security. React + Vite dashboard built to `apps/dashboard/dist` and served by the API process, covering tasks, live activity, approvals, profiles, datasets, monitors, logs and settings.
- **Local storage and CLI:** WAL-mode SQLite (`node:sqlite`) with versioned migrations and repositories in `<data-dir>/webpilot.sqlite`, data directories for profiles, screenshots, downloads, uploads, exports and rotating redacted logs, plus `trt-webpilot` CLI commands `start`, `mcp`, `doctor`, `config`, `version` and `help`.
- **Documentation:** `README.md`, `docs/ARCHITECTURE.md`, `docs/BUILD_STATUS.md`, `docs/guides/CONFIGURATION.md`, `docs/research/OPEN_SOURCE_RESEARCH.md`, `API_REFERENCE.md`, `CONTRIBUTING.md`, `TROUBLESHOOTING.md` and this changelog.
- **Tests:** 67 automated tests across `tests/unit`, `tests/security`, `tests/browser`, `tests/integration`, `tests/mcp` and `tests/e2e`, run sequentially with forked Vitest workers against local fixture servers.

### Security

- **Permission levels 0–5** (`WEBPILOT_PERMISSION_LEVEL`, default `2`) with risk classification (`read`, `navigate`, `interact`, `submit`, `modify_account`, `destructive`). Sensitive actions require explicit human approval via the dashboard or `POST /api/approvals/:id/decide`, bound to a SHA-256 fingerprint of the exact tool arguments and consumable once; agents cannot approve their own actions.
- **SSRF and URL guards:** `UrlGuard` validates scheme, embedded credentials, hostnames and all resolved IPv4/IPv6 addresses; `safeFetch` pins DNS on connect, validates every redirect hop and caps timeout and response size. Loopback, private networks and cloud metadata addresses are blocked by default.
- **Filesystem and transport guards:** `resolveWithin` confines uploads, downloads, screenshots and exports to approved directories with traversal, NUL-byte and symlink checks; loopback bind by default, constant-time token comparison, HttpOnly `SameSite=Strict` session cookie, `X-WebPilot-CSRF: 1` for cookie mutations, security headers and no proxy trust.
- **Redaction and audit:** secrets, tokens, keys, JWTs and credential URL parts are redacted from tool output, task goals, audit entries and logs; prompt-injection patterns are detected and untrusted content is wrapped before reaching an LLM.
- **Explicit non-goals:** no stealth/anti-detection, fingerprint spoofing, proxy rotation for evading bot protections or CAPTCHA solving. Automation blocks are reported honestly and tasks pause for human action.
