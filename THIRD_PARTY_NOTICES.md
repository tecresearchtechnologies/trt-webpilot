# Third-party notices

TRT WebPilot is MIT-licensed. It is built on the following third-party npm packages, installed from their official registries. Each package remains under its own licence.

## Runtime dependencies

| Package                     | Licence    | Use                                                                             |
| --------------------------- | ---------- | ------------------------------------------------------------------------------- |
| `playwright`                | Apache-2.0 | Browser automation engine (Chromium by default, Firefox/WebKit where installed) |
| `@modelcontextprotocol/sdk` | MIT        | MCP stdio and Streamable HTTP servers                                           |
| `zod`                       | MIT        | Strict tool and input schema validation                                         |
| `express`                   | MIT        | REST API server and static dashboard hosting                                    |
| `@mozilla/readability`      | Apache-2.0 | Main-content article extraction                                                 |
| `linkedom`                  | ISC        | DOM implementation used with Readability                                        |
| `cheerio`                   | MIT        | Server-side HTML link, table and metadata extraction                            |
| `react`, `react-dom`        | MIT        | Dashboard UI                                                                    |

## Development / build dependencies

| Package                         | Licence    | Use                                              |
| ------------------------------- | ---------- | ------------------------------------------------ |
| `vite`, `@vitejs/plugin-react`  | MIT        | Dashboard dev server and production build        |
| `typescript`                    | Apache-2.0 | TypeScript compilation across workspace packages |
| `vitest`                        | MIT        | Automated test runner                            |
| `tsx`                           | MIT        | TypeScript CLI execution for development         |
| `@biomejs/biome`                | MIT        | Linting and formatting                           |
| `@types/node`, `@types/express` | MIT        | TypeScript type definitions                      |

## Source provenance

No third-party source code was copied into this repository. Open-source projects were reviewed for public documentation, API patterns and capability design only (`docs/research/OPEN_SOURCE_RESEARCH.md`); where a project was adopted, it is consumed as a published npm dependency.

AGPL-3.0 projects (including `Skyvern-AI/skyvern` and `mendableai/firecrawl`/`firecrawl/firecrawl`) were explicitly **excluded** because their copyleft terms are incompatible with distributing this project under MIT without making the whole work AGPL. Projects with unclear or non-standard licensing (for example `browserless/browserless`, reported as `NOASSERTION`) were also excluded from reuse.

Full licence texts are provided by the respective packages in `node_modules` and in their upstream repositories.
