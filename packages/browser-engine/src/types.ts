import type { Browser, BrowserContext, Page } from "playwright";
import type { BrowserName } from "@trt-services/webpilot-shared";

export interface ConsoleEntry {
  type: string;
  text: string;
  ts: string;
}

export interface PageErrorEntry {
  message: string;
  ts: string;
}

export interface DialogEntry {
  type: string;
  message: string;
  ts: string;
  action: "accepted" | "dismissed";
}

export interface NetworkEntry {
  method: string;
  url: string;
  resourceType: string;
  status?: number;
  failed?: boolean;
  ts: string;
}

export interface DownloadEntry {
  suggestedFilename: string;
  path?: string;
  url: string;
  ts: string;
}

export interface PageState {
  id: string;
  sessionId: string;
  contextId: string;
  page: Page;
  consoleLogs: ConsoleEntry[];
  pageErrors: PageErrorEntry[];
  dialogs: DialogEntry[];
  network: NetworkEntry[];
  downloads: DownloadEntry[];
  dialogMode: "accept" | "dismiss";
  dialogPromptText: string;
}

export interface SessionState {
  id: string;
  browser: Browser | null;
  browserName: BrowserName;
  headless: boolean;
  persistent: boolean;
  contexts: Map<string, BrowserContext>;
  pages: Map<string, PageState>;
  activePageId?: string;
  createdAt: string;
}

export interface SessionSummary {
  id: string;
  browser: BrowserName;
  headless: boolean;
  persistent: boolean;
  contexts: number;
  pages: Array<{ id: string; url: string; title: string; active: boolean }>;
  createdAt: string;
}

export interface LaunchBrowserOptions {
  sessionId?: string;
  browser?: BrowserName;
  headless?: boolean;
  executable_path?: string;
  args?: string[];
}

export interface LaunchResult {
  sessionId: string;
  browser: BrowserName;
  headless: boolean;
  contextId: string;
  pageId: string;
  pages: number;
  reused: boolean;
}
