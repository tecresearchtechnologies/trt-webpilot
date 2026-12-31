import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { APP_VERSION, ensureDataDirs, loadConfig, resolveApiToken } from "@trt-services/webpilot-shared";

export type ClientName = "opencode" | "claude-desktop" | "both" | "none";

export interface SetupOptions {
  yes: boolean;
  nonInteractive: boolean;
  dataDir?: string;
  client?: ClientName;
  configPath?: string;
  installBrowser: boolean;
  skipBrowserInstall: boolean;
  printConfig: boolean;
}

export function parseSetupArgs(argv: string[]): { command: string; rest: string[]; opts: SetupOptions } {
  const [command = "help", ...rest] = argv;
  const opts: SetupOptions = {
    yes: false,
    nonInteractive: !process.stdin.isTTY,
    installBrowser: false,
    skipBrowserInstall: false,
    printConfig: false,
  };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--yes" || arg === "-y") opts.yes = true;
    else if (arg === "--non-interactive") opts.nonInteractive = true;
    else if (arg === "--install-browser") opts.installBrowser = true;
    else if (arg === "--skip-browser-install") opts.skipBrowserInstall = true;
    else if (arg === "--print-config") opts.printConfig = true;
    else if (arg === "--data-dir") opts.dataDir = rest[++i];
    else if (arg === "--client") opts.client = rest[++i] as ClientName;
    else if (arg === "--config-path") opts.configPath = rest[++i];
    else if (arg.startsWith("--data-dir=")) opts.dataDir = arg.slice("--data-dir=".length);
    else if (arg.startsWith("--client=")) opts.client = arg.slice("--client=".length) as ClientName;
    else if (arg.startsWith("--config-path=")) opts.configPath = arg.slice("--config-path=".length);
  }
  if (opts.yes) opts.nonInteractive = true;
  return { command, rest, opts };
}

export function mcpConfigFor(cliPath: string): Record<string, unknown> {
  return {
    mcpServers: {
      "trt-webpilot": {
        command: "node",
        args: [cliPath, "mcp"],
      },
    },
  };
}

export function opencodeConfigFor(cliPath: string): Record<string, unknown> {
  return {
    mcp: {
      "trt-webpilot": {
        type: "local",
        command: ["node", cliPath, "mcp"],
        enabled: true,
      },
    },
  };
}

export function defaultConfigPath(
  client: "opencode" | "claude-desktop",
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = os.homedir(),
): string {
  if (client === "opencode") {
    if (platform === "win32")
      return path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "opencode", "opencode.json");
    return path.join(home, ".config", "opencode", "opencode.json");
  }
  if (platform === "darwin")
    return path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  if (platform === "win32")
    return path.join(
      env.APPDATA || path.join(home, "AppData", "Roaming"),
      "Claude",
      "claude_desktop_config.json",
    );
  return path.join(home, ".config", "Claude", "claude_desktop_config.json");
}

async function promptLine(question: string): Promise<string> {
  const iface = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await iface.question(question)).trim();
  } finally {
    iface.close();
  }
}

async function confirm(question: string, defaultYes: boolean, nonInteractive: boolean): Promise<boolean> {
  if (nonInteractive) return defaultYes;
  const suffix = defaultYes ? " [Y/n] " : " [y/N] ";
  const answer = (await promptLine(question + suffix)).toLowerCase();
  if (!answer) return defaultYes;
  return answer === "y" || answer === "yes";
}

export function readJsonFile(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};
  const raw = fs.readFileSync(file, "utf8");
  if (!raw.trim()) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Config root must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

export function mergeMcpConfig(existing: Record<string, unknown>, cliPath: string): Record<string, unknown> {
  const next = { ...existing };
  const mcpServers =
    next.mcpServers && typeof next.mcpServers === "object" && !Array.isArray(next.mcpServers)
      ? { ...(next.mcpServers as Record<string, unknown>) }
      : {};
  mcpServers["trt-webpilot"] = (mcpConfigFor(cliPath).mcpServers as Record<string, unknown>)["trt-webpilot"];
  next.mcpServers = mcpServers;
  return next;
}

