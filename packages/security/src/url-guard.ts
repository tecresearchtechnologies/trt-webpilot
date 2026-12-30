import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { WebPilotError } from "@trt-services/webpilot-shared";

export interface UrlGuardOptions {
  allowLocalhost?: boolean;
  allowPrivateNetwork?: boolean;
  allowedHosts?: string[];
}

export interface UrlGuardConfig extends UrlGuardOptions {
  allowedHosts: string[];
}

export class UrlGuard {
  constructor(private readonly options: UrlGuardConfig) {}

  private hostExplicitlyAllowed(hostname: string): boolean {
    const host = hostname.toLowerCase();
    return this.options.allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  }

  /**
   * Validate an absolute URL: protocol, credentials, hostname, and every resolved IP address.
   * Returns the resolved addresses so callers can pin DNS for the actual connection.
   */
  async validate(rawUrl: string): Promise<{ url: URL; addresses: dns.LookupAddress[] }> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new WebPilotError("URL_BLOCKED", `Invalid URL: ${rawUrl}`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new WebPilotError("URL_BLOCKED", `Only http and https URLs are allowed (got ${url.protocol})`);
    }
    if (url.username || url.password) {
      throw new WebPilotError("URL_BLOCKED", "URLs containing embedded credentials are not allowed");
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!hostname) throw new WebPilotError("URL_BLOCKED", "URL has no hostname");

    const explicitlyAllowed = this.hostExplicitlyAllowed(hostname);

    if (!explicitlyAllowed) {
      const localName =
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal");
      if (localName && !(this.options.allowLocalhost || this.options.allowPrivateNetwork)) {
        throw new WebPilotError("URL_BLOCKED", `Local hostname is blocked by policy: ${hostname}`);
      }
      if (
        (hostname === "metadata.google.internal" || hostname === "metadata") &&
        !this.options.allowPrivateNetwork
      ) {
        throw new WebPilotError("URL_BLOCKED", `Cloud metadata hostname is blocked: ${hostname}`);
      }
    }

    let addresses: dns.LookupAddress[];
    if (net.isIP(hostname)) {
      addresses = [{ address: hostname, family: net.isIP(hostname) }];
    } else {
      try {
        addresses = await dns.promises.lookup(hostname, { all: true, verbatim: true });
      } catch (error) {
        throw new WebPilotError(
          "URL_BLOCKED",
          `Unable to resolve hostname ${hostname}: ${(error as Error).message}`,
        );
      }
    }
    if (addresses.length === 0)
      throw new WebPilotError("URL_BLOCKED", `Hostname did not resolve: ${hostname}`);

    for (const entry of addresses) {
      const verdict = this.classifyAddress(entry.address, explicitlyAllowed);
      if (verdict.blocked) {
        throw new WebPilotError(
          "URL_BLOCKED",
          `Address ${entry.address} for ${hostname} is blocked: ${verdict.reason}`,
        );
      }
    }
    return { url, addresses };
  }

  private classifyAddress(
    address: string,
    explicitlyAllowed: boolean,
  ): { blocked: boolean; reason?: string } {
    const host = address.toLowerCase();
    if (explicitlyAllowed) return { blocked: false };
    // DNS64/NAT64 networks translate IPv4-only destinations into 64:ff9b::/96.
    // Apply the exact same IPv4 policy to the embedded destination so SSRF checks still hold.
    const nat64V4 = nat64EmbeddedIpv4(host);
    if (nat64V4) return this.classifyAddress(nat64V4, false);
    // Link-local / cloud metadata is always blocked unless the host was explicitly allow-listed.
    if (isLinkLocal(host)) return { blocked: true, reason: "link-local/metadata address" };
    if (isLoopback(host)) {
      if (this.options.allowLocalhost || this.options.allowPrivateNetwork) return { blocked: false };
      return {
        blocked: true,
        reason: "loopback address (enable WEBPILOT_ALLOW_LOCALHOST only for trusted fixtures)",
      };
    }
    if (isPrivate(host)) {
      if (this.options.allowPrivateNetwork) return { blocked: false };
      return { blocked: true, reason: "private network address" };
    }
    if (isReserved(host)) return { blocked: true, reason: "reserved/special-purpose address" };
    return { blocked: false };
  }

  /** Validate a URL that a browser is about to navigate to. */
  async assertAllowed(rawUrl: string): Promise<URL> {
    const { url } = await this.validate(rawUrl);
    return url;
  }
}

