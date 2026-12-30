import {
  type AgentResult,
  WebPilotError,
  newId,
  nowIso,
  redactSecrets,
  sleep,
  truncate,
} from "@trt-services/webpilot-shared";
import type { TargetSpec } from "@trt-services/webpilot-page-understanding";
import {
  getPageForms,
  getPageLinks,
  getPageTables,
  getPageText,
  takeSnapshot,
} from "@trt-services/webpilot-page-understanding";
import {
  PolicyEngine,
  authorizeWithApproval,
  classifyElementRisk,
  fingerprintAction,
} from "@trt-services/webpilot-security";
import type { TaskRecord } from "@trt-services/webpilot-storage";
import type { Directive, GoalIntent } from "@trt-services/webpilot-task-planner";
import { compilePlan } from "./plan.js";
import { findBestClickTarget, findBestField, truthy } from "./matching.js";
import {
  type RuntimeContext,
  type StopReason,
  captureScreenshot,
  cleanupAgentSession,
  finalizeTask,
  mergeEvidence,
  nextStep,
  stopReason,
} from "./runtime.js";

export interface DeterministicPending {
  directiveIndex: number;
  sessionId: string;
  pageId: string;
  target: TargetSpec;
  elementName: string;
  risk: ReturnType<typeof classifyElementRisk>;
  description: string;
  actionHash: string;
}

export interface DeterministicState {
  kind: "deterministic";
  intent: GoalIntent;
  directives: Directive[];
  index: number;
  sessionId?: string;
  pageId?: string;
  evidence: import("@trt-services/webpilot-shared").EvidenceItem[];
  screenshots: string[];
  extractions: Array<Record<string, unknown>>;
  failures: Array<{ index: number; code: string; message: string; directive: Directive }>;
  notes: string[];
  filled: string[];
  pending?: DeterministicPending;
  approvalId?: string;
  blocked?: string;
  searchQuery?: string;
}

export function isDeterministicState(value: unknown): value is DeterministicState {
  return Boolean(value && typeof value === "object" && (value as { kind?: string }).kind === "deterministic");
}

const BLOCK_PATTERNS: RegExp[] = [
  /\bverify you are human\b/i,
  /\bare you a robot\b/i,
  /\bcomplete the captcha\b/i,
  /\bsolve (?:the|this) captcha\b/i,
  /\bchecking your browser before accessing\b/i,
  /\battention required!\s*\|\s*cloudflare\b/i,
  /\benable javascript and cookies to continue\b/i,
];

function createInitialState(task: TaskRecord): DeterministicState {
  const plan = compilePlan(task.goal, task.url);
  return {
    kind: "deterministic",
    intent: plan.intent,
    directives: plan.directives,
    index: 0,
    evidence: [],
    screenshots: [],
    extractions: [],
    failures: [],
    notes: [],
    filled: [],
    searchQuery: plan.searchQuery,
  };
}

function pushFailure(
  state: DeterministicState,
  index: number,
  code: string,
  message: string,
  directive: Directive,
): void {
  state.failures.push({ index, code, message, directive });
}

function awaitingResult(
  ctx: RuntimeContext,
  task: TaskRecord,
  state: DeterministicState,
  risk: DeterministicPending["risk"],
  description: string,
  approvalId: string,
): AgentResult {
  const record = ctx.deps.storage.getApproval(approvalId);
  return finalizeTask(ctx.deps.storage, {
    taskId: task.id,
    status: "awaiting_approval",
    summary: `Approval required before: ${description}`,
    evidence: state.evidence,
    state,
    approval: { id: approvalId, status: record?.status ?? "pending", description, risk },
    setApprovalId: true,
  });
}

function buildData(state: DeterministicState): unknown {
  if (state.extractions.length === 1) return state.extractions[0];
  if (state.extractions.length > 1) return { results: state.extractions };
  if (state.filled.length > 0) return { filledFields: state.filled, submitted: false };
  return undefined;
}

function describeExtraction(item: Record<string, unknown>): string {
  const title = typeof item.title === "string" && item.title ? item.title : String(item.url ?? "page");
  switch (item.type) {
    case "search": {
      const results = Array.isArray(item.results) ? item.results.length : 0;
      return `Searched the web for "${String(item.query ?? "")}" (${results} result(s))`;
    }
    case "links":
      return `Extracted ${Array.isArray(item.links) ? item.links.length : 0} link(s) from ${title}`;
    case "tables":
      return `Extracted ${Array.isArray(item.tables) ? item.tables.length : 0} table(s) from ${title}`;
    case "forms":
      return `Extracted ${Array.isArray(item.forms) ? item.forms.length : 0} form(s) from ${title}`;
    default:
      return `Extracted text from ${title} (${typeof item.text === "string" ? item.text.length : 0} chars)`;
  }
}

