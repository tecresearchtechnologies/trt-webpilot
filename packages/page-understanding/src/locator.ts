import type { Locator, Page } from "playwright";
import { WebPilotError } from "@trt-services/webpilot-shared";

export interface TargetSpec {
  ref?: string;
  role?: string;
  name?: string;
  text?: string;
  label?: string;
  placeholder?: string;
  test_id?: string;
  css?: string;
  nth?: number;
  exact?: boolean;
}

export function hasTarget(spec: TargetSpec | undefined): boolean {
  if (!spec) return false;
  return Boolean(
    spec.ref ||
      spec.role ||
      spec.name ||
      spec.text ||
      spec.label ||
      spec.placeholder ||
      spec.test_id ||
      spec.css,
  );
}

export function describeTarget(spec: TargetSpec): string {
  if (spec.ref) return `ref=${spec.ref}`;
  const parts: string[] = [];
  for (const key of ["role", "name", "text", "label", "placeholder", "test_id", "css"] as const) {
    if (spec[key]) parts.push(`${key}=${JSON.stringify(spec[key])}`);
  }
  if (spec.nth !== undefined) parts.push(`nth=${spec.nth}`);
  return parts.join(" ") || "(empty target)";
}

type RoleName = Parameters<Page["getByRole"]>[0];

/**
 * Resolve any supported target strategy into a Playwright Locator. Prefer accessible
 * semantic locators, fall back to text/label/placeholder/test-id, CSS last.
 */
export function resolveLocator(page: Page, spec: TargetSpec): Locator {
  if (!hasTarget(spec)) {
    throw new WebPilotError(
      "INVALID_INPUT",
      "A target is required (ref, role/name, text, label, placeholder, test_id or css)",
    );
  }
  let locator: Locator;
  if (spec.ref) {
    if (!/^e\d+$/.test(spec.ref)) throw new WebPilotError("INVALID_INPUT", `Invalid ref: ${spec.ref}`);
    locator = page.locator(`[data-webpilot-ref="${spec.ref}"]`);
  } else if (spec.role) {
    locator = page.getByRole(spec.role as RoleName, {
      name: spec.name,
      exact: spec.exact ?? false,
    });
  } else if (spec.label) {
    locator = page.getByLabel(spec.label, { exact: spec.exact ?? false });
  } else if (spec.placeholder) {
    locator = page.getByPlaceholder(spec.placeholder, { exact: spec.exact ?? false });
  } else if (spec.text) {
    locator = page.getByText(spec.text, { exact: spec.exact ?? false });
  } else if (spec.test_id) {
    locator = page.getByTestId(spec.test_id);
  } else if (spec.css) {
    if (spec.name) locator = page.locator(spec.css).filter({ hasText: spec.name });
    else locator = page.locator(spec.css);
  } else if (spec.name) {
    // Name without a role: try accessible name across common interactive roles.
    locator = page.getByRole("button", { name: spec.name, exact: spec.exact ?? false });
  } else {
    throw new WebPilotError("INVALID_INPUT", "Unsupported target");
  }
  if (spec.nth !== undefined) locator = locator.nth(spec.nth);
  return locator;
}

/** Resolve a target and wait until at least one match is attached; stale refs are reported clearly. */
export async function resolveTarget(
  page: Page,
  spec: TargetSpec,
  timeoutMs = 5000,
): Promise<{ locator: Locator; description: string }> {
  const locator = resolveLocator(page, spec);
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const count = await locator.count();
    if (count > 0) return { locator, description: describeTarget(spec) };
    if (Date.now() >= deadline) {
      throw new WebPilotError(
        spec.ref ? "TARGET_STALE" : "TARGET_NOT_FOUND",
        spec.ref
          ? `Element ${spec.ref} is no longer on the page; take a new browser_snapshot and use fresh refs`
          : `No element matched target: ${describeTarget(spec)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
