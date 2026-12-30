import type { Page } from "playwright";
import type { FormInfo, TableInfo } from "@trt-services/webpilot-shared";
import { resolveLocator, type TargetSpec } from "./locator.js";

export async function getPageText(page: Page, selector?: string | TargetSpec): Promise<string> {
  if (!selector) return (await page.locator("body").innerText({ timeout: 5000 })) || "";
  if (typeof selector === "string")
    return (await page.locator(selector).first().innerText({ timeout: 5000 })) || "";
  return (await resolveLocator(page, selector).first().innerText({ timeout: 5000 })) || "";
}

export async function getPageHtml(
  page: Page,
  maxChars: number,
): Promise<{ html: string; truncated: boolean }> {
  const html = await page.content();
  return { html: html.slice(0, maxChars), truncated: html.length > maxChars };
}

export interface LinkInfo {
  text: string;
  href: string;
  title?: string;
}

export async function getPageLinks(page: Page, limit = 300): Promise<LinkInfo[]> {
  return (await page.evaluate(
    (max) => {
      const seen = new Set<string>();
      const links: Array<{ text: string; href: string; title?: string }> = [];
      for (const anchor of Array.from(document.querySelectorAll("a[href]"))) {
        const href = (anchor as HTMLAnchorElement).href;
        if (!href || href.startsWith("javascript:")) continue;
        // biome-ignore lint/performance/useDomNodeTextContent: visible link text should match what the user sees
        const text = (
          (anchor as HTMLElement).innerText ||
          anchor.getAttribute("aria-label") ||
          anchor.getAttribute("title") ||
          ""
        )
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 200);
        const key = `${href}::${text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const title = anchor.getAttribute("title") || undefined;
        links.push({ text, href, ...(title ? { title } : {}) });
        if (links.length >= max) break;
      }
      return links;
    },
    Math.min(limit, 1000),
  )) as LinkInfo[];
}

export async function getPageForms(page: Page): Promise<FormInfo[]> {
  return (await page.evaluate(() => {
    const clean = (value: string | null | undefined, limit = 160) =>
      (value || "").replace(/\s+/g, " ").trim().slice(0, limit);
    const fieldInfo = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) => {
      const labels = (el as HTMLInputElement).labels;
      const label =
        clean(el.getAttribute("aria-label")) ||
        // biome-ignore lint/performance/useDomNodeTextContent: visible label text is required for form controls
        (labels?.length
          ? clean(
              Array.from(labels)
                .map((l) => l.innerText)
                .join(" "),
            )
          : "") ||
        clean(el.getAttribute("placeholder")) ||
        clean(el.getAttribute("name")) ||
        clean(el.id);
      const tag = el.tagName.toLowerCase();
      const type = tag === "input" ? (el as HTMLInputElement).type || "text" : tag;
      const info: Record<string, unknown> = { label, name: el.getAttribute("name") || undefined, type };
      info.required = (el as HTMLInputElement).required;
      info.value = type === "password" ? "" : clean(el.value, 100);
      const placeholder = el.getAttribute("placeholder");
      if (placeholder) info.placeholder = placeholder;
      if (tag === "select") {
        info.options = Array.from((el as HTMLSelectElement).options).map((o) =>
          clean(o.textContent || o.value),
        );
      }
      return info;
    };
    const collectButtons = (root: Element) =>
      Array.from(root.querySelectorAll("button, input[type=submit], input[type=button], input[type=reset]"))
        .map((button) => {
          const el = button as HTMLInputElement;
          const ref = el.getAttribute("data-webpilot-ref") || undefined;
          return {
            // biome-ignore lint/performance/useDomNodeTextContent: visible button text is required for controls
            text: clean(el.tagName.toLowerCase() === "input" ? el.value : el.innerText),
            type: el.getAttribute("type") || (el.tagName.toLowerCase() === "button" ? "submit" : undefined),
            ...(ref ? { ref } : {}),
          };
        })
        .filter((b) => b.text || b.ref);
    const forms = Array.from(document.querySelectorAll("form")).map((form, index) => {
      const fields = Array.from(
        form.querySelectorAll(
          "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]), textarea, select",
        ),
      ).map((el) => fieldInfo(el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement));
      return {
        index,
        action: form.getAttribute("action") ? (form as HTMLFormElement).action : undefined,
        method: form.getAttribute("method") || "get",
        fields,
        buttons: collectButtons(form as HTMLElement),
      };
    });
    const associated = new Set(
      Array.from(document.querySelectorAll("form input, form textarea, form select")),
    );
    const loose = Array.from(
      document.querySelectorAll(
        "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]), textarea, select",
      ),
    ).filter((el) => !associated.has(el));
    if (loose.length > 0) {
      forms.push({
        index: forms.length,
        action: undefined,
        method: "get",
        fields: loose.map((el) =>
          fieldInfo(el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement),
        ),
        buttons: collectButtons(document.body),
      });
    }
    return forms;
  })) as unknown as FormInfo[];
}

export async function getPageTables(page: Page): Promise<TableInfo[]> {
  return (await page.evaluate(() => {
    const clean = (value: string | null | undefined, limit = 300) =>
      (value || "").replace(/\s+/g, " ").trim().slice(0, limit);
    return Array.from(document.querySelectorAll("table"))
      .slice(0, 50)
      .map((table, index) => {
        const headerRow = table.querySelector("thead tr") || table.querySelector("tr");
        const headers = headerRow
          ? Array.from(headerRow.querySelectorAll("th,td")).map((cell) => clean(cell.textContent))
          : [];
        const bodyRows = Array.from(table.querySelectorAll("tr"))
          .filter((tr) => tr !== headerRow && !tr.closest("thead"))
          .slice(0, 500)
          .map((tr) => Array.from(tr.querySelectorAll("th,td")).map((cell) => clean(cell.textContent)));
        return {
          index,
          caption: clean(table.querySelector("caption")?.textContent || "") || undefined,
          headers,
          rows: bodyRows,
        };
      });
  })) as TableInfo[];
}

export async function getPageMetadata(page: Page): Promise<Record<string, unknown>> {
  return (await page.evaluate(() => {
    const metas: Record<string, string> = {};
    for (const meta of Array.from(document.querySelectorAll("meta"))) {
      const key =
        meta.getAttribute("name") || meta.getAttribute("property") || meta.getAttribute("http-equiv");
      const content = meta.getAttribute("content");
      if (key && content) metas[key.toLowerCase()] = content.slice(0, 1000);
    }
    const canonical = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
    return {
      url: location.href,
      title: document.title,
      lang: document.documentElement.lang || undefined,
      canonical: canonical?.href || undefined,
      description: metas.description,
      robots: metas.robots,
      openGraph: Object.fromEntries(Object.entries(metas).filter(([k]) => k.startsWith("og:"))),
      twitter: Object.fromEntries(Object.entries(metas).filter(([k]) => k.startsWith("twitter:"))),
      h1: Array.from(document.querySelectorAll("h1"))
        .map((h) => (h.textContent || "").trim())
        .slice(0, 5),
      links: document.querySelectorAll("a[href]").length,
      images: document.querySelectorAll("img").length,
      scripts: document.querySelectorAll("script").length,
      jsonLdBlocks: document.querySelectorAll('script[type="application/ld+json"]').length,
    };
  })) as Record<string, unknown>;
}
