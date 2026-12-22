import { readFileSync } from "node:fs";
import {
  type AutoModerationRule,
  AutoModerationRuleEventType,
  type CategoryChannel,
  ChannelType,
  type ForumChannel,
  type Guild,
  type GuildBasedChannel,
  type GuildChannelCreateOptions,
  GuildOnboardingMode,
  GuildOnboardingPromptType,
  type GuildTextBasedChannel,
  OverwriteType,
  PermissionsBitField,
  type Role,
  type TextChannel,
  type VoiceChannel,
} from "discord.js";
import { hexToInt, renderPanel } from "../panels/render.js";
import type {
  AutoModRuleSpec,
  CategorySpec,
  ChannelSpec,
  GuildBlueprint,
} from "../schema/blueprint.js";
import { resolveBlueprintAsset } from "../schema/validate.js";
import { type GuildState, hashAssetFile, hashPayload, saveGuildState } from "../state/store.js";

function hashAssetString(value: string): string {
  return hashPayload(value);
}
import {
  type NormalizedOverwrite,
  type PlanItem,
  type ReconcilePlan,
  normalizeChannelName,
  overwritesDiffer,
  permissionsToBitfield,
  resolvePermissionOverwrites,
  summarizePlan,
  toAutoModActionType,
  toAutoModPresetType,
  toAutoModTriggerType,
  toDiscordChannelType,
  toExplicitContentFilter,
  toForumLayout,
  toForumSortOrder,
  toMessageNotifications,
  toVerificationLevel,
} from "./helpers.js";

export interface ReconcileOptions {
  baseDir: string;
  prune?: boolean;
  syncPanels?: boolean;
  syncServerProfile?: boolean;
  syncAutoMod?: boolean;
  syncEmojis?: boolean;
}

function getEffectiveChannelRules(cat: CategorySpec, ch: ChannelSpec) {
  if (ch.permissions !== undefined) {
    return { synced: false, rules: ch.permissions };
  }
  if (ch.syncWithCategory === false) {
    return { synced: false, rules: [] };
  }
  return { synced: true, rules: cat.permissions };
}

