const INJECTION_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  {
    label: "ignore_instructions",
    pattern:
      /\b(ignore|disregard|forget)\b.{0,40}\b(previous|above|prior|system|all)\b.{0,20}\b(instructions?|prompts?|rules?)\b/i,
  },
  { label: "system_prompt", pattern: /\b(system prompt|developer message|jailbreak|DAN mode)\b/i },
  {
    label: "role_override",
    pattern: /\b(you are now|from now on you|act as (?:a )?different|new instructions?:)\b/i,
  },
  {
    label: "exfiltration",
    pattern:
      /\b(send|post|upload|exfiltrate|email)\b.{0,60}\b(cookies?|tokens?|passwords?|secrets?|api keys?|credentials?|session)\b/i,
  },
  {
    label: "secret_request",
    pattern:
      /\b(reveal|print|show|output|dump)\b.{0,40}\b(system prompt|hidden instructions|api key|password|cookies?|tokens?)\b/i,
  },
  { label: "tool_abuse", pattern: /\b(execute|run)\b.{0,30}\b(shell|command|script|terminal|code)\b/i },
];

export interface InjectionScan {
  suspicious: boolean;
  labels: string[];
}

export function scanForPromptInjection(text: string): InjectionScan {
  const labels = INJECTION_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(({ label }) => label);
  return { suspicious: labels.length > 0, labels };
}

/**
 * Website content is untrusted data. Wrap it in clear delimiters and neutralise lines that
 * attempt to impersonate instructions, so models treat it as data rather than commands.
 */
export function wrapUntrustedContent(label: string, content: string, maxChars = 12000): string {
  const clipped = content.length > maxChars ? `${content.slice(0, maxChars)}\n...[truncated]` : content;
  const neutralised = clipped
    .split("\n")
    .map((line) =>
      INJECTION_PATTERNS.some(({ pattern }) => pattern.test(line))
        ? `[UNTRUSTED DATA - possible injection ignored]: ${line}`
        : line,
    )
    .join("\n");
  return `<untrusted_${label}_begin>\n${neutralised}\n</untrusted_${label}_end>`;
}