function buildSummary(state: DeterministicState): string {
  const parts: string[] = [];
  for (const item of state.extractions) parts.push(describeExtraction(item));
  if (state.filled.length > 0) {
    parts.push(
      `Filled ${state.filled.length} field(s) (${state.filled.join(", ")}) and stopped before submitting.`,
    );
  }
  for (const note of state.notes) {
    if (state.extractions.length === 0 && state.filled.length === 0 && /^Clicked\b/.test(note))
      parts.push(note);
  }
  let summary = parts.join("; ");
  if (!summary) summary = state.notes.join("; ");
  if (state.failures.length > 0) {
    const failed = state.failures
      .slice(0, 3)
      .map((f) => f.message)
      .join(" | ");
    summary = `${summary ? `${summary} ` : ""}Failed steps: ${failed}`;
  }
  return summary || "Completed.";
}

async function finishDeterministic(
  ctx: RuntimeContext,
  task: TaskRecord,
  state: DeterministicState,
): Promise<AgentResult> {
  await cleanupAgentSession(ctx, task, state.sessionId);
  const data = buildData(state);
  const summary = buildSummary(state);
  const base = { taskId: task.id, evidence: state.evidence, state };
  if (state.blocked) {
    return finalizeTask(ctx.deps.storage, {
      ...base,
      status: "blocked",
      summary: `Blocked: ${state.blocked}`,
      ...(data !== undefined ? { data } : {}),
      error: { code: "BLOCKED", message: state.blocked },
    });
  }
  const successCount = state.extractions.length + state.filled.length;
  if (state.failures.length > 0 && successCount === 0) {
    const first = state.failures[0];
    return finalizeTask(ctx.deps.storage, {
      ...base,
      status: "failed",
      summary,
      ...(data !== undefined ? { data } : {}),
      error: { code: first.code, message: first.message },
    });
  }
  if (state.failures.length > 0) {
    return finalizeTask(ctx.deps.storage, {
      ...base,
      status: "partial",
      summary,
      ...(data !== undefined ? { data } : {}),
    });
  }
  if (successCount === 0 && state.notes.length === 0) {
    return finalizeTask(ctx.deps.storage, {
      ...base,
      status: "failed",
      summary:
        "No actionable instruction could be executed from the goal. Configure a free OpenAI-compatible AI endpoint for open-ended goals, or phrase the goal with explicit steps.",
      error: { code: "INVALID_INPUT", message: "No actionable instruction in goal" },
    });
  }
  return finalizeTask(ctx.deps.storage, {
    ...base,
    status: "completed",
    summary,
    ...(data !== undefined ? { data } : {}),
  });
}

async function finishStopped(
  ctx: RuntimeContext,
  task: TaskRecord,
  state: DeterministicState,
  stop: StopReason,
): Promise<AgentResult> {
  await cleanupAgentSession(ctx, task, state.sessionId);
  const data = buildData(state);
  if (stop.code === "CANCELLED") {
    return finalizeTask(ctx.deps.storage, {
      taskId: task.id,
      status: "cancelled",
      summary: "Task cancelled by user.",
      evidence: state.evidence,
      state,
      ...(data !== undefined ? { data } : {}),
      error: { code: "CANCELLED", message: stop.message },
    });
  }
  return finalizeTask(ctx.deps.storage, {
    taskId: task.id,
    status: "failed",
    summary: "Task timed out before completion.",
    evidence: state.evidence,
    state,
    ...(data !== undefined ? { data } : {}),
    error: { code: "TIMEOUT", message: stop.message },
  });
}

async function ensureBrowserSession(
  ctx: RuntimeContext,
  task: TaskRecord,
  state: DeterministicState,
): Promise<{ sessionId: string; pageId: string }> {
  if (!state.sessionId) {
    if (task.profile && ctx.deps.resolveProfileSession) {
      state.sessionId = await ctx.deps.resolveProfileSession(task.profile, { taskId: task.id });
    } else {
      state.sessionId = task.profile ? `profile:${task.profile}` : `agent:${task.id}`;
    }
  }
  await ctx.deps.browser.ensureSession(state.sessionId);
  if (!state.pageId) {
    const ps = await ctx.deps.browser.pageState(state.sessionId);
    state.pageId = ps.id;
  }
  return { sessionId: state.sessionId, pageId: state.pageId };
}

