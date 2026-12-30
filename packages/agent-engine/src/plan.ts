import {
  analyzeGoal,
  extractKeyValues,
  parseDirective,
  type Directive,
  type GoalIntent,
} from "@trt-services/webpilot-task-planner";

export interface CompiledPlan {
  intent: GoalIntent;
  directives: Directive[];
  startUrl?: string;
  keyValues: Record<string, string>;
  searchQuery?: string;
}

const STOP_BEFORE_SUBMIT =
  /\b(?:and\s+|but\s+)?(?:stop\s+before\s+(?:submitting|clicking\s+submit)|do\s+not\s+(?:click\s+)?submit|don'?t\s+(?:click\s+)?submit|without\s+submitting|never\s+submit|no\s+submit)\b[^.;\n]*/gi;

function cleanGoal(goal: string): string {
  return goal
    .replace(STOP_BEFORE_SUBMIT, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Split a goal into segments, also splitting compound "open <url> and <rest>" phrases. */
export function splitSegments(goal: string): string[] {
  const base = goal
    .replace(/\r?\n+/g, " then ")
    .split(/\s*(?:;|\bthen\b|\n)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
  const segments: string[] = [];
  for (const raw of base) {
    const segment = raw
      .replace(/^(?:please|kindly)\s+/i, "")
      .replace(/^and\s+/i, "")
      .trim();
    if (!segment) continue;
    // "open <url> and <rest>" / "go to <url>, and <rest>"
    const compound =
      /^(?:open|go to|navigate to|visit|load)\s+(?:the\s+(?:page|site|website|url)\s+)?(https?:\/\/\S+?)\s*(?:,)?\s+and\s+(.+)$/i.exec(
        segment,
      );
    if (compound) {
      segments.push(
        segment.slice(0, segment.indexOf(compound[1]) + compound[1].length).replace(/[.,;]+$/, ""),
      );
      segments.push(compound[2].trim());
      continue;
    }
    // "fill <field> with <value> and fill <field2> with <value2>"
    if (/^fill\b/i.test(segment) && /\s+and\s+(?:fill|type|enter)\b/i.test(segment)) {
      for (const piece of segment.split(/\s+and\s+(?=(?:fill|type|enter)\b)/i)) {
        if (piece.trim()) segments.push(piece.trim());
      }
      continue;
    }
    segments.push(segment);
  }
  return segments;
}

export function compilePlan(goal: string, url?: string): CompiledPlan {
  const cleaned = cleanGoal(goal);
  const analysis = analyzeGoal(cleaned, url);
  const intent = analysis.intent;
  const startUrl = analysis.startUrl ?? url;
  const keyValues = extractKeyValues(cleaned);
  const segments = splitSegments(cleaned);

  if (intent === "search" && !startUrl) {
    const match = /search(?:\s+the)?(?:\s+web)?\s+(?:for\s+)?(.+)$/i.exec(cleaned);
    return {
      intent,
      directives: [],
      keyValues,
      searchQuery: (match?.[1] ?? cleaned).trim(),
    };
  }

  if (intent === "fill_form") {
    const directives: Directive[] = [];
    const parsed = segments.map(parseDirective);
    const hasOpen = parsed.some((d) => d.action === "open");
    if (startUrl && !hasOpen) directives.push({ action: "open", url: startUrl });
    // preserve non-fill control directives that precede filling (wait / new_tab)
    for (const d of parsed) {
      if (d.action === "wait" || d.action === "new_tab") {
        if (!directives.some((x) => JSON.stringify(x) === JSON.stringify(d))) directives.push(d);
      }
    }
    const explicitFills = parsed.filter(
      (d): d is Extract<Directive, { action: "fill" }> =>
        d.action === "fill" &&
        !/^(?:the\s+)?(?:form|this form|web form)$/i.test(d.field.trim()) &&
        !/^form\s+(?:with|using)\b/i.test(d.field.trim()),
    );
    if (explicitFills.length > 0) {
      directives.push(...explicitFills);
    } else {
      const withClause = /\bwith\s+([\s\S]+)$/i.exec(cleaned);
      const fillKeyValues = extractKeyValues(withClause ? withClause[1] : cleaned);
      for (const [field, value] of Object.entries(fillKeyValues)) {
        directives.push({ action: "fill", field, value });
      }
    }
    return { intent, directives, startUrl, keyValues };
  }

  let directives = segments
    .map(parseDirective)
    .filter((d) => !(d.action === "unknown" && /^stop\s+before\b/i.test(d.text)));
  const hasOpen = directives.some((d) => d.action === "open" || d.action === "new_tab");
  if (startUrl && !hasOpen) directives.unshift({ action: "open", url: startUrl });

  const extractionActions = new Set(["extract_text", "extract_links", "extract_tables", "extract_forms"]);
  const hasExtraction = directives.some((d) => extractionActions.has(d.action));
  const mapped: Directive[] = [];
  for (const d of directives) {
    if (d.action === "unknown") {
      if (
        ["extract_info", "navigate", "generic"].includes(intent) &&
        !hasExtraction &&
        !mapped.some((x) => x.action === "extract_text")
      ) {
        mapped.push({ action: "extract_text" });
      } else if (intent === "extract_info" || intent === "navigate" || intent === "generic") {
      } else {
        mapped.push(d);
      }
    } else {
      mapped.push(d);
    }
  }
  if (
    (intent === "extract_info" || intent === "navigate") &&
    mapped.some((d) => d.action === "open") &&
    !mapped.some((d) => extractionActions.has(d.action))
  ) {
    mapped.push({ action: "extract_text" });
  }
  directives = mapped;
  return { intent, directives, startUrl, keyValues };
}
