# @trt-services/trt-webpilot

CLI and MCP server package for TRT WebPilot, a self-hostable universal AI browser automation and web agent platform.

Requires Node.js `>=22.15.0`. For the full platform README, configuration reference and architecture, see the [repository root](https://github.com/tecresearchtechnologies/trt-webpilot).

## Quick start

```bash
npx @trt-services/trt-webpilot setup
npx @trt-services/trt-webpilot start
```

## CLI commands

```bash
trt-webpilot setup      # First-time setup wizard (Node/browser/data dir/token/MCP config)
trt-webpilot start      # API + dashboard (+ optional MCP HTTP) on 127.0.0.1:4310
trt-webpilot mcp        # MCP server over stdio
trt-webpilot doctor     # Check config, data directory, SQLite database and browser install
trt-webpilot config     # Print effective public configuration as JSON
trt-webpilot version    # Print version
trt-webpilot help       # Show help
```

The package also provides the `trt-webpilot-mcp` bin, which starts the stdio MCP server directly.

## MCP stdio setup

```json
{
  "mcpServers": {
    "trt-webpilot": {
      "command": "npx",
      "args": ["-y", "@trt-services/trt-webpilot", "mcp"]
    }
  }
}
```

When running from a local checkout instead of npm, use:

```json
{
  "mcpServers": {
    "trt-webpilot": {
      "command": "node",
      "args": ["packages/trt-webpilot/dist/cli.js", "mcp"]
    }
  }
}
```

Configuration is read from `WEBPILOT_*` environment variables (see `.env.example`). On first start, an API bearer token is generated at `<WEBPILOT_DATA_DIR>/api-token` (default `./data/api-token`) unless `WEBPILOT_API_TOKEN` is set. The default permission level is `2` (form interaction without submit), and higher-risk actions require explicit human approval.

## License

MIT.

## Attribution

Developed by Brijesh Nishad | Full Stack Engineer
