import { existsSync } from "node:fs";
import path from "node:path";
import { Events, type Guild } from "discord.js";
import { z } from "zod";
import { createDiscordClient, registerGuildCommands } from "../bot/client.js";
import { runDoctor } from "../cli/doctor.js";
import { DEFAULT_FLEET_MANIFEST } from "../fleet/manifest.js";
import {
  type FleetPlanFetcher,
  runFleetPlan,
  runFleetValidate,
} from "../fleet/runner.js";
import { applyGuild, planGuild } from "../reconciler/engine.js";
import { exportGuildToBlueprint } from "../reconciler/exporter.js";
import { inspectGuild } from "../reconciler/inspector.js";
import type { GuildBlueprint } from "../schema/blueprint.js";
import { loadAndValidateBlueprint } from "../schema/validate.js";
import { defaultStatePath, loadGuildState } from "../state/store.js";

export interface McpToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  mutating: boolean;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
  handler: (
    args: Record<string, unknown>,
    ctx: McpToolRuntimeContext,
  ) => Promise<unknown>;
}

export type WithGuildFn = <T>(
  token: string,
  guildId: string,
  blueprint: GuildBlueprint | null,
  fn: (guild: Guild) => Promise<T>,
) => Promise<T>;

export interface McpToolRuntimeContext {
  defaultBlueprintPath: string;
  defaultFleetManifestPath: string;
  env: NodeJS.ProcessEnv;
  readOnly: boolean;
  withGuild: WithGuildFn;
  registerCommands: typeof registerGuildCommands;
  runDoctorFn: typeof runDoctor;
  fleetPlanFetcher?: FleetPlanFetcher;
}

export function createDefaultWithGuild(timeoutMs = 15_000): WithGuildFn {
  return async <T>(
    token: string,
    guildId: string,
    blueprint: GuildBlueprint | null,
    fn: (guild: Guild) => Promise<T>,
  ): Promise<T> => {
    const client = createDiscordClient(
      blueprint ??
        ({
          bot: { logging: { messageDelete: false, messageEdit: false } },
        } as GuildBlueprint),
      false,
    );
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out after ${timeoutMs}ms waiting for Discord Gateway`)),
          timeoutMs,
        );
        client.once(Events.ClientReady, () => {
          clearTimeout(timer);
          resolve();
        });
        client.once(Events.Error, (err) => {
          clearTimeout(timer);
          reject(err);
        });
        client.login(token).catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      const guild = await client.guilds.fetch(guildId);
      return await fn(guild);
    } finally {
      client.destroy();
    }
  };
}

export function createDefaultMcpContext(
  overrides: Partial<McpToolRuntimeContext> = {},
): McpToolRuntimeContext {
  const env = overrides.env ?? process.env;
  return {
    defaultBlueprintPath:
      overrides.defaultBlueprintPath ??
      env.ORDEREDBY_BLUEPRINT ??
      env.GUILD_BLUEPRINT ??
      "configs/example/blueprint.json",
    defaultFleetManifestPath:
      overrides.defaultFleetManifestPath ??
      env.ORDEREDBY_FLEET_MANIFEST ??
      DEFAULT_FLEET_MANIFEST,
    env,
    readOnly: overrides.readOnly ?? false,
    withGuild: overrides.withGuild ?? createDefaultWithGuild(),
    registerCommands: overrides.registerCommands ?? registerGuildCommands,
    runDoctorFn: overrides.runDoctorFn ?? runDoctor,
    fleetPlanFetcher: overrides.fleetPlanFetcher,
  };
}

export function redactSecrets(text: string, env: NodeJS.ProcessEnv): string {
  const token = env.DISCORD_TOKEN?.trim();
  if (token && token.length >= 8) {
    return text.split(token).join("[REDACTED]");
  }
  return text;
}

function resolveBlueprintPath(
  input: string | undefined,
  ctx: McpToolRuntimeContext,
): string {
  return input?.trim() || ctx.defaultBlueprintPath;
}

function resolveStatePath(
  input: string | undefined,
  guildId: string,
  env: NodeJS.ProcessEnv,
): string {
  if (input?.trim()) return path.resolve(input.trim());
  const envState = env.ORDEREDBY_STATE_FILE ?? env.GUILD_STATE_FILE;
  if (envState?.trim()) return path.resolve(envState.trim());
  return defaultStatePath(guildId);
}

function requireCredential(
  env: NodeJS.ProcessEnv,
  name: string,
  override?: string,
): string {
  const value = override?.trim() || env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing required Discord configuration: ${name} (configure in MCP server environment)`,
    );
  }
  return value;
}

