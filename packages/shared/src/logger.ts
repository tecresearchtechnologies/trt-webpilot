import { redactSecrets, redactUnknown } from "./redact.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

export type LogSink = (entry: Record<string, unknown>) => void;

/**
 * Structured logger. Always writes to stderr so MCP stdio protocol frames on stdout
 * are never corrupted. Optional sinks receive redacted entries.
 */
export function createLogger(name: string, options: { level?: LogLevel; sinks?: LogSink[] } = {}): Logger {
  const minLevel = ORDER[options.level ?? ((process.env.WEBPILOT_LOG_LEVEL as LogLevel) || "info")] ?? 20;
  const sinks = options.sinks ?? [];
  const make = (base: Record<string, unknown>): Logger => {
    const emit = (level: LogLevel, message: string, fields?: Record<string, unknown>) => {
      if (ORDER[level] < minLevel) return;
      const entry = redactUnknown({
        ts: new Date().toISOString(),
        level,
        logger: name,
        ...base,
        message: redactSecrets(message),
        ...(fields ?? {}),
      }) as Record<string, unknown>;
      process.stderr.write(`${JSON.stringify(entry)}\n`);
      for (const sink of sinks) {
        try {
          sink(entry);
        } catch {
          // sink failures must never break the caller
        }
      }
    };
    return {
      debug: (m, f) => emit("debug", m, f),
      info: (m, f) => emit("info", m, f),
      warn: (m, f) => emit("warn", m, f),
      error: (m, f) => emit("error", m, f),
      child: (f) => make({ ...base, ...f }),
    };
  };
  return make({});
}

/** Keep the most recent log lines in memory for the dashboard Logs page. */
export function createMemoryLogSink(maxEntries = 500): {
  sink: LogSink;
  recent: () => Record<string, unknown>[];
} {
  const buffer: Record<string, unknown>[] = [];
  return {
    sink: (entry) => {
      buffer.push(entry);
      if (buffer.length > maxEntries) buffer.splice(0, buffer.length - maxEntries);
    },
    recent: () => [...buffer],
  };
}