function ipv4Octets(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function ipv6ToBytes(ip: string): number[] | null {
  let addr = ip.split("%")[0];
  // embedded IPv4 suffix, e.g. ::ffff:127.0.0.1
  const v4Match = addr.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Match) {
    const octets = ipv4Octets(v4Match[1]);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    addr = `${addr.slice(0, -v4Match[1].length)}${hi}:${lo}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;
  const groups = [...left, ...Array.from({ length: missing }, () => "0"), ...right].map((g) =>
    Number.parseInt(g, 16),
  );
  if (groups.some((g) => !Number.isFinite(g) || g < 0 || g > 0xffff)) return null;
  return groups;
}

/** Return the embedded IPv4 destination for RFC 6052 well-known NAT64 (64:ff9b::/96). */
function nat64EmbeddedIpv4(ip: string): string | null {
  if (!net.isIPv6(ip)) return null;
  const b = ipv6ToBytes(ip);
  if (!b || b[0] !== 0x0064 || b[1] !== 0xff9b || b[2] !== 0 || b[3] !== 0 || b[4] !== 0 || b[5] !== 0) {
    return null;
  }
  return `${b[6] >> 8}.${b[6] & 0xff}.${b[7] >> 8}.${b[7] & 0xff}`;
}

function isLoopback(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const o = ipv4Octets(ip);
    return Boolean(o && o[0] === 127);
  }
  if (net.isIPv6(ip)) {
    const b = ipv6ToBytes(ip);
    if (!b) return false;
    const allZeroExceptLast = b.slice(0, 7).every((x) => x === 0) && b[7] === 1;
    return allZeroExceptLast; // ::1
  }
  return false;
}

function isLinkLocal(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const o = ipv4Octets(ip);
    return Boolean(o && o[0] === 169 && o[1] === 254);
  }
  if (net.isIPv6(ip)) {
    const b = ipv6ToBytes(ip);
    if (!b) return false;
    return (b[0] & 0xffc0) === 0xfe80; // fe80::/10
  }
  return false;
}

function isPrivate(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const o = ipv4Octets(ip);
    if (!o) return false;
    return (
      o[0] === 10 ||
      (o[0] === 172 && o[1] >= 16 && o[1] <= 31) ||
      (o[0] === 192 && o[1] === 168) ||
      (o[0] === 100 && o[1] >= 64 && o[1] <= 127) ||
      (o[0] === 192 && o[1] === 0 && o[2] === 0) // IETF protocol assignments
    );
  }
  if (net.isIPv6(ip)) {
    const b = ipv6ToBytes(ip);
    if (!b) return false;
    if ((b[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
    // IPv4-mapped ::ffff:a.b.c.d
    if (b.slice(0, 5).every((x) => x === 0) && b[5] === 0xffff) {
      const v4 = `${b[6] >> 8}.${b[6] & 0xff}.${b[7] >> 8}.${b[7] & 0xff}`;
      return isPrivate(v4) || isLoopback(v4) || isLinkLocal(v4);
    }
    return false;
  }
  return false;
}

function isReserved(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const o = ipv4Octets(ip);
    if (!o) return false;
    return (
      o[0] === 0 ||
      o[0] >= 224 || // multicast + reserved
      (o[0] === 192 && o[1] === 0 && o[2] === 2) ||
      (o[0] === 198 && (o[1] === 18 || o[1] === 19)) ||
      (o[0] === 198 && o[1] === 51 && o[2] === 100) ||
      (o[0] === 203 && o[1] === 0 && o[2] === 113)
    );
  }
  if (net.isIPv6(ip)) {
    const b = ipv6ToBytes(ip);
    if (!b) return false;
    // Only allow global unicast 2000::/3 (plus handled mapped/loopback/private above)
    return (b[0] & 0xe000) !== 0x2000;
  }
  return true;
}

export class NetworkBlockedError extends WebPilotError {
  constructor(message: string) {
    super("URL_BLOCKED", message);
  }
}

export interface SafeFetchOptions extends UrlGuardOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface SafeFetchResponse {
  url: string;
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  contentType: string;
}

/**
 * DNS-pinned, SSRF-resistant HTTP(S) GET. Manual redirects, every hop validated,
 * connection pinned to the validated IP to mitigate DNS rebinding, response size capped.
 */
export async function safeFetch(rawUrl: string, options: SafeFetchOptions): Promise<SafeFetchResponse> {
  const guard = new UrlGuard({
    allowLocalhost: options.allowLocalhost,
    allowPrivateNetwork: options.allowPrivateNetwork,
    allowedHosts: options.allowedHosts ?? [],
  });
  const timeoutMs = options.timeoutMs ?? 20000;
  const maxBytes = options.maxBytes ?? 3_000_000;
  const maxRedirects = options.maxRedirects ?? 5;
  let current = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { url, addresses } = await guard.validate(current);
    const response = await requestOnce(url, addresses[0], {
      timeoutMs,
      maxBytes,
      headers: options.headers,
      signal: options.signal,
    });
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.location) {
      const location = Array.isArray(response.headers.location)
        ? response.headers.location[0]
        : response.headers.location;
      current = new URL(location, url).toString();
      continue;
    }
    return {
      url: url.toString(),
      status: response.status,
      headers: response.headers,
      body: response.body,
      contentType: String(response.headers["content-type"] ?? ""),
    };
  }
  throw new WebPilotError("URL_BLOCKED", `Too many redirects (max ${maxRedirects})`);
}

function requestOnce(
  url: URL,
  pinned: dns.LookupAddress,
  options: { timeoutMs: number; maxBytes: number; headers?: Record<string, string>; signal?: AbortSignal },
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const req = transport.request(
      {
        protocol: url.protocol,
        hostname,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: {
          "user-agent": "TRT-WebPilot/0.1 (safe-fetch)",
          accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5",
          "accept-encoding": "identity",
          ...(url.port ? { host: `${url.hostname}:${url.port}` } : { host: url.hostname }),
          ...options.headers,
        },
        lookup: (_hostname, _opts, callback) => {
          // Pin the validated address only; never let Node re-resolve.
          callback(null, pinned.address, pinned.family);
        },
        timeout: options.timeoutMs,
        signal: options.signal,
      } as https.RequestOptions,
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > options.maxBytes) {
            req.destroy(
              new WebPilotError("FETCH_ERROR", `Response exceeds max size of ${options.maxBytes} bytes`),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
        });
        res.on("error", (error) =>
          reject(new WebPilotError("FETCH_ERROR", `Response error: ${error.message}`)),
        );
      },
    );
    req.on("timeout", () =>
      req.destroy(new WebPilotError("TIMEOUT", `Request timed out after ${options.timeoutMs}ms`)),
    );
    req.on("error", (error) => {
      if (error instanceof WebPilotError) reject(error);
      else reject(new WebPilotError("FETCH_ERROR", `Request failed: ${error.message}`));
    });
    req.end();
  });
}
