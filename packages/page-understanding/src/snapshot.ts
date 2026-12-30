import type { Page } from "playwright";
import type { ElementInfo, PageSnapshot } from "@trt-services/webpilot-shared";

export interface SnapshotOptions {
  maxElements?: number;
  maxTextChars?: number;
}

export interface SnapshotResult extends PageSnapshot {
  formatted: string;
}

interface RawSnapshot {
  url: string;
  title: string;
  text: string;
  headings: string[];
  elements: ElementInfo[];
  dialogs: string[];
  frames: number;
  truncated: boolean;
}

const INTERACTIVE_SELECTOR = [
  "a[href]",
  "button",
  "input:not([type=hidden])",
  "select",
  "textarea",
  "[role=button]",
  "[role=link]",
  "[role=checkbox]",
  "[role=radio]",
  "[role=tab]",
  "[role=menuitem]",
  "[role=combobox]",
  "[role=textbox]",
  "[role=searchbox]",
  "[role=switch]",
  "[contenteditable=true]",
  "[onclick]",
  "summary",
].join(",");

/**
 * Capture a structured, LLM-friendly understanding of the live page and tag every
 * interactive element with a stable snapshot ref (data-webpilot-ref) for later actions.
 */
export async function takeSnapshot(page: Page, options: SnapshotOptions = {}): Promise<SnapshotResult> {
  const maxElements = Math.max(1, Math.min(options.maxElements ?? 200, 500));
  const maxTextChars = Math.max(200, Math.min(options.maxTextChars ?? 8000, 50000));
  const raw = (await page.evaluate(
    ({ selector, maxElements, maxTextChars }) => {
      const clean = (value: string | null | undefined, limit = 140) =>
        (value || "").replace(/\s+/g, " ").trim().slice(0, limit);
      for (const el of Array.from(document.querySelectorAll("[data-webpilot-ref]"))) {
        el.removeAttribute("data-webpilot-ref");
      }
      const isVisible = (el: Element) => {
        const style = window.getComputedStyle(el as HTMLElement);
        if (style.visibility === "hidden" || style.display === "none") return false;
        const rects = (el as HTMLElement).getClientRects();
        return rects.length > 0;
      };
      const accessibleName = (el: HTMLElement): string => {
        const aria = el.getAttribute("aria-label");
        if (aria) return clean(aria);
        const labelledBy = el.getAttribute("aria-labelledby");
        if (labelledBy) {
          const text = labelledBy
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent || "")
            .join(" ");
          if (text.trim()) return clean(text);
        }
        if ("labels" in el) {
          const labels = (el as HTMLInputElement).labels;
          if (labels && labels.length > 0) {
            const text = Array.from(labels)
              // biome-ignore lint/performance/useDomNodeTextContent: visible label text mirrors what users see
              .map((l) => l.innerText || l.textContent || "")
              .join(" ");
            if (text.trim()) return clean(text);
          }
        }
        const placeholder = el.getAttribute("placeholder");
        if (placeholder) return clean(placeholder);
        const title = el.getAttribute("title");
        if (title) return clean(title);
        const alt = el.getAttribute("alt");
        if (alt) return clean(alt);
        const tag = el.tagName.toLowerCase();
        if (tag === "input") {
          const input = el as HTMLInputElement;
          if (["submit", "button", "reset"].includes(input.type)) return clean(input.value) || input.type;
          return clean(input.value || input.name || "");
        }
        // biome-ignore lint/performance/useDomNodeTextContent: visible text is required for element descriptions
        const text = clean((el as HTMLElement).innerText || el.textContent || "");
        if (text) return text;
        return clean(el.getAttribute("name") || "");
      };
      const roleOf = (el: HTMLElement): string => {
        const explicit = el.getAttribute("role");
        if (explicit) return clean(explicit, 30);
        const tag = el.tagName.toLowerCase();
        if (tag === "a") return "link";
        if (tag === "button" || tag === "summary") return "button";
        if (tag === "select") return "combobox";
        if (tag === "textarea") return "textbox";
        if (tag === "input") {
          const type = ((el as HTMLInputElement).type || "text").toLowerCase();
          const map: Record<string, string> = {
            submit: "button",
            button: "button",
            reset: "button",
            image: "button",
            checkbox: "checkbox",
            radio: "radio",
            file: "file",
            range: "slider",
            search: "searchbox",
            number: "spinbutton",
          };
          return map[type] || "textbox";
        }
        if ((el as HTMLElement).isContentEditable) return "textbox";
        return tag;
      };

      const seen = new Set<Element>();
      const elements: ElementInfo[] = [];
      let truncated = false;
      for (const node of Array.from(document.querySelectorAll(selector))) {
        const el = node as HTMLElement;
        if (seen.has(el)) continue;
        seen.add(el);
        if (!isVisible(el)) continue;
        const tag = el.tagName.toLowerCase();
        const inputType =
          tag === "input" ? ((el as HTMLInputElement).type || "text").toLowerCase() : undefined;
        if (inputType === "hidden") continue;
        if (elements.length >= maxElements) {
          truncated = true;
          break;
        }
        const ref = `e${elements.length + 1}`;
        el.setAttribute("data-webpilot-ref", ref);
        const info: ElementInfo = { ref, role: roleOf(el), name: accessibleName(el), tag };
        if (inputType) info.type = inputType;
        if (tag === "input" || tag === "textarea" || tag === "select") {
          const input = el as HTMLInputElement;
          info.value = inputType === "password" ? "" : clean(input.value, 100);
          const placeholder = el.getAttribute("placeholder");
          if (placeholder) info.placeholder = clean(placeholder);
          if (el instanceof HTMLInputElement && (inputType === "checkbox" || inputType === "radio")) {
            info.checked = el.checked;
          }
          if ("disabled" in el && (el as HTMLInputElement).disabled) info.disabled = true;
        }
        if (tag === "a") {
          const href = (el as HTMLAnchorElement).href;
          if (href) info.href = href;
        }
        if (el.getAttribute("aria-disabled") === "true") info.disabled = true;
        elements.push(info);
      }

      const headings = Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6"))
        .filter(isVisible)
        .map((h) => clean(h.textContent || "", 160))
        .filter(Boolean)
        .slice(0, 40);
      const dialogs = Array.from(document.querySelectorAll("[role=dialog], dialog[open]"))
        .filter(isVisible)
        // biome-ignore lint/performance/useDomNodeTextContent: rendered dialog text is needed for accessibility snapshots
        .map((d) => clean((d as HTMLElement).innerText, 400))
        .filter(Boolean)
        .slice(0, 10);
      // biome-ignore lint/performance/useDomNodeTextContent: snapshot should reflect rendered page text
      const rawText = (document.body?.innerText || "")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      const text = rawText.slice(0, maxTextChars);
      return {
        url: location.href,
        title: document.title || "",
        text,
        headings,
        elements,
        dialogs,
        frames: document.querySelectorAll("iframe, frame").length,
        truncated: truncated || rawText.length > maxTextChars,
      } as RawSnapshot;
    },
    { selector: INTERACTIVE_SELECTOR, maxElements, maxTextChars },
  )) as RawSnapshot;

  const lines: string[] = [
    `URL: ${raw.url}`,
    `TITLE: ${raw.title}`,
    raw.headings.length ? `HEADINGS: ${raw.headings.join(" | ")}` : "",
    raw.dialogs.length ? `DIALOGS: ${raw.dialogs.join(" || ")}` : "",
    raw.frames ? `FRAMES: ${raw.frames}` : "",
    "INTERACTIVE ELEMENTS:",
    ...raw.elements.map((el) => {
      let line = `[${el.ref}] ${el.role} ${JSON.stringify(el.name)}`;
      if (el.href) line += ` href=${JSON.stringify(el.href)}`;
      if (el.placeholder) line += ` placeholder=${JSON.stringify(el.placeholder)}`;
      if (el.type && !["text"].includes(el.type)) line += ` type=${el.type}`;
      if (el.value) line += ` value=${JSON.stringify(el.value)}`;
      if (el.checked !== undefined) line += el.checked ? " [checked]" : " [unchecked]";
      if (el.disabled) line += " [disabled]";
      return line;
    }),
    "PAGE TEXT:",
    raw.text || "(no visible text)",
  ];
  return { ...raw, formatted: lines.filter((l) => l !== "").join("\n") };
}

export async function getAccessibilityTree(page: Page): Promise<string> {
  try {
    return await page.locator("body").ariaSnapshot({ timeout: 5000 });
  } catch (error) {
    return `(accessibility snapshot unavailable: ${(error as Error).message})`;
  }
}
