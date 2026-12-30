import fs from "node:fs";
import path from "node:path";
import {
  type AppConfig,
  type BrowserName,
  type Logger,
  WebPilotError,
  createLogger,
} from "@trt-services/webpilot-shared";
import { resolveWithin, validateProfileName } from "@trt-services/webpilot-security";
import type { BrowserEngine, LaunchResult } from "@trt-services/webpilot-browser-engine";
import type { ProfileRecord, Storage } from "@trt-services/webpilot-storage";

export interface ProfileSummary {
  name: string;
  displayName?: string;
  description?: string;
  browser: string;
  createdAt: string;
  lastUsedAt?: string;
  directory: string;
  open: boolean;
  sessionId: string;
}

/**
 * Manages persistent, isolated browser profiles. Users sign in manually in the opened
 * browser window; TRT WebPilot never stores or asks for website passwords, OTPs or cookies.
 */
export class ProfileManager {
  private readonly logger: Logger;

  constructor(
    private readonly deps: { engine: BrowserEngine; storage: Storage; config: AppConfig; logger?: Logger },
  ) {
    this.logger = (deps.logger ?? createLogger("profiles")).child({ component: "profiles" });
  }

  static sessionIdFor(name: string): string {
    return `profile:${name}`;
  }

  private profileDir(name: string): string {
    return resolveWithin(this.deps.config.paths.profiles, name);
  }

  private summarize(record: ProfileRecord): ProfileSummary {
    const sessionId = ProfileManager.sessionIdFor(record.name);
    return {
      name: record.name,
      displayName: record.displayName,
      description: record.description,
      browser: record.browser,
      createdAt: record.createdAt,
      lastUsedAt: record.lastUsedAt,
      directory: this.profileDir(record.name),
      open: this.deps.engine.hasSession(sessionId),
      sessionId,
    };
  }

  list(): ProfileSummary[] {
    return this.deps.storage.listProfiles().map((record) => this.summarize(record));
  }

  get(name: string): ProfileSummary {
    const normalized = validateProfileName(name);
    const record = this.deps.storage.getProfile(normalized);
    if (!record) throw new WebPilotError("NOT_FOUND", `Browser profile not found: ${name}`);
    return this.summarize(record);
  }

  create(input: {
    name: string;
    display_name?: string;
    description?: string;
    browser?: BrowserName;
  }): ProfileSummary {
    const name = validateProfileName(input.name);
    if (this.deps.storage.getProfile(name)) {
      throw new WebPilotError("CONFLICT", `Browser profile already exists: ${name}`);
    }
    const dir = this.profileDir(name);
    fs.mkdirSync(dir, { recursive: true });
    this.deps.storage.upsertProfile({
      name,
      displayName: input.display_name ?? name,
      description: input.description,
      browser: input.browser ?? this.deps.config.browser.name,
    });
    this.logger.info("Browser profile created", { name });
    return this.get(name);
  }

  async open(input: { name: string; headless?: boolean }): Promise<LaunchResult & { name: string }> {
    const profile = this.get(input.name);
    const sessionId = ProfileManager.sessionIdFor(profile.name);
    const result = await this.deps.engine.openPersistentSession({
      sessionId,
      userDataDir: this.profileDir(profile.name),
      browserName: profile.browser as BrowserName,
      headless: input.headless ?? false,
    });
    this.deps.storage.touchProfile(profile.name);
    this.logger.info("Browser profile opened", { name: profile.name, headless: result.headless });
    return { ...result, name: profile.name };
  }

  async close(input: { name: string }): Promise<{ name: string; closed: boolean }> {
    const name = validateProfileName(input.name);
    this.get(name);
    const result = await this.deps.engine.closeSession(ProfileManager.sessionIdFor(name));
    return { name, closed: result.closed };
  }

  async delete(input: { name: string; confirm: boolean }): Promise<{ name: string; deleted: boolean }> {
    if (input.confirm !== true) {
      throw new WebPilotError(
        "CONFIRMATION_REQUIRED",
        "Profile deletion requires explicit confirmation: pass confirm=true. This permanently removes the profile's local browser data.",
      );
    }
    const name = validateProfileName(input.name);
    this.get(name);
    await this.deps.engine.closeSession(ProfileManager.sessionIdFor(name));
    const dir = this.profileDir(name);
    const rootReal = fs.realpathSync.native(this.deps.config.paths.profiles);
    if (fs.existsSync(dir)) {
      const real = fs.realpathSync.native(dir);
      const relative = path.relative(rootReal, real);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new WebPilotError("PATH_BLOCKED", "Refusing to delete outside the profiles directory");
      }
      fs.rmSync(real, { recursive: true, force: true });
    }
    this.deps.storage.deleteProfile(name);
    this.logger.info("Browser profile deleted", { name });
    return { name, deleted: true };
  }
}
