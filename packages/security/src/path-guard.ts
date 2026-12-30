import fs from "node:fs";
import path from "node:path";
import { WebPilotError } from "@trt-services/webpilot-shared";

function isInside(rootReal: string, targetReal: string): boolean {
  const rel = path.relative(rootReal, targetReal);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// Recognize absolute paths on any platform. On POSIX hosts, path.isAbsolute()
// returns false for Windows drive-letter paths (C:\.../C:/...) and UNC paths
// (\\server\share), but those are still escapes and must be rejected.
function looksAbsolute(p: string): boolean {
  return path.isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p);
}

/**
 * Resolve a user-supplied path inside an approved root directory.
 * Blocks `..` traversal, absolute escapes, NUL bytes and symlink escapes.
 */
export function resolveWithin(root: string, candidate: string): string {
  if (!candidate || candidate.includes("\u0000")) {
    throw new WebPilotError("PATH_BLOCKED", "Invalid empty or NUL-containing path");
  }
  fs.mkdirSync(root, { recursive: true });
  const rootReal = fs.realpathSync.native(root);
  const resolved = looksAbsolute(candidate) ? path.resolve(candidate) : path.resolve(rootReal, candidate);
  // Walk up to the nearest existing ancestor and resolve symlinks for it.
  let probe = resolved;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  const probeReal = fs.existsSync(probe) ? fs.realpathSync.native(probe) : probe;
  const tail = path.relative(probe, resolved);
  const resolvedReal = path.resolve(probeReal, tail);
  if (!isInside(rootReal, resolvedReal)) {
    throw new WebPilotError("PATH_BLOCKED", `Path escapes approved directory: ${candidate}`);
  }
  return resolvedReal;
}

export function ensureDirectoryWithin(root: string, candidate: string): string {
  const dir = resolveWithin(root, candidate);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function assertExistingFileWithin(root: string, candidate: string, maxBytes?: number): string {
  const file = resolveWithin(root, candidate);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new WebPilotError("PATH_BLOCKED", `File does not exist in approved directory: ${candidate}`);
  }
  const real = fs.realpathSync.native(file);
  const rootReal = fs.realpathSync.native(root);
  if (!isInside(rootReal, real))
    throw new WebPilotError("PATH_BLOCKED", `Symlink escapes approved directory: ${candidate}`);
  if (maxBytes !== undefined && fs.statSync(real).size > maxBytes) {
    throw new WebPilotError("LIMIT_REACHED", `File exceeds size limit of ${maxBytes} bytes`);
  }
  return real;
}

export function validateProfileName(name: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$/.test(name)) {
    throw new WebPilotError(
      "INVALID_INPUT",
      "Profile name must be 1-41 characters of letters, digits, hyphens or underscores",
    );
  }
  return name.toLowerCase();
}
