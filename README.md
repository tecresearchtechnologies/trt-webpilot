# TRT WebPilot

Self-hostable universal AI browser automation and web agent platform. TRT WebPilot combines a real Playwright browser engine, 87 MCP tools, a goal-based agent, a REST API, a React dashboard and a local SQLite store in a single MIT-licensed TypeScript monorepo.

Developed by Brijesh Nishad | Full Stack Engineer

Version: 0.1.1.

## What it is

TRT WebPilot lets AI assistants (and humans) operate real websites through an explicit, auditable tool surface. Give the agent a natural-language goal and an optional start URL; it inspects the page, plans steps, interacts with elements, collects evidence and reports a structured result. The same runtime powers MCP stdio, optional MCP Streamable HTTP, the REST API and the dashboard.

It is designed to be self-hosted on a developer machine or server, with local browser profiles for authenticated work and no external service required by default.

## Features

- **87 MCP tools** covering browser sessions/pages/navigation, DOM and accessibility snapshots, element interaction, screenshot-based coordinate fallback (`browser_visual_click`) for canvas/widgets with risk classification and before/after evidence, console/network inspection, profiles, web search/fetch/extraction, datasets, monitors, workflows, tasks and approvals.
- **Goal-based agent**: deterministic planner by default; optional OpenAI-compatible or local LLM tool-calling planner for open-ended goals. Step and time budgets, cancellation, resume after approval, structured statuses (`completed`, `partial`, `blocked`, `failed`, `cancelled`) with evidence.
- **Playwright browser engine**: Chromium by default (Firefox/WebKit where installed), isolated sessions, context/page management, downloads and screenshots.
- **Persistent browser profiles**: sign in manually in a real browser window; credentials are never requested in chat prompts or stored in a vault.
- **Search, fetch and extraction**: DuckDuckGo HTML by default, optional Brave/Tavily/SearXNG, SSRF-safe fetch with robots.txt support, Readability article extraction, link/table/metadata extraction.
- **Datasets, monitors and workflows**: collect structured rows, check pages for changes with optional webhook notifications, and run multi-step workflows.
- **Dashboard and REST API**: React dashboard served by the API with tasks, live activity, approvals, profiles, datasets, monitors, logs and settings.
- **Permission and approval model**: six permission levels (0-5), risk classification, human approval bound to an exact action fingerprint, audit log and secret redaction.
- **Single local store**: SQLite with WAL mode plus data directories for profiles, screenshots, downloads, uploads, exports and logs.

## Architecture overview

```
MCP clients (stdio) ──┐
MCP HTTP (/mcp) ──────┼──> WebPilotRuntime ──> ToolRegistry (87 tools)
REST API (/api) ──────┤         │
Dashboard (React) ────┘         ├── BrowserEngine (Playwright) + ProfileManager
                                ├── AgentEngine (deterministic / LLM)
                                ├── SearchService / WebFetcher / extraction
                                ├── DatasetService / MonitorService / WorkflowService
                                ├── UrlGuard / PolicyEngine / approvals / redaction
                                └── Storage (SQLite) + data directory
```

`@trt-services/webpilot-mcp-server` hosts `WebPilotRuntime`, which wires every entry point around the same storage, browser, agent and tool registry instances. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for package layers and pipelines.

## Requirements

- Node.js `>=22.15.0` (uses built-in `node:sqlite`)
- npm (workspaces)
- A Playwright browser binary (Chromium is the default)
- Optional: a local or OpenAI-compatible model endpoint for LLM agent mode; an API key for Brave/Tavily search

## Quick start (first-time)

### Option A — from source (recommended for development)

```bash
git clone https://github.com/tecresearchtechnologies/trt-webpilot.git
cd trt-webpilot
npm install
npm run install-browsers      # installs Playwright Chromium
npm run build:all             # builds TypeScript packages and the dashboard
node packages/trt-webpilot/dist/cli.js setup --yes --client none --skip-browser-install
npm start                     # API + dashboard (default http://127.0.0.1:4310)
```

### Option B — npm package (when published)

```bash
npx @trt-services/trt-webpilot setup
# or: npm install -g @trt-services/trt-webpilot && trt-webpilot setup
```

The setup wizard checks Node.js/npm, creates the local data directory, generates a local API token (stored with restricted permissions, never printed), and can optionally add TRT WebPilot to OpenCode or Claude Desktop config without overwriting other MCP servers.

On Windows PowerShell, use `npm.cmd` if execution policy blocks `npm.ps1`.

The server listens on `127.0.0.1:4310` by default and prints the API token location on startup.

Useful CLI commands (from the repository root / installed CLI):

