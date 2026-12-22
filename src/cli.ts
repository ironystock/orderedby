#!/usr/bin/env node
import "dotenv/config";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Events, type Guild } from "discord.js";
import {
  createDiscordClient,
  registerGuildCommands,
  startBot,
  startFleetBot,
} from "./bot/client.js";
import { postAnnouncement } from "./cli/announce.js";
import {
  formatDoctorReport,
  runDoctor,
} from "./cli/doctor.js";
import {
  DEPLOY_TARGETS,
  type DeployTarget,
  INIT_TEMPLATES,
  type InitTemplate,
  formatInitResult,
  initProject,
} from "./cli/init.js";
import { DEFAULT_FLEET_MANIFEST, loadFleetManifest, resolveFleetGuild } from "./fleet/manifest.js";
import {
  formatFleetDoctorReport,
  formatFleetPlanReport,
  formatFleetValidateReport,
  runFleetDoctor,
  runFleetPlan,
  runFleetValidate,
} from "./fleet/runner.js";
import { OrderedByMcpServer } from "./mcp/server.js";
import { applyGuild, planGuild } from "./reconciler/engine.js";
import { exportGuildToBlueprint, exportGuildWithState } from "./reconciler/exporter.js";
import { formatPlan } from "./reconciler/helpers.js";
import { formatGuildInspection, inspectGuild } from "./reconciler/inspector.js";
import type { GuildBlueprint } from "./schema/blueprint.js";
import { loadAndValidateBlueprint } from "./schema/validate.js";
import { createStateBackend } from "./state/backend.js";
import { defaultStatePath, loadGuildState, saveGuildState } from "./state/store.js";

