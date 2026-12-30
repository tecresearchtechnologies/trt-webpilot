import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebPilotRuntime, type RuntimeOptions } from "./context.js";
import { createMcpServer } from "./mcp.js";

/**
 * Start the TRT WebPilot MCP server on stdio (for OpenCode, Claude Desktop, Cursor, etc.).
 * Logs go to stderr only so stdout carries protocol frames exclusively.
 */
export async function runMcpStdio(options: RuntimeOptions = {}): Promise<void> {
  const runtime = new WebPilotRuntime(options);
  const server = createMcpServer(runtime, { actor: "mcp:stdio" });
  const transport = new StdioServerTransport();
  let shuttingDown = false;

  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    runtime.logger.info("Shutting down MCP stdio server", { reason });
    try {
      await server.close();
    } catch {
      // ignore close errors during shutdown
    }
    await runtime.shutdown();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.stdin.on("end", () => void shutdown("stdin closed"));
  process.stdout.on("error", () => void shutdown("stdout closed"));

  await server.connect(transport);
  runtime.logger.info("TRT WebPilot MCP server listening on stdio", {
    tools: runtime.registry.names().length,
    permissionLevel: runtime.config.permissionLevel,
  });
}
