import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  defaultConfigPath,
  mergeMcpConfig,
  mergeOpenCodeConfig,
  mcpConfigFor,
  opencodeConfigFor,
  readJsonFile,
  writeJsonFileSafe,
} from "../../packages/trt-webpilot/src/setup.js";

describe("setup wizard helpers", () => {
  it("builds MCP config snippets with absolute cli path", () => {
    const cli = "/tmp/trt-webpilot/dist/cli.js";
    expect(mcpConfigFor(cli)).toEqual({
      mcpServers: { "trt-webpilot": { command: "node", args: [cli, "mcp"] } },
    });
    expect(opencodeConfigFor(cli)).toEqual({
      mcp: { "trt-webpilot": { type: "local", command: ["node", cli, "mcp"], enabled: true } },
    });
  });

  it("merges config without removing other MCP servers", () => {
    const existing = { mcpServers: { other: { command: "x", args: [] } }, theme: "dark" };
    const merged = mergeMcpConfig(existing, "/cli.js");
    expect(merged.theme).toBe("dark");
    expect((merged.mcpServers as any).other.command).toBe("x");
    expect((merged.mcpServers as any)["trt-webpilot"].args[1]).toBe("mcp");
  });

  it("merges OpenCode config without removing other entries", () => {
    const existing = { mcp: { other: { type: "local", command: ["x"], enabled: true } }, provider: {} };
    const merged = mergeOpenCodeConfig(existing, "/cli.js");
    expect((merged.mcp as any).other.enabled).toBe(true);
    expect((merged.mcp as any)["trt-webpilot"].command[1]).toBe("/cli.js");
    expect((merged as any).provider).toEqual({});
  });

  it("writes JSON safely and creates backup", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "webpilot-setup-"));
    const file = path.join(dir, "cfg", "config.json");
    writeJsonFileSafe(file, { a: 1 });
    expect(readJsonFile(file)).toEqual({ a: 1 });
    writeJsonFileSafe(file, { a: 2, b: true });
    expect(readJsonFile(file)).toEqual({ a: 2, b: true });
    expect(readJsonFile(`${file}.bak`)).toEqual({ a: 1 });
  });

  it("returns platform-aware default config paths", () => {
    const win = defaultConfigPath(
      "claude-desktop",
      { APPDATA: "C:/Users/A/AppData/Roaming" } as any,
      "win32",
      "C:/Users/A",
    );
    expect(win.replace(/\\/g, "/")).toContain("Claude/claude_desktop_config.json");
    const linux = defaultConfigPath("opencode", {} as any, "linux", "/home/a");
    expect(linux).toBe("/home/a/.config/opencode/opencode.json");
  });
});
