import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  WebPilotRuntime,
  type RuntimeOptions,
} from "@trt-services/webpilot-mcp-server";
import type { TaskRecord } from "@trt-services/webpilot-storage";

export interface TestEnv {
  env: NodeJS.ProcessEnv;
  dataDir: string;
}

/** Create an isolated data directory and a clean environment for one test runtime. */
export function makeTestEnv(overrides: Record<string, string | undefined> = {}): TestEnv {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "webpilot-test-"));
  const env: NodeJS.ProcessEnv = {
    WEBPILOT_DATA_DIR: dataDir,
    WEBPILOT_ALLOW_LOCALHOST: "true",
    WEBPILOT_HEADLESS: "true",
    WEBPILOT_BROWSER: "chromium",
    WEBPILOT_PERMISSION_LEVEL: "2",
    WEBPILOT_LOG_LEVEL: "error",
    WEBPILOT_AI_PROVIDER: undefined,
    WEBPILOT_AI_BASE_URL: undefined,
    WEBPILOT_AI_MODEL: undefined,
    WEBPILOT_AI_API_KEY: undefined,
    WEBPILOT_API_TOKEN: "test-token-0123456789abcdef",
    WEBPILOT_SEARCH_PROVIDER: "duckduckgo",
    ...overrides,
  };
  return { env, dataDir };
}

export interface TestRuntime {
  runtime: WebPilotRuntime;
  env: NodeJS.ProcessEnv;
  dataDir: string;
  cleanup: () => Promise<void>;
}

/**
 * Create a runtime against an isolated temp data directory. AI is disabled unless a
 * provider is explicitly supplied so tests never call external model endpoints.
 */
export function createTestRuntime(
  options: {
    env?: Record<string, string | undefined>;
    runtimeOptions?: Partial<Omit<RuntimeOptions, "env">>;
  } = {},
): TestRuntime {
  const { env, dataDir } = makeTestEnv(options.env);
  const runtime = new WebPilotRuntime({
    env,
    provider: null,
    ...options.runtimeOptions,
  });
  return {
    runtime,
    env,
    dataDir,
    cleanup: async () => {
      try {
        await runtime.shutdown();
      } catch {
        // already closed
      }
      try {
        fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
      } catch {
        // Windows may still hold transient locks on Chromium files; temp dirs are disposable.
      }
    },
  };
}

export async function waitFor<T>(
  fn: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  options: { timeoutMs?: number; intervalMs?: number; label?: string } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const intervalMs = options.intervalMs ?? 150;
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value as T;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  const detail = lastError ? ` (last error: ${(lastError as Error).message})` : "";
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${options.label ?? "condition"}${detail}`);
}

const TERMINAL = new Set(["completed", "partial", "blocked", "failed", "cancelled"]);

/** Poll a task until it reaches a terminal status or (by default) awaiting_approval. */
export async function waitForTask(
  runtime: WebPilotRuntime,
  taskId: string,
  options: { timeoutMs?: number; until?: (task: TaskRecord) => boolean } = {},
): Promise<TaskRecord> {
  const until = options.until ?? ((task: TaskRecord) => TERMINAL.has(task.status) || task.status === "awaiting_approval");
  return waitFor(
    () => {
      const task = runtime.storage.getTask(taskId);
      return task && until(task) ? task : undefined;
    },
    { timeoutMs: options.timeoutMs ?? 45_000, label: `task ${taskId}` },
  );
}

/** Poll until a task is finished (terminal status only). */
export async function waitForTerminalTask(
  runtime: WebPilotRuntime,
  taskId: string,
  timeoutMs = 45_000,
): Promise<TaskRecord> {
  return waitForTask(runtime, taskId, { timeoutMs, until: (task) => TERMINAL.has(task.status) });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
