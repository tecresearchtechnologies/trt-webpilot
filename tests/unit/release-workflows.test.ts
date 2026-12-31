import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SCRIPT = path.join(ROOT, "scripts/github-release.mjs");

interface FakeGhResult {
  status: number;
  stdout: string;
  stderr: string;
  calls: string[];
}

/** Run scripts/github-release.mjs against a fake `gh` binary; never touches GitHub. */
function runWithFakeGh(mode: string, extra: Record<string, string> = {}): FakeGhResult {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "webpilot-release-test-"));
  const assetsDir = path.join(dir, "dist-release");
  fs.mkdirSync(assetsDir);
  fs.writeFileSync(path.join(assetsDir, "trt-webpilot-0.1.1.tgz"), "tarball");
  fs.writeFileSync(path.join(assetsDir, "trt-webpilot-v0.1.1-source.tar.gz"), "source");
  fs.writeFileSync(path.join(dir, "CHANGELOG.md"), "# Changelog\n");

  const logFile = path.join(dir, "gh-calls.json");
  const fakeGh = path.join(dir, "fake-gh");
  fs.writeFileSync(
    fakeGh,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const log = fs.existsSync(process.env.MOCK_GH_LOG) ? JSON.parse(fs.readFileSync(process.env.MOCK_GH_LOG, "utf8")) : [];
log.push(args.join(" "));
fs.writeFileSync(process.env.MOCK_GH_LOG, JSON.stringify(log));
const mode = process.env.MOCK_GH_MODE;
if (args[0] === "release" && args[1] === "view") {
  if (mode === "exists") process.exit(0);
  if (mode === "view-permission-error") { console.error("HTTP 403: Resource not accessible by integration"); process.exit(1); }
  console.error("release not found"); process.exit(1);
}
if (args[0] === "release" && args[1] === "create") {
  if (mode === "create-race") { console.error("a release with the same tag name already exists: v0.1.1"); process.exit(1); }
  if (mode === "create-permission-error") { console.error("HTTP 403: Permission denied"); process.exit(1); }
  process.exit(0);
}
process.exit(1);
`,
    { mode: 0o755 },
  );

  const result = spawnSync(process.execPath, [SCRIPT], {
    encoding: "utf8",
    env: {
      ...process.env,
      GH_BIN: fakeGh,
      GH_TOKEN: "test-only-not-a-secret",
      TAG: "v0.1.1",
      ASSETS_DIR: assetsDir,
      NOTES_FILE: path.join(dir, "CHANGELOG.md"),
      TITLE: "TRT WebPilot v0.1.1",
      MOCK_GH_MODE: mode,
      MOCK_GH_LOG: logFile,
      ...extra,
    },
  });
  const calls = fs.existsSync(logFile) ? (JSON.parse(fs.readFileSync(logFile, "utf8")) as string[]) : [];
  return { status: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "", calls };
}

describe("idempotent GitHub Release creator", () => {
  it("skips creation when the release already exists (duplicate-release scenario)", () => {
    const r = runWithFakeGh("exists");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("already exists; skipping creation");
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toContain("release view v0.1.1");
  });

  it("creates the release with assets and changelog when none exists", () => {
    const r = runWithFakeGh("missing");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Created GitHub Release v0.1.1 with 2 asset(s)");
    expect(r.calls).toHaveLength(2);
    expect(r.calls[1]).toContain("release create v0.1.1");
    expect(r.calls[1]).toContain("--notes-file");
    expect(r.calls[1]).toContain("CHANGELOG.md");
    expect(r.calls[1]).toContain("trt-webpilot-0.1.1.tgz");
    expect(r.calls[1]).toContain("trt-webpilot-v0.1.1-source.tar.gz");
  });

  it("fails on genuine GitHub API/permission errors during view", () => {
    const r = runWithFakeGh("view-permission-error");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Resource not accessible by integration");
    expect(r.calls).toHaveLength(1);
  });

  it("handles concurrent release creation race safely", () => {
    const r = runWithFakeGh("create-race");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("created concurrently; skipping creation");
    expect(r.calls).toHaveLength(2);
  });

  it("fails on genuine GitHub API/permission errors during create", () => {
    const r = runWithFakeGh("create-permission-error");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Permission denied");
  });

  it("rejects malformed tags before calling gh", () => {
    const r = runWithFakeGh("missing", { TAG: "v0.1.1; echo unsafe" });
    expect(r.status).toBe(1);
    expect(r.calls).toHaveLength(0);
  });
});

describe("release and publish workflow architecture", () => {
  const releaseYml = fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
  const publishYml = fs.readFileSync(path.join(ROOT, ".github/workflows/publish.yml"), "utf8");

  it("uses one publishing path: release.yml creates the release, publish.yml publishes", () => {
    expect(releaseYml).not.toContain("workflow_call");
    expect(releaseYml).not.toContain("uses: ./.github/workflows/publish.yml");
    expect(releaseYml).toContain("node scripts/github-release.mjs");
    expect(publishYml).toContain("types: [published]");
    expect(publishYml).not.toContain("workflow_call");
    expect(publishYml).not.toContain("workflow_dispatch");
  });

  it("guards both workflows with per-tag concurrency and verification before publish", () => {
    for (const yml of [releaseYml, publishYml]) {
      expect(yml).toMatch(/concurrency:\s*\n\s*group:/);
      expect(yml).toContain("cancel-in-progress: false");
      expect(yml).toContain("npm test");
      expect(yml).toContain("docker build");
      expect(yml).toContain("does not match package version");
    }
    expect(publishYml).toContain("needs: verify");
    expect(releaseYml).not.toContain("id-token: write");
    expect(releaseYml).not.toContain("packages: write");
  });

  it("keeps npm provenance and GHCR metadata/buildx configuration", () => {
    expect(publishYml).toContain("--provenance");
    expect(publishYml).toContain("id-token: write");
    expect(publishYml).toContain("docker/setup-buildx-action@v3");
    expect(publishYml).toContain("docker/build-push-action@v6");
    expect(publishYml).toContain("type=semver,pattern={{version}}");
    expect(publishYml).toContain("type=semver,pattern={{major}}.{{minor}}");
    expect(publishYml).toContain("type=ref,event=tag");
    expect(publishYml).toContain("type=raw,value=latest");
    expect(publishYml).toContain("imagetools inspect");
  });
});
