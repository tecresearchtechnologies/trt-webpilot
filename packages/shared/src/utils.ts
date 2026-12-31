import crypto from "node:crypto";
import { WebPilotError } from "./errors.js";

export const APP_NAME = "TRT WebPilot";
export const APP_VERSION = "0.1.2";
export const APP_AUTHOR = "Brijesh Nishad | Full Stack Engineer";

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function sha256(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  code: "TIMEOUT" | "BROWSER_ERROR" = "TIMEOUT",
  message = `Operation timed out after ${timeoutMs}ms`,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new WebPilotError(code, message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 20))}\n...[truncated]`;
}

export function safeFilename(name: string, fallback = "file"): string {
  const cleaned = Array.from(name, (char) =>
    char.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(char) ? "_" : char,
  )
    .join("")
    .replace(/\.+$/g, "")
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

export function parseJsonSafe<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