export function mergeOpenCodeConfig(
  existing: Record<string, unknown>,
  cliPath: string,
): Record<string, unknown> {
  const next = { ...existing };
  const mcp =
    next.mcp && typeof next.mcp === "object" && !Array.isArray(next.mcp)
      ? { ...(next.mcp as Record<string, unknown>) }
      : {};
  mcp["trt-webpilot"] = (opencodeConfigFor(cliPath).mcp as Record<string, unknown>)["trt-webpilot"];
  next.mcp = mcp;
  return next;
}

export function writeJsonFileSafe(file: string, data: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    const backup = `${file}.bak`;
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

export function browserCacheDirs(
  home = os.homedir(),
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const dirs: string[] = [];
  if (platform === "win32" && env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, "ms-playwright"));
  else if (platform === "darwin") dirs.push(path.join(home, "Library", "Caches", "ms-playwright"));
  else dirs.push(path.join(home, ".cache", "ms-playwright"));
  return dirs;
}

export function detectPlaywrightChromium(
  home = os.homedir(),
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): { found: boolean; detail: string } {
  const dirs = browserCacheDirs(home, platform, env);
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      const entries = fs.readdirSync(dir).filter((name) => name.startsWith("chromium"));
      if (entries.length > 0) return { found: true, detail: `${dir} (${entries.join(", ")})` };
    } catch {
      // ignore
    }
  }
  return { found: false, detail: `No Chromium found in: ${dirs.join(", ")}` };
}