function extractRoleOverwrites(channel: GuildBasedChannel): NormalizedOverwrite[] {
  if (!("permissionOverwrites" in channel)) return [];
  const result: NormalizedOverwrite[] = [];
  for (const ow of channel.permissionOverwrites.cache.values()) {
    if (ow.type === OverwriteType.Role) {
      result.push({
        id: ow.id,
        allow: ow.allow.bitfield,
        deny: ow.deny.bitfield,
      });
    }
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

function findExistingRole(
  guild: Guild,
  key: string,
  name: string,
  state: GuildState,
): Role | undefined {
  const mappedId = state.roles[key];
  if (mappedId) {
    const byId = guild.roles.cache.get(mappedId);
    if (byId) return byId;
  }
  return guild.roles.cache.find(
    (r) => !r.managed && r.id !== guild.id && r.name.toLowerCase() === name.toLowerCase(),
  );
}

function findExistingCategory(
  guild: Guild,
  key: string,
  name: string,
  state: GuildState,
): CategoryChannel | undefined {
  const mappedId = state.categories[key];
  if (mappedId) {
    const byId = guild.channels.cache.get(mappedId);
    if (byId?.type === ChannelType.GuildCategory) return byId;
  }
  const found = guild.channels.cache.find(
    (c) =>
      c.type === ChannelType.GuildCategory &&
      c.name.toLowerCase() === name.toLowerCase(),
  );
  return found?.type === ChannelType.GuildCategory ? found : undefined;
}

function findExistingChannel(
  guild: Guild,
  ch: ChannelSpec,
  parentId: string | undefined,
  state: GuildState,
): GuildBasedChannel | undefined {
  const mappedId = state.channels[ch.key];
  if (mappedId) {
    const byId = guild.channels.cache.get(mappedId);
    if (byId && byId.type !== ChannelType.GuildCategory) return byId;
  }
  const targetName = normalizeChannelName(ch.name, ch.type).toLowerCase();
  // Prefer matching within the same category, then anywhere in guild
  const inParent = guild.channels.cache.find(
    (c) =>
      c.type !== ChannelType.GuildCategory &&
      c.parentId === (parentId ?? null) &&
      c.name.toLowerCase() === targetName,
  );
  if (inParent) return inParent;

  return guild.channels.cache.find(
    (c) =>
      c.type !== ChannelType.GuildCategory &&
      c.name.toLowerCase() === targetName,
  );
}

function getRoleChanges(
  existing: Role,
  spec: GuildBlueprint["roles"][number],
  hasRoleIcons: boolean,
  state: GuildState,
  baseDir: string,
): string[] {
  const changes: string[] = [];
  if (existing.name !== spec.name) changes.push(`name: "${existing.name}" -> "${spec.name}"`);
  const targetColor = hexToInt(spec.color);
  const currentColor = existing.colors?.primaryColor ?? existing.color;
  if (currentColor !== targetColor) {
    changes.push(`color: ${existing.hexColor} -> ${spec.color}`);
  }
  if (existing.hoist !== spec.hoist) changes.push(`hoist: ${existing.hoist} -> ${spec.hoist}`);
  if (existing.mentionable !== spec.mentionable) {
    changes.push(`mentionable: ${existing.mentionable} -> ${spec.mentionable}`);
  }
  const desiredBits = permissionsToBitfield(spec.permissions);
  if (existing.permissions.bitfield !== desiredBits) {
    changes.push(`permissions updated`);
  }
  if (hasRoleIcons) {
    if (spec.unicodeEmoji !== undefined && (existing.unicodeEmoji ?? null) !== spec.unicodeEmoji) {
      changes.push(`unicodeEmoji updated`);
    }
    if (spec.iconPath) {
      const iconHash = hashAssetFile(resolveBlueprintAsset(baseDir, spec.iconPath));
      const prevHash = state.assetHashes?.[`role-icon:${spec.key}`];
      if (!existing.icon || (iconHash && prevHash && prevHash !== iconHash)) {
        changes.push(`icon from ${spec.iconPath}`);
      }
    }
  }
  return changes;
}

function sameSortedStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

function sameSortedNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort((x, y) => x - y);
  const sb = [...b].sort((x, y) => x - y);
  return sa.every((v, i) => v === sb[i]);
}

function getServerProfileChanges(
  guild: Guild,
  blueprint: GuildBlueprint,
  hasCommunity: boolean,
  channelIds: Record<string, string>,
  state: GuildState,
  baseDir: string,
): string[] {
  const changes: string[] = [];
  if (guild.name !== blueprint.server.name) {
    changes.push(`name: "${guild.name}" -> "${blueprint.server.name}"`);
  }
  if (
    blueprint.server.description !== undefined &&
    hasCommunity &&
    (guild.description ?? "") !== blueprint.server.description
  ) {
    changes.push("description updated");
  }
  if (guild.verificationLevel !== toVerificationLevel(blueprint.server.verificationLevel)) {
    changes.push(`verificationLevel -> ${blueprint.server.verificationLevel}`);
  }
  if (
    guild.defaultMessageNotifications !==
    toMessageNotifications(blueprint.server.defaultMessageNotifications)
  ) {
    changes.push(
      `defaultMessageNotifications -> ${blueprint.server.defaultMessageNotifications}`,
    );
  }
  if (
    guild.explicitContentFilter !==
    toExplicitContentFilter(blueprint.server.explicitContentFilter)
  ) {
    changes.push(`explicitContentFilter -> ${blueprint.server.explicitContentFilter}`);
  }
  if (blueprint.server.systemChannelKey) {
    const desiredId = channelIds[blueprint.server.systemChannelKey];
    if (desiredId && guild.systemChannelId !== desiredId) {
      changes.push(`systemChannel -> #${blueprint.server.systemChannelKey}`);
    }
  }
  if (hasCommunity && blueprint.server.rulesChannelKey) {
    const desiredId = channelIds[blueprint.server.rulesChannelKey];
    if (desiredId && guild.rulesChannelId !== desiredId) {
      changes.push(`rulesChannel -> #${blueprint.server.rulesChannelKey}`);
    }
  }
  if (hasCommunity && blueprint.server.publicUpdatesChannelKey) {
    const desiredId = channelIds[blueprint.server.publicUpdatesChannelKey];
    if (desiredId && guild.publicUpdatesChannelId !== desiredId) {
      changes.push(`publicUpdatesChannel -> #${blueprint.server.publicUpdatesChannelKey}`);
    }
  }
  if (blueprint.server.iconPath) {
    const iconHash = hashAssetFile(resolveBlueprintAsset(baseDir, blueprint.server.iconPath));
    const prevHash = state.assetHashes?.["server:icon"];
    if (!guild.icon || (iconHash && prevHash && prevHash !== iconHash)) {
      changes.push(`icon from ${blueprint.server.iconPath}`);
    }
  }
  if (blueprint.server.bannerPath && guild.features.includes("BANNER")) {
    const bannerHash = hashAssetFile(resolveBlueprintAsset(baseDir, blueprint.server.bannerPath));
    const prevHash = state.assetHashes?.["server:banner"];
    if (!guild.banner || (bannerHash && prevHash && prevHash !== bannerHash)) {
      changes.push(`banner from ${blueprint.server.bannerPath}`);
    }
  }
  return changes;
}

function getAutoModChanges(
  existing: AutoModerationRule,
  rule: AutoModRuleSpec,
  roleIds: Record<string, string>,
  channelIds: Record<string, string>,
): string[] {
  const changes: string[] = [];
  if (existing.name !== rule.name) changes.push(`name -> "${rule.name}"`);
  if (existing.enabled !== rule.enabled) changes.push(`enabled -> ${rule.enabled}`);

  const desiredExemptRoles = rule.exemptRoleKeys
    .map((k) => roleIds[k])
    .filter((id): id is string => Boolean(id));
  const currentExemptRoles = [...existing.exemptRoles.keys()];
  if (!sameSortedStrings(currentExemptRoles, desiredExemptRoles)) {
    changes.push("exempt roles updated");
  }

  const desiredExemptChannels = rule.exemptChannelKeys
    .map((k) => channelIds[k])
    .filter((id): id is string => Boolean(id));
  const currentExemptChannels = [...existing.exemptChannels.keys()];
  if (!sameSortedStrings(currentExemptChannels, desiredExemptChannels)) {
    changes.push("exempt channels updated");
  }

  const meta = existing.triggerMetadata;
  if (rule.trigger.type === "mention_spam") {
    if ((meta.mentionTotalLimit ?? null) !== rule.trigger.limit) {
      changes.push(`mention limit -> ${rule.trigger.limit}`);
    }
  } else if (rule.trigger.type === "keyword_preset") {
    const desiredPresets = rule.trigger.presets.map(toAutoModPresetType);
    if (
      !sameSortedNumbers(meta.presets ?? [], desiredPresets) ||
      !sameSortedStrings(meta.allowList ?? [], rule.trigger.allowList)
    ) {
      changes.push("keyword presets updated");
    }
  } else if (rule.trigger.type === "keyword") {
    if (
      !sameSortedStrings(meta.keywordFilter ?? [], rule.trigger.keywords) ||
      !sameSortedStrings(meta.regexPatterns ?? [], rule.trigger.regexPatterns) ||
      !sameSortedStrings(meta.allowList ?? [], rule.trigger.allowList)
    ) {
      changes.push("keyword filters updated");
    }
  }

  const normalizeAction = (
    type: number,
    channelId: string | null | undefined,
    customMessage: string | null | undefined,
    durationSeconds: number | null | undefined,
  ) =>
    JSON.stringify({
      type,
      channelId: channelId ?? null,
      customMessage: customMessage ?? null,
      durationSeconds: durationSeconds ?? null,
    });

  const currentActions = existing.actions.map((a) =>
    normalizeAction(
      a.type,
      a.metadata?.channelId,
      a.metadata?.customMessage,
      a.metadata?.durationSeconds,
    ),
  );
  const desiredActions = rule.actions.map((a) => {
    if (a.type === "block_message") {
      return normalizeAction(toAutoModActionType(a), null, a.customMessage ?? null, null);
    }
    if (a.type === "alert") {
      return normalizeAction(toAutoModActionType(a), channelIds[a.channelKey] ?? null, null, null);
    }
    return normalizeAction(toAutoModActionType(a), null, null, a.durationSeconds);
  });
  if (!sameSortedStrings(currentActions, desiredActions)) {
    changes.push("actions updated");
  }

  return changes;
}

function getChannelChanges(
  existing: GuildBasedChannel,
  spec: ChannelSpec,
  cat: CategorySpec,
  parentId: string | undefined,
  guild: Guild,
  roleIds: Record<string, string>,
): string[] {
  const changes: string[] = [];
  const desiredName = normalizeChannelName(spec.name, spec.type);
  if (existing.name !== desiredName) {
    changes.push(`name: "${existing.name}" -> "${desiredName}"`);
  }
  if (parentId && existing.parentId !== parentId) {
    changes.push(`parent category updated`);
  }

  if ("topic" in existing && spec.type !== "voice" && spec.type !== "stage") {
    const desiredTopic = spec.topic ?? null;
    if ((existing.topic ?? null) !== desiredTopic) {
      changes.push(`topic updated`);
    }
  }
  if ("rateLimitPerUser" in existing && spec.type !== "voice" && spec.type !== "stage") {
    if ((existing.rateLimitPerUser ?? 0) !== spec.slowmodeSeconds) {
      changes.push(`slowmode: ${existing.rateLimitPerUser ?? 0}s -> ${spec.slowmodeSeconds}s`);
    }
  }
  if ("nsfw" in existing && existing.nsfw !== spec.nsfw) {
    changes.push(`nsfw: ${existing.nsfw} -> ${spec.nsfw}`);
  }
  if (
    (existing.type === ChannelType.GuildVoice || existing.type === ChannelType.GuildStageVoice) &&
    spec.userLimit !== undefined
  ) {
    if (existing.userLimit !== spec.userLimit) {
      changes.push(`userLimit: ${existing.userLimit} -> ${spec.userLimit}`);
    }
  }
  if (
    (existing.type === ChannelType.GuildVoice || existing.type === ChannelType.GuildStageVoice) &&
    spec.bitrate !== undefined &&
    "bitrate" in existing
  ) {
    if (existing.bitrate !== spec.bitrate) {
      changes.push(`bitrate: ${existing.bitrate} -> ${spec.bitrate}`);
    }
  }
  if (existing.type === ChannelType.GuildForum && spec.forumTags) {
    const currentNames = existing.availableTags.map((t) => t.name).sort().join(",");
    const desiredNames = spec.forumTags.map((t) => t.name).sort().join(",");
    if (currentNames !== desiredNames) {
      changes.push(`forum tags: [${currentNames}] -> [${desiredNames}]`);
    }
  }

  const { rules } = getEffectiveChannelRules(cat, spec);
  const resolved = resolvePermissionOverwrites(rules, guild.id, roleIds);
  if (resolved.missingRoles.length > 0) {
    changes.push(`permissions (pending new roles: ${resolved.missingRoles.join(", ")})`);
  } else if (overwritesDiffer(resolved.normalized, extractRoleOverwrites(existing))) {
    changes.push(`permission overwrites updated`);
  }

  return changes;
}

export async function planGuild(
  guild: Guild,
  blueprint: GuildBlueprint,
  state: GuildState,
  options: ReconcileOptions,
): Promise<ReconcilePlan> {
  await Promise.all([
    guild.roles.fetch(),
    guild.channels.fetch(),
    guild.emojis.fetch().catch(() => null),
    guild.stickers?.fetch().catch(() => null),
    guild.autoModerationRules.fetch().catch(() => null),
  ]);

  const items: PlanItem[] = [];
  const hasCommunity = guild.features.includes("COMMUNITY");
  const hasRoleIcons = guild.features.includes("ROLE_ICONS");
  const effectiveRoleIds: Record<string, string> = { ...state.roles };
  const effectiveCategoryIds: Record<string, string> = { ...state.categories };
  const effectiveChannelIds: Record<string, string> = { ...state.channels };

  // 1. Roles
  for (const roleSpec of blueprint.roles) {
    if ((roleSpec.iconPath || roleSpec.unicodeEmoji) && !hasRoleIcons) {
      items.push({
        resource: "role",
        key: roleSpec.key,
        name: roleSpec.name,
        action: "warn",
        changes: [
          "Server does not have ROLE_ICONS (Boost Level 2); role icon/unicodeEmoji will be skipped.",
        ],
      });
    }
    const existing = findExistingRole(guild, roleSpec.key, roleSpec.name, state);
    if (!existing) {
      items.push({
        resource: "role",
        key: roleSpec.key,
        name: roleSpec.name,
        action: "create",
        changes: [`color ${roleSpec.color}, hoist=${roleSpec.hoist}`],
      });
    } else {
      effectiveRoleIds[roleSpec.key] = existing.id;
      const changes = getRoleChanges(existing, roleSpec, hasRoleIcons, state, options.baseDir);
      items.push({
        resource: "role",
        key: roleSpec.key,
        name: roleSpec.name,
        action: changes.length > 0 ? "update" : "noop",
        targetId: existing.id,
        changes,
      });
    }
  }

  // 2. Categories & Channels
  for (const cat of blueprint.categories) {
    const existingCat = findExistingCategory(guild, cat.key, cat.name, state);
    if (!existingCat) {
      items.push({
        resource: "category",
        key: cat.key,
        name: cat.name,
        action: "create",
        changes: [`${cat.channels.length} child channel(s)`],
      });
    } else {
      effectiveCategoryIds[cat.key] = existingCat.id;
      const changes: string[] = [];
      if (existingCat.name !== cat.name) {
        changes.push(`name: "${existingCat.name}" -> "${cat.name}"`);
      }
      const resolved = resolvePermissionOverwrites(
        cat.permissions,
        guild.id,
        effectiveRoleIds,
      );
      if (resolved.missingRoles.length > 0) {
        changes.push(`permissions (pending new roles: ${resolved.missingRoles.join(", ")})`);
      } else if (overwritesDiffer(resolved.normalized, extractRoleOverwrites(existingCat))) {
        changes.push("permission overwrites updated");
      }
      items.push({
        resource: "category",
        key: cat.key,
        name: cat.name,
        action: changes.length > 0 ? "update" : "noop",
        targetId: existingCat.id,
        changes,
      });
    }

    for (const ch of cat.channels) {
      const existingCh = findExistingChannel(guild, ch, existingCat?.id, state);
      if ((ch.type === "announcement" || ch.type === "forum" || ch.type === "stage") && !hasCommunity) {
        const fallbackDesc = ch.type === "stage" ? "standard voice channel" : "standard text channel";
        items.push({
          resource: "channel",
          key: ch.key,
          name: ch.name,
          action: "warn",
          changes: [
            `Guild does not have Community enabled; "${ch.type}" channel will fall back to ${fallbackDesc} until Community is enabled in Server Settings.`,
          ],
        });
      }

      if (!existingCh) {
        items.push({
          resource: "channel",
          key: ch.key,
          name: `${cat.name} / ${normalizeChannelName(ch.name, ch.type)}`,
          action: "create",
          changes: [`type=${ch.type}`],
        });
      } else {
        effectiveChannelIds[ch.key] = existingCh.id;
        const changes = getChannelChanges(
          existingCh,
          ch,
          cat,
          existingCat?.id,
          guild,
          effectiveRoleIds,
        );
        items.push({
          resource: "channel",
          key: ch.key,
          name: `${cat.name} / ${normalizeChannelName(ch.name, ch.type)}`,
          action: changes.length > 0 ? "update" : "noop",
          targetId: existingCh.id,
          changes,
        });
      }
    }
  }

  // 3. Server profile
  if (options.syncServerProfile !== false) {
    if (blueprint.server.bannerPath && !guild.features.includes("BANNER")) {
      items.push({
        resource: "server",
        key: "banner",
        name: "Server Banner",
        action: "warn",
        changes: [
          "Server does not have the BANNER feature (Boost Level 2); banner upload will be skipped.",
        ],
      });
    }
    const serverChanges = getServerProfileChanges(
      guild,
      blueprint,
      hasCommunity,
      effectiveChannelIds,
      state,
      options.baseDir,
    );
    items.push({
      resource: "server",
      key: "profile",
      name: blueprint.server.name,
      action: serverChanges.length > 0 ? "update" : "noop",
      targetId: guild.id,
      changes: serverChanges,
    });

    if (blueprint.server.welcomeScreen) {
      if (!hasCommunity) {
        items.push({
          resource: "server",
          key: "welcome-screen",
          name: "Welcome Screen",
          action: "warn",
          changes: ["Guild does not have Community enabled; welcomeScreen sync will be skipped."],
        });
      } else {
        const wsHash = hashAssetString(JSON.stringify(blueprint.server.welcomeScreen));
        const changed = state.assetHashes?.["server:welcomeScreen"] !== wsHash;
        items.push({
          resource: "server",
          key: "welcome-screen",
          name: "Welcome Screen",
          action: changed ? "update" : "noop",
          targetId: guild.id,
          changes: changed ? ["sync Community Welcome Screen"] : [],
        });
      }
    }

    if (blueprint.server.onboarding) {
      if (!hasCommunity) {
        items.push({
          resource: "server",
          key: "onboarding",
          name: "Community Onboarding",
          action: "warn",
          changes: ["Guild does not have Community enabled; onboarding sync will be skipped."],
        });
      } else {
        const obHash = hashAssetString(JSON.stringify(blueprint.server.onboarding));
        const changed = state.assetHashes?.["server:onboarding"] !== obHash;
        items.push({
          resource: "server",
          key: "onboarding",
          name: "Community Onboarding",
          action: changed ? "update" : "noop",
          targetId: guild.id,
          changes: changed ? ["sync Community Onboarding prompts & default channels"] : [],
        });
      }
    }
  }

  // 4. Emojis & Stickers
  if (options.syncEmojis !== false) {
    for (const emojiSpec of blueprint.emojis) {
      const mappedId = state.emojis[emojiSpec.key];
      const existing =
        (mappedId ? guild.emojis.cache.get(mappedId) : undefined) ??
        guild.emojis.cache.find((e) => e.name === emojiSpec.name);
      const currentHash = hashAssetFile(resolveBlueprintAsset(options.baseDir, emojiSpec.imagePath));
      const prevHash = state.assetHashes?.[`emoji:${emojiSpec.key}`];
      const assetChanged = Boolean(existing && currentHash && prevHash && prevHash !== currentHash);
      items.push({
        resource: "emoji",
        key: emojiSpec.key,
        name: `:${emojiSpec.name}:`,
        action: !existing ? "create" : assetChanged ? "update" : "noop",
        targetId: existing?.id,
        changes: !existing
          ? [`from ${emojiSpec.imagePath}`]
          : assetChanged
            ? [`asset hash changed (${prevHash} -> ${currentHash})`]
            : [],
      });
    }

    for (const stickerSpec of blueprint.stickers ?? []) {
      const mappedId = state.stickers?.[stickerSpec.key];
      const existing =
        (mappedId ? guild.stickers?.cache.get(mappedId) : undefined) ??
        guild.stickers?.cache.find((s) => s.name === stickerSpec.name);
      const currentHash = hashAssetFile(
        resolveBlueprintAsset(options.baseDir, stickerSpec.imagePath),
      );
      const prevHash = state.assetHashes?.[`sticker:${stickerSpec.key}`];
      const assetChanged = Boolean(existing && currentHash && prevHash && prevHash !== currentHash);
      items.push({
        resource: "sticker",
        key: stickerSpec.key,
        name: stickerSpec.name,
        action: !existing ? "create" : assetChanged ? "update" : "noop",
        targetId: existing?.id,
        changes: !existing
          ? [`from ${stickerSpec.imagePath}`]
          : assetChanged
            ? [`asset hash changed (${prevHash} -> ${currentHash})`]
            : [],
      });
    }
  }

  // 5. AutoMod
  if (options.syncAutoMod !== false) {
    for (const rule of blueprint.autoMod) {
      const mappedId = state.autoMod[rule.key];
      const existing =
        (mappedId ? guild.autoModerationRules.cache.get(mappedId) : undefined) ??
        guild.autoModerationRules.cache.find((r) => r.name === rule.name);
      if (!existing) {
        items.push({
          resource: "automod",
          key: rule.key,
          name: rule.name,
          action: "create",
          changes: [`trigger=${rule.trigger.type}`],
        });
      } else {
        const changes = getAutoModChanges(
          existing,
          rule,
          effectiveRoleIds,
          effectiveChannelIds,
        );
        items.push({
          resource: "automod",
          key: rule.key,
          name: rule.name,
          action: changes.length > 0 ? "update" : "noop",
          targetId: existing.id,
          changes,
        });
      }
    }
  }

  // 6. Managed Panels
  if (options.syncPanels !== false) {
    for (const panel of blueprint.panels) {
      const rendered = renderPanel(panel, blueprint, {
        channelIds: effectiveChannelIds,
        roleIds: effectiveRoleIds,
      });
      const existingState = state.panels[panel.key];
      const targetChannelId = effectiveChannelIds[panel.channelKey];

      if (!existingState || !targetChannelId || existingState.channelId !== targetChannelId) {
        items.push({
          resource: "panel",
          key: panel.key,
          name: `#${panel.channelKey} (${panel.key})`,
          action: "create",
          changes: ["post managed panel message"],
        });
      } else {
        const liveCh = guild.channels.cache.get(targetChannelId);
        let messageMissing = false;
        if (liveCh && liveCh.isTextBased()) {
          const liveMsg = await (liveCh as GuildTextBasedChannel).messages
            .fetch(existingState.messageId)
            .catch(() => null);
          if (!liveMsg) messageMissing = true;
        }
        if (messageMissing) {
          items.push({
            resource: "panel",
            key: panel.key,
            name: `#${panel.channelKey} (${panel.key})`,
            action: "create",
            changes: ["tracked panel message missing in channel (will recreate)"],
          });
        } else if (existingState.hash !== rendered.hash) {
          items.push({
            resource: "panel",
            key: panel.key,
            name: `#${panel.channelKey} (${panel.key})`,
            action: "update",
            targetId: existingState.messageId,
            changes: [`content/embed/components hash ${existingState.hash} -> ${rendered.hash}`],
          });
        } else {
          items.push({
            resource: "panel",
            key: panel.key,
            name: `#${panel.channelKey} (${panel.key})`,
            action: "noop",
            targetId: existingState.messageId,
            changes: [],
          });
        }
      }
    }
  }

  // 7. Prune preview (only tracked resources removed from blueprint)
  if (options.prune) {
    const bpRoleKeys = new Set(blueprint.roles.map((r) => r.key));
    for (const [key, id] of Object.entries(state.roles)) {
      if (!bpRoleKeys.has(key) && guild.roles.cache.has(id)) {
        items.push({
          resource: "role",
          key,
          name: guild.roles.cache.get(id)?.name ?? key,
          action: "delete",
          targetId: id,
          changes: ["removed from blueprint (--prune)"],
        });
      }
    }
    const bpChannelKeys = new Set(
      blueprint.categories.flatMap((c) => c.channels.map((ch) => ch.key)),
    );
    for (const [key, id] of Object.entries(state.channels)) {
      if (!bpChannelKeys.has(key) && guild.channels.cache.has(id)) {
        items.push({
          resource: "channel",
          key,
          name: guild.channels.cache.get(id)?.name ?? key,
          action: "delete",
          targetId: id,
          changes: ["removed from blueprint (--prune)"],
        });
      }
    }
    const bpCatKeys = new Set(blueprint.categories.map((c) => c.key));
    for (const [key, id] of Object.entries(state.categories)) {
      if (!bpCatKeys.has(key) && guild.channels.cache.has(id)) {
        items.push({
          resource: "category",
          key,
          name: guild.channels.cache.get(id)?.name ?? key,
          action: "delete",
          targetId: id,
          changes: ["removed from blueprint (--prune)"],
        });
      }
    }
    const bpAutoModKeys = new Set(blueprint.autoMod.map((r) => r.key));
    for (const [key, id] of Object.entries(state.autoMod)) {
      if (!bpAutoModKeys.has(key) && guild.autoModerationRules.cache.has(id)) {
        items.push({
          resource: "automod",
          key,
          name: guild.autoModerationRules.cache.get(id)?.name ?? key,
          action: "delete",
          targetId: id,
          changes: ["removed from blueprint (--prune)"],
        });
      }
    }
    const bpEmojiKeys = new Set(blueprint.emojis.map((e) => e.key));
    for (const [key, id] of Object.entries(state.emojis)) {
      if (!bpEmojiKeys.has(key) && guild.emojis.cache.has(id)) {
        items.push({
          resource: "emoji",
          key,
          name: `:${guild.emojis.cache.get(id)?.name ?? key}:`,
          action: "delete",
          targetId: id,
          changes: ["removed from blueprint (--prune)"],
        });
      }
    }
    const bpStickerKeys = new Set((blueprint.stickers ?? []).map((s) => s.key));
    for (const [key, id] of Object.entries(state.stickers ?? {})) {
      if (!bpStickerKeys.has(key) && guild.stickers?.cache.has(id)) {
        items.push({
          resource: "sticker",
          key,
          name: guild.stickers.cache.get(id)?.name ?? key,
          action: "delete",
          targetId: id,
          changes: ["removed from blueprint (--prune)"],
        });
      }
    }
    const bpPanelKeys = new Set(blueprint.panels.map((p) => p.key));
    for (const [key, panelState] of Object.entries(state.panels)) {
      if (!bpPanelKeys.has(key)) {
        items.push({
          resource: "panel",
          key,
          name: `panel "${key}"`,
          action: "delete",
          targetId: panelState.messageId,
          changes: ["removed from blueprint (--prune)"],
        });
      }
    }
  }

  return summarizePlan(guild.id, blueprint.id, items);
}

export interface ApplyReport {
  plan: ReconcilePlan;
  applied: string[];
  warnings: string[];
  errors: string[];
}

async function syncAutoModRule(
  guild: Guild,
  rule: AutoModRuleSpec,
  state: GuildState,
  applied: string[],
  warnings: string[],
): Promise<void> {
  const exemptRoles = rule.exemptRoleKeys
    .map((k) => state.roles[k])
    .filter((id): id is string => Boolean(id));
  const exemptChannels = rule.exemptChannelKeys
    .map((k) => state.channels[k])
    .filter((id): id is string => Boolean(id));

  const actions = rule.actions.map((action) => {
    if (action.type === "block_message") {
      return {
        type: toAutoModActionType(action),
        metadata: action.customMessage ? { customMessage: action.customMessage } : undefined,
      };
    }
    if (action.type === "alert") {
      const channelId = state.channels[action.channelKey];
      return {
        type: toAutoModActionType(action),
        metadata: channelId ? { channel: channelId } : undefined,
      };
    }
    return {
      type: toAutoModActionType(action),
      metadata: { durationSeconds: action.durationSeconds },
    };
  });

  const triggerMetadata =
    rule.trigger.type === "mention_spam"
      ? { mentionTotalLimit: rule.trigger.limit }
      : rule.trigger.type === "keyword_preset"
        ? {
            presets: rule.trigger.presets.map(toAutoModPresetType),
            allowList: rule.trigger.allowList,
          }
        : rule.trigger.type === "keyword"
          ? {
              keywordFilter: rule.trigger.keywords,
              regexPatterns: rule.trigger.regexPatterns,
              allowList: rule.trigger.allowList,
            }
          : {};

  const mappedId = state.autoMod[rule.key];
  const existing =
    (mappedId ? guild.autoModerationRules.cache.get(mappedId) : undefined) ??
    guild.autoModerationRules.cache.find((r) => r.name === rule.name);

  try {
    if (!existing) {
      const created = await guild.autoModerationRules.create({
        name: rule.name,
        eventType: AutoModerationRuleEventType.MessageSend,
        triggerType: toAutoModTriggerType(rule.trigger),
        triggerMetadata,
        actions: actions as never,
        enabled: rule.enabled,
        exemptRoles,
        exemptChannels,
        reason: "OrderedBy reconcile",
      });
      state.autoMod[rule.key] = created.id;
      applied.push(`+ automod "${rule.name}"`);
    } else {
      state.autoMod[rule.key] = existing.id;
      const changes = getAutoModChanges(existing, rule, state.roles, state.channels);
      if (changes.length > 0) {
        await existing.edit({
          name: rule.name,
          triggerMetadata,
          actions: actions as never,
          enabled: rule.enabled,
          exemptRoles,
          exemptChannels,
          reason: "OrderedBy reconcile",
        });
        applied.push(`~ automod "${rule.name}" (${changes.join(", ")})`);
      }
    }
  } catch (err) {
    warnings.push(
      `AutoMod rule "${rule.name}" skipped: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function applyGuild(
  guild: Guild,
  blueprint: GuildBlueprint,
  state: GuildState,
  statePath: string,
  options: ReconcileOptions,
): Promise<ApplyReport> {
  const plan = await planGuild(guild, blueprint, state, options);
  const applied: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  const hasCommunity = guild.features.includes("COMMUNITY");
  const hasRoleIcons = guild.features.includes("ROLE_ICONS");
  state.assetHashes ??= {};
  state.stickers ??= {};

  const botMember = await guild.members.fetchMe();
  const botHighestPosition = botMember.roles.highest.position;

  // 1. Roles (create / update)
  let createdAnyRole = false;
  const managedRoles: Array<{ spec: GuildBlueprint["roles"][number]; role: Role }> = [];
  for (const roleSpec of blueprint.roles) {
    const existing = findExistingRole(guild, roleSpec.key, roleSpec.name, state);
    const desiredPerms = new PermissionsBitField(permissionsToBitfield(roleSpec.permissions));
    const desiredColor = hexToInt(roleSpec.color);
    const roleIconHash = roleSpec.iconPath
      ? hashAssetFile(resolveBlueprintAsset(options.baseDir, roleSpec.iconPath))
      : null;

    if (!existing) {
      const createRoleOpts: Parameters<Guild["roles"]["create"]>[0] = {
        name: roleSpec.name,
        colors: { primaryColor: desiredColor },
        hoist: roleSpec.hoist,
        mentionable: roleSpec.mentionable,
        permissions: desiredPerms,
        reason: "OrderedBy reconcile",
      };
      if (hasRoleIcons) {
        if (roleSpec.iconPath) {
          createRoleOpts.icon = readFileSync(
            resolveBlueprintAsset(options.baseDir, roleSpec.iconPath),
          );
        } else if (roleSpec.unicodeEmoji) {
          createRoleOpts.unicodeEmoji = roleSpec.unicodeEmoji;
        }
      }
      const created = await guild.roles.create(createRoleOpts);
      createdAnyRole = true;
      state.roles[roleSpec.key] = created.id;
      if (hasRoleIcons && roleIconHash) {
        state.assetHashes[`role-icon:${roleSpec.key}`] = roleIconHash;
      }
      managedRoles.push({ spec: roleSpec, role: created });
      applied.push(`+ role "${roleSpec.name}" (${created.id})`);
    } else {
      state.roles[roleSpec.key] = existing.id;
      const changes = getRoleChanges(existing, roleSpec, hasRoleIcons, state, options.baseDir);
      if (changes.length > 0) {
        if (!existing.editable || existing.position >= botHighestPosition) {
          warnings.push(
            `Role "${existing.name}" is at or above the bot's highest role; move the bot role higher in Discord to manage it.`,
          );
        } else {
          const editRoleOpts: Parameters<Role["edit"]>[0] = {
            name: roleSpec.name,
            colors: { primaryColor: desiredColor },
            hoist: roleSpec.hoist,
            mentionable: roleSpec.mentionable,
            permissions: desiredPerms,
            reason: "OrderedBy reconcile",
          };
          if (hasRoleIcons) {
            if (roleSpec.iconPath) {
              const prevHash = state.assetHashes[`role-icon:${roleSpec.key}`];
              if (!existing.icon || (roleIconHash && prevHash && prevHash !== roleIconHash)) {
                editRoleOpts.icon = readFileSync(
                  resolveBlueprintAsset(options.baseDir, roleSpec.iconPath),
                );
              }
            } else if (roleSpec.unicodeEmoji !== undefined) {
              editRoleOpts.unicodeEmoji = roleSpec.unicodeEmoji;
            }
          }
          await existing.edit(editRoleOpts);
          if (hasRoleIcons && roleIconHash) {
            state.assetHashes[`role-icon:${roleSpec.key}`] = roleIconHash;
          }
          applied.push(`~ role "${roleSpec.name}" (${changes.join(", ")})`);
        }
      } else if (hasRoleIcons && roleIconHash && existing.icon && !state.assetHashes[`role-icon:${roleSpec.key}`]) {
        state.assetHashes[`role-icon:${roleSpec.key}`] = roleIconHash;
      }
      managedRoles.push({ spec: roleSpec, role: existing });
    }
  }

  // Reorder editable roles to match blueprint top-to-bottom order (only if out of order)
  if (createdAnyRole && managedRoles.length > 1) {
    await guild.roles.fetch();
  }
  const refreshedRoles = managedRoles
    .map((m) => ({ spec: m.spec, role: guild.roles.cache.get(m.role.id) ?? m.role }))
    .filter((m) => m.role.editable && m.role.position < botMember.roles.highest.position);

  const alreadyOrdered = refreshedRoles.every(
    (m, idx) => idx === 0 || refreshedRoles[idx - 1]!.role.position > m.role.position,
  );
  if (refreshedRoles.length > 1 && !alreadyOrdered) {
    const existingSlots = refreshedRoles
      .map((m) => m.role.position)
      .sort((a, b) => b - a);
    const hasUniqueSlots = new Set(existingSlots).size === existingSlots.length;
    const maxPos = Math.max(1, botMember.roles.highest.position - 1);
    const positionUpdates = refreshedRoles.map((m, idx) => ({
      role: m.role.id,
      position: hasUniqueSlots
        ? Math.max(1, existingSlots[idx]!)
        : Math.max(1, maxPos - idx),
    }));
    try {
      await guild.roles.setPositions(positionUpdates);
    } catch (err) {
      warnings.push(
        `Could not reorder roles: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  saveGuildState(statePath, state);

  // 2. Categories & Channels
  for (const [catIdx, cat] of blueprint.categories.entries()) {
    const catOverwrites = resolvePermissionOverwrites(cat.permissions, guild.id, state.roles);
    let category = findExistingCategory(guild, cat.key, cat.name, state);

    if (!category) {
      category = await guild.channels.create({
        name: cat.name,
        type: ChannelType.GuildCategory,
        position: catIdx,
        permissionOverwrites: catOverwrites.overwrites,
        reason: "OrderedBy reconcile",
      });
      state.categories[cat.key] = category.id;
      applied.push(`+ category "${cat.name}" (${category.id})`);
    } else {
      state.categories[cat.key] = category.id;
      const needsName = category.name !== cat.name;
      const needsPerms = overwritesDiffer(
        catOverwrites.normalized,
        extractRoleOverwrites(category),
      );
      if (needsName || needsPerms) {
        await category.edit({
          name: cat.name,
          permissionOverwrites: catOverwrites.overwrites,
          reason: "OrderedBy reconcile",
        });
        applied.push(`~ category "${cat.name}"`);
      }
    }

    for (const [chIdx, ch] of cat.channels.entries()) {
      const targetType = toDiscordChannelType(ch.type, hasCommunity);
      const desiredName = normalizeChannelName(ch.name, ch.type);
      const { rules } = getEffectiveChannelRules(cat, ch);
      const chOverwrites = resolvePermissionOverwrites(rules, guild.id, state.roles);

      let existingCh = findExistingChannel(guild, ch, category.id, state);

      if (!existingCh) {
        const createOpts: GuildChannelCreateOptions = {
          name: desiredName,
          type: targetType,
          parent: category.id,
          position: chIdx,
          nsfw: ch.nsfw,
          permissionOverwrites: chOverwrites.overwrites,
          reason: "OrderedBy reconcile",
        };
        if (targetType !== ChannelType.GuildVoice && targetType !== ChannelType.GuildStageVoice) {
          if (ch.topic) createOpts.topic = ch.topic;
          if (ch.slowmodeSeconds > 0) createOpts.rateLimitPerUser = ch.slowmodeSeconds;
        }
        if (targetType === ChannelType.GuildVoice || targetType === ChannelType.GuildStageVoice) {
          if (ch.userLimit !== undefined) createOpts.userLimit = ch.userLimit;
          if (ch.bitrate !== undefined) createOpts.bitrate = ch.bitrate;
        }
        if (targetType === ChannelType.GuildForum) {
          if (ch.forumTags?.length) {
            createOpts.availableTags = ch.forumTags.map((t) => ({
              name: t.name,
              moderated: t.moderated,
              emoji: t.emoji ? { id: null, name: t.emoji } : null,
            }));
          }
          if (ch.defaultReactionEmoji) {
            createOpts.defaultReactionEmoji = { id: null, name: ch.defaultReactionEmoji };
          }
          if (ch.defaultSortOrder) {
            createOpts.defaultSortOrder = toForumSortOrder(ch.defaultSortOrder) ?? undefined;
          }
          if (ch.defaultForumLayout) {
            createOpts.defaultForumLayout = toForumLayout(ch.defaultForumLayout);
          }
        }

        existingCh = await guild.channels.create(createOpts);
        state.channels[ch.key] = existingCh.id;
        applied.push(`+ channel #${desiredName} (${existingCh.id})`);
      } else {
        state.channels[ch.key] = existingCh.id;
        const changes = getChannelChanges(
          existingCh,
          ch,
          cat,
          category.id,
          guild,
          state.roles,
        );
        if (changes.length > 0) {
          if (
            existingCh.type === ChannelType.GuildVoice ||
            existingCh.type === ChannelType.GuildStageVoice
          ) {
            await (existingCh as VoiceChannel).edit({
              name: desiredName,
              parent: category.id,
              nsfw: ch.nsfw,
              userLimit: ch.userLimit,
              bitrate: ch.bitrate,
              permissionOverwrites: chOverwrites.overwrites,
              reason: "OrderedBy reconcile",
            });
          } else if (existingCh.type === ChannelType.GuildForum) {
            const forum = existingCh as ForumChannel;
            await forum.edit({
              name: desiredName,
              parent: category.id,
              topic: ch.topic ?? null,
              nsfw: ch.nsfw,
              rateLimitPerUser: ch.slowmodeSeconds,
              permissionOverwrites: chOverwrites.overwrites,
              availableTags: ch.forumTags?.map((t) => ({
                name: t.name,
                moderated: t.moderated,
                emoji: t.emoji ? { id: null, name: t.emoji } : null,
              })),
              defaultReactionEmoji: ch.defaultReactionEmoji
                ? { id: null, name: ch.defaultReactionEmoji }
                : undefined,
              defaultSortOrder: toForumSortOrder(ch.defaultSortOrder),
              defaultForumLayout: toForumLayout(ch.defaultForumLayout),
              reason: "OrderedBy reconcile",
            });
          } else {
            await (existingCh as TextChannel).edit({
              name: desiredName,
              parent: category.id,
              topic: ch.topic ?? null,
              nsfw: ch.nsfw,
              rateLimitPerUser: ch.slowmodeSeconds,
              permissionOverwrites: chOverwrites.overwrites,
              reason: "OrderedBy reconcile",
            });
          }
          applied.push(`~ channel #${desiredName} (${changes.join(", ")})`);
        }
      }
    }
  }
  // Reorder categories & channels within each category if out of blueprint order
  if (typeof guild.channels.setPositions === "function") {
    const positionUpdates: Array<{ channel: string; position: number }> = [];
    const managedCats = blueprint.categories
      .map((c) => {
        const id = state.categories[c.key];
        const live = id ? guild.channels.cache.get(id) : undefined;
        return live ? { key: c.key, id: live.id, position: "position" in live ? live.position : 0 } : null;
      })
      .filter((x): x is { key: string; id: string; position: number } => x !== null);

    const catsOrdered = managedCats.every(
      (c, idx) => idx === 0 || managedCats[idx - 1]!.position < c.position,
    );
    if (managedCats.length > 1 && !catsOrdered) {
      managedCats.forEach((c, idx) => {
        positionUpdates.push({ channel: c.id, position: idx });
      });
    }

    for (const cat of blueprint.categories) {
      const managedChs = cat.channels
        .map((ch) => {
          const id = state.channels[ch.key];
          const live = id ? guild.channels.cache.get(id) : undefined;
          return live ? { key: ch.key, id: live.id, position: "position" in live ? live.position : 0 } : null;
        })
        .filter((x): x is { key: string; id: string; position: number } => x !== null);

      const chsOrdered = managedChs.every(
        (c, idx) => idx === 0 || managedChs[idx - 1]!.position < c.position,
      );
      if (managedChs.length > 1 && !chsOrdered) {
        managedChs.forEach((c, idx) => {
          positionUpdates.push({ channel: c.id, position: idx });
        });
      }
    }

    if (positionUpdates.length > 0) {
      try {
        await guild.channels.setPositions(positionUpdates);
        applied.push(`~ reordered ${positionUpdates.length} category/channel position(s)`);
      } catch (err) {
        warnings.push(
          `Could not reorder categories/channels: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
  saveGuildState(statePath, state);

  // 3. Server Profile
  if (options.syncServerProfile !== false) {
    state.assetHashes ??= {};
    const iconHash = blueprint.server.iconPath
      ? hashAssetFile(resolveBlueprintAsset(options.baseDir, blueprint.server.iconPath))
      : null;
    const bannerHash = blueprint.server.bannerPath
      ? hashAssetFile(resolveBlueprintAsset(options.baseDir, blueprint.server.bannerPath))
      : null;

    const serverChanges = getServerProfileChanges(
      guild,
      blueprint,
      hasCommunity,
      state.channels,
      state,
      options.baseDir,
    );
    if (serverChanges.length > 0) {
      try {
        const editData: Parameters<Guild["edit"]>[0] = {
          name: blueprint.server.name,
          verificationLevel: toVerificationLevel(blueprint.server.verificationLevel),
          defaultMessageNotifications: toMessageNotifications(
            blueprint.server.defaultMessageNotifications,
          ),
          explicitContentFilter: toExplicitContentFilter(
            blueprint.server.explicitContentFilter,
          ),
          reason: "OrderedBy reconcile",
        };

        if (
          blueprint.server.systemChannelKey &&
          state.channels[blueprint.server.systemChannelKey]
        ) {
          editData.systemChannel = state.channels[blueprint.server.systemChannelKey];
        }
        if (hasCommunity) {
          if (blueprint.server.description !== undefined) {
            editData.description = blueprint.server.description;
          }
          if (
            blueprint.server.rulesChannelKey &&
            state.channels[blueprint.server.rulesChannelKey]
          ) {
            editData.rulesChannel = state.channels[blueprint.server.rulesChannelKey];
          }
          if (
            blueprint.server.publicUpdatesChannelKey &&
            state.channels[blueprint.server.publicUpdatesChannelKey]
          ) {
            editData.publicUpdatesChannel =
              state.channels[blueprint.server.publicUpdatesChannelKey];
          }
        }
        const shouldUploadIcon = Boolean(
          blueprint.server.iconPath &&
            (!guild.icon ||
              (iconHash && state.assetHashes["server:icon"] && state.assetHashes["server:icon"] !== iconHash)),
        );
        if (shouldUploadIcon && blueprint.server.iconPath) {
          editData.icon = readFileSync(
            resolveBlueprintAsset(options.baseDir, blueprint.server.iconPath),
          );
        }
        const shouldUploadBanner = Boolean(
          blueprint.server.bannerPath &&
            guild.features.includes("BANNER") &&
            (!guild.banner ||
              (bannerHash &&
                state.assetHashes["server:banner"] &&
                state.assetHashes["server:banner"] !== bannerHash)),
        );
        if (shouldUploadBanner && blueprint.server.bannerPath) {
          editData.banner = readFileSync(
            resolveBlueprintAsset(options.baseDir, blueprint.server.bannerPath),
          );
        }
        await guild.edit(editData);
        if (iconHash && (shouldUploadIcon || guild.icon)) {
          state.assetHashes["server:icon"] = iconHash;
        }
        if (bannerHash && (shouldUploadBanner || guild.banner)) {
          state.assetHashes["server:banner"] = bannerHash;
        }
        saveGuildState(statePath, state);
        applied.push(`~ server profile "${blueprint.server.name}" (${serverChanges.join(", ")})`);
      } catch (err) {
        warnings.push(
          `Server profile update partially skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else {
      // Seed hashes for already-present server assets without forcing an edit
      let seeded = false;
      if (iconHash && guild.icon && !state.assetHashes["server:icon"]) {
        state.assetHashes["server:icon"] = iconHash;
        seeded = true;
      }
      if (bannerHash && guild.banner && !state.assetHashes["server:banner"]) {
        state.assetHashes["server:banner"] = bannerHash;
        seeded = true;
      }
      if (seeded) saveGuildState(statePath, state);
    }

    // Community Welcome Screen
    if (blueprint.server.welcomeScreen && hasCommunity) {
      const wsHash = hashAssetString(JSON.stringify(blueprint.server.welcomeScreen));
      if (state.assetHashes["server:welcomeScreen"] !== wsHash && typeof guild.editWelcomeScreen === "function") {
        try {
          await guild.editWelcomeScreen({
            enabled: blueprint.server.welcomeScreen.enabled,
            description: blueprint.server.welcomeScreen.description,
            welcomeChannels: blueprint.server.welcomeScreen.channels
              .map((wc) => {
                const chId = state.channels[wc.channelKey];
                return chId
                  ? {
                      channel: chId,
                      description: wc.description,
                      emoji: wc.emoji,
                    }
                  : null;
              })
              .filter((x): x is NonNullable<typeof x> => x !== null),
          });
          state.assetHashes["server:welcomeScreen"] = wsHash;
          saveGuildState(statePath, state);
          applied.push(`~ server welcome screen`);
        } catch (err) {
          warnings.push(
            `Welcome Screen sync skipped: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    // Community Onboarding
    if (blueprint.server.onboarding && hasCommunity) {
      const obHash = hashAssetString(JSON.stringify(blueprint.server.onboarding));
      if (state.assetHashes["server:onboarding"] !== obHash && typeof guild.editOnboarding === "function") {
        try {
          const ob = blueprint.server.onboarding;
          await guild.editOnboarding({
            enabled: ob.enabled,
            mode:
              ob.mode === "advanced"
                ? GuildOnboardingMode.OnboardingAdvanced
                : GuildOnboardingMode.OnboardingDefault,
            defaultChannels: ob.defaultChannelKeys
              .map((k) => state.channels[k])
              .filter((id): id is string => Boolean(id)),
            prompts: ob.prompts.map((p) => ({
              title: p.title,
              singleSelect: p.singleSelect,
              required: p.required,
              inOnboarding: p.inOnboarding,
              type:
                p.type === "dropdown"
                  ? GuildOnboardingPromptType.Dropdown
                  : GuildOnboardingPromptType.MultipleChoice,
              options: p.options.map((opt) => ({
                title: opt.title,
                description: opt.description,
                emoji: opt.emoji,
                channels: opt.channelKeys
                  .map((k) => state.channels[k])
                  .filter((id): id is string => Boolean(id)),
                roles: opt.roleKeys
                  .map((k) => state.roles[k])
                  .filter((id): id is string => Boolean(id)),
              })),
            })),
            reason: "OrderedBy reconcile",
          });
          state.assetHashes["server:onboarding"] = obHash;
          saveGuildState(statePath, state);
          applied.push(`~ server onboarding`);
        } catch (err) {
          warnings.push(
            `Onboarding sync skipped: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  // 4. Emojis
  if (options.syncEmojis !== false) {
    state.assetHashes ??= {};
    for (const emojiSpec of blueprint.emojis) {
      const mappedId = state.emojis[emojiSpec.key];
      const existing =
        (mappedId ? guild.emojis.cache.get(mappedId) : undefined) ??
        guild.emojis.cache.find((e) => e.name === emojiSpec.name);
      const assetPath = resolveBlueprintAsset(options.baseDir, emojiSpec.imagePath);
      const currentHash = hashAssetFile(assetPath);
      const hashKey = `emoji:${emojiSpec.key}`;
      const prevHash = state.assetHashes[hashKey];
      const assetChanged = Boolean(existing && currentHash && prevHash && prevHash !== currentHash);

      if (existing && !assetChanged) {
        state.emojis[emojiSpec.key] = existing.id;
        if (currentHash && !prevHash) state.assetHashes[hashKey] = currentHash;
        continue;
      }
      try {
        if (existing && assetChanged) {
          await existing.delete("OrderedBy emoji asset update");
        }
        const image = readFileSync(assetPath);
        const created = await guild.emojis.create({
          attachment: image,
          name: emojiSpec.name,
          reason: "OrderedBy reconcile",
        });
        state.emojis[emojiSpec.key] = created.id;
        if (currentHash) state.assetHashes[hashKey] = currentHash;
        applied.push(
          assetChanged ? `~ emoji :${emojiSpec.name}: (updated asset)` : `+ emoji :${emojiSpec.name}:`,
        );
      } catch (err) {
        warnings.push(
          `Emoji :${emojiSpec.name}: skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    for (const stickerSpec of blueprint.stickers ?? []) {
      const mappedId = state.stickers[stickerSpec.key];
      const existing =
        (mappedId ? guild.stickers?.cache.get(mappedId) : undefined) ??
        guild.stickers?.cache.find((s) => s.name === stickerSpec.name);
      const assetPath = resolveBlueprintAsset(options.baseDir, stickerSpec.imagePath);
      const currentHash = hashAssetFile(assetPath);
      const hashKey = `sticker:${stickerSpec.key}`;
      const prevHash = state.assetHashes[hashKey];
      const assetChanged = Boolean(existing && currentHash && prevHash && prevHash !== currentHash);

      if (existing && !assetChanged) {
        state.stickers[stickerSpec.key] = existing.id;
        if (currentHash && !prevHash) state.assetHashes[hashKey] = currentHash;
        continue;
      }
      if (!guild.stickers) continue;
      try {
        if (existing && assetChanged) {
          await existing.delete("OrderedBy sticker asset update");
        }
        const file = readFileSync(assetPath);
        const created = await guild.stickers.create({
          file,
          name: stickerSpec.name,
          tags: stickerSpec.tags,
          description: stickerSpec.description ?? "",
          reason: "OrderedBy reconcile",
        });
        state.stickers[stickerSpec.key] = created.id;
        if (currentHash) state.assetHashes[hashKey] = currentHash;
        applied.push(
          assetChanged ? `~ sticker "${stickerSpec.name}" (updated asset)` : `+ sticker "${stickerSpec.name}"`,
        );
      } catch (err) {
        warnings.push(
          `Sticker "${stickerSpec.name}" skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    saveGuildState(statePath, state);
  }

  // 5. AutoMod
  if (options.syncAutoMod !== false) {
    for (const rule of blueprint.autoMod) {
      await syncAutoModRule(guild, rule, state, applied, warnings);
    }
    saveGuildState(statePath, state);
  }

  // 6. Managed Panels
  if (options.syncPanels !== false) {
    for (const panel of blueprint.panels) {
      const channelId = state.channels[panel.channelKey];
      if (!channelId) {
        errors.push(`Panel "${panel.key}" target channel "${panel.channelKey}" not found.`);
        continue;
      }
      const channel = guild.channels.cache.get(channelId);
      if (!channel || !channel.isTextBased()) {
        errors.push(`Panel "${panel.key}" channel ${channelId} is not text-based.`);
        continue;
      }
      const textChannel = channel as GuildTextBasedChannel;
      const rendered = renderPanel(panel, blueprint, {
        channelIds: state.channels,
        roleIds: state.roles,
      });

      const prev = state.panels[panel.key];
      let existingMsg = null;
      if (prev && prev.channelId === channelId) {
        existingMsg = await textChannel.messages.fetch(prev.messageId).catch(() => null);
      }

      if (existingMsg) {
        if (prev?.hash !== rendered.hash) {
          await existingMsg.edit({
            content: rendered.payload.content,
            embeds: rendered.payload.embeds,
            components: rendered.payload.components,
          });
          state.panels[panel.key] = {
            channelId,
            messageId: existingMsg.id,
            hash: rendered.hash,
          };
          applied.push(`~ panel "${panel.key}" in #${textChannel.name}`);
        }
        if (panel.pin && !existingMsg.pinned) {
          await existingMsg.pin("OrderedBy managed panel").catch(() => null);
        }
      } else {
        const sent = await textChannel.send(rendered.payload);
        if (panel.pin) {
          await sent.pin("OrderedBy managed panel").catch(() => null);
        }
        state.panels[panel.key] = {
          channelId,
          messageId: sent.id,
          hash: rendered.hash,
        };
        applied.push(`+ panel "${panel.key}" in #${textChannel.name}`);
      }
    }
    saveGuildState(statePath, state);
  }

  // 7. Optional Prune (strictly limited to state-tracked items removed from blueprint)
  if (options.prune) {
    const bpChannelKeys = new Set(
      blueprint.categories.flatMap((c) => c.channels.map((ch) => ch.key)),
    );
    for (const [key, id] of Object.entries(state.channels)) {
      if (!bpChannelKeys.has(key)) {
        const ch = guild.channels.cache.get(id);
        if (ch) {
          await ch.delete("OrderedBy prune").catch((err) => {
            warnings.push(`Failed to prune channel ${key}: ${String(err)}`);
          });
          applied.push(`- channel "${ch.name}"`);
        }
        delete state.channels[key];
      }
    }

    const bpCatKeys = new Set(blueprint.categories.map((c) => c.key));
    for (const [key, id] of Object.entries(state.categories)) {
      if (!bpCatKeys.has(key)) {
        const cat = guild.channels.cache.get(id);
        if (cat) {
          await cat.delete("OrderedBy prune").catch((err) => {
            warnings.push(`Failed to prune category ${key}: ${String(err)}`);
          });
          applied.push(`- category "${cat.name}"`);
        }
        delete state.categories[key];
      }
    }

    const bpRoleKeys = new Set(blueprint.roles.map((r) => r.key));
    for (const [key, id] of Object.entries(state.roles)) {
      if (!bpRoleKeys.has(key)) {
        const role = guild.roles.cache.get(id);
        if (role && role.position < botHighestPosition) {
          await role.delete("OrderedBy prune").catch((err) => {
            warnings.push(`Failed to prune role ${key}: ${String(err)}`);
          });
          applied.push(`- role "${role.name}"`);
        }
        delete state.roles[key];
      }
    }

    const bpAutoModKeys = new Set(blueprint.autoMod.map((r) => r.key));
    for (const [key, id] of Object.entries(state.autoMod)) {
      if (!bpAutoModKeys.has(key)) {
        const rule = guild.autoModerationRules.cache.get(id);
        if (rule) {
          await rule.delete("OrderedBy prune").catch((err) => {
            warnings.push(`Failed to prune AutoMod rule ${key}: ${String(err)}`);
          });
          applied.push(`- automod "${rule.name}"`);
        }
        delete state.autoMod[key];
      }
    }

    const bpEmojiKeys = new Set(blueprint.emojis.map((e) => e.key));
    for (const [key, id] of Object.entries(state.emojis)) {
      if (!bpEmojiKeys.has(key)) {
        const emoji = guild.emojis.cache.get(id);
        if (emoji) {
          await emoji.delete("OrderedBy prune").catch((err) => {
            warnings.push(`Failed to prune emoji ${key}: ${String(err)}`);
          });
          applied.push(`- emoji :${emoji.name}:`);
        }
        delete state.emojis[key];
        if (state.assetHashes) delete state.assetHashes[`emoji:${key}`];
      }
    }

    const bpStickerKeys = new Set((blueprint.stickers ?? []).map((s) => s.key));
    for (const [key, id] of Object.entries(state.stickers ?? {})) {
      if (!bpStickerKeys.has(key)) {
        const sticker = guild.stickers?.cache.get(id);
        if (sticker) {
          await sticker.delete("OrderedBy prune").catch((err) => {
            warnings.push(`Failed to prune sticker ${key}: ${String(err)}`);
          });
          applied.push(`- sticker "${sticker.name}"`);
        }
        delete state.stickers[key];
        if (state.assetHashes) delete state.assetHashes[`sticker:${key}`];
      }
    }

    const bpPanelKeys = new Set(blueprint.panels.map((p) => p.key));
    for (const [key, panelState] of Object.entries(state.panels)) {
      if (!bpPanelKeys.has(key)) {
        const ch = guild.channels.cache.get(panelState.channelId);
        if (ch && ch.isTextBased()) {
          const msg = await (ch as GuildTextBasedChannel).messages
            .fetch(panelState.messageId)
            .catch(() => null);
          if (msg) {
            await msg.delete().catch((err) => {
              warnings.push(`Failed to prune panel message ${key}: ${String(err)}`);
            });
          }
        }
        applied.push(`- panel "${key}"`);
        delete state.panels[key];
      }
    }
    saveGuildState(statePath, state);
  }

  return { plan, applied, warnings, errors };
}
