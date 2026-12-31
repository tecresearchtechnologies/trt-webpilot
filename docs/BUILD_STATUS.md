# TRT WebPilot — Build Status

Last updated: 2026-12-30

## Current phase

Phases 0–15 are implemented locally, including the visual coordinate fallback, complete documentation set, Docker/Compose files, CI and release/publish workflows. The repository `tecresearchtechnologies/trt-webpilot` is public with `origin/main` containing the first two merged PRs. Remaining work is the **external release operation** (tag/Release, npm + GHCR publishing), which requires `NPM_TOKEN` to be configured and explicit release initiation; no server deployment has been performed.

## Environment inspection (Phase 0)

| Item                     | Result                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Workspace                | `W:\opt\trt-webpilot`                                                                                            |
| Node.js                  | v26.15.1 (requires >=22.15.0 for `node:sqlite`)                                                                  |
| npm                      | 11.21.3 (`npm.ps1` blocked by PowerShell execution policy; use `npm.cmd`)                                        |
| Git                      | 2.56.1.windows.1                                                                                                 |
| OpenCode                 | v2.7.0 (`opencode.cmd`; `.ps1` shim blocked by PowerShell execution policy)                                      |
| Docker                   | **Not installed locally** — Dockerfile/Compose are prepared; image build runs in GitHub Actions                  |
| Browsers                 | Chrome and Edge x86 present; Playwright Chromium installed and exercised by tests                                |
| Existing MCP             | `trt-workspace` configured in `~/.config/opencode/opencode.json`, connected via stdio                            |
| Existing MCP permissions | Read-only workspace filesystem, Git and GitHub read tools available; mutations gated/disabled. **Not modified.** |
| Existing `.env`          | Present at `W:\opt\.env`; contents not read/printed and not copied                                               |

## Phase checklist

| Phase                                     | Status    | Notes                                                                                                             |
| ----------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------- |
| 0 Research & architecture                 | Done      | `docs/research/OPEN_SOURCE_RESEARCH.md`, `docs/ARCHITECTURE.md`                                                   |
| 1 Repository foundation & shared packages | Done      | npm workspaces monorepo, TypeScript build, `packages/shared`                                                      |
| 2 Playwright browser engine               | Done      | `packages/browser-engine`                                                                                         |
| 3 Browser lifecycle & page understanding  | Done      | `packages/page-understanding`, sessions, snapshots, locators                                                      |
| 4 Core browser MCP tools                  | Done      | 87 MCP tools in `packages/mcp-server/src/tools`, including `browser_visual_click` fallback                        |
| 5 Browser profiles & authentication       | Done      | `packages/browser-profiles`, persistent local profiles                                                            |
| 6 AI agent & goal-based execution         | Done      | `packages/agent-engine`, deterministic planner + optional OpenAI-compatible LLM provider                          |
| 7 Search & fetch                          | Done      | `packages/search-engine`, `packages/extraction-engine` safe fetch                                                 |
| 8 Extraction & datasets                   | Done      | Readability/Cheerio extraction, `packages/dataset-engine`, CSV/JSON/Markdown export                               |
| 9 Monitoring & workflows                  | Done      | `packages/monitoring-engine`, `packages/workflow-engine`                                                          |
| 10 Dashboard                              | Done      | `apps/dashboard` React + Vite SPA served by `apps/api`                                                            |
| 11 Security hardening                     | Done      | `packages/security`: UrlGuard, PolicyEngine, approvals, path guards, injection scanning, redaction                |
| 12 Automated testing & documentation      | Done      | 10 Vitest suites (67 tests), full root documentation set, `LICENSE`, `THIRD_PARTY_NOTICES.md`                     |
| 13 Docker & Compose                       | Delivered | `Dockerfile`, `docker-compose.yml`, `.dockerignore`; image build verified in CI workflow, not locally (no Docker) |
| 14 CI / npm / GHCR publishing             | Delivered | `.github/workflows/{ci,publish,release}.yml`; publishing is manual and requires `NPM_TOKEN`                       |
| 15 GitHub Release & deployment readiness  | Ready     | Release workflow creates artifacts and GitHub Release on `v*.*.*` tag; no deployment performed                    |

## Verification results

- `npm.cmd run build:all` — passes
- `npm.cmd run typecheck:dashboard` — passes
- `npm.cmd run lint` — passes
- `npm.cmd run format:check` — passes
- `npm.cmd test` — 10 test files, 67 tests passing (unit, security, browser, integration, MCP, e2e)
- MCP stdio handshake — `initialize`, `tools/list` (87 tools), `tools/call` verified against `packages/trt-webpilot/dist/cli.js mcp`

## Acceptance criteria (§26)

| Test                                                 | Coverage          | Evidence                                                                                                                              |
| ---------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| A Unknown site, inspect & extract                    | Implemented       | `web_fetch`, `web_extract`, `browser_navigate` + `browser_snapshot`; `tests/unit/extraction.test.ts`, `tests/browser/browser.test.ts` |
| B Find form, fill, stop before submit                | Implemented       | `tests/e2e/agent.test.ts` ("fills a form from a goal and stops before submitting")                                                    |
| C Authenticated profile without exposing credentials | Implemented       | `packages/browser-profiles`, `BROWSER_PROFILES.md` (manual headed sign-in, no credential vault)                                       |
| D Multi-page/tab read-only task                      | Implemented       | `tests/browser/browser.test.ts`, `tests/integration/api.test.ts`                                                                      |
| E Dynamic JavaScript-rendered content                | Implemented       | `tests/browser/browser.test.ts` (`/spa` fixture)                                                                                      |
| F Allowed file download + location                   | Implemented       | `tests/security/security.test.ts`, `tests/integration/api.test.ts`                                                                    |
| G Restricted action blocked by approval              | Implemented       | `tests/security/security.test.ts` (semantic and visual coordinate approval enforcement)                                               |
| H Natural-language goal through MCP from OpenCode    | Protocol verified | stdio JSON-RPC handshake verified; `OPENCODE_SETUP.md` (global OpenCode config not modified)                                          |
| I Restart persists task history & profile metadata   | Implemented       | SQLite storage, `tests/helpers.ts` temp data dirs; `tests/e2e/agent.test.ts` task history assertions                                  |
| J Full test suite + Docker image build               | Partial           | Full test suite passes; Docker image build runs in `.github/workflows/ci.yml` (Docker not installed locally)                          |

## Known limitations

- No stealth, anti-detection, proxy rotation or CAPTCHA/MFA bypass (intentional non-goals).
- Deterministic planner handles structured goals; open-ended goals require an optional OpenAI-compatible model endpoint.
- Docker image cannot be built on this machine because Docker is not installed; CI builds it on Ubuntu runners.
- npm publish cannot be executed from this machine without `npm login` / `NPM_TOKEN`; GHCR publish uses GitHub Actions `GITHUB_TOKEN`.

## Approval gates

No server deployment has been performed. There is one publishing path: pushing a `v*.*.*` tag or dispatching `.github/workflows/release.yml` with a matching `tag` verifies the build and creates a GitHub Release (idempotently, without modifying existing releases); the `release: published` event then triggers `.github/workflows/publish.yml` once to publish npm (`@trt-services/*`) and GHCR (`ghcr.io/tecresearchtechnologies/trt-webpilot`), using per-tag concurrency and skipping versions that already exist. Publishing jobs use the `release` environment; configure required reviewers there to require explicit maintainer approval, and set `NPM_TOKEN` for npm publishing. Existing `trt-workspace` MCP permissions were not modified.
