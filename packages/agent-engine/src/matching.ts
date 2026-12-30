import type { ElementInfo } from "@trt-services/webpilot-shared";

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "on",
  "in",
  "of",
  "to",
  "for",
  "my",
  "your",
  "our",
  "field",
  "input",
  "box",
  "form",
  "button",
  "link",
  "tab",
  "option",
  "item",
  "labeled",
  "called",
  "named",
]);

const CLICK_ROLES = new Set(["button", "link", "tab", "menuitem", "option", "checkbox", "radio", "switch"]);
const FIELD_ROLES = new Set([
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "switch",
  "spinbutton",
  "slider",
  "listbox",
]);

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0 && !STOPWORDS.has(token));
}

function scoreCandidates(candidateTexts: Array<string | undefined>, target: string): number {
  const targetTokens = tokens(target);
  const normTarget = target.toLowerCase().replace(/\s+/g, " ").trim();
  const weights = [1, 0.6, 0.5];
  let best = 0;
  for (let i = 0; i < candidateTexts.length; i++) {
    const raw = candidateTexts[i];
    if (!raw) continue;
    const candNorm = raw.toLowerCase().replace(/\s+/g, " ").trim();
    if (!candNorm) continue;
    let score = 0;
    if (candNorm === normTarget) score += 12;
    else if (normTarget.length >= 3 && candNorm.includes(normTarget)) score += 7;
    const candTokens = new Set(tokens(raw));
    let matched = 0;
    for (const token of targetTokens) {
      if (candTokens.has(token)) matched += 1;
      else if (token.length >= 3 && candNorm.includes(token)) matched += 0.5;
    }
    if (targetTokens.length > 0) score += (matched / targetTokens.length) * 8;
    best = Math.max(best, score * (weights[i] ?? 0.5));
  }
  return best;
}

export interface ElementMatch {
  element: ElementInfo;
  score: number;
}

export function isClickableElement(el: ElementInfo): boolean {
  if (el.tag === "a" || el.tag === "button" || el.tag === "summary") return true;
  return CLICK_ROLES.has(el.role);
}

export function isFieldElement(el: ElementInfo): boolean {
  if (el.tag === "input" || el.tag === "textarea" || el.tag === "select") return true;
  return FIELD_ROLES.has(el.role);
}

export function findBestClickTarget(elements: ElementInfo[], target: string): ElementMatch | null {
  let best: ElementMatch | null = null;
  for (const element of elements) {
    if (element.disabled) continue;
    if (!isClickableElement(element)) continue;
    const score = scoreCandidates([element.name, element.href], target);
    if (score >= 3 && (!best || score > best.score)) best = { element, score };
  }
  return best;
}

export function findBestField(elements: ElementInfo[], fieldName: string): ElementMatch | null {
  let best: ElementMatch | null = null;
  for (const element of elements) {
    if (element.disabled) continue;
    if (!isFieldElement(element)) continue;
    const score = scoreCandidates([element.name, element.placeholder, element.type], fieldName);
    if (score >= 3 && (!best || score > best.score)) best = { element, score };
  }
  return best;
}

export function truthy(value: string): boolean {
  return ["true", "yes", "1", "on", "checked", "agree", "y"].includes(value.trim().toLowerCase());
}