function loadValidBlueprintOrThrow(blueprintPath: string): {
  blueprint: GuildBlueprint;
  baseDir: string;
} {
  const result = loadAndValidateBlueprint(blueprintPath);
  if (!result.ok || !result.blueprint) {
    const details = result.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
    throw new Error(`Blueprint validation failed (${blueprintPath}): ${details}`);
  }
  return { blueprint: result.blueprint, baseDir: result.baseDir };
}

const blueprintValidateArgs = z.object({
  blueprintPath: z.string().min(1).optional(),
});

const guildDoctorArgs = z.object({
  blueprintPath: z.string().min(1).optional(),
  guildId: z.string().min(1).optional(),
  statePath: z.string().min(1).optional(),
  offline: z.boolean().optional(),
});

const guildPlanArgs = z.object({
  blueprintPath: z.string().min(1).optional(),
  guildId: z.string().min(1).optional(),
  statePath: z.string().min(1).optional(),
  prune: z.boolean().optional(),
});

const guildInspectArgs = z.object({
  guildId: z.string().min(1).optional(),
  statePath: z.string().min(1).optional(),
  blueprintPath: z.string().min(1).optional(),
});

const guildExportArgs = z.object({
  guildId: z.string().min(1).optional(),
});

const guildApplyArgs = z.object({
  blueprintPath: z.string().min(1).optional(),
  guildId: z.string().min(1).optional(),
  statePath: z.string().min(1).optional(),
  prune: z.boolean().optional(),
  syncPanels: z.boolean().optional(),
  syncServerProfile: z.boolean().optional(),
  syncAutoMod: z.boolean().optional(),
  syncEmojis: z.boolean().optional(),
});

const commandsRegisterArgs = z.object({
  blueprintPath: z.string().min(1).optional(),
  guildId: z.string().min(1).optional(),
});

const fleetValidateArgs = z.object({
  manifestPath: z.string().min(1).optional(),
  only: z.array(z.string().min(1)).optional(),
});

const fleetPlanArgs = z.object({
  manifestPath: z.string().min(1).optional(),
  only: z.array(z.string().min(1)).optional(),
  prune: z.boolean().optional(),
});

