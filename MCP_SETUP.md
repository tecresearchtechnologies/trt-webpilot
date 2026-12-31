# MCP Setup

TRT WebPilot provides an MCP server over **stdio**. Optional Streamable HTTP support can be enabled with `WEBPILOT_MCP_HTTP_ENABLED=true`; HTTP requests use the API bearer token.

## Generic MCP client configuration (stdio)

Build the project first (`npm install && npm run build:all`) or install the published package. You can run `trt-webpilot setup` to generate/merge config safely (it creates a `.bak` backup before writing). Manual config:

```json
{
  "mcpServers": {
    "trt-webpilot": {
      "command": "node",
      "args": ["/absolute/path/to/trt-webpilot/packages/trt-webpilot/dist/cli.js", "mcp"],
      "env": {
        "WEBPILOT_DATA_DIR": "/absolute/path/to/data",
        "WEBPILOT_PERMISSION_LEVEL": "2"
      }
    }
  }
}
```

Use an absolute Windows path on Windows clients. The stdio server writes logs to stderr so protocol messages remain on stdout.

## Verify the connection

Restart or refresh the MCP client and confirm `trt-webpilot` connects. Its tool list should include the browser, page inspection, task, data, and approval tools.

## HTTP transport

HTTP transport is disabled by default. To enable it, set `WEBPILOT_MCP_HTTP_ENABLED=true` for the API process and configure the client to connect to the server's `/mcp` endpoint with the API bearer token. Keep the API bound to loopback unless it is protected by appropriate network controls.

## Permissions and approvals

The default permission level is `2`. Actions classified as form submission, account modification, or destructive require an explicit human approval through the dashboard or `POST /api/approvals/:id/decide`; an agent cannot approve its own action.

See [docs/guides/CONFIGURATION.md](docs/guides/CONFIGURATION.md) for configuration details and [API_REFERENCE.md](API_REFERENCE.md) for the approval API.
