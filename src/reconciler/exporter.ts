import {
  AutoModerationActionType,
  AutoModerationRuleKeywordPresetType,
  AutoModerationRuleTriggerType,
  ChannelType,
  type CategoryChannel,
  type ForumChannel,
  type Guild,
  type GuildBasedChannel,
  GuildDefaultMessageNotifications,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
  OverwriteType,
  type VoiceChannel,
} from "discord.js";
import type {
  AutoModRuleSpec,
  CategorySpec,
  ChannelSpec,
  GuildBlueprint,
  PermissionRule,
  RoleSpec,
} from "../schema/blueprint.js";
import { type GuildState, createEmptyState } from "../state/store.js";
import { bitfieldToPermissions } from "./helpers.js";

function toSlug(input: string, used: Set<string>): string {
  const base =
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "item";
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n++}`;
  }
  used.add(candidate);
  return candidate;
}

function exportOverwrites(
  channel: GuildBasedChannel,
  guildId: string,
  roleKeyById: Map<string, string>,
): PermissionRule[] {
  if (!("permissionOverwrites" in channel)) return [];
  const rules: PermissionRule[] = [];
  for (const ow of channel.permissionOverwrites.cache.values()) {
    if (ow.type !== OverwriteType.Role) continue;
    const role = ow.id === guildId ? "@everyone" : roleKeyById.get(ow.id);
    if (!role) continue;
    const allow = bitfieldToPermissions(ow.allow.bitfield);
    const deny = bitfieldToPermissions(ow.deny.bitfield);
    if (allow.length === 0 && deny.length === 0) continue;
    rules.push({ role, allow, deny });
  }
  return rules;
}

function fromChannelType(type: ChannelType): ChannelSpec["type"] | null {
  switch (type) {
    case ChannelType.GuildText:
      return "text";
    case ChannelType.GuildAnnouncement:
      return "announcement";
    case ChannelType.GuildForum:
      return "forum";
    case ChannelType.GuildVoice:
      return "voice";
    case ChannelType.GuildStageVoice:
      return "stage";
    default:
      return null;
  }
}

function fromPresetType(
  preset: AutoModerationRuleKeywordPresetType,
): "profanity" | "sexual_content" | "slurs" | null {
  switch (preset) {
    case AutoModerationRuleKeywordPresetType.Profanity:
      return "profanity";
    case AutoModerationRuleKeywordPresetType.SexualContent:
      return "sexual_content";
    case AutoModerationRuleKeywordPresetType.Slurs:
      return "slurs";
    default:
      return null;
  }
}

export interface ExportWithStateResult {
  blueprint: GuildBlueprint;
  state: GuildState;
}

export async function exportGuildWithState(guild: Guild): Promise<ExportWithStateResult> {
  await Promise.all([
    guild.roles.fetch(),
    guild.channels.fetch(),
    guild.autoModerationRules.fetch().catch(() => null),
  ]);

  const blueprintId = toSlug(guild.name, new Set());
  const state = createEmptyState(guild.id, blueprintId);

  const usedRoleKeys = new Set<string>();
  const roleKeyById = new Map<string, string>();

  const roles: RoleSpec[] = [...guild.roles.cache.values()]
    .filter((r) => !r.managed && r.id !== guild.id)
    .sort((a, b) => b.position - a.position)
    .map((r) => {
      const key = toSlug(r.name, usedRoleKeys);
      roleKeyById.set(r.id, key);
      state.roles[key] = r.id;
      return {
        key,
        name: r.name,
        color: r.hexColor.toUpperCase() === "#000000" ? "#99AAB5" : r.hexColor.toUpperCase(),
        hoist: r.hoist,
        mentionable: r.mentionable,
        permissions: bitfieldToPermissions(r.permissions.bitfield),
        category: "custom",
        selfAssignable: false,
        assignOnJoin: false,
        assignOnRulesAccept: false,
      };
    });

  const usedCatKeys = new Set<string>();
  const usedChKeys = new Set<string>();
  const channelKeyById = new Map<string, string>();

  const categoriesRaw = [...guild.channels.cache.values()]
    .filter((c): c is CategoryChannel => c.type === ChannelType.GuildCategory)
    .sort((a, b) => a.position - b.position);

  const convertChannel = (ch: GuildBasedChannel): ChannelSpec | null => {
    const chType = fromChannelType(ch.type);
    if (!chType) return null;
    const key = toSlug(ch.name, usedChKeys);
    channelKeyById.set(ch.id, key);
    state.channels[key] = ch.id;

    const spec: ChannelSpec = {
      key,
      name: ch.name,
      type: chType,
      topic: "topic" in ch && ch.topic ? ch.topic : undefined,
      slowmodeSeconds: "rateLimitPerUser" in ch ? (ch.rateLimitPerUser ?? 0) : 0,
      nsfw: "nsfw" in ch ? Boolean(ch.nsfw) : false,
      permissions: exportOverwrites(ch, guild.id, roleKeyById),
    };

    if (ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice) {
      const voice = ch as VoiceChannel;
      if (voice.userLimit > 0) spec.userLimit = voice.userLimit;
      if ("bitrate" in voice && typeof voice.bitrate === "number" && voice.bitrate >= 8000) {
        spec.bitrate = voice.bitrate;
      }
    }

    if (ch.type === ChannelType.GuildForum) {
      const forum = ch as ForumChannel;
      if (forum.availableTags.length > 0) {
        spec.forumTags = forum.availableTags.map((t) => ({
          name: t.name,
          moderated: t.moderated,
          emoji: t.emoji?.name ?? undefined,
        }));
      }
    }

    return spec;
  };

  const categories: CategorySpec[] = categoriesRaw.map((cat) => {
    const catKey = toSlug(cat.name, usedCatKeys);
    state.categories[catKey] = cat.id;

    const children = [...guild.channels.cache.values()]
      .filter((c) => c.parentId === cat.id)
      .sort((a, b) => ("position" in a ? a.position : 0) - ("position" in b ? b.position : 0))
      .map(convertChannel)
      .filter((c): c is ChannelSpec => c !== null);

    return {
      key: catKey,
      name: cat.name,
      permissions: exportOverwrites(cat, guild.id, roleKeyById),
      channels: children,
    };
  });

  // Preserve uncategorized channels in a fallback category so nothing is dropped
  const uncategorized = [...guild.channels.cache.values()]
    .filter((c) => c.type !== ChannelType.GuildCategory && !c.parentId)
    .sort((a, b) => ("position" in a ? a.position : 0) - ("position" in b ? b.position : 0))
    .map(convertChannel)
    .filter((c): c is ChannelSpec => c !== null);

  if (uncategorized.length > 0) {
    categories.unshift({
      key: toSlug("uncategorized", usedCatKeys),
      name: "GENERAL",
      permissions: [],
      channels: uncategorized,
    });
  }

  // Export AutoMod rules
  const usedAutoModKeys = new Set<string>();
  const autoMod: AutoModRuleSpec[] = [];
  for (const rule of guild.autoModerationRules.cache.values()) {
    let trigger: AutoModRuleSpec["trigger"] | null = null;
    if (rule.triggerType === AutoModerationRuleTriggerType.Keyword) {
      trigger = {
        type: "keyword",
        keywords: [...(rule.triggerMetadata.keywordFilter ?? [])],
        regexPatterns: [...(rule.triggerMetadata.regexPatterns ?? [])],
        allowList: [...(rule.triggerMetadata.allowList ?? [])],
      };
    } else if (rule.triggerType === AutoModerationRuleTriggerType.KeywordPreset) {
      const presets = (rule.triggerMetadata.presets ?? [])
        .map(fromPresetType)
        .filter((p): p is "profanity" | "sexual_content" | "slurs" => p !== null);
      if (presets.length > 0) {
        trigger = {
          type: "keyword_preset",
          presets,
          allowList: [...(rule.triggerMetadata.allowList ?? [])],
        };
      }
    } else if (rule.triggerType === AutoModerationRuleTriggerType.MentionSpam) {
      trigger = {
        type: "mention_spam",
        limit: Math.max(1, Math.min(50, rule.triggerMetadata.mentionTotalLimit ?? 5)),
      };
    } else if (rule.triggerType === AutoModerationRuleTriggerType.Spam) {
      trigger = { type: "spam" };
    }

    if (!trigger) continue;

    const actions: AutoModRuleSpec["actions"] = [];
    for (const action of rule.actions) {
      if (action.type === AutoModerationActionType.BlockMessage) {
        actions.push({
          type: "block_message",
          customMessage: action.metadata?.customMessage ?? undefined,
        });
      } else if (action.type === AutoModerationActionType.SendAlertMessage) {
        const chKey = action.metadata?.channelId
          ? channelKeyById.get(action.metadata.channelId)
          : undefined;
        if (chKey) {
          actions.push({ type: "alert", channelKey: chKey });
        }
      } else if (action.type === AutoModerationActionType.Timeout) {
        actions.push({
          type: "timeout",
          durationSeconds: Math.max(1, action.metadata?.durationSeconds ?? 60),
        });
      }
    }

    if (actions.length === 0) continue;

    const key = toSlug(rule.name, usedAutoModKeys);
    state.autoMod[key] = rule.id;
    autoMod.push({
      key,
      name: rule.name,
      enabled: rule.enabled,
      trigger,
      exemptRoleKeys: [...rule.exemptRoles.keys()]
        .map((id) => roleKeyById.get(id))
        .filter((k): k is string => Boolean(k)),
      exemptChannelKeys: [...rule.exemptChannels.keys()]
        .map((id) => channelKeyById.get(id))
        .filter((k): k is string => Boolean(k)),
      actions,
    });
  }

  const verificationMap: Record<GuildVerificationLevel, GuildBlueprint["server"]["verificationLevel"]> = {
    [GuildVerificationLevel.None]: "none",
    [GuildVerificationLevel.Low]: "low",
    [GuildVerificationLevel.Medium]: "medium",
    [GuildVerificationLevel.High]: "high",
    [GuildVerificationLevel.VeryHigh]: "very_high",
  };

  const filterMap: Record<GuildExplicitContentFilter, GuildBlueprint["server"]["explicitContentFilter"]> = {
    [GuildExplicitContentFilter.Disabled]: "disabled",
    [GuildExplicitContentFilter.MembersWithoutRoles]: "members_without_roles",
    [GuildExplicitContentFilter.AllMembers]: "all_members",
  };

  const blueprint: GuildBlueprint = {
    schemaVersion: "1",
    id: blueprintId,
    brand: {
      name: guild.name,
      tagline: guild.description ?? `${guild.name} Discord community`,
      accentColor: "#5865F2",
      links: [],
      projects: [],
    },
    server: {
      name: guild.name,
      description: guild.description ?? undefined,
      verificationLevel: verificationMap[guild.verificationLevel] ?? "low",
      defaultMessageNotifications:
        guild.defaultMessageNotifications === GuildDefaultMessageNotifications.AllMessages
          ? "all_messages"
          : "only_mentions",
      explicitContentFilter: filterMap[guild.explicitContentFilter] ?? "all_members",
      systemChannelKey: guild.systemChannelId
        ? channelKeyById.get(guild.systemChannelId)
        : undefined,
      rulesChannelKey: guild.rulesChannelId
        ? channelKeyById.get(guild.rulesChannelId)
        : undefined,
      publicUpdatesChannelKey: guild.publicUpdatesChannelId
        ? channelKeyById.get(guild.publicUpdatesChannelId)
        : undefined,
    },
    roles,
    categories,
    panels: [],
    autoMod,
    emojis: [],
    stickers: [],
    bot: {
      staffRoleKeys: [],
      adminRoleKeys: [],
      catalogCommand: {
        name: "projects",
        description: "Browse projects and official links",
      },
      feedback: { enabled: true },
      logging: {
        memberJoinLeave: true,
        messageDelete: false,
        messageEdit: false,
        modActions: true,
      },
    },
  };

  return { blueprint, state };
}

export async function exportGuildToBlueprint(guild: Guild): Promise<GuildBlueprint> {
  const { blueprint } = await exportGuildWithState(guild);
  return blueprint;
}
