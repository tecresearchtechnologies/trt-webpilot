# Contributing to TRT WebPilot

Thank you for contributing. TRT WebPilot is a self-hostable TypeScript monorepo (v0.1.0, MIT) that runs the same `WebPilotRuntime` behind MCP stdio, optional MCP HTTP, the REST API and the React dashboard. Because one runtime serves every surface, changes to tools, security policy or storage affect all entry points.

## Requirements and repository layout

- **Node.js `>=22.15.0`** (the storage layer uses built-in `node:sqlite` / `DatabaseSync`) and npm workspaces.
- A Playwright browser binary; Chromium is the default (`npm run install-browsers`), or point `WEBPILOT_BROWSER_EXECUTABLE` at an installed browser.
- On Windows PowerShell, use `npm.cmd` (the `npm.ps1` shim may be blocked by execution policy).

```
apps/
  api/                 # Express 5 REST API (/api), dashboard static host, optional MCP HTTP (/mcp)
  dashboard/           # React + Vite dashboard (apps/dashboard/dist)
packages/              # 15 workspace packages
  shared/              # Config, redacting logger, WebPilotError, redaction, utilities
  security/            # UrlGuard, safeFetch, PolicyEngine, approvals, path guards, injection scan
  storage/             # node:sqlite schema, migrations, repositories
  browser-engine/      # Playwright sessions, pages, navigation, screenshots, downloads
  page-understanding/  # Accessibility snapshots, DOM extraction, locator resolution
  browser-profiles/    # Persistent local userDataDir profiles
  search-engine/       # DuckDuckGo, Brave, Tavily, SearXNG
  extraction-engine/   # DNS-pinned safe fetch, robots.txt, Readability/HTML extraction
  dataset-engine/      # Dataset rows and research
  monitoring-engine/   # Website monitors, diffing, notification
  workflow-engine/     # Workflow definitions and sequential runs
  task-planner/        # Goal/decision planning helpers
  agent-engine/        # Deterministic planner and optional OpenAI-compatible LLM loop
  mcp-server/          # WebPilotRuntime, ToolRegistry, 87 tools, stdio & HTTP MCP
  trt-webpilot/        # Published CLI package (start, mcp, doctor, config, version, help)
docs/                  # ARCHITECTURE.md, BUILD_STATUS.md, guides/CONFIGURATION.md, research/
tests/                 # unit, security, browser, integration, mcp, e2e suites + fixtures
```

Package layers: foundations (`shared`, `security`, `storage`) → engines → surface (`mcp-server`) → applications (`apps/api`, `apps/dashboard`, `packages/trt-webpilot`). See `docs/ARCHITECTURE.md` before changing cross-package behaviour.

## Setup and commands

```bash
npm.cmd install              # install all workspace dependencies (use npm.cmd on Windows)
npm.cmd run install-browsers # playwright install chromium
npm.cmd run build:all        # tsc -b tsconfig.build.json + dashboard Vite build
npm.cmd test                 # build + full Vitest suite
```

Focused checks (all from the repository root):

| Command                           | What it runs                                            |
| --------------------------------- | ------------------------------------------------------- |
| `npm.cmd run test:unit`           | `vitest run tests/unit`                                 |
| `npm.cmd run test:security`       | `vitest run tests/security`                             |
| `npm.cmd run test:browser`        | `vitest run tests/browser`                              |
| `npm.cmd run test:integration`    | `vitest run tests/integration`                          |
| `npm.cmd run test:mcp`            | `vitest run tests/mcp`                                  |
| `npm.cmd run test:e2e`            | `vitest run tests/e2e`                                  |
| `npm.cmd run typecheck`           | `tsc -b tsconfig.build.json`                            |
| `npm.cmd run typecheck:dashboard` | TypeScript check for `@trt-services/webpilot-dashboard` |
| `npm.cmd run lint`                | `biome lint .`                                          |
| `npm.cmd run format:check`        | `biome format .`                                        |
| `npm.cmd run format`              | `biome format --write .`                                |