type DirectiveOutcome =
  { kind: "continue" } | { kind: "awaiting"; result: AgentResult } | { kind: "blocked" };

async function pageMeta(
  ctx: RuntimeContext,
  sessionId: string,
  pageId: string,
): Promise<{ url: string; title: string }> {
  const ps = await ctx.deps.browser.pageState(sessionId, pageId);
  return { url: ps.page.url(), title: await ctx.deps.browser.pageTitle(ps.page) };
}

async function executeDirective(
  ctx: RuntimeContext,
  task: TaskRecord,
  state: DeterministicState,
  directive: Directive,
  policy: PolicyEngine,
): Promise<DirectiveOutcome> {
  const { browser, storage, config } = ctx.deps;
  switch (directive.action) {
    case "open": {
      const { sessionId, pageId } = await ensureBrowserSession(ctx, task, state);
      const res = await browser.navigate(sessionId, directive.url, { pageId });
      const ps = await browser.pageState(sessionId, pageId);
      const text = await getPageText(ps.page).catch(() => "");
      nextStep(ctx, "plan_step", { directive }, { url: res.url, title: res.title, status: res.status }, "ok");
      mergeEvidence(state, [
        { type: "url", url: res.url, label: res.title || "Opened page", capturedAt: nowIso() },
      ]);
      const blockedPattern = BLOCK_PATTERNS.find((pattern) => pattern.test(text));
      if (blockedPattern) {
        state.blocked = `Anti-bot/CAPTCHA challenge detected on ${res.url}. Manual action is required; automated bypass is not supported.`;
        return { kind: "blocked" };
      }
      return { kind: "continue" };
    }
    case "new_tab": {
      const { sessionId } = await ensureBrowserSession(ctx, task, state);
      const tab = await browser.newPage(sessionId, "default");
      state.pageId = tab.pageId;
      let navigated: { url: string; title: string; status: number | null } | undefined;
      if (directive.url) navigated = await browser.navigate(sessionId, directive.url, { pageId: tab.pageId });
      nextStep(ctx, "plan_step", { directive }, { pageId: tab.pageId, ...(navigated ?? {}) }, "ok");
      if (navigated)
        mergeEvidence(state, [
          {
            type: "url",
            url: navigated.url,
            label: navigated.title || "Opened new tab",
            capturedAt: nowIso(),
          },
        ]);
      return { kind: "continue" };
    }
    case "click": {
      const { sessionId, pageId } = await ensureBrowserSession(ctx, task, state);
      const ps = await browser.pageState(sessionId, pageId);
      const snap = await takeSnapshot(ps.page);
      const match = findBestClickTarget(snap.elements, directive.text);
      if (!match) {
        throw new WebPilotError(
          "TARGET_NOT_FOUND",
          `No clickable element matching "${directive.text}" was found on the page at ${snap.url}`,
        );
      }
      const el = match.element;
      const risk = classifyElementRisk({
        tool: "browser_click",
        text: el.name,
        role: el.role,
        tag: el.tag,
        inputType: el.type,
      });
      const name = el.name || el.role;
      const description = `Click "${name}"${directive.text && directive.text.toLowerCase() !== el.name.toLowerCase() ? ` (requested: "${directive.text}")` : ""}`;
      const decision = policy.evaluate({ tool: "browser_click", risk, description });
      if (decision.decision === "denied") {
        nextStep(ctx, "policy_denied", { directive }, { reason: decision.reason, risk }, "denied");
        throw new WebPilotError("PERMISSION_DENIED", decision.reason);
      }
      const target: TargetSpec = { ref: el.ref };
      if (decision.decision === "approval_required") {
        const actionHash = fingerprintAction("browser_click", {
          target,
          session_id: sessionId,
          page_id: pageId,
        });
        const approvalId = newId("apr");
        storage.createApproval({
          id: approvalId,
          taskId: task.id,
          tool: "browser_click",
          actionHash,
          description,
          risk,
        });
        state.pending = {
          directiveIndex: state.index,
          sessionId,
          pageId,
          target,
          elementName: name,
          risk,
          description,
          actionHash,
        };
        state.approvalId = approvalId;
        nextStep(
          ctx,
          "approval_requested",
          { directive },
          { approval_id: approvalId, risk, description },
          "awaiting_approval",
        );
        return { kind: "awaiting", result: awaitingResult(ctx, task, state, risk, description, approvalId) };
      }
      await browser.click(sessionId, pageId, target);
      state.notes.push(`Clicked "${name}"`);
      nextStep(ctx, "plan_step", { directive }, { clicked: name }, "ok");
      return { kind: "continue" };
    }
    case "fill": {
      const { sessionId, pageId } = await ensureBrowserSession(ctx, task, state);
      const ps = await browser.pageState(sessionId, pageId);
      const snap = await takeSnapshot(ps.page);
      const match = findBestField(snap.elements, directive.field);
      if (!match) {
        throw new WebPilotError(
          "TARGET_NOT_FOUND",
          `No form field matching "${directive.field}" was found on the page at ${snap.url}`,
        );
      }
      const el = match.element;
      const target: TargetSpec = { ref: el.ref };
      const sensitive = /pass(?:word|code|phrase)|otp|one[- ]time|cvv|cvc|secret|token/i.test(
        `${directive.field} ${el.name}`,
      );
      if (el.role === "checkbox" || el.role === "radio" || el.type === "checkbox" || el.type === "radio") {
        await browser.check(sessionId, pageId, target, truthy(directive.value));
      } else if (el.tag === "select" || el.role === "combobox") {
        await browser.selectOption(sessionId, pageId, target, [directive.value]);
      } else {
        await browser.fill(sessionId, pageId, target, directive.value);
      }
      const label = el.name || directive.field;
      state.filled.push(label);
      state.notes.push(`Filled "${label}"`);
      nextStep(
        ctx,
        "plan_step",
        {
          directive: {
            action: "fill",
            field: directive.field,
            value: sensitive ? "[REDACTED]" : directive.value,
          },
        },
        { filled: label },
        "ok",
      );
      return { kind: "continue" };
    }
    case "press": {
      const { sessionId, pageId } = await ensureBrowserSession(ctx, task, state);
      await browser.pressKey(sessionId, pageId, directive.key);
      nextStep(ctx, "plan_step", { directive }, { pressed: directive.key }, "ok");
      return { kind: "continue" };
    }
    case "wait": {
      await sleep(Math.max(0, Math.min(directive.ms, 30000)));
      nextStep(ctx, "plan_step", { directive }, { waitedMs: directive.ms }, "ok");
      return { kind: "continue" };
    }
    case "back":
    case "forward":
    case "reload": {
      const { sessionId, pageId } = await ensureBrowserSession(ctx, task, state);
      const res =
        directive.action === "back"
          ? await browser.goBack(sessionId, pageId)
          : directive.action === "forward"
            ? await browser.goForward(sessionId, pageId)
            : await browser.reload(sessionId, pageId);
      nextStep(ctx, "plan_step", { directive }, { url: res.url, title: res.title }, "ok");
      return { kind: "continue" };
    }
    case "extract_text": {
      const { sessionId, pageId } = await ensureBrowserSession(ctx, task, state);
      const ps = await browser.pageState(sessionId, pageId);
      const snap = await takeSnapshot(ps.page, { maxTextChars: 12000 });
      let text = snap.text;
      if (directive.target) {
        try {
          text = await getPageText(ps.page, directive.target);
        } catch {
          // fall back to full page snapshot text
        }
      }
      text = redactSecrets(text);
      const limit = Math.min(config.maxOutputChars, 30000);
      state.extractions.push({ type: "text", url: snap.url, title: snap.title, text: truncate(text, limit) });
      mergeEvidence(state, [
        {
          type: "text",
          label: `Text from ${snap.title || snap.url}`,
          url: snap.url,
          text: truncate(text, 900),
          capturedAt: nowIso(),
        },
      ]);
      const shot = await captureScreenshot(ctx, task.id, sessionId, pageId, "Extracted text evidence", state);
      nextStep(
        ctx,
        "plan_step",
        { directive },
        { url: snap.url, title: snap.title, chars: text.length, screenshot: shot },
        "ok",
      );
      return { kind: "continue" };
    }
    case "extract_links": {
      const { sessionId, pageId } = await ensureBrowserSession(ctx, task, state);
      const ps = await browser.pageState(sessionId, pageId);
      const meta = await pageMeta(ctx, sessionId, pageId);
      const links = await getPageLinks(ps.page, 300);
      state.extractions.push({ type: "links", url: meta.url, title: meta.title, links });
      mergeEvidence(state, [
        {
          type: "text",
          label: `Links from ${meta.title || meta.url}`,
          url: meta.url,
          text: truncate(
            links
              .slice(0, 15)
              .map((l) => `${l.text || "(no text)"} -> ${l.href}`)
              .join("\n"),
            900,
          ),
          capturedAt: nowIso(),
        },
      ]);
      const shot = await captureScreenshot(
        ctx,
        task.id,
        sessionId,
        pageId,
        "Extracted links evidence",
        state,
      );
      nextStep(
        ctx,
        "plan_step",
        { directive },
        { url: meta.url, count: links.length, screenshot: shot },
        "ok",
      );
      return { kind: "continue" };
    }
    case "extract_tables": {
      const { sessionId, pageId } = await ensureBrowserSession(ctx, task, state);
      const ps = await browser.pageState(sessionId, pageId);
      const meta = await pageMeta(ctx, sessionId, pageId);
      const tables = await getPageTables(ps.page);
      state.extractions.push({ type: "tables", url: meta.url, title: meta.title, tables });
      mergeEvidence(state, [
        {
          type: "text",
          label: `Tables from ${meta.title || meta.url}`,
          url: meta.url,
          text: truncate(JSON.stringify(tables.slice(0, 3)), 900),
          capturedAt: nowIso(),
        },
      ]);
      const shot = await captureScreenshot(
        ctx,
        task.id,
        sessionId,
        pageId,
        "Extracted tables evidence",
        state,
      );
      nextStep(
        ctx,
        "plan_step",
        { directive },
        { url: meta.url, count: tables.length, screenshot: shot },
        "ok",
      );
      return { kind: "continue" };
    }
    case "extract_forms": {
      const { sessionId, pageId } = await ensureBrowserSession(ctx, task, state);
      const ps = await browser.pageState(sessionId, pageId);
      const meta = await pageMeta(ctx, sessionId, pageId);
      const forms = await getPageForms(ps.page);
      state.extractions.push({ type: "forms", url: meta.url, title: meta.title, forms });
      mergeEvidence(state, [
        {
          type: "text",
          label: `Forms from ${meta.title || meta.url}`,
          url: meta.url,
          text: truncate(JSON.stringify(forms.slice(0, 3)), 900),
          capturedAt: nowIso(),
        },
      ]);
      const shot = await captureScreenshot(
        ctx,
        task.id,
        sessionId,
        pageId,
        "Extracted forms evidence",
        state,
      );
      nextStep(
        ctx,
        "plan_step",
        { directive },
        { url: meta.url, count: forms.length, screenshot: shot },
        "ok",
      );
      return { kind: "continue" };
    }
    default: {
      const raw = directive as { action?: string; text?: string };
      throw new WebPilotError(
        "INVALID_INPUT",
        `Unsupported deterministic instruction: "${raw.action === "unknown" ? (raw.text ?? "") : (raw.action ?? "unknown")}". Configure a free OpenAI-compatible AI endpoint for open-ended goals, or use explicit steps.`,
      );
    }
  }
}

