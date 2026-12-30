import { Readability } from "@mozilla/readability";
import * as cheerio from "cheerio";
import { parseHTML } from "linkedom";
import { truncate } from "@trt-services/webpilot-shared";

export interface ExtractedArticle {
  url: string;
  title: string;
  byline?: string;
  excerpt?: string;
  siteName?: string;
  lang?: string;
  textContent: string;
  length: number;
}

export interface ExtractedLink {
  text: string;
  href: string;
  rel?: string;
}

export interface ExtractedTable {
  index: number;
  caption?: string;
  headers: string[];
  rows: string[][];
}

export interface ExtractedMetadata {
  url: string;
  title: string;
  lang?: string;
  description?: string;
  canonical?: string;
  robots?: string;
  keywords?: string[];
  openGraph: Record<string, string>;
  twitter: Record<string, string>;
  h1: string[];
  favicon?: string;
  jsonLdCount: number;
  language?: string;
}

function compact(value: string | undefined | null): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function htmlToTextFallback(html: string): string {
  const $ = cheerio.load(html);
  $("script, style, noscript, svg, template").remove();
  return compact($("body").text());
}

export function extractArticle(html: string, url: string): ExtractedArticle {
  let title = "";
  let byline: string | undefined;
  let excerpt: string | undefined;
  let siteName: string | undefined;
  let lang: string | undefined;
  let textContent = "";
  try {
    const { document } = parseHTML(html);
    // Provide documentURI for Readability's URL resolution.
    try {
      Object.defineProperty(document, "documentURI", { value: url, configurable: true });
    } catch {
      // ignore read-only definition differences
    }
    const reader = new Readability(document as unknown as Document, { charThreshold: 25 });
    const article = reader.parse();
    if (article) {
      title = compact(article.title);
      byline = article.byline ? compact(article.byline) : undefined;
      excerpt = article.excerpt ? compact(article.excerpt) : undefined;
      siteName = article.siteName ? compact(article.siteName) : undefined;
      lang = article.lang ?? undefined;
      textContent = (article.textContent ?? "").trim();
    }
  } catch {
    // Fall back to Cheerio extraction below.
  }
  if (textContent.length < 40) {
    const fallback = htmlToTextFallback(html);
    if (fallback.length > textContent.length) textContent = fallback;
  }
  if (!title) title = extractMetadata(html, url).title;
  return {
    url,
    title,
    byline,
    excerpt,
    siteName,
    lang,
    textContent,
    length: textContent.length,
  };
}

