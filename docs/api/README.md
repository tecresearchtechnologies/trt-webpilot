# API Reference

The authoritative REST API reference is [API_REFERENCE.md](../../API_REFERENCE.md).

Base URL: `http://127.0.0.1:4310/api`. Public: `/health`, `/ready`, `/auth/login`. All other routes require `Authorization: Bearer <token>` (token at `<data-dir>/api-token`) or the HttpOnly `webpilot_session` cookie plus `X-WebPilot-CSRF: 1` on mutations.

MCP stdio and optional authenticated Streamable HTTP (`/mcp`) are documented in [MCP_SETUP.md](../../MCP_SETUP.md).
