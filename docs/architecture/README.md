# Architecture

The authoritative architecture document is [docs/ARCHITECTURE.md](../ARCHITECTURE.md).

It covers package dependency layers, the `WebPilotRuntime` composition root, `ToolRegistry` execution pipeline (87 tools), MCP stdio / Streamable HTTP / REST / dashboard entry points, SQLite data layout, the browser and page-understanding pipeline, deterministic and LLM agent modes, the security pipeline, and task lifecycle.

Related documents:

- [docs/research/OPEN_SOURCE_RESEARCH.md](../research/OPEN_SOURCE_RESEARCH.md) — Phase 0 research and licensing decisions
- [docs/BUILD_STATUS.md](../BUILD_STATUS.md) — phase checklist and approval gates
- [../guides/CONFIGURATION.md](../guides/CONFIGURATION.md) — environment variables
