#!/usr/bin/env node
import { APP_VERSION, loadConfig } from "@trt-services/webpilot-shared";
import { startApiServer } from "./start.js";

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const started = await startApiServer({ runtime: undefined, port: config.apiPort, host: config.apiHost });
  const tokenFile = config.apiToken ? "WEBPILOT_API_TOKEN environment variable" : config.paths.apiToken;

  process.stdout.write(
    [
      `TRT WebPilot API v${APP_VERSION} listening on ${started.url}`,
      `  Dashboard:        ${started.url}/`,
      `  REST API:         ${started.url}/api`,
      `  MCP (HTTP):       ${config.mcpHttpEnabled ? `${started.url}/mcp (Bearer auth required)` : "disabled (set WEBPILOT_MCP_HTTP_ENABLED=true)"}`,
      `  API token source: ${tokenFile}`,
      `  Data directory:   ${config.dataDir}`,
      `  Permission level: ${config.permissionLevel}`,
      "",
    ].join("\n"),
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    started.runtime.logger.info("Shutting down API server", { signal });
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref?.();
    await started.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error) => {
  process.stderr.write(`Fatal error starting TRT WebPilot API server: ${(error as Error).message}\n`);
  process.exit(1);
});
