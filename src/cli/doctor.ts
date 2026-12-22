import { existsSync } from "node:fs";
import path from "node:path";
import {
  ChannelType,
  Events,
  type Guild,
  PermissionsBitField,
} from "discord.js";
import { createDiscordClient } from "../bot/client.js";
import { normalizeChannelName } from "../reconciler/helpers.js";
import type { GuildBlueprint } from "../schema/blueprint.js";
import { loadAndValidateBlueprint } from "../schema/validate.js";
import { type GuildState, defaultStatePath, loadGuildState } from "../state/store.js";

export type CheckStatus = "pass" | "warn" | "fail" | "skip";

export interface DoctorCheck {
  id: string;
  title: string;
  status: CheckStatus;
  message: string;
  remediation?: string;
  details?: Record<string, unknown>;
}

export interface DoctorSummary {
  pass: number;
  warn: number;
  fail: number;
  skip: number;
}

export interface DoctorReport {
  ok: boolean;
  blueprintPath: string;
  guildId: string | null;
  statePath: string | null;
  offline: boolean;
  summary: DoctorSummary;
  checks: DoctorCheck[];
}

export interface DiagnoseGuildOptions {
  statePath: string;
  stateExists: boolean;
  state: GuildState | null;
  stateError?: string;
}

export interface RunDoctorOptions {
  blueprintPath: string;
  token?: string;
  clientId?: string;
  guildId?: string;
  statePath?: string;
  offline?: boolean;
  timeoutMs?: number;
}

export function summarizeChecks(checks: DoctorCheck[]): DoctorSummary {
  const summary: DoctorSummary = { pass: 0, warn: 0, fail: 0, skip: 0 };
  for (const check of checks) {
    summary[check.status] += 1;
  }
  return summary;
}

export function classifyLoginError(
  err: unknown,
  blueprint?: GuildBlueprint,
): { message: string; remediation: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code)
      : "";

  if (code === "4014" || /disallowed intent/i.test(rawMessage)) {
    const needsMsgContent = Boolean(
      blueprint?.bot.logging.messageDelete || blueprint?.bot.logging.messageEdit,
    );
    const intentsNeeded = needsMsgContent
      ? "Server Members Intent and Message Content Intent"
      : "Server Members Intent";
    return {
      message: `Discord rejected gateway intents (${rawMessage})`,
      remediation: `In the Discord Developer Portal -> Bot, enable ${intentsNeeded} and save changes.`,
    };
  }

  if (code === "TokenInvalid" || /invalid token/i.test(rawMessage)) {
    return {
      message: "Discord rejected DISCORD_TOKEN as invalid.",
      remediation:
        "Verify DISCORD_TOKEN in .env or reset the bot token in Discord Developer Portal -> Bot.",
    };
  }

  return {
    message: `Failed to connect to Discord Gateway: ${rawMessage}`,
    remediation: "Check network connectivity, DISCORD_TOKEN, and Discord API status.",
  };
}

