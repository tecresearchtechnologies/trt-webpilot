import fs from "node:fs";
import path from "node:path";
import { chromium, firefox, webkit, type BrowserContext, type BrowserType, type Page } from "playwright";
import {
  type AppConfig,
  type BrowserName,
  type Logger,
  WebPilotError,
  createLogger,
  newId,
  nowIso,
  redactSecrets,
  safeFilename,
  sleep,
} from "@trt-services/webpilot-shared";
import {
  UrlGuard,
  assertExistingFileWithin,
  resolveWithin,
  safeFetch,
} from "@trt-services/webpilot-security";
import { hasTarget, resolveTarget, type TargetSpec } from "@trt-services/webpilot-page-understanding";
import type {
  ConsoleEntry,
  DialogEntry,
  LaunchBrowserOptions,
  LaunchResult,
  NetworkEntry,
  PageErrorEntry,
  PageState,
  SessionState,
  SessionSummary,
} from "./types.js";

const BROWSER_TYPES: Record<BrowserName, BrowserType> = { chromium, firefox, webkit };
const MAX_LOG_ENTRIES = 300;

export interface BrowserEngineDeps {
  config: AppConfig;
  urlGuard?: UrlGuard;
  logger?: Logger;
}

export interface NavigateResult {
  url: string;
  title: string;
  status: number | null;
}

export class BrowserEngine {
  readonly urlGuard: UrlGuard;
  private readonly sessions = new Map<string, SessionState>();
  private readonly logger: Logger;
  private pageCounter = 0;
  private contextCounter = 0;

  constructor(private readonly deps: BrowserEngineDeps) {
    this.urlGuard =
      deps.urlGuard ??
      new UrlGuard({
        allowLocalhost: deps.config.allowLocalhost,
        allowPrivateNetwork: deps.config.allowPrivateNetwork,
        allowedHosts: deps.config.allowedHosts,
      });
    this.logger = (deps.logger ?? createLogger("browser-engine")).child({ component: "browser-engine" });
  }