const DEFAULT_BLUEPRINT = "configs/example/blueprint.json";

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const BOOLEAN_FLAGS = new Set([
  "help",
  "json",
  "all",
  "prune",
  "no-panels",
  "no-profile",
  "no-automod",
  "no-emojis",
  "sync-commands",
  "force",
  "offline",
  "read-only",
  "exit-code",
  "write-state",
  "publish",
]);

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
        const flagName = arg.slice(2);
        const next = argv[i + 1];
        if (!BOOLEAN_FLAGS.has(flagName) && next && !next.startsWith("--")) {
          flags[flagName] = next;
          i++;
        } else {
          flags[flagName] = true;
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
  orderedby <command> [path] [options]

Commands:
  init [dir]                 Scaffold a project-local discord/ folder (blueprint + deploy config)
  validate [path]            Validate a blueprint JSON file offline (no Discord token needed)
  doctor [path]              Preflight check: blueprint, token, intents, hierarchy, Community, Boost & state
  inspect                    Inspect live Discord server roles, channels, AutoMod, emojis & tracked panels
  plan [path]                Dry-run diff of blueprint against the live Discord server
  apply [path]               Reconcile roles, channels, profile, AutoMod, emojis, and panels
  export [--out <file>]      Export a live Discord server into a blueprint JSON file (--write-state to adopt)
  announce [path]            Post a branded announcement embed from CLI/CI (--title, --message)
  fleet <subcmd> [manifest]  Run validate, doctor, or plan across multiple guilds (orderedby.fleet.json)
  mcp                        Start the local stdio MCP server for agent/desktop clients
  register-commands [path]   Register slash commands for the target guild
  bot [path]                 Run the live management bot (slash commands, panels, logging)

Options:
  --target <target>          (init) Deploy target: ${DEPLOY_TARGETS.join("|")} (default: fly)
  --template <tpl>           (init) Starter blueprint: ${INIT_TEMPLATES.join("|")} (default: minimal)
  --name <serverName>        (init) Customize brand/server name and blueprint id
  --app <appName>            (init) Customize app/service name in deploy config
  --force                    (init) Overwrite existing files in target directory
  --offline                  (doctor, fleet doctor) Run offline checks without connecting to Discord
  --only <k1,k2>             (fleet) Comma-separated fleet guild keys to include
  --read-only                (mcp) Expose only read-only MCP tools (disable guild_apply & commands_register)
  --blueprint <path>         (mcp) Default blueprint path for MCP tool calls
  --fleet <path>             (mcp, bot) Fleet manifest path (for multi-guild single-process bot or MCP default)
  --guild <id>               Override DISCORD_GUILD_ID
  --state <path>             Override local state file path (default: state/<guildId>.json)
  --state-uri <uri>          Remote or local state URI (e.g. s3://bucket/prefix/guild.json)
  --prune                    Include deletion of tracked resources removed from blueprint
  --exit-code                (plan, fleet plan) Exit 0 when clean, 2 when drift is detected, 1 on error
  --write-state              (export) Also write a matching state/<guildId>.json to adopt the live server
  --title <text>             (announce) Announcement headline
  --message <text>           (announce) Announcement body (supports \\n and template tokens)
  --channel <keyOrId>        (announce) Target channel key, name, or snowflake ID
  --ping <roleKeyOrId>       (announce) Optional role key, name, or snowflake ID to mention
  --url <url>                (announce) Optional call-to-action link button URL
  --publish                  (announce) Crosspost when posting to an Announcement channel
  --all                      (plan) Show unchanged resources too
  --json                     (init, validate, doctor, inspect, plan, fleet) Emit machine-readable JSON output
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
  ORDEREDBY_FLEET_MANIFEST   Default fleet manifest path (default: ${DEFAULT_FLEET_MANIFEST})
  ORDEREDBY_STATE_FILE       Optional local state file path override (default: state/<guildId>.json)
  ORDEREDBY_STATE_URI        Optional remote/local state URI (e.g. s3://bucket/path/state.json)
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

  if (parsed.command === "init") {
    const targetDir =
      (typeof parsed.flags.dir === "string" ? parsed.flags.dir : undefined) ??
      parsed.positionals[0] ??
      "discord";
    const template = (
      typeof parsed.flags.template === "string" ? parsed.flags.template : "minimal"
    ) as InitTemplate;
    const deployTarget = (
      typeof parsed.flags.target === "string" ? parsed.flags.target : "fly"
    ) as DeployTarget;

    const result = initProject({
      targetDir,
      template,
      deployTarget,
      name: typeof parsed.flags.name === "string" ? parsed.flags.name : undefined,
      appName: typeof parsed.flags.app === "string" ? parsed.flags.app : undefined,
      force: Boolean(parsed.flags.force),
    });

    if (parsed.flags.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatInitResult(result));
    }
    return;
  }

  if (parsed.command === "doctor") {
    const bpPath = resolveBlueprintPath(parsed);
    const guildId =
      typeof parsed.flags.guild === "string"
        ? parsed.flags.guild
        : process.env.DISCORD_GUILD_ID;
    const statePath =
      typeof parsed.flags.state === "string"
        ? parsed.flags.state
        : (process.env.ORDEREDBY_STATE_FILE ?? process.env.GUILD_STATE_FILE);

    const report = await runDoctor({
      blueprintPath: bpPath,
      token: process.env.DISCORD_TOKEN,
      clientId: process.env.DISCORD_CLIENT_ID,
      guildId,
      statePath,
      offline: Boolean(parsed.flags.offline),
    });

    if (parsed.flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatDoctorReport(report));
    }
    if (!report.ok) process.exit(1);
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

  if (parsed.command === "mcp") {
    const server = new OrderedByMcpServer({
      readOnly: Boolean(parsed.flags["read-only"]),
      defaultBlueprintPath:
        typeof parsed.flags.blueprint === "string"
          ? parsed.flags.blueprint
          : undefined,
      defaultFleetManifestPath:
        typeof parsed.flags.fleet === "string"
          ? parsed.flags.fleet
          : undefined,
    });
    await server.serveStdio();
    return;
  }

  if (parsed.command === "fleet") {
    const subcommand = parsed.positionals[0] ?? "validate";
    const manifestPath =
      parsed.positionals[1] ??
      process.env.ORDEREDBY_FLEET_MANIFEST ??
      DEFAULT_FLEET_MANIFEST;
    const only =
      typeof parsed.flags.only === "string"
        ? parsed.flags.only
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;

    if (subcommand === "validate") {
      const report = runFleetValidate(manifestPath, { only });
      if (parsed.flags.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatFleetValidateReport(report));
      }
      if (!report.ok) process.exit(1);
      return;
    }

    if (subcommand === "doctor") {
      const report = await runFleetDoctor(manifestPath, {
        only,
        offline: Boolean(parsed.flags.offline),
      });
      if (parsed.flags.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatFleetDoctorReport(report));
      }
      if (!report.ok) process.exit(1);
      return;
    }

    if (subcommand === "plan") {
      const report = await runFleetPlan(manifestPath, {
        only,
        prune: Boolean(parsed.flags.prune),
      });
      if (parsed.flags.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatFleetPlanReport(report));
      }
      if (!report.ok) process.exit(1);
      if (
        parsed.flags["exit-code"] &&
        report.summary.totalCreate + report.summary.totalUpdate + report.summary.totalDelete > 0
      ) {
        process.exit(2);
      }
      return;
    }

    throw new Error(
      `Unknown fleet subcommand "${subcommand}". Expected: validate, doctor, or plan.`,
    );
  }

  if (parsed.command === "inspect") {
    const token = requireEnv("DISCORD_TOKEN");
    const guildId = requireEnv("DISCORD_GUILD_ID", parsed.flags.guild);
    const statePath =
      typeof parsed.flags.state === "string"
        ? path.resolve(parsed.flags.state)
        : (process.env.ORDEREDBY_STATE_FILE ?? process.env.GUILD_STATE_FILE)
          ? path.resolve((process.env.ORDEREDBY_STATE_FILE ?? process.env.GUILD_STATE_FILE)!)
          : defaultStatePath(guildId);
    const state = existsSync(statePath)
      ? loadGuildState(statePath, guildId, "inspect")
      : null;

    const snapshot = await withGuild(token, guildId, null, (guild) =>
      inspectGuild(guild, state),
    );
    if (parsed.flags.json) {
      console.log(JSON.stringify(snapshot, null, 2));
    } else {
      console.log(formatGuildInspection(snapshot));
    }
    return;
  }

  if (parsed.command === "export") {
    const token = requireEnv("DISCORD_TOKEN");
    const guildId = requireEnv("DISCORD_GUILD_ID", parsed.flags.guild);
    const outPath =
      typeof parsed.flags.out === "string"
        ? parsed.flags.out
        : `configs/exported-${guildId}.json`;

    const absOut = path.resolve(outPath);
    if (parsed.flags["write-state"]) {
      const { blueprint: exported, state: exportedState } = await withGuild(
        token,
        guildId,
        null,
        (guild) => exportGuildWithState(guild),
      );
      writeFileSync(absOut, `${JSON.stringify(exported, null, 2)}\n`, "utf8");
      const statePath =
        typeof parsed.flags.state === "string"
          ? path.resolve(parsed.flags.state)
          : (process.env.ORDEREDBY_STATE_FILE ?? process.env.GUILD_STATE_FILE)
            ? path.resolve((process.env.ORDEREDBY_STATE_FILE ?? process.env.GUILD_STATE_FILE)!)
            : defaultStatePath(guildId);
      saveGuildState(statePath, exportedState);
      console.log(
        `Exported guild "${exported.server.name}" (${guildId}) to ${absOut} and saved adoption state to ${statePath}`,
      );
      return;
    }

    const exported = await withGuild(token, guildId, null, (guild) =>
      exportGuildToBlueprint(guild),
    );
    writeFileSync(absOut, `${JSON.stringify(exported, null, 2)}\n`, "utf8");
    console.log(`Exported guild "${exported.server.name}" (${guildId}) to ${absOut}`);
    return;
  }

  if (parsed.command === "bot" && parsed.flags.fleet) {
    const manifestPath =
      typeof parsed.flags.fleet === "string"
        ? parsed.flags.fleet
        : process.env.ORDEREDBY_FLEET_MANIFEST ?? DEFAULT_FLEET_MANIFEST;
    const only =
      typeof parsed.flags.only === "string"
        ? parsed.flags.only
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
    const onlySet = only && only.length > 0 ? new Set(only) : null;

    const loaded = loadFleetManifest(manifestPath);
    const runtimes = [];
    let sharedToken: string | undefined;

    for (const entry of loaded.manifest.guilds) {
      if (!entry.enabled || (onlySet && !onlySet.has(entry.key))) continue;
      const resolved = resolveFleetGuild(entry, loaded.baseDir);
      if (!resolved.token) {
        throw new Error(`Missing bot token for fleet guild "${resolved.key}"`);
      }
      if (!resolved.guildId) {
        throw new Error(`Missing guildId for fleet guild "${resolved.key}"`);
      }
      if (!sharedToken) {
        sharedToken = resolved.token;
      } else if (sharedToken !== resolved.token) {
        throw new Error(
          `Single-process fleet bot requires all selected guilds to share one DISCORD_TOKEN (mismatch on "${resolved.key}").`,
        );
      }
      const { blueprint: gBlueprint, baseDir: gBaseDir } = loadBlueprintOrExit(
        resolved.blueprintPath,
      );
      const gStatePath = resolved.statePath ?? defaultStatePath(resolved.guildId);
      const gState = loadGuildState(gStatePath, resolved.guildId, gBlueprint.id);
      runtimes.push({
        guildId: resolved.guildId,
        clientId: resolved.clientId,
        ctx: {
          blueprint: gBlueprint,
          baseDir: gBaseDir,
          state: gState,
          statePath: gStatePath,
        },
      });
    }

    if (!sharedToken || runtimes.length === 0) {
      throw new Error(`No enabled guilds selected in fleet manifest ${manifestPath}`);
    }

    await startFleetBot(
      sharedToken,
      loaded.manifest.name,
      runtimes,
      Boolean(parsed.flags["sync-commands"]),
    );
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

  const stateUri =
    typeof parsed.flags["state-uri"] === "string"
      ? parsed.flags["state-uri"]
      : process.env.ORDEREDBY_STATE_URI;
  const remoteBackend =
    stateUri && stateUri.startsWith("s3://") ? createStateBackend(stateUri) : null;

  const state = remoteBackend
    ? (await remoteBackend.load(guildId, blueprint.id)).state
    : loadGuildState(statePath, guildId, blueprint.id);
  if (remoteBackend) {
    saveGuildState(statePath, state);
  }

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
    if (
      parsed.flags["exit-code"] &&
      plan.summary.create + plan.summary.update + plan.summary.delete > 0
    ) {
      process.exit(2);
    }
    return;
  }

  if (parsed.command === "announce") {
    const title = typeof parsed.flags.title === "string" ? parsed.flags.title : "";
    const message = typeof parsed.flags.message === "string" ? parsed.flags.message : "";
    if (!title || !message) {
      throw new Error("`announce` requires --title <headline> and --message <body>");
    }
    const result = await withGuild(token, guildId, blueprint, (guild) =>
      postAnnouncement(guild, blueprint, state, {
        title,
        message,
        channelKeyOrId:
          typeof parsed.flags.channel === "string" ? parsed.flags.channel : undefined,
        pingRoleKeyOrId:
          typeof parsed.flags.ping === "string" ? parsed.flags.ping : undefined,
        url: typeof parsed.flags.url === "string" ? parsed.flags.url : undefined,
        urlLabel:
          typeof parsed.flags["url-label"] === "string"
            ? parsed.flags["url-label"]
            : undefined,
        publish: Boolean(parsed.flags.publish),
      }),
    );
    if (parsed.flags.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Posted announcement in #${result.channelName} (${result.messageUrl})${result.crossposted ? " [crossposted]" : ""}`,
      );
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

    if (remoteBackend) {
      await remoteBackend.save(state);
    }

    console.log(
      `Applied ${report.applied.length} change(s) to guild ${guildId} (state saved to ${remoteBackend ? remoteBackend.uri : statePath})`,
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