export function extractLinks(html: string, baseUrl: string, limit = 500): ExtractedLink[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const links: ExtractedLink[] = [];
  $("a[href]").each((_, element) => {
    const hrefAttr = $(element).attr("href");
    if (!hrefAttr) return;
    const trimmed = hrefAttr.trim();
    if (!trimmed || trimmed.startsWith("#") || /^javascript:/i.test(trimmed)) return;
    let absolute: string;
    try {
      const parsed = new URL(trimmed, baseUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
      parsed.hash = "";
      absolute = parsed.toString();
    } catch {
      return;
    }
    if (seen.has(absolute)) return;
    seen.add(absolute);
    const text =
      compact($(element).text()) ||
      compact($(element).attr("aria-label")) ||
      compact($(element).attr("title"));
    const rel = $(element).attr("rel");
    links.push({ text: text.slice(0, 300), href: absolute, ...(rel ? { rel } : {}) });
  });
  return links.slice(0, limit);
}

export function extractTables(html: string): ExtractedTable[] {
  const $ = cheerio.load(html);
  const tables: ExtractedTable[] = [];
  $("table").each((index, element) => {
    if (tables.length >= 50) return;
    const table = $(element);
    const caption = compact(table.find("caption").first().text()) || undefined;
    const firstRow = table.find("tr").first();
    const headerCells = firstRow.find("th");
    const headers =
      headerCells.length > 0
        ? headerCells.toArray().map((cell) => compact($(cell).text()))
        : firstRow
            .find("td")
            .toArray()
            .map((cell) => compact($(cell).text()));
    const rows: string[][] = [];
    table.find("tr").each((rowIndex, row) => {
      if (rowIndex === 0) return;
      if ($(row).closest("thead").length > 0) return;
      const cells = $(row)
        .find("th, td")
        .toArray()
        .map((cell) => compact($(cell).text()));
      if (cells.length > 0) rows.push(cells);
    });
    tables.push({
      index,
      caption,
      headers,
      rows: rows.slice(0, 500),
    });
  });
  return tables;
}

export function extractMetadata(html: string, url: string): ExtractedMetadata {
  const $ = cheerio.load(html);
  const meta: Record<string, string> = {};
  $("meta").each((_, element) => {
    const key = (
      $(element).attr("name") ||
      $(element).attr("property") ||
      $(element).attr("http-equiv") ||
      ""
    ).toLowerCase();
    const content = $(element).attr("content");
    if (key && content && !(key in meta)) meta[key] = content;
  });
  const openGraph: Record<string, string> = {};
  const twitter: Record<string, string> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (key.startsWith("og:")) openGraph[key] = value;
    else if (key.startsWith("twitter:")) twitter[key] = value;
  }
  const canonical = $('link[rel="canonical"]').attr("href");
  let canonicalUrl: string | undefined;
  if (canonical) {
    try {
      canonicalUrl = new URL(canonical, url).toString();
    } catch {
      canonicalUrl = undefined;
    }
  }
  const faviconHref = $('link[rel~="icon"]').first().attr("href");
  let favicon: string | undefined;
  if (faviconHref) {
    try {
      favicon = new URL(faviconHref, url).toString();
    } catch {
      favicon = undefined;
    }
  }
  return {
    url,
    title: compact($("title").first().text()),
    lang: $("html").attr("lang") || undefined,
    description: meta.description ? compact(meta.description) : undefined,
    canonical: canonicalUrl,
    robots: meta.robots,
    keywords: meta.keywords
      ? meta.keywords
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean)
          .slice(0, 30)
      : undefined,
    openGraph,
    twitter,
    h1: $("h1")
      .toArray()
      .map((el) => compact($(el).text()))
      .filter(Boolean)
      .slice(0, 10),
    favicon,
    jsonLdCount: $('script[type="application/ld+json"]').length,
    language: $("html").attr("lang") || undefined,
  };
}

export function extractJsonLd(html: string): unknown[] {
  const $ = cheerio.load(html);
  const objects: unknown[] = [];
  $('script[type="application/ld+json"]').each((_, element) => {
    const raw = $(element).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      const flatten = (value: unknown) => {
        if (Array.isArray(value)) value.forEach(flatten);
        else if (value && typeof value === "object") {
          const obj = value as Record<string, unknown>;
          objects.push(obj);
          if (Array.isArray(obj["@graph"])) (obj["@graph"] as unknown[]).forEach(flatten);
        }
      };
      flatten(parsed);
    } catch {
      // ignore malformed JSON-LD
    }
  });
  return objects;
}

export function extractEmails(text: string): string[] {
  const matches = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g) ?? [];
  return Array.from(new Set(matches.map((m) => m.toLowerCase()))).filter(
    (email) => !/\.(png|jpe?g|gif|webp|svg|css|js)$/i.test(email) && !/^(?:no-?reply|noreply)@/i.test(email),
  );
}

export function extractPhones(text: string): string[] {
  const matches = text.match(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?){2,4}\d{2,4}/g) ?? [];
  const cleaned = matches
    .map((m) => m.trim())
    .filter((m) => {
      const digits = m.replace(/\D/g, "");
      return digits.length >= 7 && digits.length <= 15;
    });
  return Array.from(new Set(cleaned)).slice(0, 10);
}

function pickString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    const first = value.map(pickString).find((v) => v);
    return first ?? null;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of ["name", "value", "text", "url", "email", "telephone"]) {
      const found = pickString(obj[key]);
      if (found) return found;
    }
  }
  return null;
}

function findJsonLdField(objects: unknown[], keys: string[]): string | null {
  const wanted = new Set(keys.map((k) => k.toLowerCase()));
  for (const object of objects) {
    if (!object || typeof object !== "object") continue;
    for (const [key, value] of Object.entries(object as Record<string, unknown>)) {
      if (wanted.has(key.toLowerCase())) {
        const found = pickString(value);
        if (found) return found;
      }
    }
  }
  return null;
}

