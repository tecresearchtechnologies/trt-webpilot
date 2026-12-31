#!/usr/bin/env node
/**
 * Idempotent GitHub Release creator used by .github/workflows/release.yml.
 *
 * Guarantees:
 * - Never overwrites or deletes an existing release or its assets.
 * - Only treats explicit "not found" (for view) and "already exists" (for create)
 *   responses as benign; genuine API, auth or permission errors fail the job.
 * - Handles concurrent runs that race to create the same tag.
 * - GH_BIN may be overridden for offline tests.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const TAG = process.env.TAG ?? "";
const ASSETS_DIR = process.env.ASSETS_DIR ?? "";
const NOTES_FILE = process.env.NOTES_FILE ?? "";
const TITLE = process.env.TITLE ?? `TRT WebPilot ${TAG}`;
const GH_BIN = process.env.GH_BIN ?? "gh";

function fail(message) {
  process.stderr.write(`github-release: ${message}\n`);
  process.exit(1);
}

function gh(args) {
  const result = spawnSync(GH_BIN, args, { encoding: "utf8", env: process.env });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  if (result.error) {
    return { ok: false, status: -1, output: `failed to execute ${GH_BIN}: ${result.error.message}` };
  }
  return { ok: result.status === 0, status: result.status ?? -1, output };
}

function isNotFound(output) {
  return (
    /\brelease not found\b/i.test(output) ||
    /could not resolve to a release/i.test(output) ||
    /\bno releases found\b/i.test(output) ||
    (/\b404\b/i.test(output) && /\bnot found\b/i.test(output))
  );
}

function isAlreadyExists(output) {
  return (
    /a release with the same tag name already exists/i.test(output) ||
    /\brelease already exists\b/i.test(output) ||
    (/\b422\b/i.test(output) && /\balready exists\b/i.test(output))
  );
}

function main() {
  if (!/^v\d+\.\d+\.\d+$/.test(TAG)) fail(`Invalid release tag "${TAG}" (expected vMAJOR.MINOR.PATCH)`);
  if (!ASSETS_DIR || !fs.existsSync(ASSETS_DIR)) fail(`Missing ASSETS_DIR: ${ASSETS_DIR}`);
  if (!NOTES_FILE || !fs.existsSync(NOTES_FILE)) fail(`Missing NOTES_FILE: ${NOTES_FILE}`);
  if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) {
    fail("GH_TOKEN/GITHUB_TOKEN is required to query and create GitHub Releases");
  }

  const assets = fs
    .readdirSync(ASSETS_DIR)
    .map((name) => path.join(ASSETS_DIR, name))
    .filter((file) => fs.statSync(file).isFile())
    .sort();
  if (assets.length === 0) fail(`No release assets found in ${ASSETS_DIR}`);

  const view = gh(["release", "view", TAG, "--json", "tagName"]);
  if (view.ok) {
    process.stdout.write(`GitHub Release ${TAG} already exists; skipping creation (assets untouched).\n`);
    return;
  }
  if (!isNotFound(view.output)) {
    fail(`Failed to check GitHub Release ${TAG} (refusing to assume it does not exist): ${view.output}`);
  }

  const create = gh(["release", "create", TAG, ...assets, "--title", TITLE, "--notes-file", NOTES_FILE]);
  if (create.ok) {
    process.stdout.write(`Created GitHub Release ${TAG} with ${assets.length} asset(s).\n`);
    return;
  }
  // A concurrent workflow run may have created the release between view and create.
  if (isAlreadyExists(create.output)) {
    process.stdout.write(
      `GitHub Release ${TAG} was created concurrently; skipping creation (assets untouched).\n`,
    );
    return;
  }
  fail(`Failed to create GitHub Release ${TAG}: ${create.output}`);
}

main();
