#!/usr/bin/env node
import { runMcpStdio } from "./stdio.js";

runMcpStdio().catch((error) => {
  process.stderr.write(`Fatal error starting TRT WebPilot MCP server: ${(error as Error).message}\n`);
  process.exit(1);
});
