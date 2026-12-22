#!/usr/bin/env node
import "dotenv/config";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { Events, type Guild } from "discord.js";
import {
  createDiscordClient,
  registerGuildCommands,
  startBot,
} from "./bot/client.js";
import { applyGuild, planGuild } from "./reconciler/engine.js";
import { exportGuildToBlueprint } from "./reconciler/exporter.js";
import { formatPlan } from "./reconciler/helpers.js";
import type { GuildBlueprint } from "./schema/blueprint.js";
import { loadAndValidateBlueprint } from "./schema/validate.js";
import { defaultStatePath, loadGuildState } from "./state/store.js";

const DEFAULT_BLUEPRINT = "configs/example/blueprint.json";

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const command = argv[0] ?? "help";
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith("--")) {
          flags[arg.slice(2)] = next;
          i++;
        } else {
          flags[arg.slice(2)] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { command, positionals, flags };
}

function printHelp(): void {
  console.log(`
OrderedBy — Declarative Discord server scaffolder, reconciler & management bot

Usage:
  orderedby <command> [blueprintPath] [options]

Commands:
  validate [path]            Validate a blueprint JSON file offline (no Discord token needed)
  plan [path]                Dry-run diff of blueprint against the live Discord server
  apply [path]               Reconcile roles, channels, profile, AutoMod, emojis, and panels
  export [--out <file>]      Export a live Discord server into a blueprint JSON file
  register-commands [path]   Register slash commands for the target guild
  bot [path]                 Run the live management bot (slash commands, panels, logging)

Options:
  --guild <id>               Override DISCORD_GUILD_ID
  --state <path>             Override state file path (default: state/<guildId>.json)
  --prune                    Include deletion of tracked resources removed from blueprint
  --all                      (plan) Show unchanged resources too
  --json                     (validate, plan) Emit machine-readable JSON output
  --no-panels                (apply) Skip posting/updating managed message panels
  --no-profile               (apply) Skip server profile updates
  --no-automod               (apply) Skip AutoMod rules
  --no-emojis                (apply) Skip custom emoji uploads
  --sync-commands            (bot) Also re-register slash commands on startup
  --out <path>               (export) Output path for exported blueprint JSON

Environment (.env):
  DISCORD_TOKEN              Bot token
  DISCORD_CLIENT_ID          Application Client ID (for slash commands)
  DISCORD_GUILD_ID           Target Discord Server ID
  ORDEREDBY_BLUEPRINT        Default blueprint path (default: ${DEFAULT_BLUEPRINT})
  ORDEREDBY_STATE_FILE       Optional state file path override (default: state/<guildId>.json)
`.trim());
}

function requireEnv(name: string, override?: string | boolean): string {
  const value = typeof override === "string" ? override : process.env[name];
  if (!value) {
    throw new Error(`Missing required configuration: ${name} (set in .env or via CLI flag)`);
  }
  return value;
}

function resolveBlueprintPath(parsed: ParsedArgs): string {
  return (
    parsed.positionals[0] ??
    process.env.ORDEREDBY_BLUEPRINT ??
    process.env.GUILD_BLUEPRINT ??
    DEFAULT_BLUEPRINT
  );
}

function loadBlueprintOrExit(blueprintPath: string): {
  blueprint: GuildBlueprint;
  baseDir: string;
} {
  const result = loadAndValidateBlueprint(blueprintPath);
  for (const warn of result.warnings) {
    console.warn(`! [warn] ${warn.path}: ${warn.message}`);
  }
  if (!result.ok || !result.blueprint) {
    console.error(`Blueprint validation failed (${blueprintPath}):`);
    for (const err of result.errors) {
      console.error(`  x ${err.path}: ${err.message}`);
    }
    process.exit(1);
  }
  return { blueprint: result.blueprint, baseDir: result.baseDir };
}