Local development shortcuts: `npm.cmd run dev:api` (`tsx apps/api/src/cli.ts`), `npm.cmd run dev:dashboard` (Vite on `http://127.0.0.1:5173`, proxying `/api` and `/mcp` to `WEBPILOT_API_URL`, default `http://127.0.0.1:4310`), `npm.cmd start` (built CLI `start`), `npm.cmd run start:mcp`, and `npm.cmd run cli -- doctor` / `config` / `version` / `help`.

### Formatting and linting (Biome)

Configuration lives in `biome.json` (Biome 2.6): 2-space indentation, line width `110`, automatic line endings, double quotes, semicolons always, `"recommended"` lint preset. `suspicious/noExplicitAny` and `style/noNonNullAssertion` are off, while `style/useNodejsImportProtocol` is an error — always use `node:fs`, `node:path`, `node:url`, etc. `node_modules`, `dist`, `coverage`, `.data`, `data` and `package-lock.json` are excluded from Biome. Run `npm.cmd run format` before `format:check` and `lint`.

### Test execution model

`vitest.config.ts` includes `tests/**/*.test.ts` with `environment: "node"`, `testTimeout: 90_000`, `hookTimeout: 120_000`. Because SQLite, Playwright sessions and local fixture HTTP servers are stateful, files run sequentially in forked workers: `fileParallelism: false`, `pool: "forks"`, `maxWorkers: 1`, `minWorkers: 1`, `sequence.concurrent: false`. Do not introduce `describe.concurrent` or tests that assume parallel execution; use temporary data directories and fixture servers (`tests/helpers.ts`, `tests/fixtures/server.ts`) and close them in `afterAll`.

## Adding an MCP tool

All 87 tools are defined in `packages/mcp-server/src/tools/` (`browser.ts`, `profiles.ts`, `web.ts`, `agent.ts`, `data.ts`) using `defineTool` from `packages/mcp-server/src/registry.ts`, and composed in `WebPilotRuntime` (`packages/mcp-server/src/context.ts`).

1. Add a `defineTool` entry in the matching file with a Zod object `schema`, `name`, `title`, `description`, `risk`, optional `describe`, metadata (`readOnly`, `destructive`, `openWorld`, `llm`, `timeoutMs`) and `execute`. For example, the existing read-only `browser_status` tool in `browser.ts`:

```ts
tool({
  name: "browser_status",
  title: "Browser session status",
  description:
    "Get status and pages of a browser session (launches the default session if it does not exist yet).",
  schema: z.object({ session_id: sessionId }),
  risk: "read",
  readOnly: true,
  execute: async (args) => ({ data: await runtime.browser.status(args.session_id) }),
});
```

2. `defineTool` automatically extends Zod object schemas with optional `approval_id`, converts them to JSON Schema for MCP and the LLM planner, enforces the per-tool timeout (clamped to 1s–30m30s), and routes execution through `ToolRegistry.execute`: schema validation → argument redaction → risk assessment → `PolicyEngine` / approval fingerprint → abortable execution → output redaction and `WEBPILOT_MAX_OUTPUT_CHARS` truncation → audit entry.

3. Choose the risk classification carefully. `TaskRisk` is one of `read` (level 0), `navigate` (1), `interact` (2), `submit` (3), `modify_account` (4), `destructive` (5) — see `RISK_REQUIRED_LEVEL` in `packages/security/src/permissions.ts`. `risk` may be a static value or a function `(args, ctx) => TaskRisk | Promise<TaskRisk>` using `classifyElementRisk` for element/click actions. Actions classified as `submit`, `modify_account` or `destructive` **always** require an explicit human approval bound to `fingerprintAction(tool, args)`; never auto-approve or bypass this gate. Mark truly destructive tools with `destructive: true` and `readOnly: false`, and set `llm: false` for recursive agent-management tools that must not be offered to the LLM planner.