export async function diagnoseGuild(
  guild: Guild,
  blueprint: GuildBlueprint,
  options: DiagnoseGuildOptions,
): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];

  await Promise.all([
    guild.roles.fetch(),
    guild.channels.fetch(),
    guild.emojis.fetch().catch(() => null),
    guild.autoModerationRules.fetch().catch(() => null),
  ]);

  const botMember = await guild.members.fetchMe();

  // 1. Bot permissions
  const perms = botMember.permissions;
  const hasAdmin = Boolean(perms?.has(PermissionsBitField.Flags.Administrator));
  if (hasAdmin) {
    checks.push({
      id: "bot_permissions",
      title: "Bot Permissions",
      status: "pass",
      message: "Bot has Administrator permission in the target guild.",
    });
  } else {
    const requiredPerms: Array<{ name: string; flag: bigint }> = [
      { name: "ManageRoles", flag: PermissionsBitField.Flags.ManageRoles },
      { name: "ManageChannels", flag: PermissionsBitField.Flags.ManageChannels },
      { name: "ManageGuild", flag: PermissionsBitField.Flags.ManageGuild },
      { name: "ManageMessages", flag: PermissionsBitField.Flags.ManageMessages },
      { name: "ModerateMembers", flag: PermissionsBitField.Flags.ModerateMembers },
    ];
    const missing = requiredPerms
      .filter((p) => !perms?.has(p.flag))
      .map((p) => p.name);

    if (
      missing.includes("ManageRoles") ||
      missing.includes("ManageChannels") ||
      missing.includes("ManageGuild")
    ) {
      checks.push({
        id: "bot_permissions",
        title: "Bot Permissions",
        status: "fail",
        message: `Bot lacks Administrator and is missing core permissions: ${missing.join(", ")}.`,
        remediation:
          "Re-invite the bot via OAuth2 URL Generator with bot + applications.commands scopes and Administrator permission (or grant the missing permissions).",
        details: { missing },
      });
    } else {
      checks.push({
        id: "bot_permissions",
        title: "Bot Permissions",
        status: "warn",
        message:
          missing.length > 0
            ? `Bot does not have Administrator (missing: ${missing.join(", ")}). Some reconciliation or moderation features may fail.`
            : "Bot does not have Administrator, though core management permissions are present.",
        remediation:
          "Granting Administrator to the bot role is recommended for full blueprint reconciliation.",
        details: { missing },
      });
    }
  }

  // 2. Role hierarchy
  const botHighest = botMember.roles.highest;
  const blockedRoles: string[] = [];
  const matchedRoleCount = { total: 0 };

  for (const roleSpec of blueprint.roles) {
    const mappedId = options.state?.roles[roleSpec.key];
    const existing =
      (mappedId ? guild.roles.cache.get(mappedId) : undefined) ??
      guild.roles.cache.find(
        (r) =>
          !r.managed &&
          r.id !== guild.id &&
          r.name.toLowerCase() === roleSpec.name.toLowerCase(),
      );
    if (existing) {
      matchedRoleCount.total += 1;
      if (!existing.editable || existing.position >= botHighest.position) {
        blockedRoles.push(`${existing.name} (pos ${existing.position})`);
      }
    }
  }

  if (blockedRoles.length > 0) {
    checks.push({
      id: "role_hierarchy",
      title: "Role Hierarchy",
      status: "fail",
      message: `Bot's highest role "${botHighest.name}" (pos ${botHighest.position}) is at or below managed blueprint role(s): ${blockedRoles.join(", ")}.`,
      remediation:
        "In Discord Server Settings -> Roles, drag the bot's role above every role OrderedBy will manage, reorder, or assign.",
      details: {
        botRole: botHighest.name,
        botPosition: botHighest.position,
        blockedRoles,
      },
    });
  } else {
    const higherCustomRoles = [...guild.roles.cache.values()]
      .filter(
        (r) =>
          !r.managed &&
          r.id !== guild.id &&
          r.position >= botHighest.position,
      )
      .map((r) => `${r.name} (pos ${r.position})`);

    if (matchedRoleCount.total === 0 && higherCustomRoles.length > 0) {
      checks.push({
        id: "role_hierarchy",
        title: "Role Hierarchy",
        status: "warn",
        message: `Bot's highest role "${botHighest.name}" (pos ${botHighest.position}) sits below ${higherCustomRoles.length} existing custom role(s): ${higherCustomRoles.join(", ")}.`,
        remediation:
          "Drag the bot's role to the top of Server Settings -> Roles before running apply so newly created roles can be ordered cleanly.",
        details: {
          botRole: botHighest.name,
          botPosition: botHighest.position,
          higherCustomRoles,
        },
      });
    } else {
      checks.push({
        id: "role_hierarchy",
        title: "Role Hierarchy",
        status: "pass",
        message: `Bot's highest role "${botHighest.name}" (pos ${botHighest.position}) is above all managed blueprint roles.`,
        details: {
          botRole: botHighest.name,
          botPosition: botHighest.position,
        },
      });
    }
  }

  // 3. Community mode
  const hasCommunity = guild.features.includes("COMMUNITY");
  const communityChannels = blueprint.categories.flatMap((cat) =>
    cat.channels
      .filter((ch) => ch.type === "announcement" || ch.type === "forum" || ch.type === "stage")
      .map((ch) => `#${ch.name} (${ch.type})`),
  );
  const communityFeaturesUsed: string[] = [...communityChannels];
  if (blueprint.server.rulesChannelKey) communityFeaturesUsed.push("rulesChannelKey");
  if (blueprint.server.publicUpdatesChannelKey) {
    communityFeaturesUsed.push("publicUpdatesChannelKey");
  }
  if (blueprint.server.description) communityFeaturesUsed.push("server.description");
  if (blueprint.server.welcomeScreen) communityFeaturesUsed.push("server.welcomeScreen");
  if (blueprint.server.onboarding) communityFeaturesUsed.push("server.onboarding");

  if (hasCommunity) {
    checks.push({
      id: "community_mode",
      title: "Community Mode",
      status: "pass",
      message: "Community Mode is enabled (Announcement, Forum, and Community settings supported natively).",
    });
  } else if (communityFeaturesUsed.length > 0) {
    checks.push({
      id: "community_mode",
      title: "Community Mode",
      status: "warn",
      message: `Community Mode is disabled; blueprint uses ${communityFeaturesUsed.join(", ")}. Announcement/Forum channels will fall back to standard text channels.`,
      remediation:
        "Enable Community in Discord Server Settings -> Enable Community before running apply for native Announcement and Forum channels.",
      details: { affected: communityFeaturesUsed },
    });
  } else {
    checks.push({
      id: "community_mode",
      title: "Community Mode",
      status: "pass",
      message: "Community Mode is disabled, and the blueprint does not require Community-only channel types.",
    });
  }

  // 4. Boost level & banner / private support threads
  const premiumTier = guild.premiumTier ?? 0;
  const hasBannerFeature = guild.features.includes("BANNER");
  const boostNeeds: string[] = [];
  if (blueprint.server.bannerPath) boostNeeds.push("server.bannerPath");
  if (blueprint.bot.support) boostNeeds.push("private support threads");

  if (boostNeeds.length === 0) {
    checks.push({
      id: "boost_level",
      title: "Boost Level",
      status: "pass",
      message: `Guild is Boost Level ${premiumTier}; blueprint does not require Boost Level 2 features.`,
      details: { premiumTier, hasBannerFeature },
    });
  } else if (hasBannerFeature && premiumTier >= 2) {
    checks.push({
      id: "boost_level",
      title: "Boost Level",
      status: "pass",
      message: `Guild is Boost Level ${premiumTier} with BANNER feature enabled.`,
      details: { premiumTier, hasBannerFeature },
    });
  } else {
    const notes: string[] = [];
    if (blueprint.server.bannerPath && !hasBannerFeature) {
      notes.push("server banner upload will be skipped");
    }
    if (blueprint.bot.support && premiumTier < 2) {
      notes.push("support ticket threads will fall back to public threads");
    }
    checks.push({
      id: "boost_level",
      title: "Boost Level",
      status: "warn",
      message: `Guild is Boost Level ${premiumTier} (BANNER=${hasBannerFeature}); ${notes.join(" and ")}.`,
      remediation:
        "Boost the server to Level 2 for server banners and private support threads, or keep the automatic graceful fallbacks.",
      details: { premiumTier, hasBannerFeature },
    });
  }

  // 5. State sync check
  if (options.stateError) {
    checks.push({
      id: "state_sync",
      title: "State Sync",
      status: "fail",
      message: `State file at ${options.statePath} could not be parsed: ${options.stateError}`,
      remediation: "Repair or restore the state JSON file before running apply.",
    });
  } else if (!options.stateExists || !options.state) {
    let adoptableCount = 0;
    for (const r of blueprint.roles) {
      if (
        guild.roles.cache.some(
          (gr) => !gr.managed && gr.id !== guild.id && gr.name.toLowerCase() === r.name.toLowerCase(),
        )
      ) {
        adoptableCount++;
      }
    }
    for (const cat of blueprint.categories) {
      if (
        guild.channels.cache.some(
          (c) =>
            c.type === ChannelType.GuildCategory &&
            c.name.toLowerCase() === cat.name.toLowerCase(),
        )
      ) {
        adoptableCount++;
      }
      for (const ch of cat.channels) {
        const target = normalizeChannelName(ch.name, ch.type).toLowerCase();
        if (
          guild.channels.cache.some(
            (c) => c.type !== ChannelType.GuildCategory && c.name.toLowerCase() === target,
          )
        ) {
          adoptableCount++;
        }
      }
    }

    if (adoptableCount > 0) {
      checks.push({
        id: "state_sync",
        title: "State Sync",
        status: "warn",
        message: `State file does not exist (${options.statePath}), but ${adoptableCount} matching role/category/channel resource(s) already exist in the guild.`,
        remediation:
          "If this server was previously applied from another machine, copy its state/<guildId>.json here to avoid reposting panels; otherwise run plan/apply to adopt existing resources by name.",
        details: { statePath: options.statePath, adoptableCount },
      });
    } else {
      checks.push({
        id: "state_sync",
        title: "State Sync",
        status: "pass",
        message: `No state file yet (${options.statePath}) — ready for initial apply.`,
        details: { statePath: options.statePath },
      });
    }
  } else {
    const state = options.state;
    if (state.guildId !== guild.id) {
      checks.push({
        id: "state_sync",
        title: "State Sync",
        status: "fail",
        message: `State file guildId (${state.guildId}) does not match target guild (${guild.id}).`,
        remediation:
          "Point --state / ORDEREDBY_STATE_FILE at the state file for this guild.",
        details: { stateGuildId: state.guildId, targetGuildId: guild.id },
      });
    } else {
      const stale: string[] = [];
      for (const [k, id] of Object.entries(state.roles)) {
        if (!guild.roles.cache.has(id)) stale.push(`role:${k}`);
      }
      for (const [k, id] of Object.entries(state.categories)) {
        if (!guild.channels.cache.has(id)) stale.push(`category:${k}`);
      }
      for (const [k, id] of Object.entries(state.channels)) {
        if (!guild.channels.cache.has(id)) stale.push(`channel:${k}`);
      }
      for (const [k, id] of Object.entries(state.autoMod)) {
        if (!guild.autoModerationRules.cache.has(id)) stale.push(`automod:${k}`);
      }
      for (const [k, id] of Object.entries(state.emojis)) {
        if (!guild.emojis.cache.has(id)) stale.push(`emoji:${k}`);
      }
      for (const [k, p] of Object.entries(state.panels)) {
        const ch = guild.channels.cache.get(p.channelId);
        if (!ch) {
          stale.push(`panel-channel:${k}`);
        } else if (ch.isTextBased() && "messages" in ch && typeof ch.messages?.fetch === "function") {
          const msg = await ch.messages.fetch(p.messageId).catch(() => null);
          if (!msg) stale.push(`panel-message:${k}`);
        }
      }

      const warnings: string[] = [];
      if (state.blueprintId !== blueprint.id) {
        warnings.push(
          `state blueprintId "${state.blueprintId}" differs from current blueprint "${blueprint.id}"`,
        );
      }
      if (stale.length > 0) {
        warnings.push(
          `${stale.length} tracked resource(s) are missing from the live guild (${stale.slice(0, 6).join(", ")}${stale.length > 6 ? ", ..." : ""})`,
        );
      }

      if (warnings.length > 0) {
        checks.push({
          id: "state_sync",
          title: "State Sync",
          status: "warn",
          message: `State file loaded (${options.statePath}) with drift: ${warnings.join("; ")}.`,
          remediation:
            "Run `orderedby plan` to inspect drift and `orderedby apply` to recreate missing resources and refresh state.",
          details: { staleCount: stale.length, stale },
        });
      } else {
        const trackedCount =
          Object.keys(state.roles).length +
          Object.keys(state.categories).length +
          Object.keys(state.channels).length +
          Object.keys(state.panels).length +
          Object.keys(state.autoMod).length +
          Object.keys(state.emojis).length;
        checks.push({
          id: "state_sync",
          title: "State Sync",
          status: "pass",
          message: `State file (${options.statePath}) is in sync — ${trackedCount} tracked resource(s) verified in guild.`,
          details: { trackedCount },
        });
      }
    }
  }

  return checks;
}