  // ------------------------------------------------------------- lifecycle
  async launch(options: LaunchBrowserOptions = {}): Promise<LaunchResult> {
    const sessionId = options.sessionId ?? "default";
    const existing = this.sessions.get(sessionId);
    if (existing) {
      const page = this.ensureActivePage(existing);
      return {
        sessionId,
        browser: existing.browserName,
        headless: existing.headless,
        contextId: page.contextId,
        pageId: page.id,
        pages: existing.pages.size,
        reused: true,
      };
    }
    const browserName = options.browser ?? this.deps.config.browser.name;
    const headless = options.headless ?? this.deps.config.browser.headless;
    const browserType = BROWSER_TYPES[browserName];
    const browser = await browserType.launch({
      headless,
      executablePath: options.executable_path ?? this.deps.config.browser.executablePath,
      args: [...this.deps.config.browser.args, ...(options.args ?? [])],
    });
    const session: SessionState = {
      id: sessionId,
      browser,
      browserName,
      headless,
      persistent: false,
      contexts: new Map(),
      pages: new Map(),
      createdAt: nowIso(),
    };
    this.sessions.set(sessionId, session);
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
    });
    session.contexts.set("default", context);
    const page = await this.registerPage(session, context, "default");
    session.activePageId = page.id;
    this.logger.info("Browser session launched", { sessionId, browser: browserName, headless });
    return {
      sessionId,
      browser: browserName,
      headless,
      contextId: "default",
      pageId: page.id,
      pages: 1,
      reused: false,
    };
  }

  /** Open a persistent browser context (used by browser profiles for manual sign-in). */
  async openPersistentSession(input: {
    sessionId: string;
    userDataDir: string;
    browserName?: BrowserName;
    headless?: boolean;
    executablePath?: string;
    args?: string[];
  }): Promise<LaunchResult> {
    if (this.sessions.has(input.sessionId)) await this.closeSession(input.sessionId);
    const browserName = input.browserName ?? this.deps.config.browser.name;
    const headless = input.headless ?? false;
    fs.mkdirSync(input.userDataDir, { recursive: true });
    const context = await BROWSER_TYPES[browserName].launchPersistentContext(input.userDataDir, {
      headless,
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
      executablePath: input.executablePath ?? this.deps.config.browser.executablePath,
      args: [...this.deps.config.browser.args, ...(input.args ?? [])],
    });
    const session: SessionState = {
      id: input.sessionId,
      browser: context.browser(),
      browserName,
      headless,
      persistent: true,
      contexts: new Map([["default", context]]),
      pages: new Map(),
      createdAt: nowIso(),
    };
    this.sessions.set(input.sessionId, session);
    for (const page of context.pages()) this.instrumentPage(session, page, "default");
    const active = this.ensureActivePage(session);
    this.logger.info("Persistent browser session opened", {
      sessionId: input.sessionId,
      browser: browserName,
      headless,
    });
    return {
      sessionId: input.sessionId,
      browser: browserName,
      headless,
      contextId: active.contextId,
      pageId: active.id,
      pages: session.pages.size,
      reused: false,
    };
  }

  hasSession(sessionId = "default"): boolean {
    return this.sessions.has(sessionId);
  }

  getSession(sessionId = "default"): SessionState | undefined {
    return this.sessions.get(sessionId);
  }

  async ensureSession(sessionId = "default"): Promise<SessionState> {
    if (!this.sessions.has(sessionId)) await this.launch({ sessionId });
    return this.sessions.get(sessionId)!;
  }

  async listSessions(): Promise<SessionSummary[]> {
    const summaries: SessionSummary[] = [];
    for (const session of this.sessions.values()) {
      const pages = [];
      for (const p of session.pages.values()) {
        pages.push({
          id: p.id,
          url: p.page.url(),
          title: await this.pageTitle(p.page),
          active: p.id === session.activePageId,
        });
      }
      summaries.push({
        id: session.id,
        browser: session.browserName,
        headless: session.headless,
        persistent: session.persistent,
        contexts: session.contexts.size,
        pages,
        createdAt: session.createdAt,
      });
    }
    return summaries;
  }

  async status(sessionId = "default"): Promise<SessionSummary> {
    const session = await this.ensureSession(sessionId);
    const summary = (await this.listSessions()).find((s) => s.id === session.id);
    if (!summary) throw new WebPilotError("BROWSER_ERROR", `Session unavailable: ${sessionId}`);
    return summary;
  }

  async closeSession(sessionId = "default"): Promise<{ closed: boolean }> {
    const session = this.sessions.get(sessionId);
    if (!session) return { closed: false };
    this.sessions.delete(sessionId);
    try {
      if (session.persistent) {
        for (const context of session.contexts.values()) await context.close().catch(() => undefined);
      } else if (session.browser) {
        await session.browser.close();
      }
    } catch (error) {
      this.logger.warn("Error while closing browser session", { sessionId, error: (error as Error).message });
    }
    this.logger.info("Browser session closed", { sessionId });
    return { closed: true };
  }

  async closeAll(): Promise<void> {
    for (const id of Array.from(this.sessions.keys())) await this.closeSession(id);
  }

  async createContext(
    sessionId = "default",
    viewport?: { width: number; height: number },
  ): Promise<{ contextId: string }> {
    const session = await this.ensureSession(sessionId);
    if (!session.browser) {
      throw new WebPilotError("BROWSER_ERROR", "Cannot create a new context in a persistent profile session");
    }
    const context = await session.browser.newContext({
      viewport: viewport ?? { width: 1280, height: 800 },
      acceptDownloads: true,
    });
    const contextId = `c${++this.contextCounter}`;
    session.contexts.set(contextId, context);
    return { contextId };
  }

  async closeContext(sessionId = "default", contextId = "default"): Promise<{ closed: boolean }> {
    const session = await this.ensureSession(sessionId);
    const context = session.contexts.get(contextId);
    if (!context) throw new WebPilotError("NOT_FOUND", `Context not found: ${contextId}`);
    if (contextId === "default")
      throw new WebPilotError(
        "INVALID_INPUT",
        "The default context cannot be closed independently; close the session instead",
      );
    session.contexts.delete(contextId);
    for (const [pageId, state] of session.pages) {
      if (state.contextId === contextId) session.pages.delete(pageId);
    }
    await context.close();
    if (session.activePageId && !session.pages.has(session.activePageId)) {
      session.activePageId = session.pages.keys().next().value;
    }
    return { closed: true };
  }

  async newPage(
    sessionId = "default",
    contextId = "default",
  ): Promise<{ pageId: string; contextId: string; pages: number }> {
    const session = await this.ensureSession(sessionId);
    const context = session.contexts.get(contextId);
    if (!context) throw new WebPilotError("NOT_FOUND", `Context not found: ${contextId}`);
    const state = await this.registerPage(session, context, contextId);
    session.activePageId = state.id;
    return { pageId: state.id, contextId, pages: session.pages.size };
  }

  async listPages(
    sessionId = "default",
  ): Promise<Array<{ pageId: string; contextId: string; url: string; title: string; active: boolean }>> {
    const session = this.sessions.get(sessionId);
    if (!session) return [];
    const pages = [];
    for (const p of session.pages.values()) {
      pages.push({
        pageId: p.id,
        contextId: p.contextId,
        url: p.page.url(),
        title: await this.pageTitle(p.page),
        active: p.id === session.activePageId,
      });
    }
    return pages;
  }

  async switchPage(sessionId = "default", pageId: string): Promise<{ pageId: string }> {
    const session = await this.ensureSession(sessionId);
    if (!session.pages.has(pageId)) throw new WebPilotError("NOT_FOUND", `Page not found: ${pageId}`);
    session.activePageId = pageId;
    await session.pages
      .get(pageId)!
      .page.bringToFront()
      .catch(() => undefined);
    return { pageId };
  }

  async closePage(
    sessionId = "default",
    pageId?: string,
  ): Promise<{ closedPageId: string; remaining: number }> {
    const session = await this.ensureSession(sessionId);
    const target = pageId ?? session.activePageId;
    if (!target) throw new WebPilotError("NOT_FOUND", "No page to close");
    const state = session.pages.get(target);
    if (!state) throw new WebPilotError("NOT_FOUND", `Page not found: ${target}`);
    session.pages.delete(target);
    await state.page.close().catch(() => undefined);
    if (session.activePageId === target || !session.activePageId) {
      session.activePageId = session.pages.keys().next().value;
    }
    return { closedPageId: target, remaining: session.pages.size };
  }

  async pageState(sessionId = "default", pageId?: string): Promise<PageState> {
    const session = await this.ensureSession(sessionId);
    const id = pageId ?? session.activePageId;
    if (id) {
      const state = session.pages.get(id);
      if (!state) throw new WebPilotError("NOT_FOUND", `Page not found: ${id}`);
      return state;
    }
    const state = this.ensureActivePage(session);
    session.activePageId = state.id;
    return state;
  }

  private ensureActivePage(session: SessionState): PageState {
    const active = session.activePageId ? session.pages.get(session.activePageId) : undefined;
    if (active) return active;
    const first = session.pages.values().next().value as PageState | undefined;
    if (first) return first;
    // Create a page synchronously impossible; caller must have context pages. Fall back to default context.
    const context = session.contexts.get("default");
    if (!context) throw new WebPilotError("BROWSER_ERROR", "Session has no browser context");
    const page = context.pages()[0];
    if (page) return this.instrumentPage(session, page, "default");
    throw new WebPilotError("BROWSER_ERROR", "Session has no pages");
  }

  private async registerPage(
    session: SessionState,
    context: BrowserContext,
    contextId: string,
  ): Promise<PageState> {
    const page = await context.newPage();
    return this.instrumentPage(session, page, contextId);
  }

  private instrumentPage(session: SessionState, page: Page, contextId: string): PageState {
    const existing = Array.from(session.pages.values()).find((p) => p.page === page);
    if (existing) return existing;
    const id = `p${++this.pageCounter}`;
    const state: PageState = {
      id,
      sessionId: session.id,
      contextId,
      page,
      consoleLogs: [],
      pageErrors: [],
      dialogs: [],
      network: [],
      downloads: [],
      dialogMode: "dismiss",
      dialogPromptText: "",
    };
    const push = <T>(arr: T[], entry: T) => {
      arr.push(entry);
      if (arr.length > MAX_LOG_ENTRIES) arr.splice(0, arr.length - MAX_LOG_ENTRIES);
    };
    page.on("console", (msg) => {
      push(state.consoleLogs, {
        type: msg.type(),
        text: redactSecrets(msg.text()).slice(0, 2000),
        ts: nowIso(),
      });
    });
    page.on("pageerror", (error) => {
      push(state.pageErrors, { message: redactSecrets(error.message).slice(0, 2000), ts: nowIso() });
    });
    page.on("dialog", (dialog) => {
      const entry: DialogEntry = {
        type: dialog.type(),
        message: dialog.message().slice(0, 1000),
        ts: nowIso(),
        action: state.dialogMode === "accept" ? "accepted" : "dismissed",
      };
      push(state.dialogs, entry);
      if (state.dialogMode === "accept") {
        void dialog
          .accept(dialog.type() === "prompt" ? state.dialogPromptText : undefined)
          .catch(() => undefined);
      } else {
        void dialog.dismiss().catch(() => undefined);
      }
    });
    page.on("download", (download) => {
      push(state.downloads, {
        suggestedFilename: download.suggestedFilename(),
        url: redactSecrets(download.url()),
        ts: nowIso(),
      });
    });
    page.on("request", (request) => {
      push(state.network, {
        method: request.method(),
        url: redactSecrets(request.url()).slice(0, 500),
        resourceType: request.resourceType(),
        ts: nowIso(),
      });
    });
    page.on("response", (response) => {
      const entry = [...state.network]
        .reverse()
        .find((n) => n.url === redactSecrets(response.url()).slice(0, 500) && n.status === undefined);
      if (entry) entry.status = response.status();
    });
    page.on("requestfailed", (request) => {
      const entry = [...state.network]
        .reverse()
        .find((n) => n.url === redactSecrets(request.url()).slice(0, 500) && n.status === undefined);
      if (entry) entry.failed = true;
    });
    page.on("close", () => {
      if (session.pages.get(id)?.page === page) session.pages.delete(id);
      if (session.activePageId === id) session.activePageId = session.pages.keys().next().value;
    });
    session.pages.set(id, state);
    return state;
  }

  async pageTitle(page: Page): Promise<string> {
    try {
      return await page.title();
    } catch {
      return "";
    }
  }

  // ------------------------------------------------------------ navigation
  async navigate(
    sessionId: string | undefined,
    url: string,
    options: { pageId?: string; timeoutMs?: number } = {},
  ): Promise<NavigateResult> {
    const state = await this.pageState(sessionId, options.pageId);
    const validated = await this.urlGuard.assertAllowed(url);
    const timeout = options.timeoutMs ?? 20000;
    try {
      const response = await state.page.goto(validated.toString(), {
        waitUntil: "domcontentloaded",
        timeout,
      });
      await state.page.waitForLoadState("load", { timeout: 5000 }).catch(() => undefined);
      return {
        url: state.page.url(),
        title: await this.pageTitle(state.page),
        status: response ? response.status() : null,
      };
    } catch (error) {
      throw new WebPilotError(
        "BROWSER_ERROR",
        `Navigation failed: ${(error as Error).message.split("\n")[0]}`,
      );
    }
  }

  async goBack(sessionId?: string, pageId?: string): Promise<NavigateResult> {
    const state = await this.pageState(sessionId, pageId);
    const response = await state.page
      .goBack({ waitUntil: "domcontentloaded", timeout: 15000 })
      .catch(() => null);
    return {
      url: state.page.url(),
      title: await this.pageTitle(state.page),
      status: response ? response.status() : null,
    };
  }

  async goForward(sessionId?: string, pageId?: string): Promise<NavigateResult> {
    const state = await this.pageState(sessionId, pageId);
    const response = await state.page
      .goForward({ waitUntil: "domcontentloaded", timeout: 15000 })
      .catch(() => null);
    return {
      url: state.page.url(),
      title: await this.pageTitle(state.page),
      status: response ? response.status() : null,
    };
  }

  async reload(sessionId?: string, pageId?: string): Promise<NavigateResult> {
    const state = await this.pageState(sessionId, pageId);
    const response = await state.page
      .reload({ waitUntil: "domcontentloaded", timeout: 15000 })
      .catch(() => null);
    return {
      url: state.page.url(),
      title: await this.pageTitle(state.page),
      status: response ? response.status() : null,
    };
  }

  async waitFor(
    sessionId: string | undefined,
    pageId: string | undefined,
    options: { ms?: number; selector?: string; timeoutMs?: number },
  ): Promise<{ waitedMs: number; selectorFound?: boolean }> {
    const started = Date.now();
    const state = await this.pageState(sessionId, pageId);
    const timeout = Math.min(options.timeoutMs ?? 10000, 30000);
    if (options.selector) {
      await state.page.waitForSelector(options.selector, { timeout, state: "visible" }).catch(() => {
        throw new WebPilotError("TIMEOUT", `Selector not found within ${timeout}ms: ${options.selector}`);
      });
      return { waitedMs: Date.now() - started, selectorFound: true };
    }
    const ms = Math.max(0, Math.min(options.ms ?? 500, 30000));
    await sleep(ms);
    return { waitedMs: Date.now() - started };
  }

  async getUrl(sessionId?: string, pageId?: string): Promise<string> {
    return (await this.pageState(sessionId, pageId)).page.url();
  }

  async getTitle(sessionId?: string, pageId?: string): Promise<string> {
    return this.pageTitle((await this.pageState(sessionId, pageId)).page);
  }

  // ------------------------------------------------------------ interactions
  private async locate(state: PageState, target: TargetSpec, timeoutMs = 6000) {
    if (!hasTarget(target)) throw new WebPilotError("INVALID_INPUT", "Target is required");
    return resolveTarget(state.page, target, timeoutMs);
  }

  private async actionMeta(state: PageState, targetDesc: string, extra: Record<string, unknown> = {}) {
    return { target: targetDesc, url: state.page.url(), title: await this.pageTitle(state.page), ...extra };
  }

  private async wrapAction<T>(fn: () => Promise<T>, description: string): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof WebPilotError) throw error;
      const message = (error as Error).message.split("\n")[0];
      if (/Timeout|timeout/i.test(message)) throw new WebPilotError("TIMEOUT", `${description}: ${message}`);
      throw new WebPilotError("BROWSER_ERROR", `${description}: ${message}`);
    }
  }

  async click(
    sessionId: string | undefined,
    pageId: string | undefined,
    target: TargetSpec,
    options: { button?: "left" | "right" | "middle"; clickCount?: number; timeoutMs?: number } = {},
  ) {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      const { locator, description } = await this.locate(state, target);
      await locator.click({
        timeout: options.timeoutMs ?? 8000,
        button: options.button ?? "left",
        clickCount: options.clickCount ?? 1,
      });
      await sleep(100);
      return this.actionMeta(state, description);
    }, "Click failed");
  }

  async doubleClick(sessionId: string | undefined, pageId: string | undefined, target: TargetSpec) {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      const { locator, description } = await this.locate(state, target);
      await locator.dblclick({ timeout: 8000 });
      await sleep(100);
      return this.actionMeta(state, description);
    }, "Double click failed");
  }

  async fill(sessionId: string | undefined, pageId: string | undefined, target: TargetSpec, value: string) {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      const { locator, description } = await this.locate(state, target);
      await locator.fill(value, { timeout: 8000 });
      return this.actionMeta(state, description, { filled: true, length: value.length });
    }, "Fill failed");
  }

  async type(
    sessionId: string | undefined,
    pageId: string | undefined,
    target: TargetSpec,
    text: string,
    options: { clear?: boolean; delayMs?: number } = {},
  ) {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      const { locator, description } = await this.locate(state, target);
      await locator.focus();
      if (options.clear) await locator.fill("");
      await locator.pressSequentially(text, { delay: Math.max(0, Math.min(options.delayMs ?? 0, 500)) });
      return this.actionMeta(state, description, { typed: text.length });
    }, "Type failed");
  }

  async pressKey(
    sessionId: string | undefined,
    pageId: string | undefined,
    key: string,
    target?: TargetSpec,
  ) {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      if (hasTarget(target)) {
        const { locator, description } = await this.locate(state, target!);
        await locator.press(key, { timeout: 8000 });
        return this.actionMeta(state, description, { key });
      }
      await state.page.keyboard.press(key);
      return this.actionMeta(state, "page", { key });
    }, "Key press failed");
  }

  async hover(sessionId: string | undefined, pageId: string | undefined, target: TargetSpec) {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      const { locator, description } = await this.locate(state, target);
      await locator.hover({ timeout: 8000 });
      return this.actionMeta(state, description);
    }, "Hover failed");
  }

  async focus(sessionId: string | undefined, pageId: string | undefined, target: TargetSpec) {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      const { locator, description } = await this.locate(state, target);
      await locator.focus({ timeout: 8000 });
      return this.actionMeta(state, description);
    }, "Focus failed");
  }

  async check(
    sessionId: string | undefined,
    pageId: string | undefined,
    target: TargetSpec,
    checked: boolean,
  ) {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      const { locator, description } = await this.locate(state, target);
      if (checked) await locator.check({ timeout: 8000 });
      else await locator.uncheck({ timeout: 8000 });
      return this.actionMeta(state, description, { checked });
    }, "Check/uncheck failed");
  }

  async selectOption(
    sessionId: string | undefined,
    pageId: string | undefined,
    target: TargetSpec,
    values: string[],
  ) {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      const { locator, description } = await this.locate(state, target);
      const tagName = await locator.evaluate((el) => el.tagName.toLowerCase()).catch(() => "");
      if (tagName !== "select") {
        // Custom combobox: click to open, then pick matching option by text.
        await locator.click();
        const option = state.page.getByRole("option", { name: values[0], exact: false }).first();
        await option.click({ timeout: 5000 });
        return this.actionMeta(state, description, { selected: values });
      }
      const options = await locator.locator("option").allTextContents();
      const selected: string[] = [];
      for (const value of values) {
        const byValue = await locator
          .locator("option")
          .evaluateAll(
            (opts, v) =>
              (opts as HTMLOptionElement[]).some((o) => o.value === v || (o.textContent || "").trim() === v),
            value,
          );
        if (!byValue && options.length) {
          throw new WebPilotError("TARGET_NOT_FOUND", `Option not found: ${value}`);
        }
        await locator.selectOption({ label: value }).catch(async () => {
          await locator.selectOption(value);
        });
        selected.push(value);
      }
      return this.actionMeta(state, description, { selected });
    }, "Select option failed");
  }

  async scroll(
    sessionId: string | undefined,
    pageId: string | undefined,
    options: { direction?: "up" | "down" | "top" | "bottom"; amount?: number; target?: TargetSpec } = {},
  ) {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      if (hasTarget(options.target)) {
        const { locator, description } = await this.locate(state, options.target!);
        await locator.scrollIntoViewIfNeeded({ timeout: 8000 });
        return this.actionMeta(state, description, { scrolledIntoView: true });
      }
      const amount = Math.max(50, Math.min(options.amount ?? 600, 5000));
      const direction = options.direction ?? "down";
      await state.page.evaluate(
        ({ direction, amount }) => {
          if (direction === "top") window.scrollTo(0, 0);
          else if (direction === "bottom") window.scrollTo(0, document.body.scrollHeight);
          else window.scrollBy(0, direction === "down" ? amount : -amount);
        },
        { direction, amount },
      );
      await sleep(100);
      const scrollY = await state.page.evaluate(() => window.scrollY).catch(() => 0);
      return this.actionMeta(state, "page", { direction, scrollY });
    }, "Scroll failed");
  }

  async drag(
    sessionId: string | undefined,
    pageId: string | undefined,
    source: TargetSpec,
    target: TargetSpec,
  ) {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      const src = await this.locate(state, source);
      const dst = await this.locate(state, target);
      await src.locator.dragTo(dst.locator, { timeout: 8000 });
      return this.actionMeta(state, `${src.description} -> ${dst.description}`);
    }, "Drag failed");
  }

  async uploadFile(
    sessionId: string | undefined,
    pageId: string | undefined,
    target: TargetSpec,
    filePath: string,
  ) {
    const state = await this.pageState(sessionId, pageId);
    const absolute = assertExistingFileWithin(this.deps.config.paths.uploads, filePath, 50 * 1024 * 1024);
    return this.wrapAction(async () => {
      const { locator, description } = await this.locate(state, target);
      await locator.setInputFiles(absolute, { timeout: 8000 });
      await sleep(100);
      return this.actionMeta(state, description, {
        uploaded: path.basename(absolute),
        bytes: fs.statSync(absolute).size,
      });
    }, "Upload failed");
  }

  async downloadFile(
    sessionId: string | undefined,
    pageId: string | undefined,
    options: { target?: TargetSpec; url?: string; filename?: string; timeoutMs?: number } = {},
  ): Promise<{ path: string; filename: string; bytes: number; source: string }> {
    const state = await this.pageState(sessionId, pageId);
    const downloadsDir = resolveWithin(this.deps.config.paths.downloads, ".");
    if (options.url) {
      const validated = await this.urlGuard.assertAllowed(options.url);
      const response = await safeFetch(validated.toString(), {
        allowLocalhost: this.deps.config.allowLocalhost,
        allowPrivateNetwork: this.deps.config.allowPrivateNetwork,
        allowedHosts: this.deps.config.allowedHosts,
        timeoutMs: options.timeoutMs ?? 20000,
        maxBytes: 25 * 1024 * 1024,
      });
      if (response.status < 200 || response.status >= 300) {
        throw new WebPilotError("FETCH_ERROR", `Download failed with HTTP ${response.status}`);
      }
      const name = safeFilename(
        options.filename ?? path.basename(new URL(response.url).pathname) ?? "download",
        "download",
      );
      const destination = resolveWithin(downloadsDir, `${newId("dl")}-${name}`);
      fs.writeFileSync(destination, response.body);
      return { path: destination, filename: name, bytes: response.body.length, source: options.url };
    }
    if (!hasTarget(options.target)) {
      throw new WebPilotError(
        "INVALID_INPUT",
        "Provide either a target to click or a direct url to download",
      );
    }
    return this.wrapAction(async () => {
      const { locator } = await this.locate(state, options.target!);
      const timeout = options.timeoutMs ?? 15000;
      const [download] = await Promise.all([
        state.page.waitForEvent("download", { timeout }),
        locator.click({ timeout: 8000 }),
      ]);
      const name = safeFilename(options.filename ?? download.suggestedFilename(), "download");
      const destination = resolveWithin(downloadsDir, `${newId("dl")}-${name}`);
      await download.saveAs(destination);
      const bytes = fs.existsSync(destination) ? fs.statSync(destination).size : 0;
      const entry = [...state.downloads]
        .reverse()
        .find((d) => d.suggestedFilename === download.suggestedFilename());
      if (entry) entry.path = destination;
      return { path: destination, filename: name, bytes, source: download.url() };
    }, "Download failed");
  }

  async setDialogMode(
    sessionId: string | undefined,
    pageId: string | undefined,
    mode: "accept" | "dismiss",
    promptText = "",
  ) {
    const state = await this.pageState(sessionId, pageId);
    state.dialogMode = mode;
    state.dialogPromptText = promptText;
    return { dialogMode: mode };
  }

  getDialogs(sessionId?: string, pageId?: string): Promise<DialogEntry[]> {
    return this.pageState(sessionId, pageId).then((state) => state.dialogs);
  }

  // ------------------------------------------------------------- visual / diagnostics
  async screenshot(
    sessionId: string | undefined,
    pageId: string | undefined,
    options: { fullPage?: boolean; label?: string } = {},
  ): Promise<{ path: string; bytes: number }> {
    const state = await this.pageState(sessionId, pageId);
    const dir = resolveWithin(this.deps.config.paths.screenshots, ".");
    const destination = resolveWithin(dir, `${newId("shot")}.png`);
    return this.wrapAction(async () => {
      const buffer = await state.page.screenshot({
        path: destination,
        fullPage: options.fullPage ?? false,
        timeout: 15000,
      });
      return { path: destination, bytes: buffer.length };
    }, "Screenshot failed");
  }

  async screenshotElement(
    sessionId: string | undefined,
    pageId: string | undefined,
    target: TargetSpec,
  ): Promise<{ path: string; bytes: number; target: string }> {
    const state = await this.pageState(sessionId, pageId);
    return this.wrapAction(async () => {
      const { locator, description } = await this.locate(state, target);
      const dir = resolveWithin(this.deps.config.paths.screenshots, ".");
      const destination = resolveWithin(dir, `${newId("shot")}.png`);
      const buffer = await locator.screenshot({ path: destination, timeout: 15000 });
      return { path: destination, bytes: buffer.length, target: description };
    }, "Element screenshot failed");
  }

  /** Inspect the element at viewport coordinates for risk classification before a visual click. */
  async describePosition(
    sessionId: string | undefined,
    pageId: string | undefined,
    x: number,
    y: number,
  ): Promise<{ tag: string; role: string; text: string; inputType: string } | null> {
    const state = await this.pageState(sessionId, pageId);
    return state.page.evaluate(
      ({ px, py }) => {
        const el = document.elementFromPoint(px, py);
        if (!el) return null;
        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute("role") ?? (tag === "button" ? "button" : tag === "a" ? "link" : "");
        const text = (
          el.getAttribute("aria-label") ??
          el.getAttribute("title") ??
          (el as HTMLElement).innerText ??
          ""
        )
          .trim()
          .slice(0, 300);
        const inputType = el.getAttribute("type") ?? "";
        return { tag, role, text, inputType };
      },
      { px: x, py: y },
    );
  }

  /**
   * Visual interaction fallback for interfaces without reliable DOM/accessibility semantics
   * (for example canvas widgets). Captures before/after screenshots and checks whether the
   * rendered page changed so the caller can verify the outcome.
   */
  async clickPosition(
    sessionId: string | undefined,
    pageId: string | undefined,
    position: { x: number; y: number },
    options: {
      button?: "left" | "right" | "middle";
      clickCount?: number;
      typeText?: string;
    } = {},
  ) {
    const state = await this.pageState(sessionId, pageId);
    const dir = resolveWithin(this.deps.config.paths.screenshots, ".");
    const beforePath = resolveWithin(dir, `${newId("shot")}.png`);
    const afterPath = resolveWithin(dir, `${newId("shot")}.png`);
    return this.wrapAction(async () => {
      const beforeBuffer = await state.page.screenshot({ path: beforePath, timeout: 15000 });
      await state.page.mouse.click(position.x, position.y, {
        button: options.button ?? "left",
        clickCount: options.clickCount ?? 1,
      });
      if (options.typeText) await state.page.keyboard.type(options.typeText);
      await sleep(150);
      const afterBuffer = await state.page.screenshot({ path: afterPath, timeout: 15000 });
      return {
        x: position.x,
        y: position.y,
        button: options.button ?? "left",
        clickCount: options.clickCount ?? 1,
        beforeScreenshot: beforePath,
        afterScreenshot: afterPath,
        beforeBytes: beforeBuffer.length,
        afterBytes: afterBuffer.length,
        visualChanged: !beforeBuffer.equals(afterBuffer),
        url: state.page.url(),
        title: await this.pageTitle(state.page),
      };
    }, "Visual click failed");
  }

  async getConsoleLogs(sessionId?: string, pageId?: string, limit = 100): Promise<ConsoleEntry[]> {
    const state = await this.pageState(sessionId, pageId);
    return state.consoleLogs.slice(-Math.max(1, Math.min(limit, 300)));
  }

  async getPageErrors(sessionId?: string, pageId?: string): Promise<PageErrorEntry[]> {
    return (await this.pageState(sessionId, pageId)).pageErrors;
  }

  async getNetworkSummary(
    sessionId?: string,
    pageId?: string,
  ): Promise<{
    total: number;
    failed: number;
    byStatus: Record<string, number>;
    requests: NetworkEntry[];
  }> {
    const state = await this.pageState(sessionId, pageId);
    const byStatus: Record<string, number> = {};
    let failed = 0;
    for (const entry of state.network) {
      if (entry.failed) failed++;
      const key = entry.status ? String(entry.status) : entry.failed ? "failed" : "pending";
      byStatus[key] = (byStatus[key] ?? 0) + 1;
    }
    return { total: state.network.length, failed, byStatus, requests: state.network.slice(-200) };
  }
}
