# OpenCode Setup

Build TRT WebPilot first with `npm install` and `npm run build:all`. Add it as a local MCP server in your OpenCode configuration (global or project) using the absolute path to the generated CLI:

```json
{
  "mcp": {
    "trt-webpilot": {
      "type": "local",
      "command": ["node", "/absolute/path/to/trt-webpilot/packages/trt-webpilot/dist/cli.js", "mcp"],
      "enabled": true
    }
  }
}
```

Use a Windows absolute path on Windows. Restart or reload OpenCode and confirm `trt-webpilot` is connected. This entry does not change or replace any other MCP server configuration.

Optional environment variables, including `WEBPILOT_DATA_DIR` and `WEBPILOT_PERMISSION_LEVEL`, can be added using OpenCode's environment configuration for local MCP servers. See [MCP_SETUP.md](MCP_SETUP.md) and [docs/guides/CONFIGURATION.md](docs/guides/CONFIGURATION.md).
