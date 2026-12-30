import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 90_000,
    hookTimeout: 120_000,
    // Browser, SQLite and local fixture servers are stateful; run files sequentially for
    // deterministic results and predictable resource usage on CI runners.
    fileParallelism: false,
    pool: "forks",
    maxWorkers: 1,
    minWorkers: 1,
    sequence: { concurrent: false },
    reporters: ["default"],
  },
});