export async function runDoctor(options: RunDoctorOptions): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const absBlueprintPath = path.resolve(options.blueprintPath);
  const offline = Boolean(options.offline);

  // 1. Blueprint validation
  const validation = loadAndValidateBlueprint(absBlueprintPath);
  if (!validation.ok || !validation.blueprint) {
    checks.push({
      id: "blueprint",
      title: "Blueprint Validation",
      status: "fail",
      message: `Blueprint validation failed with ${validation.errors.length} error(s): ${validation.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`,
      remediation: "Run `orderedby validate <path>` and fix all schema/reference errors.",
      details: { errors: validation.errors, warnings: validation.warnings },
    });
  } else if (validation.warnings.length > 0) {
    checks.push({
      id: "blueprint",
      title: "Blueprint Validation",
      status: "warn",
      message: `Blueprint "${validation.blueprint.id}" is valid with ${validation.warnings.length} warning(s).`,
      remediation: "Inspect warnings with `orderedby validate <path>`.",
      details: { warnings: validation.warnings },
    });
  } else {
    const channelCount = validation.blueprint.categories.reduce(
      (sum, c) => sum + c.channels.length,
      0,
    );
    checks.push({
      id: "blueprint",
      title: "Blueprint Validation",
      status: "pass",
      message: `Blueprint "${validation.blueprint.id}" valid (${validation.blueprint.roles.length} roles, ${validation.blueprint.categories.length} categories, ${channelCount} channels, ${validation.blueprint.panels.length} panels).`,
    });
  }

  // 2. Environment variables
  const token = options.token?.trim() || undefined;
  const clientId = options.clientId?.trim() || undefined;
  const guildId = options.guildId?.trim() || undefined;

  const missingRequired: string[] = [];
  if (!token) missingRequired.push("DISCORD_TOKEN");
  if (!guildId) missingRequired.push("DISCORD_GUILD_ID");

  if (missingRequired.length > 0) {
    checks.push({
      id: "env",
      title: "Environment Configuration",
      status: offline ? "warn" : "fail",
      message: `Missing required Discord configuration: ${missingRequired.join(", ")}.`,
      remediation:
        "Create .env from .env.example and populate DISCORD_TOKEN, DISCORD_CLIENT_ID, and DISCORD_GUILD_ID.",
      details: { missingRequired, hasClientId: Boolean(clientId) },
    });
  } else if (!clientId) {
    checks.push({
      id: "env",
      title: "Environment Configuration",
      status: "warn",
      message:
        "DISCORD_TOKEN and DISCORD_GUILD_ID are set, but DISCORD_CLIENT_ID is missing (needed for slash command registration).",
      remediation: "Set DISCORD_CLIENT_ID in .env to enable `register-commands` and `--sync-commands`.",
    });
  } else {
    checks.push({
      id: "env",
      title: "Environment Configuration",
      status: "pass",
      message: "DISCORD_TOKEN, DISCORD_CLIENT_ID, and DISCORD_GUILD_ID are configured.",
    });
  }

  const resolvedStatePath = options.statePath
    ? path.resolve(options.statePath)
    : guildId
      ? defaultStatePath(guildId)
      : null;

  // Load state file if path is known
  let stateExists = false;
  let state: GuildState | null = null;
  let stateError: string | undefined;
  if (resolvedStatePath && existsSync(resolvedStatePath)) {
    stateExists = true;
    try {
      state = loadGuildState(
        resolvedStatePath,
        guildId ?? "unknown",
        validation.blueprint?.id ?? "unknown",
      );
    } catch (err) {
      stateError = err instanceof Error ? err.message : String(err);
    }
  }

  if (offline) {
    if (resolvedStatePath) {
      if (stateError) {
        checks.push({
          id: "state_sync",
          title: "State File",
          status: "fail",
          message: `State file at ${resolvedStatePath} is invalid: ${stateError}`,
          remediation: "Repair or restore the state JSON file.",
        });
      } else if (stateExists && state) {
        checks.push({
          id: "state_sync",
          title: "State File",
          status: "pass",
          message: `State file readable (${resolvedStatePath}, guild ${state.guildId}, blueprint "${state.blueprintId}").`,
        });
      } else {
        checks.push({
          id: "state_sync",
          title: "State File",
          status: "pass",
          message: `No state file yet at ${resolvedStatePath} (expected before initial apply).`,
        });
      }
    }
    checks.push({
      id: "gateway_and_intents",
      title: "Discord Gateway & Intents",
      status: "skip",
      message: "Skipped (--offline mode).",
    });

    const summary = summarizeChecks(checks);
    return {
      ok: summary.fail === 0,
      blueprintPath: absBlueprintPath,
      guildId: guildId ?? null,
      statePath: resolvedStatePath,
      offline: true,
      summary,
      checks,
    };
  }

  if (!validation.ok || !validation.blueprint || !token || !guildId) {
    checks.push({
      id: "gateway_and_intents",
      title: "Discord Gateway & Intents",
      status: "skip",
      message: "Skipped live Discord checks because blueprint or required credentials are missing.",
    });
    const summary = summarizeChecks(checks);
    return {
      ok: summary.fail === 0,
      blueprintPath: absBlueprintPath,
      guildId: guildId ?? null,
      statePath: resolvedStatePath,
      offline: false,
      summary,
      checks,
    };
  }

  // 3. Live Gateway login (with full bot runtime intents to verify Server Members Intent!)
  const client = createDiscordClient(validation.blueprint, true);
  const timeoutMs = options.timeoutMs ?? 15_000;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for Discord Gateway Ready`));
      }, timeoutMs);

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

    const msgContentNeeded = Boolean(
      validation.blueprint.bot.logging.messageDelete ||
        validation.blueprint.bot.logging.messageEdit,
    );
    checks.push({
      id: "gateway_and_intents",
      title: "Discord Gateway & Intents",
      status: "pass",
      message: `Authenticated as ${client.user?.tag ?? "bot"} with Server Members Intent${msgContentNeeded ? " + Message Content Intent" : ""} active.`,
      details: {
        botTag: client.user?.tag ?? null,
        botId: client.user?.id ?? null,
        messageContentIntentChecked: msgContentNeeded,
      },
    });

    // 4. Guild access
    let guild: Guild | null = null;
    try {
      guild = await client.guilds.fetch(guildId);
    } catch (err) {
      checks.push({
        id: "guild_access",
        title: "Guild Access",
        status: "fail",
        message: `Bot cannot access guild ${guildId}: ${err instanceof Error ? err.message : String(err)}`,
        remediation:
          "Confirm DISCORD_GUILD_ID is correct and invite the bot to the server via Discord Developer Portal -> OAuth2 -> URL Generator.",
      });
    }

    if (guild) {
      checks.push({
        id: "guild_access",
        title: "Guild Access",
        status: "pass",
        message: `Connected to guild "${guild.name}" (${guild.id}).`,
        details: { guildName: guild.name, guildId: guild.id },
      });

      const guildChecks = await diagnoseGuild(guild, validation.blueprint, {
        statePath: resolvedStatePath ?? defaultStatePath(guild.id),
        stateExists,
        state,
        stateError,
      });
      checks.push(...guildChecks);
    }
  } catch (err) {
    const classified = classifyLoginError(err, validation.blueprint);
    checks.push({
      id: "gateway_and_intents",
      title: "Discord Gateway & Intents",
      status: "fail",
      message: classified.message,
      remediation: classified.remediation,
    });
  } finally {
    client.destroy();
  }

  const summary = summarizeChecks(checks);
  return {
    ok: summary.fail === 0,
    blueprintPath: absBlueprintPath,
    guildId,
    statePath: resolvedStatePath,
    offline: false,
    summary,
    checks,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const tag: Record<CheckStatus, string> = {
    pass: "[PASS]",
    warn: "[WARN]",
    fail: "[FAIL]",
    skip: "[SKIP]",
  };

  const lines: string[] = [
    `OrderedBy Doctor — ${report.blueprintPath}${report.offline ? " (offline)" : ""}`,
    `Summary: ${report.summary.pass} pass, ${report.summary.warn} warn, ${report.summary.fail} fail, ${report.summary.skip} skip`,
    "",
  ];

  for (const check of report.checks) {
    lines.push(`  ${tag[check.status]} ${check.title}: ${check.message}`);
    if (check.remediation) {
      lines.push(`         Fix: ${check.remediation}`);
    }
  }

  lines.push("");
  lines.push(
    report.ok
      ? "Preflight OK. Ready to run `orderedby plan` / `orderedby apply`."
      : "Preflight found blocking issues. Resolve [FAIL] items above before running `apply`.",
  );

  return lines.join("\n");
}