async function withGuild<T>(
  token: string,
  guildId: string,
  blueprint: GuildBlueprint | null,
  fn: (guild: Guild) => Promise<T>,
): Promise<T> {
  const client = createDiscordClient(
    blueprint ??
      ({
        bot: { logging: { messageDelete: false, messageEdit: false } },
      } as GuildBlueprint),
    false,
  );

  try {
    await new Promise<void>((resolve, reject) => {
      client.once(Events.ClientReady, () => resolve());
      client.once(Events.Error, (err) => reject(err));
      client.login(token).catch(reject);
    });
    const guild = await client.guilds.fetch(guildId);
    return await fn(guild);
  } finally {
    client.destroy();
  }
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed.command === "help" || parsed.flags.help) {
    printHelp();
    return;
  }

  if (parsed.command === "validate") {
    const bpPath = resolveBlueprintPath(parsed);
    const result = loadAndValidateBlueprint(bpPath);
    if (parsed.flags.json) {
      const channelCount = result.blueprint
        ? result.blueprint.categories.reduce((n, c) => n + c.channels.length, 0)
        : 0;
      console.log(
        JSON.stringify(
          {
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
          },
          null,
          2,
        ),
      );
      if (!result.ok) process.exit(1);
      return;
    }

    for (const warn of result.warnings) {
      console.warn(`! [warn] ${warn.path}: ${warn.message}`);
    }
    if (!result.ok || !result.blueprint) {
      console.error(`Blueprint validation failed (${bpPath}):`);
      for (const err of result.errors) {
        console.error(`  x ${err.path}: ${err.message}`);
      }
      process.exit(1);
    }
    const { blueprint } = result;
    const channelCount = blueprint.categories.reduce((n, c) => n + c.channels.length, 0);
    console.log(`Blueprint OK: "${blueprint.id}" (${path.resolve(bpPath)})`);
    console.log(
      `  Server: ${blueprint.server.name} | Roles: ${blueprint.roles.length} | Categories: ${blueprint.categories.length} | Channels: ${channelCount} | Panels: ${blueprint.panels.length} | AutoMod: ${blueprint.autoMod.length} | Emojis: ${blueprint.emojis.length}`,
    );
    return;
  }

  if (parsed.command === "export") {
    const token = requireEnv("DISCORD_TOKEN");
    const guildId = requireEnv("DISCORD_GUILD_ID", parsed.flags.guild);
    const outPath =
      typeof parsed.flags.out === "string"
        ? parsed.flags.out
        : `configs/exported-${guildId}.json`;

    const exported = await withGuild(token, guildId, null, (guild) =>
      exportGuildToBlueprint(guild),
    );
    const absOut = path.resolve(outPath);
    writeFileSync(absOut, `${JSON.stringify(exported, null, 2)}\n`, "utf8");
    console.log(`Exported guild "${exported.server.name}" (${guildId}) to ${absOut}`);
    return;
  }

  const bpPath = resolveBlueprintPath(parsed);
  const { blueprint, baseDir } = loadBlueprintOrExit(bpPath);

  if (parsed.command === "register-commands") {
    const token = requireEnv("DISCORD_TOKEN");
    const clientId = requireEnv("DISCORD_CLIENT_ID");
    const guildId = requireEnv("DISCORD_GUILD_ID", parsed.flags.guild);
    const count = await registerGuildCommands(token, clientId, guildId, blueprint);
    console.log(`Registered ${count} slash command(s) for guild ${guildId}`);
    return;
  }

  const token = requireEnv("DISCORD_TOKEN");
  const guildId = requireEnv("DISCORD_GUILD_ID", parsed.flags.guild);
  const statePath =
    typeof parsed.flags.state === "string"
      ? path.resolve(parsed.flags.state)
      : (process.env.ORDEREDBY_STATE_FILE ?? process.env.GUILD_STATE_FILE)
        ? path.resolve((process.env.ORDEREDBY_STATE_FILE ?? process.env.GUILD_STATE_FILE)!)
        : defaultStatePath(guildId);
  const state = loadGuildState(statePath, guildId, blueprint.id);

  if (parsed.command === "plan") {
    const plan = await withGuild(token, guildId, blueprint, (guild) =>
      planGuild(guild, blueprint, state, {
        baseDir,
        prune: Boolean(parsed.flags.prune),
      }),
    );
    if (parsed.flags.json) {
      console.log(JSON.stringify(plan, null, 2));
    } else {
      console.log(formatPlan(plan, Boolean(parsed.flags.all)));
    }
    return;
  }

  if (parsed.command === "apply") {
    const report = await withGuild(token, guildId, blueprint, (guild) =>
      applyGuild(guild, blueprint, state, statePath, {
        baseDir,
        prune: Boolean(parsed.flags.prune),
        syncPanels: !parsed.flags["no-panels"],
        syncServerProfile: !parsed.flags["no-profile"],
        syncAutoMod: !parsed.flags["no-automod"],
        syncEmojis: !parsed.flags["no-emojis"],
      }),
    );

    console.log(
      `Applied ${report.applied.length} change(s) to guild ${guildId} (state saved to ${statePath})`,
    );
    for (const line of report.applied) console.log(`  ${line}`);
    for (const warn of report.warnings) console.warn(`  ! ${warn}`);
    for (const err of report.errors) console.error(`  x ${err}`);
    if (report.errors.length > 0) process.exit(1);
    return;
  }

  if (parsed.command === "bot") {
    const clientId = process.env.DISCORD_CLIENT_ID;
    await startBot(
      token,
      clientId,
      guildId,
      { blueprint, baseDir, state, statePath },
      Boolean(parsed.flags["sync-commands"]),
    );
    return;
  }

  console.error(`Unknown command: ${parsed.command}`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
