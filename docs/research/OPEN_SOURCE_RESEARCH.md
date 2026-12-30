# Open Source Research — Phase 0

Research date: 2026-12-29. Research was performed by inspecting public repositories through the
read-only `trt-workspace` MCP GitHub integration (repository metadata, license, activity) and by
fetching public README/package metadata from GitHub. No proprietary source code was accessed,
downloaded, or copied. No third-party code was copied into TRT WebPilot in Phase 0; dependencies
are installed from their official npm registries.

## TinyFish public capabilities (documentation review only)

Reviewed pages: `docs.tinyfish.ai/tinyagent`, `docs.tinyfish.ai/tinyagent/api/agent/endpoints`,
`docs.tinyfish.ai/key-concepts/browser-profiles`, `docs.tinyfish.ai/faq`,
`docs.tinyfish.ai/using-with-ai` (public documentation, accessed 2026-12-29).

Observed publicly documented capabilities:

- **Goal-based web automation**: a URL + natural-language `goal`; the platform operates a real website.
- **Run model**: synchronous `/run`, asynchronous `/run-async`, batch `/run-batch`, streaming `/run-sse`
  with run lifecycle, cancellation for async/batch/SSE runs, streaming URL for live browser viewing.
- **Browser profiles**: at least two browser behaviour profiles (`lite` standard Chromium, `stealth`
  modified browser) plus proxy configuration. We intentionally do **not** implement stealth /
  anti-detection / CAPTCHA bypass features.
- **Products around the agent**: TinySearch (web search API), TinyFetch (web fetch), TinyBrowser
  (remote browser sessions), TinyMonitor (monitoring), TinyResearch, TinySet (datasets), TinyVault
  (credentials), TinyProfile (saved browser sessions), live browser preview.
- **MCP integration**: remote MCP server with OAuth 2.1 for AI assistants.
- **Structured output** and **structured errors** (success vs goal failure vs infrastructure failure).
- Honest public limitations: CAPTCHAs unsolved, login persistence limited, stealth not guaranteed.

Design takeaways adopted (independently implemented, no code copied):

- Goal + optional start URL, step/time budgets, structured statuses (`completed`, `partial`,
  `blocked`, `failed`), evidence and source URLs.
- Async task model with cancellation, status, steps, results and screenshots/evidence.
- Separate search, fetch, monitoring and dataset capabilities around a shared browser engine.
- Persistent browser profiles for authenticated work, with the explicit rule that credentials are
  never placed in prompts; manual sign-in happens in a real browser window.
- We deliberately **reject** stealth/anti-detection, CAPTCHA solving and proxy rotation to bypass
  bot protections. TRT WebPilot respects site restrictions and pauses for human action instead.

## Candidate open-source projects

