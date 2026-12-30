export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly payload: unknown;
  constructor(code: string, message: string, status: number, payload: unknown) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.payload = payload;
  }
}

export interface ApiOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
}

/** Call the TRT WebPilot REST API using the HttpOnly session cookie. */
export async function api<T = unknown>(path: string, options: ApiOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { "X-WebPilot-CSRF": "1" };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      body,
      credentials: "same-origin",
      signal: options.signal,
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError(
      "NETWORK_ERROR",
      `Cannot reach the TRT WebPilot API: ${(error as Error).message}`,
      0,
      null,
    );
  }
  let payload: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { raw: text.slice(0, 500) };
    }
  }
  const record = (payload ?? {}) as {
    ok?: boolean;
    data?: T;
    error?: { code?: string; message?: string };
    approval?: unknown;
  };
  if (!response.ok || record.ok === false) {
    const code = record.error?.code ?? `HTTP_${response.status}`;
    const message = record.error?.message ?? `Request failed with HTTP ${response.status}`;
    throw new ApiError(code, message, response.status, payload);
  }
  return (record.data !== undefined ? record.data : (payload as T)) as T;
}

export async function login(token: string): Promise<void> {
  await api("/auth/login", { method: "POST", body: { token } });
}

export async function logout(): Promise<void> {
  try {
    await api("/auth/logout", { method: "POST" });
  } catch {
    // The cookie is cleared server-side; ignore failures on logout.
  }
}

export async function hasSession(): Promise<boolean> {
  try {
    const data = await api<{ authenticated: boolean }>("/auth/session");
    return data.authenticated === true;
  } catch {
    return false;
  }
}

export function errorText(error: unknown): string {
  if (error instanceof ApiError) return `${error.code}: ${error.message}`;
  if (error instanceof Error) return error.message;
  return String(error);
}