```bash
trt-webpilot setup    # first-time setup wizard
trt-webpilot start    # API + dashboard (+ optional MCP HTTP)
trt-webpilot mcp      # MCP server over stdio
trt-webpilot doctor   # config, database and browser checks
trt-webpilot config   # effective public configuration as JSON
trt-webpilot version
trt-webpilot help
```

From a source checkout use `node packages/trt-webpilot/dist/cli.js <command>`.

`npm run install-browsers` runs `playwright install chromium`. If you already have Chrome/Edge installed, `WEBPILOT_BROWSER_EXECUTABLE` can point to an existing executable.

## Dashboard

Open <http://127.0.0.1:4310/> after `npm start`. The dashboard is built into `apps/dashboard/dist` by `npm run build:dashboard` and served by the API process; if the build is missing, the API still runs and prints a hint. For dashboard development, `npm run dev:dashboard` starts Vite on `http://127.0.0.1:5173` and proxies `/api` and `/mcp` to `WEBPILOT_API_URL` (default `http://127.0.0.1:4310`).

## REST API and authentication

Base URL: `http://127.0.0.1:4310/api`. Examples:

```bash
TOKEN=$(cat data/api-token)
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:4310/api/status
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"goal":"Summarize the main headings","url":"https://example.com"}' \
  http://127.0.0.1:4310/api/tasks
```

`/api/health` and `/api/ready` are public. All other `/api` routes require either `Authorization: Bearer <token>` or the HttpOnly `webpilot_session` cookie issued by `POST /api/auth/login` (cookie-authenticated mutations must also send `X-WebPilot-CSRF: 1`). The bearer token is generated at `<data-dir>/api-token` on first start with mode `0600`, or supplied via `WEBPILOT_API_TOKEN`. Never commit or share this token.

## MCP client setup (stdio)

Run `trt-webpilot setup` for guided configuration, or add manually. Use an absolute path to the CLI:

```json
{
  "mcpServers": {
    "trt-webpilot": {
      "command": "node",
      "args": ["/absolute/path/to/trt-webpilot/packages/trt-webpilot/dist/cli.js", "mcp"]
    }
  }
}
```

OpenCode uses the `mcp` key (see `OPENCODE_SETUP.md`). The setup wizard merges only the `trt-webpilot` entry and creates a `.bak` backup before writing.

Logs go to stderr so they never corrupt stdio protocol frames on stdout. `mcp` works without starting the API server; it shares the same config and data directory.

An authenticated Streamable HTTP MCP endpoint is available at `/mcp` only when `WEBPILOT_MCP_HTTP_ENABLED=true`; it requires the same bearer token as the REST API and is off by default.

## Configuration

Copy `.env.example` to `.env` or set `WEBPILOT_*` variables in the environment. All settings are loaded at startup; `/api/settings` is read-only. See the full [Configuration reference](docs/guides/CONFIGURATION.md) for every supported variable, default and security recommendation.

## Security model

- **Loopback by default**: API host defaults to `127.0.0.1`; bearer token auth and security headers are enabled on all protected routes.
- **Permission levels 0-5**: `0` read-only, `1` navigate/inspect, `2` form interaction without submit (default), `3` approved form submission, `4` approved account modification, `5` approved restricted/destructive operations. Actions classified as `submit`, `modify_account` or `destructive` require an explicit human decision through the dashboard or `/api/approvals/:id/decide`, bound to a SHA-256 fingerprint of the exact tool arguments. Agents never approve their own actions.
- **SSRF guards**: `UrlGuard` validates scheme, embedded credentials, hostnames and all resolved IPv4/IPv6 addresses; `safeFetch` pins DNS and validates every redirect hop, with response size and timeout caps.
- **robots.txt**: respected by `web_fetch` by default (`WEBPILOT_RESPECT_ROBOTS=true`).
- **Path guards**: upload, download, screenshot and export paths are confined to their approved directories with symlink and traversal checks.
- **Injection scanning and redaction**: untrusted page content is wrapped and scanned for prompt-injection patterns; secrets are redacted from tool output, task goals, audit entries and logs.
- **No stealth or CAPTCHA bypass**: no anti-detection, fingerprint spoofing, proxy rotation or CAPTCHA solving. Sites that block automation are reported honestly and tasks pause for human action instead.

## Testing and checks

```bash
npm test                 # build + full Vitest suite
npm run test:unit
npm run test:security
npm run test:browser
npm run test:integration
npm run test:mcp
npm run test:e2e
npm run typecheck
npm run typecheck:dashboard
npm run lint
npm run format:check
```

Test files live under `tests/` (`unit`, `security`, `browser`, `integration`, `mcp`, `e2e` as added). Vitest runs test files sequentially with forked workers because SQLite, browser sessions and local fixture servers are stateful.

## Project layout