| Project                                                                                               | Purpose                                                  | Licence                                     | Useful components / patterns                                                                                      | Reuse decision                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [microsoft/playwright](https://github.com/microsoft/playwright)                                       | Cross-browser automation (Chromium, Firefox, WebKit)     | Apache-2.0                                  | Browser/context/page API, locators, frames, downloads, network, console, trace, accessibility snapshot            | **Adopt as dependency** (official npm `playwright`). No source copied.                                                                                            |
| [microsoft/playwright-mcp](https://github.com/microsoft/playwright-mcp)                               | MCP server exposing Playwright to LLMs                   | Apache-2.0                                  | Accessibility-tree-first interaction, snapshot + ref-based tool design, session isolation, tool naming/ergonomics | **Pattern reference only.** Implemented our own tool layer and page-understanding on Playwright directly.                                                         |
| [browser-use/browser-use](https://github.com/browser-use/browser-use)                                 | Python AI browser agent                                  | MIT                                         | Goal loop, per-step observation/action/verify cycle, agent history, REPL-style page interaction                   | **Pattern reference only.** Python codebase; our agent is independent TypeScript. No stealth/anti-bot features adopted.                                           |
| [browserbase/stagehand](https://github.com/browserbase/stagehand)                                     | TypeScript SDK for AI browser interaction and extraction | MIT                                         | `act`/`extract`/`observe` separation, tool-level abstractions, Playwright underneath                              | **Pattern reference only.** Reimplemented as typed packages with Zod schemas.                                                                                     |
| [Skyvern-AI/skyvern](https://github.com/Skyvern-AI/skyvern)                                           | AI browser workflow automation                           | AGPL-3.0                                    | Vision+DOM planning, workflow definitions                                                                         | **No code reuse** (AGPL-3.0 copyleft incompatible with our permissive MIT distribution unless the whole work is AGPL). Studied publicly documented concepts only. |
| [apify/crawlee](https://github.com/apify/crawlee)                                                     | Node.js crawling/scraping library                        | Apache-2.0                                  | Request queues, retry/backoff, Cheerio/Playwright crawler composition, robots handling patterns                   | **Pattern reference only**, no dependency added in v0.1. Lightweight custom fetch/search/rate-limit module instead.                                               |
| [puppeteer/puppeteer](https://github.com/puppeteer/puppeteer)                                         | Chrome automation                                        | Apache-2.0                                  | Alternative to Playwright                                                                                         | **Not adopted**; Playwright is the single browser engine to avoid duplicate drivers.                                                                              |
| [mozilla/readability](https://github.com/mozilla/readability)                                         | Standalone article extraction                            | Apache-2.0                                  | Main-content extraction from DOM                                                                                  | **Adopt as dependency** (`@mozilla/readability`).                                                                                                                 |
| [cheeriojs/cheerio](https://github.com/cheeriojs/cheerio)                                             | Server-side HTML parsing/traversal                       | MIT                                         | Links, tables, metadata, forms extraction from fetched HTML                                                       | **Adopt as dependency** (`cheerio`).                                                                                                                              |
| [executeautomation/mcp-playwright](https://github.com/executeautomation/mcp-playwright)               | Playwright MCP server                                    | MIT                                         | MCP tool catalogue shape, schema validation patterns                                                              | **Pattern reference only.**                                                                                                                                       |
| [AgentDeskAI/browser-tools-mcp](https://github.com/AgentDeskAI/browser-tools-mcp)                     | Browser debugging MCP tools                              | MIT                                         | Console/network inspection tool ideas                                                                             | **Pattern reference only.**                                                                                                                                       |
| [kontext-security/browser-use-mcp-server](https://github.com/kontext-security/browser-use-mcp-server) | Browser-use MCP bridge                                   | MIT                                         | MCP bridge ergonomics                                                                                             | **Pattern reference only.**                                                                                                                                       |
| [browserbase/mcp-server-browserbase](https://github.com/browserbase/mcp-server-browserbase)           | Browserbase/Stagehand MCP server                         | Apache-2.0 (repo archived)                  | Cloud session patterns                                                                                            | **Not adopted** (archived, cloud-coupled).                                                                                                                        |
| [steel-dev/steel-browser](https://github.com/steel-dev/steel-browser)                                 | Self-hosted browser API/sandbox                          | Apache-2.0                                  | Session lifecycle, self-hosted browser API patterns                                                               | **Pattern reference only.**                                                                                                                                       |
| [browserless/browserless](https://github.com/browserless/browserless)                                 | Self-hosted headless browsers                            | NOASSERTION (custom licence; not OSI-clear) | Deployment/operational ideas                                                                                      | **No code reuse** — licence unclear/non-standard.                                                                                                                 |
| [ulixee/hero](https://github.com/ulixee/hero)                                                         | Browser automation for scraping                          | MIT                                         | Human-like interaction primitives                                                                                 | **Not adopted**; overlaps Playwright.                                                                                                                             |
| [microsoft/playwright-python](https://github.com/microsoft/playwright-python)                         | Python Playwright bindings                               | Apache-2.0                                  | —                                                                                                                 | **Not adopted** (Python).                                                                                                                                         |
| [mendableai/firecrawl](https://github.com/firecrawl/firecrawl) / firecrawl/firecrawl                  | Crawl/fetch/extract service                              | AGPL-3.0                                    | Fetch/extract API shape                                                                                           | **No code reuse** (AGPL). Independent fetch/extraction implemented.                                                                                               |
| [modelcontextprotocol/servers-archived](https://github.com/modelcontextprotocol/servers-archived)     | Archived reference MCP servers                           | MIT                                         | MCP conventions                                                                                                   | **Not adopted** (archived).                                                                                                                                       |

Activity note: all adopted/reference projects except `modelcontextprotocol/servers-archived` and
`browserbase/mcp-server-browserbase` (archived) showed pushes within the last 12 months at research
time. `browserless/browserless` reports `NOASSERTION`, therefore excluded from reuse.

## Third-party dependencies adopted for v0.1

| Package                                         | Licence          | Use                                                                             |
| ----------------------------------------------- | ---------------- | ------------------------------------------------------------------------------- |
| `playwright`                                    | Apache-2.0       | Browser automation engine (Chromium by default, Firefox/WebKit where installed) |
| `@modelcontextprotocol/sdk`                     | MIT              | MCP stdio and Streamable HTTP servers                                           |
| `zod`                                           | MIT              | Strict tool/input validation                                                    |
| `express`                                       | MIT              | REST API server                                                                 |
| `@mozilla/readability`                          | Apache-2.0       | Article extraction                                                              |
| `linkedom`                                      | ISC              | DOM implementation used with Readability                                        |
| `cheerio`                                       | MIT              | HTML link/table/metadata extraction                                             |
| `react`, `react-dom`                            | MIT              | Dashboard UI                                                                    |
| `vite`, `@vitejs/plugin-react`                  | MIT              | Dashboard build tooling                                                         |
| `typescript`, `vitest`, `tsx`, `@biomejs/biome` | Apache-2.0 / MIT | Build, test, lint/format (dev only)                                             |

Full licence texts and notices are recorded in `THIRD_PARTY_NOTICES.md`.

## Explicit non-goals / rejected patterns

- No CAPTCHA solving, anti-bot evasion, fingerprint spoofing or "stealth" profiles.
- No copying of TinyFish proprietary implementation (inaccessible and off-limits).
- No AGPL code copied into this MIT project.
- No credential vault that asks users to paste website passwords, OTPs or session cookies into chat.
