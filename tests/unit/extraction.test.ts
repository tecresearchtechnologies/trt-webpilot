import { describe, expect, it } from "vitest";
import {
  extractArticle,
  extractEmails,
  extractFieldsFromHtml,
  extractJsonLd,
  extractLinks,
  extractMetadata,
  extractTables,
} from "@trt-services/webpilot-extraction-engine";
import { isPathAllowed, parseRobotsTxt } from "@trt-services/webpilot-extraction-engine";

const HTML = `<!doctype html>
<html lang="en">
<head>
  <title>Acme Robotics | Warehouse Automation</title>
  <meta name="description" content="Acme builds warehouse robots." />
  <meta name="keywords" content="robots, warehouse, automation" />
  <meta property="og:title" content="Acme Robotics" />
  <meta property="og:type" content="website" />
  <meta name="twitter:card" content="summary" />
  <link rel="canonical" href="/acme" />
  <link rel="icon" href="/favicon.ico" />
  <script type="application/ld+json">
    {"@context":"https://schema.org","@type":"Organization","name":"Acme Robotics","email":"hello@acme.example","telephone":"+1 555 123 4567"}
  </script>
</head>
<body>
  <h1>Acme Robotics</h1>
  <article>
    <h2>About Acme</h2>
    <p>Acme Robotics builds warehouse robots for modern logistics teams. Founded in 2019, the company ships autonomous picking systems across three continents and supports them with a global service network.</p>
    <p>Its flagship platform integrates with existing warehouse management software and offers open APIs for partners.</p>
    <p>Contact us at hello@acme.example or call +1 555 123 4567.</p>
  </article>
  <a href="/about">About us</a>
  <a href="https://other.example/docs#section">Docs</a>
  <a href="#top">Top</a>
  <a href="javascript:void(0)">Script</a>
  <a href="mailto:sales@acme.example">Email sales</a>
  <table>
    <caption>Plans</caption>
    <thead><tr><th>Plan</th><th>Price</th></tr></thead>
    <tbody>
      <tr><td>Community</td><td>Free</td></tr>
      <tr><td>Team</td><td>Free</td></tr>
    </tbody>
  </table>
</body>
</html>`;

describe("HTML extraction helpers", () => {
  it("extracts article text and title", () => {
    const article = extractArticle(HTML, "https://acme.example/");
    expect(article.title).toContain("Acme Robotics");
    expect(article.textContent).toContain("warehouse robots");
    expect(article.length).toBe(article.textContent.length);
    expect(article.length).toBeGreaterThan(40);
  });

  it("falls back to body text for very small pages", () => {
    const article = extractArticle(
      "<html><head><title>Small</title></head><body><p>Tiny page</p></body></html>",
      "https://x.example/",
    );
    expect(article.title).toBe("Small");
    expect(article.textContent).toContain("Tiny page");
  });

  it("extracts absolute http(s) links while skipping fragments, scripts and mailto", () => {
    const links = extractLinks(HTML, "https://acme.example/");
    expect(links.map((l) => l.href)).toEqual(["https://acme.example/about", "https://other.example/docs"]);
    expect(links[0].text).toBe("About us");
    expect(extractLinks(HTML, "https://acme.example/", 1)).toHaveLength(1);
  });

  it("extracts tables with headers and rows", () => {
    const tables = extractTables(HTML);
    expect(tables).toHaveLength(1);
    expect(tables[0].caption).toBe("Plans");
    expect(tables[0].headers).toEqual(["Plan", "Price"]);
    expect(tables[0].rows).toEqual([
      ["Community", "Free"],
      ["Team", "Free"],
    ]);
  });

  it("extracts metadata, Open Graph, Twitter, canonical and JSON-LD count", () => {
    const meta = extractMetadata(HTML, "https://acme.example/");
    expect(meta.title).toBe("Acme Robotics | Warehouse Automation");
    expect(meta.description).toBe("Acme builds warehouse robots.");
    expect(meta.lang).toBe("en");
    expect(meta.keywords).toEqual(["robots", "warehouse", "automation"]);
    expect(meta.canonical).toBe("https://acme.example/acme");
    expect(meta.favicon).toBe("https://acme.example/favicon.ico");
    expect(meta.openGraph["og:title"]).toBe("Acme Robotics");
    expect(meta.twitter["twitter:card"]).toBe("summary");
    expect(meta.h1).toEqual(["Acme Robotics"]);
    expect(meta.jsonLdCount).toBe(1);
  });

  it("extracts JSON-LD objects including @graph entries", () => {
    const html = `<script type="application/ld+json">{"@graph":[{"@type":"Organization","name":"Graph Co"},{"@type":"WebSite","name":"Graph Site"}]}</script>`;
    const objects = extractJsonLd(html) as Array<Record<string, unknown>>;
    expect(objects.map((o) => o.name)).toEqual(expect.arrayContaining(["Graph Co", "Graph Site"]));
    expect(extractJsonLd('<script type="application/ld+json">not json</script>')).toEqual([]);
  });

  it("extracts emails and ignores asset-like addresses", () => {
    expect(extractEmails("Mail hello@acme.example or logo@2x.png; no-reply@acme.example")).toEqual([
      "hello@acme.example",
    ]);
  });

  it("extracts requested fields and leaves unknown fields as null (never fabricated)", () => {
    const fields = extractFieldsFromHtml(HTML, "https://acme.example/", [
      "Title",
      "Website",
      "Email",
      "Phone",
      "Description",
      "Favorite Color",
    ]);
    expect(fields.Title).toContain("Acme Robotics");
    expect(fields.Website).toBe("https://acme.example/acme");
    expect(fields.Email).toBe("hello@acme.example");
    expect(fields.Phone).toContain("555");
    expect(fields.Description).toBe("Acme builds warehouse robots.");
    expect(fields["Favorite Color"]).toBeNull();
  });
});

describe("robots.txt handling", () => {
  const robots = `
# comment
User-agent: *
Disallow: /private
Allow: /private/public
Disallow: /admin

User-agent: BadBot
Disallow: /
`;
  it("parses rules per user agent", () => {
    const map = parseRobotsTxt(robots);
    expect(map.get("*")?.map((r) => `${r.allow ? "allow" : "disallow"} ${r.path}`)).toEqual([
      "disallow /private",
      "allow /private/public",
      "disallow /admin",
    ]);
  });

  it("applies longest-match evaluation", () => {
    expect(isPathAllowed(robots, "/")).toBe(true);
    expect(isPathAllowed(robots, "/private")).toBe(false);
    expect(isPathAllowed(robots, "/private/public")).toBe(true);
    expect(isPathAllowed(robots, "/admin/users")).toBe(false);
    expect(isPathAllowed("User-agent: *\nDisallow:\n", "/anything")).toBe(true);
    expect(isPathAllowed("", "/anything")).toBe(true);
  });
});
