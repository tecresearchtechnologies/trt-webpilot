# OpenCode Setup

Build TRT WebPilot first (`npm install && npm run build:all`) or install the published package. Recommended: run `trt-webpilot setup --client opencode` (it merges only the `trt-webpilot` entry and keeps a `.bak`). Manual config:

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

Use a Windows absolute path on Windows. Restart or reload OpenCode and confirm `trt-webpilot` is connected. The setup wizard never removes other MCP servers; it only adds/updates `mcp.trt-webpilot`.

Optional environment variables, including `WEBPILOT_DATA_DIR` and `WEBPILOT_PERMISSION_LEVEL`, can be added using OpenCode's environment configuration for local MCP servers. See [MCP_SETUP.md](MCP_SETUP.md) and [docs/guides/CONFIGURATION.md](docs/guides/CONFIGURATION.md).
