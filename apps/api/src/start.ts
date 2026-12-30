import type { Server } from "node:http";
import { APP_VERSION } from "@trt-services/webpilot-shared";
import { WebPilotRuntime } from "@trt-services/webpilot-mcp-server";
import { type ApiApp, type CreateApiAppOptions, createApiApp } from "./server.js";

export interface StartedApiServer {
  api: ApiApp;
  runtime: WebPilotRuntime;
  server: Server;
  url: string;
  port: number;
  host: string;
  close: () => Promise<void>;
}

/**
 * Create the runtime and start the HTTP server (REST API + dashboard + optional MCP HTTP).
 * Used by the CLI entry point and by integration tests (pass port 0 for an ephemeral port).
 */
export async function startApiServer(
  options: CreateApiAppOptions & { port?: number; host?: string; startBackgroundJobs?: boolean } = {},
): Promise<StartedApiServer> {
  const runtime = options.runtime ?? new WebPilotRuntime(options);
  const api = createApiApp({ ...options, runtime });
  if (options.startBackgroundJobs ?? true) runtime.startBackgroundJobs();
  const host = options.host ?? runtime.config.apiHost;
  const port = options.port ?? runtime.config.apiPort;

  const server: Server = await new Promise((resolve, reject) => {
    const listener = api.app.listen(port, host, () => resolve(listener));
    listener.on("error", reject);
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const url = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${actualPort}`;
  runtime.logger.info("API server started", { url, port: actualPort, version: APP_VERSION });

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections?.();
      // Give in-flight requests a moment, then drop keep-alive sockets so shutdown never hangs.
      const timer = setTimeout(() => {
        server.closeAllConnections?.();
        resolve();
      }, 3000);
      timer.unref?.();
    });
    await api.close();
  };

  return { api, runtime, server, url, port: actualPort, host, close };
}
