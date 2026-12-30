import { describe, expect, it } from "vitest";
import { redactSecrets, redactUnknown } from "@trt-services/webpilot-shared";

describe("secret redaction", () => {
  it("redacts GitHub tokens, API keys and JWTs", () => {
    const github = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const openAi = "sk-abcdefghijklmnopqrstuvwxyz0123456789";
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyz";
    const output = redactSecrets(`tokens: ${github} ${openAi} ${jwt}`);
    expect(output).not.toContain(github);
    expect(output).not.toContain(openAi);
    expect(output).not.toContain(jwt);
    expect(output).toContain("[REDACTED_GITHUB_TOKEN]");
    expect(output).toContain("[REDACTED_API_KEY]");
    expect(output).toContain("[REDACTED_JWT]");
  });

  it("redacts bearer headers, query secrets and credential URL parts", () => {
    const text =
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz\nhttps://example.com/cb?token=supersecretvalue&x=1\nhttps://user:topsecret@example.com/path";
    const output = redactSecrets(text);
    expect(output).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(output).not.toContain("supersecretvalue");
    expect(output).not.toContain("topsecret");
    expect(output).toContain("token=[REDACTED]");
  });

  it("redacts by key name in nested structures while preserving ordinary data", () => {
    const value = redactUnknown({
      password: "hunter2",
      nested: { authorization: "Bearer abc", cookie: "session=1", ok: "hello" },
      list: ["sk-1234567890abcdefghij", 42, true],
    }) as Record<string, unknown>;
    expect(value.password).toBe("[REDACTED]");
    expect((value.nested as Record<string, unknown>).authorization).toBe("[REDACTED]");
    expect((value.nested as Record<string, unknown>).cookie).toBe("[REDACTED]");
    expect((value.nested as Record<string, unknown>).ok).toBe("hello");
    expect((value.list as unknown[])[0]).toBe("[REDACTED_API_KEY]");
    expect((value.list as unknown[])[1]).toBe(42);
  });

  it("keeps ordinary page text unchanged", () => {
    expect(redactSecrets("Alpha bravo charlie, price 100 stars")).toBe(
      "Alpha bravo charlie, price 100 stars",
    );
  });
});
