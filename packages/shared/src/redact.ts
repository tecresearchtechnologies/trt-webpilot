const PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, "[REDACTED_JWT]"],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "[REDACTED_GITHUB_TOKEN]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_GITHUB_TOKEN]"],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_API_KEY]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [REDACTED]"],
  [
    /([?&](?:token|api[_-]?key|access[_-]?token|password|passwd|secret|session|sig|signature)=)[^&\s#'"]+/gi,
    "$1[REDACTED]",
  ],
  [
    /((?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?id|authorization)\s*[:=]\s*["']?)[^\s"',;}]{4,}/gi,
    "$1[REDACTED]",
  ],
  [/(\/\/[^/\s:@]+:)[^@\s/]+@/g, "$1[REDACTED]@"],
];

/** Remove likely secrets from any text before it reaches logs, tool output or a model. */
export function redactSecrets(input: string): string {
  let output = input;
  for (const [pattern, replacement] of PATTERNS) output = output.replace(pattern, replacement);
  return output;
}

export function redactUnknown(value: unknown, depth = 0): unknown {
  if (depth > 10) return "[depth-limit]";
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map((v) => redactUnknown(v, depth + 1));
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      if (/^(authorization|cookie|set-cookie|password|secret|token|apikey|api_key)$/i.test(key)) {
        result[key] = "[REDACTED]";
      } else {
        result[key] = redactUnknown(v, depth + 1);
      }
    }
    return result;
  }
  return value;
}
