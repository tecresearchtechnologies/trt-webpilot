import { z } from "zod";
import { WebPilotError } from "@trt-services/webpilot-shared";
import type { WebPilotRuntime } from "../context.js";
import { type RegisteredTool, defineTool } from "../registry.js";

const profileName = z
  .string()
  .min(1)
  .max(41)
  .describe("Profile name: 1-41 characters of letters, digits, hyphens or underscores");

export function createProfileTools(runtime: WebPilotRuntime): RegisteredTool[] {
  const tools: RegisteredTool[] = [];
  const tool = <S extends z.ZodType>(spec: Parameters<typeof defineTool<S>>[0]) => {
    tools.push(defineTool<S>(spec));
  };

  tool({
    name: "browser_profile_list",
    title: "List browser profiles",
    description:
      "List persistent, isolated browser profiles. Profiles are signed in manually by the user in a visible browser window; TRT WebPilot never asks for or stores website passwords, OTPs or cookies.",
    schema: z.object({}),
    risk: "read",
    readOnly: true,
    execute: async () => ({ data: { profiles: runtime.profiles.list() } }),
  });

  tool({
    name: "browser_profile_create",
    title: "Create browser profile",
    description: "Create a new empty persistent browser profile with its own isolated local browser storage.",
    schema: z.object({
      name: profileName,
      display_name: z.string().max(120).optional(),
      description: z.string().max(500).optional(),
      browser: z.enum(["chromium", "firefox", "webkit"]).optional(),
    }),
    risk: "read",
    readOnly: false,
    describe: (args) => `Create browser profile "${args.name}"`,
    execute: async (args) => ({
      data: runtime.profiles.create({
        name: args.name,
        display_name: args.display_name,
        description: args.description,
        browser: args.browser,
      }),
    }),
  });

  tool({
    name: "browser_profile_open",
    title: "Open browser profile",
    description:
      "Open a persistent profile in its own browser session. Unless headless is true, a visible browser window opens so the user can sign in manually (passwords, OTPs, consent). Signed-in sessions persist for later read-only reuse without exposing credentials to the agent.",
    schema: z.object({
      name: profileName,
      headless: z
        .boolean()
        .optional()
        .describe("Open without a visible window (default false for manual sign-in)"),
    }),
    risk: "navigate",
    openWorld: true,
    describe: (args) => `Open browser profile "${args.name}"`,
    execute: async (args) => ({
      data: await runtime.profiles.open({ name: args.name, headless: args.headless }),
    }),
  });

  tool({
    name: "browser_profile_close",
    title: "Close browser profile",
    description:
      "Close an open profile session. Its persistent data is kept in the isolated profile directory.",
    schema: z.object({ name: profileName }),
    risk: "read",
    readOnly: true,
    execute: async (args) => ({ data: await runtime.profiles.close({ name: args.name }) }),
  });

  tool({
    name: "browser_profile_delete",
    title: "Delete browser profile",
    description:
      "Permanently delete a profile and its local browser data. Requires confirm=true AND explicit human approval at permission level 5; this cannot be undone.",
    schema: z.object({
      name: profileName,
      confirm: z.literal(true).describe("Must be true to confirm permanent deletion"),
    }),
    risk: "destructive",
    destructive: true,
    readOnly: false,
    describe: (args) => `Permanently delete browser profile "${args.name}" and its local data`,
    execute: async (args) => {
      if (args.confirm !== true) {
        throw new WebPilotError("CONFIRMATION_REQUIRED", "Profile deletion requires confirm=true");
      }
      return { data: await runtime.profiles.delete({ name: args.name, confirm: args.confirm === true }) };
    },
  });

  return tools;
}