const FIELD_ALIASES: Record<string, string[]> = {
  website: ["url", "website"],
  url: ["url", "website"],
  site: ["url", "website"],
  title: ["name", "headline", "title"],
  name: ["name", "legalName"],
  company: ["name", "legalName", "organization"],
  company_name: ["name", "legalName"],
  organization: ["name", "legalName"],
  description: ["description", "abstract"],
  summary: ["description", "abstract"],
  email: ["email"],
  contact_email: ["email"],
  phone: ["telephone", "phone"],
  telephone: ["telephone", "phone"],
  address: ["address", "streetAddress"],
  location: ["address", "location"],
  price: ["price", "priceRange"],
  category: ["category", "articleSection"],
  product_category: ["category", "articleSection"],
  industry: ["industry", "category"],
  contact_page: ["contactPoint", "contact"],
};

function normalizeField(field: string): string {
  return field
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/**
 * Heuristic field extraction used for dataset research. Never fabricates values: missing
 * fields are returned as null so downstream consumers can see exactly what was not found.
 */
export function extractFieldsFromHtml(
  html: string,
  url: string,
  fields: string[],
): Record<string, string | null> {
  const metadata = extractMetadata(html, url);
  const article = extractArticle(html, url);
  const $ = cheerio.load(html);
  const bodyText = compact($("body").text());
  const emails = extractEmails(html);
  const phones = extractPhones(bodyText);
  const jsonLd = extractJsonLd(html);
  const record: Record<string, string | null> = {};
  for (const original of fields) {
    const field = normalizeField(original);
    const aliases = FIELD_ALIASES[field] ?? [field];
    let value: string | null = null;
    if (["title", "name", "company", "company_name", "organization"].includes(field)) {
      value =
        metadata.openGraph["og:site_name"] ??
        metadata.title.split(/\s+[|\-–—]\s+/)[0] ??
        metadata.h1[0] ??
        article.title ??
        null;
      if (field === "title") value = metadata.title || article.title || metadata.h1[0] || null;
    } else if (["website", "url", "site"].includes(field)) {
      value = metadata.canonical ?? url;
    } else if (["description", "summary", "about"].includes(field)) {
      value = metadata.description ?? article.excerpt ?? (bodyText ? truncate(bodyText, 400) : null);
    } else if (["email", "emails", "contact_email", "email_address"].includes(field)) {
      value = emails[0] ?? null;
    } else if (["phone", "telephone", "phone_number"].includes(field)) {
      value = phones[0] ?? null;
    } else if (["contact_page", "contact", "contact_url"].includes(field)) {
      const links = extractLinks(html, url);
      const match = links.find((link) => /contact/i.test(link.text) || /contact/i.test(link.href));
      value = match?.href ?? null;
    } else if (["location", "address", "headquarters", "city", "country"].includes(field)) {
      value = findJsonLdField(jsonLd, aliases);
      if (!value) {
        const match = /(?:address|location|headquarters)\s*[:-]\s*([^\n]{3,140})/i.exec(bodyText);
        value = match ? match[1].trim() : null;
      }
    } else if (field === "price") {
      value = findJsonLdField(jsonLd, aliases);
      if (!value) {
        const match = /(?:[$€£₹]\s?\d[\d,.]*|\d[\d,.]*\s?(?:USD|EUR|GBP|INR))/i.exec(bodyText);
        value = match ? match[0] : null;
      }
    } else if (["category", "product_category", "industry"].includes(field)) {
      value = findJsonLdField(jsonLd, aliases) ?? metadata.keywords?.[0] ?? null;
    } else {
      value = findJsonLdField(jsonLd, aliases);
      if (!value) {
        const labelRegex = new RegExp(
          `${original.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[:\\-]\\s*([^\\n]{2,120})`,
          "i",
        );
        const match = labelRegex.exec(bodyText);
        value = match ? match[1].trim() : null;
      }
    }
    record[original] = value && value.length > 1000 ? truncate(value, 1000) : value;
  }
  return record;
}