export async function runSetup(opts: SetupOptions): Promise<void> {
  const cliPath = path.resolve(process.argv[1]);
  const env = { ...process.env };
  if (opts.dataDir) env.WEBPILOT_DATA_DIR = path.resolve(opts.dataDir);
  const config = loadConfig(env);
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const nodeMinor = Number(process.versions.node.split(".")[1] ?? 0);
  const nodeOk = Number.isFinite(nodeMajor) && (nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 15));
  const browser = detectPlaywrightChromium();

  process.stdout.write(`TRT WebPilot v${APP_VERSION} setup\n\n`);
  process.stdout.write(`Node.js: ${process.version} ${nodeOk ? "(ok)" : "(requires >=22.15.0)"}\n`);
  process.stdout.write(`Platform: ${process.platform}-${process.arch}\n`);
  process.stdout.write(`Data dir: ${config.dataDir}\n`);
  process.stdout.write(`CLI: ${cliPath}\n`);
  process.stdout.write(`Browser (Playwright Chromium cache): ${browser.found ? "found" : "not found"}\n`);
  process.stdout.write(`  ${browser.detail}\n\n`);

  if (!nodeOk) {
    process.stderr.write(
      "Node.js 22.15+ is required. Install a supported Node.js version, then re-run setup.\n",
    );
    process.exitCode = 1;
    return;
  }

  ensureDataDirs(config);
  const tokenExisted = Boolean(config.apiToken) || fs.existsSync(config.paths.apiToken);
  resolveApiToken(config); // create if missing (never printed)
  const tokenSource = config.apiToken ? "WEBPILOT_API_TOKEN environment variable" : config.paths.apiToken;
  process.stdout.write(`Data directories: ready\n`);
  process.stdout.write(`API token: ${tokenExisted ? "existing" : "created"} (${tokenSource})\n`);
  if (!config.apiToken)
    process.stdout.write("  Keep this token private. It is stored locally with restricted permissions.\n");

  let browserReady = browser.found;
  if (!browserReady) {
    const shouldInstall =
      opts.installBrowser ||
      (!opts.skipBrowserInstall &&
        (await confirm("Install Playwright Chromium now?", true, opts.nonInteractive)));
    if (shouldInstall) {
      process.stdout.write("\nInstalling Playwright Chromium (this may download browser binaries)...\n");
      const cmd = process.platform === "win32" ? "npx.cmd" : "npx";
      const r = spawnSync(cmd, ["playwright", "install", "chromium"], { stdio: "inherit", env: process.env });
      if (r.status !== 0)
        process.stderr.write("Browser install failed. Run manually: npx playwright install chromium\n");
      else browserReady = detectPlaywrightChromium().found;
    } else {
      process.stdout.write("Skipped browser install. Run later: npx playwright install chromium\n");
    }
  }

  const generic = mcpConfigFor(cliPath);
  const opencode = opencodeConfigFor(cliPath);
  if (opts.printConfig) {
    process.stdout.write("\nMCP config (generic mcpServers):\n");
    process.stdout.write(`${JSON.stringify(generic, null, 2)}\n`);
    process.stdout.write("\nOpenCode config:\n");
    process.stdout.write(`${JSON.stringify(opencode, null, 2)}\n`);
  } else {
    let client = opts.client;
    if (!client) {
      if (opts.nonInteractive) client = "none";
      else {
        const answer = (
          await promptLine("\nConfigure MCP client now? [opencode/claude/both/none] (default: none): ")
        ).toLowerCase();
        client =
          answer === "opencode"
            ? "opencode"
            : answer === "claude" || answer === "claude-desktop"
              ? "claude-desktop"
              : answer === "both"
                ? "both"
                : "none";
      }
    }
    const targets: Array<{
      name: "opencode" | "claude-desktop";
      file: string;
      merge: (e: Record<string, unknown>) => Record<string, unknown>;
    }> = [];
    if (client === "opencode" || client === "both")
      targets.push({
        name: "opencode",
        file: opts.configPath || defaultConfigPath("opencode"),
        merge: (e) => mergeOpenCodeConfig(e, cliPath),
      });
    if (client === "claude-desktop" || client === "both")
      targets.push({
        name: "claude-desktop",
        file: opts.configPath || defaultConfigPath("claude-desktop"),
        merge: (e) => mergeMcpConfig(e, cliPath),
      });
    for (const target of targets) {
      try {
        const existing = readJsonFile(target.file);
        const merged = target.merge(existing);
        if (
          opts.nonInteractive ||
          (await confirm(`Write ${target.name} config to ${target.file}?`, true, false))
        ) {
          writeJsonFileSafe(target.file, merged);
          process.stdout.write(`Wrote ${target.name} config: ${target.file}\n`);
          if (fs.existsSync(`${target.file}.bak`))
            process.stdout.write(`  Backup (if pre-existing): ${target.file}.bak\n`);
        } else {
          process.stdout.write(`Skipped ${target.name} config write.\n`);
        }
      } catch (error) {
        process.stderr.write(
          `Could not update ${target.name} config (${target.file}): ${(error as Error).message}\n`,
        );
        process.stderr.write(
          `Add this manually:\n${JSON.stringify(target.name === "opencode" ? opencode : generic, null, 2)}\n`,
        );
      }
    }
    if (client === "none") {
      process.stdout.write("\nNo MCP client config changed. Add one of these when ready:\n");
      process.stdout.write(`OpenCode:\n${JSON.stringify(opencode, null, 2)}\n`);
      process.stdout.write(`Claude Desktop / generic mcpServers:\n${JSON.stringify(generic, null, 2)}\n`);
    }
  }

  process.stdout.write("\nDoctor summary:\n");
  process.stdout.write(`  Node: ${nodeOk ? "ok" : "FAIL"}\n`);
  process.stdout.write(`  Data dir: ${fs.existsSync(config.dataDir) ? "ok" : "FAIL"}\n`);
  process.stdout.write(`  Token file/env: ok\n`);
  process.stdout.write(
    `  Playwright Chromium: ${browserReady ? "ok" : "missing (install with: npx playwright install chromium)"}\n`,
  );
  process.stdout.write("\nNext steps:\n");
  process.stdout.write(`  1. Start WebPilot: node "${cliPath}" start\n`);
  process.stdout.write(`  2. Or run MCP stdio for a client: node "${cliPath}" mcp\n`);
  process.stdout.write("  3. Open dashboard: http://127.0.0.1:4310/ (after start)\n");
  process.stdout.write("  4. Run diagnostics anytime: trt-webpilot doctor\n");
  process.stdout.write("  5. Troubleshooting: see TROUBLESHOOTING.md\n");
  process.stdout.write(
    "\nSecurity: never share your API token, browser profile data, cookies, or .env secrets.\n",
  );
}