4. Register the tool factory in `packages/mcp-server/src/context.ts` if you created a new module. If the tool should be reachable from the REST API, add a route in `apps/api/src/server.ts` that calls `runtime.registry.execute(...)` so it inherits policy and approvals rather than calling the engine directly.

5. Add tests: schema/risk/approval coverage in `tests/mcp/registry.test.ts` and `tests/security/security.test.ts`, browser behaviour in `tests/browser/browser.test.ts` if it drives Playwright, and API coverage in `tests/integration/api.test.ts` if you added an HTTP route. Update the expected tool count (currently `87`) where the suite asserts it, plus `README.md` and `docs/ARCHITECTURE.md` if user-visible capability counts change.

6. Run `npm.cmd run build:all`, `npm.cmd test`, `npm.cmd run typecheck:dashboard`, `npm.cmd run lint` and `npm.cmd run format:check`.

## Security rules

- **No secrets in the repo:** never commit `.env`, `<data-dir>/api-token`, browser profile data, API keys, JWTs or real credentials. Provide keys through environment variables only; `/api/config`, `/api/settings` and `cli config` are secret-free. Use `redactSecrets` / `redactUnknown` for any new output, and write logs through the redacting logger (stderr and `<data-dir>/logs/webpilot.log`, never stdout in MCP stdio mode).
- **No stealth or CAPTCHA bypass:** do not add anti-detection, browser fingerprint spoofing, proxy rotation for evading bot protections or CAPTCHA solving. Sites that block automation must be reported honestly and tasks should pause for human action.
- **Respect URL and filesystem guards:** route every navigation and fetch through `UrlGuard.assertAllowed` / `safeFetch` (scheme, embedded credentials, DNS resolution for all IPv4/IPv6 addresses, redirect hops, DNS pinning, timeouts and byte caps). Confine uploads, downloads, screenshots and exports with `resolveWithin` / `assertExistingFileWithin` against their approved directories. Keep `WEBPILOT_RESPECT_ROBOTS=true` behaviour intact for `web_fetch`.
- **Keep approval gates intact:** sensitive actions (`submit`, `modify_account`, `destructive`) require human approval via the dashboard or `POST /api/approvals/:id/decide` with one-time `approval_id` consumption; agents must never approve their own actions. Add audit entries for new privileged operations.
- **Treat web content as untrusted:** wrap fetched page text with `wrapUntrustedContent` and scan with `scanForPromptInjection` before it can reach an LLM.

## Commit and pull request workflow

1. Create a focused branch for one change; keep commits small and descriptive (imperative subject line, e.g. `Add approval gate for example tool`).
2. Before committing, run `npm.cmd run build:all`, `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run typecheck:dashboard`, `npm.cmd run lint` and `npm.cmd run format:check`.
3. Include tests for new behaviour and security-sensitive changes, and update `API_REFERENCE.md`, `docs/guides/CONFIGURATION.md` or `CHANGELOG.md` when the public surface changes.
4. In the PR description, state what changed, why, which commands you ran, and any security/policy implications (new risks, approvals, network or filesystem access). Do not attach real site credentials, tokens or captured private pages.
5. CI workflows are under `.github/workflows/`: `ci.yml` verifies pushes/PRs/tags, `release.yml` is triggered only by a matching `v*.*.*` tag or manual dispatch with a `tag` input and idempotently creates the GitHub Release, and `publish.yml` runs only on `release: published` (single publishing path for npm and GHCR). Configure required reviewers for the `release` environment to require explicit maintainer approval before publishing, and set `NPM_TOKEN` for npm provenance publishing.

## Licensing

TRT WebPilot is MIT-licensed (see `LICENSE`). By contributing you agree that your contribution is distributed under the same MIT terms. Runtime and development dependencies keep their own licences; see `THIRD_PARTY_NOTICES.md` and do not introduce AGPL/copyleft or unclear-licence dependencies into the distributed product. No third-party source code is copied into the repository — external projects are consumed as published npm packages (`docs/research/OPEN_SOURCE_RESEARCH.md`).