```
apps/
  api/                 # Express REST API, dashboard static host, optional MCP HTTP
  dashboard/           # React + Vite dashboard
packages/              # 15 workspace packages
  shared/              # Config, logger, errors, redaction, utilities
  security/            # UrlGuard, PolicyEngine, approvals, path guards, injection scan
  storage/             # SQLite schema/migrations and Storage
  browser-engine/      # Playwright sessions, pages, navigation, screenshots
  page-understanding/  # Accessibility snapshot, DOM extraction, locator resolution
  browser-profiles/    # Persistent local browser profiles
  search-engine/       # DuckDuckGo, Brave, Tavily, SearXNG providers
  extraction-engine/   # Safe fetch, robots.txt, Readability/HTML extraction
  dataset-engine/      # Dataset rows and research
  monitoring-engine/   # Website monitors, diffing, webhooks
  task-planner/        # Goal/decision planning helpers
  agent-engine/        # Deterministic and LLM goal execution
  workflow-engine/     # Workflow definitions and runs
  mcp-server/          # WebPilotRuntime, ToolRegistry, stdio & HTTP MCP
  trt-webpilot/        # Published CLI package (bin: trt-webpilot, trt-webpilot-mcp)
docs/
  ARCHITECTURE.md
  BUILD_STATUS.md
  guides/CONFIGURATION.md
  research/OPEN_SOURCE_RESEARCH.md
  architecture/, security/, api/   # documentation indexes
deploy/
  docker/, compose/                # deployment guides
scripts/
  verify.ps1, verify.sh            # full local verification
.github/workflows/
  ci.yml, publish.yml, release.yml
tests/                 # Vitest suites and local fixtures
```

## Documentation

- [INSTALLATION.md](INSTALLATION.md) — local installation and Docker Compose deployment
- [MCP_SETUP.md](MCP_SETUP.md) — generic MCP client setup (stdio and optional HTTP)
- [OPENCODE_SETUP.md](OPENCODE_SETUP.md) — OpenCode integration example
- [BROWSER_PROFILES.md](BROWSER_PROFILES.md) — persistent profiles and manual sign-in
- [AGENT_USAGE.md](AGENT_USAGE.md) — natural-language goals, planners and evidence
- [API_REFERENCE.md](API_REFERENCE.md) — REST API endpoints and authentication
- [SECURITY.md](SECURITY.md) — permissions, approvals, SSRF guards and threat model
- [CONFIGURATION.md](docs/guides/CONFIGURATION.md) — full environment variable reference
- [ARCHITECTURE.md](docs/ARCHITECTURE.md) — package layers and runtime pipelines
- [CONTRIBUTING.md](CONTRIBUTING.md) — development and contribution workflow
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md) — common issues and fixes
- [CHANGELOG.md](CHANGELOG.md) — version history
- [BUILD_STATUS.md](docs/BUILD_STATUS.md) — phase checklist and approval gates

## Release and publishing

There is one publishing path, implemented across three GitHub Actions workflows:

1. `.github/workflows/ci.yml` runs verification on pushes, pull requests and tags (lint, format, build, typecheck, tests, Docker build check).
2. `.github/workflows/release.yml` runs only on a `v*.*.*` tag push or manual dispatch with a `tag` input. It validates that the tag matches the root `package.json` version, runs the full verification suite, builds the npm tarball and source archive, and calls `scripts/github-release.mjs` to create the GitHub Release. Existing releases (and concurrent creation races) are skipped without modifying assets; genuine GitHub API or permission errors fail the workflow. Runs are serialized per tag (`concurrency`, `cancel-in-progress: false`).
3. `.github/workflows/publish.yml` triggers **only** on `release: published` (no `workflow_call`, no `workflow_dispatch`). It re-verifies the released tag and full test suite, then publishes npm workspace packages in dependency order with `--provenance` and builds/pushes the GHCR image with semver, major.minor and `latest` tags. Versions already present on npm or GHCR are skipped so existing artifacts are never overwritten. Runs are serialized per tag.

`release.yml` has `contents: write` only; `publish.yml` requests `id-token: write` for npm provenance and `packages: write` for GHCR. npm publishing requires the `NPM_TOKEN` repository secret (a clear skip message is printed if it is absent); GHCR uses `GITHUB_TOKEN`. Configure required reviewers for the `release` environment in repository settings to require human approval before publishing. Normal branch pushes never publish.

**To prepare a future release (for example `0.1.2`):** update versions and `CHANGELOG.md`, merge to `main`, then push `v0.1.2` (or dispatch `release.yml` with `tag=v0.1.2`). The release workflow creates the GitHub Release; its `published` event triggers the single publish workflow. Do not dispatch `publish.yml` manually. npm and GHCR install commands should only be used after the corresponding publish job succeeds; see [INSTALLATION.md](INSTALLATION.md).

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Attribution

Developed by Brijesh Nishad | Full Stack Engineer
