import {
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
  CategorySpec,
  ChannelSpec,
  GuildBlueprint,
  PermissionRule,
  RoleSpec,
} from "../schema/blueprint.js";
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
    default:
      return null;
  }
}

export async function exportGuildToBlueprint(guild: Guild): Promise<GuildBlueprint> {
  await Promise.all([guild.roles.fetch(), guild.channels.fetch()]);

  const usedRoleKeys = new Set<string>();
  const roleKeyById = new Map<string, string>();

  const roles: RoleSpec[] = [...guild.roles.cache.values()]
    .filter((r) => !r.managed && r.id !== guild.id)
    .sort((a, b) => b.position - a.position)
    .map((r) => {
      const key = toSlug(r.name, usedRoleKeys);
      roleKeyById.set(r.id, key);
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

    const spec: ChannelSpec = {
      key,
      name: ch.name,
      type: chType,
      topic: "topic" in ch && ch.topic ? ch.topic : undefined,
      slowmodeSeconds: "rateLimitPerUser" in ch ? (ch.rateLimitPerUser ?? 0) : 0,
      nsfw: "nsfw" in ch ? Boolean(ch.nsfw) : false,
      permissions: exportOverwrites(ch, guild.id, roleKeyById),
    };

    if (ch.type === ChannelType.GuildVoice) {
      const voice = ch as VoiceChannel;
      if (voice.userLimit > 0) spec.userLimit = voice.userLimit;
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
    const children = [...guild.channels.cache.values()]
      .filter((c) => c.parentId === cat.id)
      .sort((a, b) => ("position" in a ? a.position : 0) - ("position" in b ? b.position : 0))
      .map(convertChannel)
      .filter((c): c is ChannelSpec => c !== null);

    return {
      key: toSlug(cat.name, usedCatKeys),
      name: cat.name,
      permissions: exportOverwrites(cat, guild.id, roleKeyById),
      channels: children,
    };
  });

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

  return {
    schemaVersion: "1",
    id: toSlug(guild.name, new Set()),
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
    autoMod: [],
    emojis: [],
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
}
