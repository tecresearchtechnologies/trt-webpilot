#!/usr/bin/env node
import { runMcpStdio } from "@trt-services/webpilot-mcp-server";

runMcpStdio().catch((error) => {
  process.stderr.write(`Fatal error starting TRT WebPilot MCP server: ${(error as Error).message}\n`);
  process.exit(1);
});
