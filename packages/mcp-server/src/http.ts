import crypto from "node:crypto";
import express, { type NextFunction, type Request, type Response, Router } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { WebPilotRuntime } from "./context.js";
import { createMcpServer } from "./mcp.js";

/** Constant-time string comparison for bearer tokens. */
export function constantTimeEqual(a: string, b: string): boolean {
  const left = crypto.createHash("sha256").update(a).digest();
  const right = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(left, right);
}

export function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== "string") return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : undefined;
}

/**
 * Express middleware requiring `Authorization: Bearer <token>`. The same local token is
 * used by the REST API and the authenticated Streamable HTTP MCP endpoint.
 */
export function bearerAuth(expectedToken: string, realm = "trt-webpilot") {
  if (!expectedToken) {
    throw new Error("bearerAuth requires a non-empty token");
  }
  return (req: Request, res: Response, next: NextFunction): void => {
    const supplied = extractBearerToken(req);
    if (!supplied || !constantTimeEqual(supplied, expectedToken)) {
      res.setHeader("WWW-Authenticate", `Bearer realm="${realm}"`);
      res.status(401).json({
        error: { code: "UNAUTHORIZED", message: "A valid Bearer token is required" },
      });
      return;
    }
    next();
  };
}

export interface McpHttpOptions {
  /** Bearer token required on every request (the local API token). */
  token: string;
  actor?: string;
  /** Additional accepted Origin values (same-host origins are always accepted). */
  allowedOrigins?: string[];
}

/**
 * Streamable HTTP MCP transport mounted behind bearer authentication. There is deliberately
 * no unauthenticated remote MCP or debug endpoint.
 */
export interface McpHttpHandle {
  router: Router;
  /** Close every active Streamable HTTP MCP session (called during graceful shutdown). */
  close: () => Promise<void>;
  activeSessions: () => number;
}

export function createMcpHttpRouter(runtime: WebPilotRuntime, options: McpHttpOptions): McpHttpHandle {
  const router = Router();
  const transports = new Map<string, StreamableHTTPServerTransport>();
  const actor = options.actor ?? "mcp:http";
  const allowedOrigins = new Set((options.allowedOrigins ?? []).map((origin) => origin.replace(/\/+$/, "")));

  router.use(express.json({ limit: "4mb" }));
  router.use(bearerAuth(options.token, "trt-webpilot-mcp"));
  router.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (typeof origin === "string" && origin && !allowedOrigins.has(origin)) {
      // Reject cross-origin browser requests (DNS rebinding / CSRF hardening).
      try {
        const parsed = new URL(origin);
        if (parsed.host !== req.headers.host) {
          res.status(403).json({ error: { code: "FORBIDDEN", message: "Origin not allowed" } });
          return;
        }
      } catch {
        res.status(403).json({ error: { code: "FORBIDDEN", message: "Invalid Origin" } });
        return;
      }
    }
    next();
  });

  router.post("/", async (req: Request, res: Response) => {
    const sessionId = req.headers["mcp-session-id"];
    const existingId = typeof sessionId === "string" && sessionId ? sessionId : undefined;
    try {
      let transport = existingId ? transports.get(existingId) : undefined;
      if (!transport) {
        if (existingId || !isInitializeRequest(req.body)) {
          res.status(400).json({
            jsonrpc: "2.0",
            error: { code: -32000, message: "Bad Request: No valid session ID provided" },
            id: null,
          });
          return;
        }
        const created = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (id) => {
            transports.set(id, created);
          },
        });
        created.onclose = () => {
          if (created.sessionId) transports.delete(created.sessionId);
        };
        const server = createMcpServer(runtime, { actor });
        await server.connect(created);
        transport = created;
      }
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      runtime.logger.error("MCP HTTP POST failed", { error: (error as Error).message });
      if (!res.headersSent) {
        res
          .status(500)
          .json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });

  const handleSessionRequest = async (req: Request, res: Response): Promise<void> => {
    const sessionId = req.headers["mcp-session-id"];
    const transport = typeof sessionId === "string" ? transports.get(sessionId) : undefined;
    if (!transport) {
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Invalid or missing session ID" },
        id: null,
      });
      return;
    }
    try {
      await transport.handleRequest(req, res);
    } catch (error) {
      runtime.logger.error("MCP HTTP session request failed", { error: (error as Error).message });
      if (!res.headersSent) {
        res
          .status(500)
          .json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  };

  router.get("/", handleSessionRequest);
  router.delete("/", handleSessionRequest);

  return {
    router,
    activeSessions: () => transports.size,
    close: async () => {
      const active = Array.from(transports.values());
      transports.clear();
      await Promise.all(active.map((transport) => transport.close().catch(() => undefined)));
    },
  };
}
