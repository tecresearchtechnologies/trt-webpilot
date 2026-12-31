#!/usr/bin/env node
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { APP_VERSION, loadConfig, publicConfig } from "@trt-services/webpilot-shared";
import { WebPilotRuntime, runMcpStdio } from "@trt-services/webpilot-mcp-server";
import { startApiServer } from "@trt-services/webpilot-api";
import { parseSetupArgs, runSetup } from "./setup.js";

const HELP = `TRT WebPilot v${APP_VERSION} — universal AI browser automation & web agent platform
Developed by Brijesh Nishad | Full Stack Engineer

Usage:
  trt-webpilot <command> [options]

Commands:
  setup             First-time setup wizard (Node/browser checks, data dir, token, MCP client config)
  start             Start the API server, dashboard host and (when enabled) authenticated MCP HTTP endpoint (default port 4310)
  mcp               Start the MCP server over stdio (for OpenCode, Claude Desktop, Cursor and other MCP clients)
  doctor            Check configuration, data directory, database and browser installation
  config            Print the effective public configuration as JSON
  version           Print the version
  help              Show this help

Setup options:
  --yes, --non-interactive       Accept safe defaults without prompts
  --data-dir <path>              Data directory (default: ./data or WEBPILOT_DATA_DIR)
  --client <name>                MCP client config to write: opencode | claude-desktop | both | none
  --config-path <path>           Explicit MCP config file path (overrides client default)
  --install-browser              Install Playwright Chromium if missing (requires network)
  --skip-browser-install         Do not install browser automatically
  --print-config                 Print the MCP JSON snippet only (no file changes)

Environment (all optional, see docs/guides/CONFIGURATION.md):
  WEBPILOT_DATA_DIR              Data directory (default ./data)
  WEBPILOT_API_HOST / PORT       API bind host/port (default 127.0.0.1:4310)
  WEBPILOT_API_TOKEN             API/MCP bearer token (default: generated in <data>/api-token)
  WEBPILOT_PERMISSION_LEVEL      0-5, default 2 (form interaction without submit)
  WEBPILOT_HEADLESS              true/false (default true)
  WEBPILOT_ALLOW_LOCALHOST       true/false (default false)
  WEBPILOT_MCP_HTTP_ENABLED      true/false (default false)
  WEBPILOT_SEARCH_PROVIDER       duckduckgo (default) | brave | searxng
  WEBPILOT_AI_BASE_URL / _MODEL   Optional free OpenAI-compatible or local model endpoint
`;

function browserCacheDirs(): string[] {
  const home = os.homedir();
  const dirs: string[] = [];
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, "ms-playwright"));
  } else if (process.platform === "darwin") {
    dirs.push(path.join(home, "Library", "Caches", "ms-playwright"));
  } else {
    dirs.push(path.join(home, ".cache", "ms-playwright"));
  }
  return dirs;
}

async function runDoctor(): Promise<void> {
  const config = loadConfig(process.env);
  const runtime = new WebPilotRuntime({ config });
  const dirs = browserCacheDirs();
  let playwrightDirs: string[] = [];
  for (const dir of dirs) {
    try {
      if (fs.existsSync(dir))
        playwrightDirs = fs.readdirSync(dir).filter((name) => name.startsWith("chromium"));
    } catch {
      // ignore
    }
  }
  let dbOk = false;
  try {
    dbOk = runtime.storage.ping();
  } catch {
    dbOk = false;
  }
  const report = {
    version: APP_VERSION,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    dataDir: config.dataDir,
    database: { path: config.paths.db, ok: dbOk },
    permissionLevel: config.permissionLevel,
    browser: {
      name: config.browser.name,
      headless: config.browser.headless,
      executablePath: config.browser.executablePath ?? null,
      installedChromiumInPlaywrightCache: playwrightDirs.length > 0,
      playwrightCacheDirs: dirs,
      hint:
        playwrightDirs.length > 0
          ? "Chromium is present in the Playwright cache."
          : "No Chromium in the Playwright cache — run: npx playwright install chromium (or npm run install-browsers).",
    },
    networkPolicy: {
      allowLocalhost: config.allowLocalhost,
      allowPrivateNetwork: config.allowPrivateNetwork,
      allowedHosts: config.allowedHosts,
      respectRobots: config.respectRobots,
    },
    search: { provider: config.search.provider },
    ai: {
      configured: Boolean(config.ai.baseUrl && config.ai.model),
      provider: config.ai.provider ?? null,
      model: config.ai.model ?? null,
      mode: config.ai.baseUrl && config.ai.model ? "llm" : "deterministic (no model configured)",
    },
    mcp: { stdio: "ready", httpEnabled: config.mcpHttpEnabled },
    tools: runtime.registry.names().length,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  await runtime.shutdown();
}

async function main(): Promise<void> {
  const { command, opts } = parseSetupArgs(process.argv.slice(2));
  switch (command) {
    case "setup":
      await runSetup(opts);
      return;
    case "start":
    case "serve":
    case "api": {
      const config = loadConfig(process.env);
      const started = await startApiServer({});
      const tokenSource = config.apiToken ? "WEBPILOT_API_TOKEN environment variable" : config.paths.apiToken;
      process.stdout.write(
        [
          `TRT WebPilot v${APP_VERSION} listening on ${started.url}`,
          `  Dashboard:        ${started.url}/`,
          `  REST API:         ${started.url}/api`,
          `  MCP (HTTP):       ${config.mcpHttpEnabled ? `${started.url}/mcp (Bearer auth required)` : "disabled (set WEBPILOT_MCP_HTTP_ENABLED=true)"}`,
          `  API token source: ${tokenSource}`,
          `  Data directory:   ${config.dataDir}`,
          `  Permission level: ${config.permissionLevel}`,
          "",
        ].join("\n"),
      );
      const shutdown = async (signal: string): Promise<void> => {
        started.runtime.logger.info("Shutting down", { signal });
        const force = setTimeout(() => process.exit(1), 10_000);
        force.unref?.();
        await started.close();
        process.exit(0);
      };
      process.on("SIGINT", () => void shutdown("SIGINT"));
      process.on("SIGTERM", () => void shutdown("SIGTERM"));
      return;
    }
    case "mcp":
      await runMcpStdio();
      return;
    case "doctor":
      await runDoctor();
      return;
    case "config":
      process.stdout.write(`${JSON.stringify(publicConfig(loadConfig(process.env)), null, 2)}\n`);
      return;
    case "version":
    case "--version":
    case "-v":
      process.stdout.write(`${APP_VERSION}\n`);
      return;
    case "help":
    case "--help":
    case "-h":
      process.stdout.write(HELP);
      return;
    default:
      process.stderr.write(`Unknown command: ${command}\n\n${HELP}`);
      process.exitCode = 1;
  }
}

main().catch((error) => {
  process.stderr.write(`TRT WebPilot error: ${(error as Error).message}\n`);
  process.exit(1);
});
