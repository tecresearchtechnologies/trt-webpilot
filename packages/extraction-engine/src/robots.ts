import { safeFetch, type SafeFetchOptions } from "@trt-services/webpilot-security";

export interface RobotsRule {
  allow: boolean;
  path: string;
}

/** Parse robots.txt into rules applicable to our user agent (plus wildcard `*`). */
export function parseRobotsTxt(content: string, userAgent = "trt-webpilot"): Map<string, RobotsRule[]> {
  const agents = new Map<string, RobotsRule[]>();
  let currentAgents: string[] = [];
  let collectingRules = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const index = line.indexOf(":");
    if (index <= 0) continue;
    const field = line.slice(0, index).trim().toLowerCase();
    const value = line.slice(index + 1).trim();
    if (field === "user-agent") {
      if (collectingRules) {
        currentAgents = [];
        collectingRules = false;
      }
      currentAgents.push(value.toLowerCase());
      if (!agents.has(value.toLowerCase())) agents.set(value.toLowerCase(), []);
    } else if (field === "allow" || field === "disallow") {
      if (currentAgents.length === 0) continue;
      collectingRules = true;
      for (const agent of currentAgents) {
        agents.get(agent)!.push({ allow: field === "allow", path: value });
      }
    }
  }
  const relevant = new Map<string, RobotsRule[]>();
  const ua = userAgent.toLowerCase();
  const wildcard = agents.get("*") ?? [];
  relevant.set("*", wildcard);
  for (const [agent, rules] of agents) {
    if (agent !== "*" && ua.includes(agent)) relevant.set(agent, rules);
  }
  return relevant;
}

/** Longest-match robots evaluation. Empty Disallow means allow all. Unknown => allowed. */
export function isPathAllowed(
  robotsContent: string,
  pathWithQuery: string,
  userAgent = "trt-webpilot",
): boolean {
  const rulesMap = parseRobotsTxt(robotsContent, userAgent);
  const ua = userAgent.toLowerCase();
  let rules: RobotsRule[] = [];
  for (const [agent, agentRules] of rulesMap) {
    if (agent !== "*" && ua.includes(agent)) rules = rules.concat(agentRules);
  }
  if (rules.length === 0) rules = rulesMap.get("*") ?? [];
  const applicable = rules.filter((rule) => rule.path !== "");
  if (applicable.length === 0) return true;
  let best: RobotsRule | undefined;
  for (const rule of applicable) {
    if (!pathMatches(rule.path, pathWithQuery)) continue;
    if (
      !best ||
      rule.path.length > best.path.length ||
      (rule.path.length === best.path.length && rule.allow && !best.allow)
    ) {
      best = rule;
    }
  }
  return best ? best.allow : true;
}

function pathMatches(pattern: string, path: string): boolean {
  if (pattern === "/") return true;
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\\\$$/, "$");
  try {
    return new RegExp(`^${escaped}`).test(path);
  } catch {
    return path.startsWith(pattern.replace(/\*/g, ""));
  }
}

const robotsCache = new Map<string, { fetchedAt: number; content: string | null }>();
const CACHE_TTL_MS = 10 * 60 * 1000;

export async function checkRobots(
  url: URL,
  options: SafeFetchOptions & {
    userAgent?: string;
    logger?: { warn(msg: string, fields?: Record<string, unknown>): void };
  },
): Promise<{ allowed: boolean; reason?: string }> {
  const origin = url.origin;
  const cached = robotsCache.get(origin);
  let content: string | null;
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    content = cached.content;
  } else {
    try {
      const response = await safeFetch(`${origin}/robots.txt`, {
        ...options,
        timeoutMs: Math.min(options.timeoutMs ?? 10000, 10000),
        maxBytes: 512 * 1024,
      });
      content = response.status >= 200 && response.status < 300 ? response.body.toString("utf8") : null;
    } catch (error) {
      options.logger?.warn("robots.txt fetch failed; treating as allowed", {
        origin,
        error: (error as Error).message,
      });
      content = null;
    }
    robotsCache.set(origin, { fetchedAt: Date.now(), content });
  }
  if (!content) return { allowed: true };
  const path = `${url.pathname}${url.search}`;
  const allowed = isPathAllowed(content, path, options.userAgent ?? "trt-webpilot");
  return allowed
    ? { allowed: true }
    : { allowed: false, reason: `robots.txt disallows ${path} on ${origin}` };
}

export function clearRobotsCache(): void {
  robotsCache.clear();
}
