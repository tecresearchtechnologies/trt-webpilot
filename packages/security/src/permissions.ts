import { type PermissionLevel, type TaskRisk, WebPilotError, sha256 } from "@trt-services/webpilot-shared";

export const RISK_REQUIRED_LEVEL: Record<TaskRisk, PermissionLevel> = {
  read: 0,
  navigate: 1,
  interact: 2,
  submit: 3,
  modify_account: 4,
  destructive: 5,
};

export const LEVEL_NAMES: Record<PermissionLevel, string> = {
  0: "read_only",
  1: "navigate_and_inspect",
  2: "form_interaction_no_submit",
  3: "approved_form_submission",
  4: "approved_account_modification",
  5: "approved_restricted_operations",
};

export type PolicyDecision =
  | { decision: "allow"; risk: TaskRisk; requiredLevel: PermissionLevel; reason: string }
  | { decision: "approval_required"; risk: TaskRisk; requiredLevel: PermissionLevel; reason: string }
  | { decision: "denied"; risk: TaskRisk; requiredLevel: PermissionLevel; reason: string };

export interface PolicyRequest {
  tool: string;
  risk: TaskRisk;
  description: string;
}

/** Risk classification for actions based on visible element semantics. */
const DESTRUCTIVE_PATTERNS = [
  /\b(delete|remove|destroy|erase|wipe|deactivate|terminate|revoke|discard|drop|purge|cancel account|close account)\b/i,
];
const ACCOUNT_PATTERNS = [
  /\b(change password|reset password|update password|two[- ]factor|2fa|mfa|security settings|api key|api keys|access token|billing|payment method|change email|change plan|transfer ownership)\b/i,
];
const SUBMIT_PATTERNS = [
  /\b(submit|send|post|publish|pay|buy|purchase|place order|checkout|confirm|apply|sign up|register|subscribe|book|transfer|save changes|update profile|create account|log ?in|sign ?in|send message|send email|contact us)\b/i,
];

export function classifyElementRisk(input: {
  tool: string;
  text?: string;
  role?: string;
  tag?: string;
  inputType?: string;
  key?: string;
}): TaskRisk {
  const { tool, text = "", role = "", tag = "", inputType = "", key } = input;
  if (tool === "browser_navigate") return "navigate";
  if (tool === "browser_press_key") {
    if (key === "Enter" && /form|input|textbox|searchbox/i.test(role)) return "submit";
    return "interact";
  }
  if (
    [
      "browser_fill",
      "browser_type",
      "browser_select_option",
      "browser_check",
      "browser_uncheck",
      "browser_focus",
      "browser_scroll",
      "browser_hover",
    ].includes(tool)
  ) {
    return "interact";
  }
  if (["browser_click", "browser_double_click"].includes(tool)) {
    const haystack = text.trim();
    if (DESTRUCTIVE_PATTERNS.some((p) => p.test(haystack))) return "destructive";
    if (ACCOUNT_PATTERNS.some((p) => p.test(haystack))) return "modify_account";
    const isSubmit = inputType === "submit" || (tag === "button" && role === "button" && !haystack);
    if (SUBMIT_PATTERNS.some((p) => p.test(haystack)) || isSubmit) return "submit";
    return "interact";
  }
  if (tool === "browser_upload_file") return "interact";
  if (tool === "browser_download_file") return "interact";
  return "read";
}

export class PolicyEngine {
  constructor(public readonly permissionLevel: PermissionLevel) {}

  evaluate(request: PolicyRequest): PolicyDecision {
    const requiredLevel = RISK_REQUIRED_LEVEL[request.risk];
    if (this.permissionLevel < requiredLevel) {
      return {
        decision: "denied",
        risk: request.risk,
        requiredLevel,
        reason: `Action "${request.description}" requires permission level ${requiredLevel} (${LEVEL_NAMES[requiredLevel]}) but current level is ${this.permissionLevel}`,
      };
    }
    if (request.risk === "read" || request.risk === "navigate" || request.risk === "interact") {
      return {
        decision: "allow",
        risk: request.risk,
        requiredLevel,
        reason: `Allowed by permission level ${this.permissionLevel}`,
      };
    }
    return {
      decision: "approval_required",
      risk: request.risk,
      requiredLevel,
      reason: `Sensitive action "${request.description}" requires explicit human approval`,
    };
  }

  assertAllowedForRead(): void {
    if (this.permissionLevel < 0) throw new WebPilotError("PERMISSION_DENIED", "Not permitted");
  }
}

/** Stable fingerprint binding an approval to the exact action arguments. */
export function fingerprintAction(tool: string, args: unknown): string {
  const canonical = canonicalJson({ tool, args });
  return sha256(canonical);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    // approval_id must not affect the fingerprint of the action being approved
    .filter(([key, v]) => key !== "approval_id" && v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}