export function buildMcpTools(): McpToolDefinition[] {
  return [
    {
      name: "blueprint_validate",
      description:
        "Validate an OrderedBy blueprint.json file offline (schema, cross-references, panel row limits, and local asset files). Requires no Discord credentials.",
      mutating: false,
      annotations: {
        title: "Validate Blueprint",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: "object",
        properties: {
          blueprintPath: {
            type: "string",
            description:
              "Path to blueprint.json (defaults to ORDEREDBY_BLUEPRINT or configs/example/blueprint.json).",
          },
        },
        additionalProperties: false,
      },
      async handler(rawArgs, ctx) {
        const args = blueprintValidateArgs.parse(rawArgs);
        const bpPath = resolveBlueprintPath(args.blueprintPath, ctx);
        const result = loadAndValidateBlueprint(bpPath);
        const channelCount = result.blueprint
          ? result.blueprint.categories.reduce((n, c) => n + c.channels.length, 0)
          : 0;
        return {
          ok: result.ok,
          path: path.resolve(bpPath),
          id: result.blueprint?.id ?? null,
          counts: result.blueprint
            ? {
                roles: result.blueprint.roles.length,
                categories: result.blueprint.categories.length,
                channels: channelCount,
                panels: result.blueprint.panels.length,
                autoMod: result.blueprint.autoMod.length,
                emojis: result.blueprint.emojis.length,
              }
            : null,
          errors: result.errors,
          warnings: result.warnings,
        };
      },
    },
    {
      name: "guild_doctor",
      description:
        "Run preflight diagnostics against a blueprint and target Discord guild (blueprint validity, env vars, Gateway + Server Members Intent, bot permissions, role hierarchy, Community Mode, Boost level, and state sync).",
      mutating: false,
      annotations: {
        title: "Guild Preflight Doctor",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        type: "object",
        properties: {
          blueprintPath: { type: "string", description: "Path to blueprint.json." },
          guildId: { type: "string", description: "Optional guild ID override." },
          statePath: { type: "string", description: "Optional state file path override." },
          offline: {
            type: "boolean",
            description: "If true, skip live Discord Gateway checks and validate locally only.",
          },
        },
        additionalProperties: false,
      },
      async handler(rawArgs, ctx) {
        const args = guildDoctorArgs.parse(rawArgs);
        return await ctx.runDoctorFn({
          blueprintPath: resolveBlueprintPath(args.blueprintPath, ctx),
          token: ctx.env.DISCORD_TOKEN,
          clientId: ctx.env.DISCORD_CLIENT_ID,
          guildId: args.guildId ?? ctx.env.DISCORD_GUILD_ID,
          statePath:
            args.statePath ?? ctx.env.ORDEREDBY_STATE_FILE ?? ctx.env.GUILD_STATE_FILE,
          offline: args.offline,
        });
      },
    },
    {
      name: "guild_plan",
      description:
        "Compute a dry-run Terraform-style reconciliation diff between a blueprint and the live Discord server without making any changes.",
      mutating: false,
      annotations: {
        title: "Plan Guild Reconciliation",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        type: "object",
        properties: {
          blueprintPath: { type: "string", description: "Path to blueprint.json." },
          guildId: { type: "string", description: "Optional guild ID override." },
          statePath: { type: "string", description: "Optional state file path override." },
          prune: {
            type: "boolean",
            description: "If true, include preview of deletions for tracked resources removed from blueprint.",
          },
        },
        additionalProperties: false,
      },
      async handler(rawArgs, ctx) {
        const args = guildPlanArgs.parse(rawArgs);
        const bpPath = resolveBlueprintPath(args.blueprintPath, ctx);
        const { blueprint, baseDir } = loadValidBlueprintOrThrow(bpPath);
        const token = requireCredential(ctx.env, "DISCORD_TOKEN");
        const guildId = requireCredential(ctx.env, "DISCORD_GUILD_ID", args.guildId);
        const statePath = resolveStatePath(args.statePath, guildId, ctx.env);
        const state = loadGuildState(statePath, guildId, blueprint.id);

        return await ctx.withGuild(token, guildId, blueprint, (guild) =>
          planGuild(guild, blueprint, state, {
            baseDir,
            prune: Boolean(args.prune),
          }),
        );
      },
    },
    {
      name: "guild_inspect",
      description:
        "Inspect live Discord server state (roles, hierarchy, categories, channels, AutoMod rules, emojis, Community/Boost status, and tracked panel mappings) without mutating anything.",
      mutating: false,
      annotations: {
        title: "Inspect Live Guild",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        type: "object",
        properties: {
          guildId: { type: "string", description: "Optional guild ID override." },
          statePath: { type: "string", description: "Optional state file path override." },
          blueprintPath: {
            type: "string",
            description: "Optional blueprint path used only to resolve blueprintId when loading state.",
          },
        },
        additionalProperties: false,
      },
      async handler(rawArgs, ctx) {
        const args = guildInspectArgs.parse(rawArgs);
        const token = requireCredential(ctx.env, "DISCORD_TOKEN");
        const guildId = requireCredential(ctx.env, "DISCORD_GUILD_ID", args.guildId);
        const statePath = resolveStatePath(args.statePath, guildId, ctx.env);
        const state = existsSync(statePath)
          ? loadGuildState(statePath, guildId, "inspect")
          : null;

        return await ctx.withGuild(token, guildId, null, (guild) =>
          inspectGuild(guild, state),
        );
      },
    },
    {
      name: "guild_export",
      description:
        "Export a live Discord server's roles, categories, channels, permissions, and server settings into a schema-valid OrderedBy blueprint JSON object.",
      mutating: false,
      annotations: {
        title: "Export Guild to Blueprint",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        type: "object",
        properties: {
          guildId: { type: "string", description: "Optional guild ID override." },
        },
        additionalProperties: false,
      },
      async handler(rawArgs, ctx) {
        const args = guildExportArgs.parse(rawArgs);
        const token = requireCredential(ctx.env, "DISCORD_TOKEN");
        const guildId = requireCredential(ctx.env, "DISCORD_GUILD_ID", args.guildId);

        return await ctx.withGuild(token, guildId, null, (guild) =>
          exportGuildToBlueprint(guild),
        );
      },
    },
    {
      name: "fleet_validate",
      description:
        "Validate all enabled blueprints declared in a multi-guild orderedby.fleet.json workspace manifest offline.",
      mutating: false,
      annotations: {
        title: "Validate Multi-Guild Fleet",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: "object",
        properties: {
          manifestPath: {
            type: "string",
            description: "Path to fleet manifest JSON (default: orderedby.fleet.json).",
          },
          only: {
            type: "array",
            items: { type: "string" },
            description: "Optional list of fleet guild keys to filter by.",
          },
        },
        additionalProperties: false,
      },
      async handler(rawArgs, ctx) {
        const args = fleetValidateArgs.parse(rawArgs);
        const manifestPath = args.manifestPath?.trim() || ctx.defaultFleetManifestPath;
        return runFleetValidate(manifestPath, { only: args.only, env: ctx.env });
      },
    },
    {
      name: "fleet_plan",
      description:
        "Run dry-run plan diffs across all enabled guilds in an orderedby.fleet.json workspace manifest.",
      mutating: false,
      annotations: {
        title: "Plan Multi-Guild Fleet",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        type: "object",
        properties: {
          manifestPath: {
            type: "string",
            description: "Path to fleet manifest JSON (default: orderedby.fleet.json).",
          },
          only: {
            type: "array",
            items: { type: "string" },
            description: "Optional list of fleet guild keys to filter by.",
          },
          prune: {
            type: "boolean",
            description: "Include tracked deletion preview across the fleet.",
          },
        },
        additionalProperties: false,
      },
      async handler(rawArgs, ctx) {
        const args = fleetPlanArgs.parse(rawArgs);
        const manifestPath = args.manifestPath?.trim() || ctx.defaultFleetManifestPath;
        return await runFleetPlan(manifestPath, {
          only: args.only,
          prune: Boolean(args.prune),
          env: ctx.env,
          planFetcher: ctx.fleetPlanFetcher,
        });
      },
    },
    {
      name: "guild_apply",
      description:
        "Reconcile the live Discord server to match the blueprint (roles, categories, channels, server profile, AutoMod, emojis, and managed panels). Always run guild_plan first. Non-destructive unless prune=true.",
      mutating: true,
      annotations: {
        title: "Apply Blueprint to Guild",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        type: "object",
        properties: {
          blueprintPath: { type: "string", description: "Path to blueprint.json." },
          guildId: { type: "string", description: "Optional guild ID override." },
          statePath: { type: "string", description: "Optional state file path override." },
          prune: {
            type: "boolean",
            description: "Opt-in deletion of state-tracked resources removed from blueprint (default: false).",
          },
          syncPanels: { type: "boolean", description: "Sync managed panels (default: true)." },
          syncServerProfile: {
            type: "boolean",
            description: "Sync server profile settings (default: true).",
          },
          syncAutoMod: { type: "boolean", description: "Sync AutoMod rules (default: true)." },
          syncEmojis: { type: "boolean", description: "Sync custom emojis (default: true)." },
        },
        additionalProperties: false,
      },
      async handler(rawArgs, ctx) {
        const args = guildApplyArgs.parse(rawArgs);
        const bpPath = resolveBlueprintPath(args.blueprintPath, ctx);
        const { blueprint, baseDir } = loadValidBlueprintOrThrow(bpPath);
        const token = requireCredential(ctx.env, "DISCORD_TOKEN");
        const guildId = requireCredential(ctx.env, "DISCORD_GUILD_ID", args.guildId);
        const statePath = resolveStatePath(args.statePath, guildId, ctx.env);
        const state = loadGuildState(statePath, guildId, blueprint.id);

        const report = await ctx.withGuild(token, guildId, blueprint, (guild) =>
          applyGuild(guild, blueprint, state, statePath, {
            baseDir,
            prune: Boolean(args.prune),
            syncPanels: args.syncPanels ?? true,
            syncServerProfile: args.syncServerProfile ?? true,
            syncAutoMod: args.syncAutoMod ?? true,
            syncEmojis: args.syncEmojis ?? true,
          }),
        );

        return {
          ok: report.errors.length === 0,
          guildId,
          statePath,
          appliedCount: report.applied.length,
          applied: report.applied,
          warnings: report.warnings,
          errors: report.errors,
          planSummary: report.plan.summary,
        };
      },
    },
    {
      name: "commands_register",
      description:
        "Register or update the guild's Discord slash commands derived from the blueprint.",
      mutating: true,
      annotations: {
        title: "Register Guild Slash Commands",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        type: "object",
        properties: {
          blueprintPath: { type: "string", description: "Path to blueprint.json." },
          guildId: { type: "string", description: "Optional guild ID override." },
        },
        additionalProperties: false,
      },
      async handler(rawArgs, ctx) {
        const args = commandsRegisterArgs.parse(rawArgs);
        const bpPath = resolveBlueprintPath(args.blueprintPath, ctx);
        const { blueprint } = loadValidBlueprintOrThrow(bpPath);
        const token = requireCredential(ctx.env, "DISCORD_TOKEN");
        const clientId = requireCredential(ctx.env, "DISCORD_CLIENT_ID");
        const guildId = requireCredential(ctx.env, "DISCORD_GUILD_ID", args.guildId);

        const registeredCount = await ctx.registerCommands(
          token,
          clientId,
          guildId,
          blueprint,
        );
        return {
          ok: true,
          guildId,
          blueprintId: blueprint.id,
          registeredCount,
        };
      },
    },
  ];
}