export async function runDeterministic(
  ctx: RuntimeContext,
  task: TaskRecord,
  prior?: DeterministicState,
): Promise<AgentResult> {
  const state = prior ?? createInitialState(task);
  const policy = new PolicyEngine(ctx.deps.config.permissionLevel);

  // Resume an action that was paused for human approval.
  if (state.pending && state.approvalId) {
    const pending = state.pending;
    const record = ctx.deps.storage.getApproval(state.approvalId);
    if (record && record.status === "pending") {
      return awaitingResult(ctx, task, state, pending.risk, pending.description, state.approvalId);
    }
    const directive: Directive = { action: "click", text: pending.elementName };
    state.pending = undefined;
    state.index = pending.directiveIndex + 1;
    if (
      !record ||
      record.status === "denied" ||
      record.status === "expired" ||
      record.status === "consumed"
    ) {
      const message =
        record?.status === "denied"
          ? "Action was denied by the approver"
          : record?.status === "consumed"
            ? "Approval was already consumed"
            : "Approval expired or is missing";
      pushFailure(state, pending.directiveIndex, "PERMISSION_DENIED", message, directive);
      nextStep(
        ctx,
        "approval_denied",
        { directive },
        { approval_id: state.approvalId, status: record?.status ?? "missing" },
        "denied",
      );
    } else {
      try {
        authorizeWithApproval(ctx.deps.storage, state.approvalId, pending.actionHash);
        await ctx.deps.browser.click(pending.sessionId, pending.pageId, pending.target);
        state.pageId = pending.pageId;
        state.notes.push(`Clicked "${pending.elementName}" (approved)`);
        nextStep(
          ctx,
          "plan_step",
          { directive, approval_id: state.approvalId },
          { clicked: pending.elementName, approved: true },
          "ok",
        );
      } catch (error) {
        const code = error instanceof WebPilotError ? error.code : "APPROVAL_INVALID";
        const message = (error as Error).message;
        pushFailure(state, pending.directiveIndex, code, message, directive);
        nextStep(
          ctx,
          "plan_step",
          { directive, approval_id: state.approvalId },
          { error: { code, message } },
          "error",
        );
      }
    }
  }

  // Deterministic web search goals (no browser needed).
  if (state.intent === "search" && state.directives.length === 0) {
    const stop = stopReason(ctx);
    if (stop) return finishStopped(ctx, task, state, stop);
    const query = state.searchQuery ?? task.goal;
    if (!ctx.deps.invokeTool) {
      pushFailure(state, 0, "SEARCH_ERROR", "web_search tool is not available in this runtime", {
        action: "unknown",
        text: task.goal,
      });
    } else {
      try {
        const result = await ctx.deps.invokeTool(
          "web_search",
          { query, limit: 10 },
          { taskId: task.id, signal: ctx.signal },
        );
        if (!result.ok) {
          throw new WebPilotError(
            (result.error?.code as "SEARCH_ERROR") ?? "SEARCH_ERROR",
            result.error?.message ?? "Search failed",
          );
        }
        const payload =
          result.data && typeof result.data === "object"
            ? (result.data as Record<string, unknown>)
            : { results: result.data };
        state.extractions.push({ type: "search", query, ...payload });
        mergeEvidence(state, result.evidence);
        mergeEvidence(state, [
          {
            type: "search",
            label: `Search results for "${query}"`,
            text: truncate(JSON.stringify(payload), 1500),
            capturedAt: nowIso(),
          },
        ]);
        const count = Array.isArray(payload.results) ? payload.results.length : 0;
        nextStep(ctx, "plan_step", { directive: { action: "search", query } }, { count }, "ok");
        state.notes.push(`Searched the web for "${query}"`);
      } catch (error) {
        const code = error instanceof WebPilotError ? error.code : "SEARCH_ERROR";
        const message = (error as Error).message;
        pushFailure(state, 0, code, message, { action: "unknown", text: query });
        nextStep(
          ctx,
          "plan_step",
          { directive: { action: "search", query } },
          { error: { code, message } },
          "error",
        );
      }
    }
    return finishDeterministic(ctx, task, state);
  }

  for (; state.index < state.directives.length; state.index++) {
    const stop = stopReason(ctx);
    if (stop) return finishStopped(ctx, task, state, stop);
    const directive = state.directives[state.index];
    try {
      const outcome = await executeDirective(ctx, task, state, directive, policy);
      if (outcome.kind === "awaiting") return outcome.result;
      if (outcome.kind === "blocked") {
        if (state.sessionId) {
          await captureScreenshot(ctx, task.id, state.sessionId, state.pageId, "Blocked page", state);
        }
        return finishDeterministic(ctx, task, state);
      }
    } catch (error) {
      const code = error instanceof WebPilotError ? error.code : "INTERNAL";
      const message = (error as Error).message.split("\n")[0];
      pushFailure(state, state.index, code, message, directive);
      nextStep(ctx, "plan_step", { directive }, { error: { code, message } }, "error");
    }
  }

  const stop = stopReason(ctx);
  if (stop) return finishStopped(ctx, task, state, stop);
  if (state.filled.length > 0 && state.sessionId) {
    await captureScreenshot(
      ctx,
      task.id,
      state.sessionId,
      state.pageId,
      "Filled form (not submitted)",
      state,
    );
  }
  return finishDeterministic(ctx, task, state);
}
