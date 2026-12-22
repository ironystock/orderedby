import {
  ChannelType,
  type Guild,
  type GuildBasedChannel,
  PermissionsBitField,
} from "discord.js";
import type { GuildState } from "../state/store.js";

export interface InspectedRole {
  id: string;
  name: string;
  color: string;
  position: number;
  hoist: boolean;
  mentionable: boolean;
  managed: boolean;
  editable: boolean;
  trackedKey?: string;
}

export interface InspectedChannel {
  id: string;
  name: string;
  type: string;
  position: number;
  topic: string | null;
  nsfw: boolean;
  slowmodeSeconds: number;
  userLimit?: number;
  forumTags?: string[];
  trackedKey?: string;
}

export interface InspectedCategory {
  id: string;
  name: string;
  position: number;
  trackedKey?: string;
  channels: InspectedChannel[];
}

export interface InspectedAutoModRule {
  id: string;
  name: string;
  enabled: boolean;
  triggerType: number;
  trackedKey?: string;
}

export interface InspectedEmoji {
  id: string;
  name: string | null;
  animated: boolean;
  trackedKey?: string;
}

export interface InspectedTrackedPanel {
  key: string;
  channelId: string;
  messageId: string;
  hash: string;
  channelExists: boolean;
}

export interface GuildInspection {
  guild: {
    id: string;
    name: string;
    description: string | null;
    memberCount: number | null;
    premiumTier: number;
    features: string[];
    hasCommunity: boolean;
    hasBannerFeature: boolean;
    hasIcon: boolean;
    hasBanner: boolean;
    systemChannelId: string | null;
    rulesChannelId: string | null;
    publicUpdatesChannelId: string | null;
  };
  bot: {
    id: string | null;
    tag: string | null;
    isAdministrator: boolean;
    highestRole: {
      id: string;
      name: string;
      position: number;
    };
  };
  summary: {
    roles: number;
    categories: number;
    channels: number;
    autoModRules: number;
    emojis: number;
    trackedPanels: number;
  };
  roles: InspectedRole[];
  categories: InspectedCategory[];
  uncategorizedChannels: InspectedChannel[];
  autoModRules: InspectedAutoModRule[];
  emojis: InspectedEmoji[];
  trackedPanels: InspectedTrackedPanel[];
}

function invertMap(record: Record<string, string> | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!record) return map;
  for (const [key, id] of Object.entries(record)) {
    map.set(id, key);
  }
  return map;
}

function formatChannelType(type: ChannelType): string {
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
    case ChannelType.GuildCategory:
      return "category";
    default:
      return `other(${type})`;
  }
}

function toInspectedChannel(
  ch: GuildBasedChannel,
  channelKeyById: Map<string, string>,
): InspectedChannel {
  const base: InspectedChannel = {
    id: ch.id,
    name: ch.name,
    type: formatChannelType(ch.type),
    position: "position" in ch && typeof ch.position === "number" ? ch.position : 0,
    topic: "topic" in ch && typeof ch.topic === "string" ? ch.topic : null,
    nsfw: "nsfw" in ch ? Boolean(ch.nsfw) : false,
    slowmodeSeconds:
      "rateLimitPerUser" in ch && typeof ch.rateLimitPerUser === "number"
        ? ch.rateLimitPerUser
        : 0,
    trackedKey: channelKeyById.get(ch.id),
  };

  if (ch.type === ChannelType.GuildVoice && "userLimit" in ch) {
    base.userLimit = ch.userLimit;
  }
  if (ch.type === ChannelType.GuildForum && "availableTags" in ch) {
    base.forumTags = ch.availableTags.map((t) => t.name);
  }
  return base;
}

export async function inspectGuild(
  guild: Guild,
  state?: GuildState | null,
): Promise<GuildInspection> {
  await Promise.all([
    guild.roles.fetch(),
    guild.channels.fetch(),
    guild.emojis.fetch().catch(() => null),
    guild.autoModerationRules.fetch().catch(() => null),
  ]);

  const botMember = await guild.members.fetchMe();
  const botHighest = botMember.roles.highest;
  const isAdministrator = Boolean(
    botMember.permissions?.has(PermissionsBitField.Flags.Administrator),
  );

  const roleKeyById = invertMap(state?.roles);
  const categoryKeyById = invertMap(state?.categories);
  const channelKeyById = invertMap(state?.channels);
  const autoModKeyById = invertMap(state?.autoMod);
  const emojiKeyById = invertMap(state?.emojis);

  const roles: InspectedRole[] = [...guild.roles.cache.values()]
    .filter((r) => r.id !== guild.id)
    .sort((a, b) => b.position - a.position)
    .map((r) => ({
      id: r.id,
      name: r.name,
      color: r.hexColor,
      position: r.position,
      hoist: r.hoist,
      mentionable: r.mentionable,
      managed: r.managed,
      editable: r.editable,
      trackedKey: roleKeyById.get(r.id),
    }));

  const allChannels = [...guild.channels.cache.values()];
  const categoryChannels = allChannels
    .filter((c) => c.type === ChannelType.GuildCategory)
    .sort((a, b) => (("position" in a ? a.position : 0) - ("position" in b ? b.position : 0)));

  const nonCategoryChannels = allChannels.filter(
    (c) => c.type !== ChannelType.GuildCategory && !c.isThread(),
  );

  const categories: InspectedCategory[] = categoryChannels.map((cat) => {
    const children = nonCategoryChannels
      .filter((ch) => ch.parentId === cat.id)
      .sort((a, b) => (("position" in a ? a.position : 0) - ("position" in b ? b.position : 0)))
      .map((ch) => toInspectedChannel(ch, channelKeyById));
    return {
      id: cat.id,
      name: cat.name,
      position: "position" in cat && typeof cat.position === "number" ? cat.position : 0,
      trackedKey: categoryKeyById.get(cat.id),
      channels: children,
    };
  });

  const uncategorizedChannels = nonCategoryChannels
    .filter((ch) => !ch.parentId)
    .sort((a, b) => (("position" in a ? a.position : 0) - ("position" in b ? b.position : 0)))
    .map((ch) => toInspectedChannel(ch, channelKeyById));

  const autoModRules: InspectedAutoModRule[] = [
    ...guild.autoModerationRules.cache.values(),
  ].map((rule) => ({
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    triggerType: rule.triggerType,
    trackedKey: autoModKeyById.get(rule.id),
  }));

  const emojis: InspectedEmoji[] = [...guild.emojis.cache.values()].map((e) => ({
    id: e.id,
    name: e.name,
    animated: Boolean(e.animated),
    trackedKey: emojiKeyById.get(e.id),
  }));

  const trackedPanels: InspectedTrackedPanel[] = state
    ? Object.entries(state.panels).map(([key, panel]) => ({
        key,
        channelId: panel.channelId,
        messageId: panel.messageId,
        hash: panel.hash,
        channelExists: guild.channels.cache.has(panel.channelId),
      }))
    : [];

  const totalChannels =
    categories.reduce((sum, c) => sum + c.channels.length, 0) +
    uncategorizedChannels.length;

  return {
    guild: {
      id: guild.id,
      name: guild.name,
      description: guild.description ?? null,
      memberCount: typeof guild.memberCount === "number" ? guild.memberCount : null,
      premiumTier: guild.premiumTier ?? 0,
      features: [...guild.features],
      hasCommunity: guild.features.includes("COMMUNITY"),
      hasBannerFeature: guild.features.includes("BANNER"),
      hasIcon: Boolean(guild.icon),
      hasBanner: Boolean(guild.banner),
      systemChannelId: guild.systemChannelId ?? null,
      rulesChannelId: guild.rulesChannelId ?? null,
      publicUpdatesChannelId: guild.publicUpdatesChannelId ?? null,
    },
    bot: {
      id: botMember.id ?? null,
      tag: botMember.user?.tag ?? null,
      isAdministrator,
      highestRole: {
        id: botHighest.id,
        name: botHighest.name,
        position: botHighest.position,
      },
    },
    summary: {
      roles: roles.length,
      categories: categories.length,
      channels: totalChannels,
      autoModRules: autoModRules.length,
      emojis: emojis.length,
      trackedPanels: trackedPanels.length,
    },
    roles,
    categories,
    uncategorizedChannels,
    autoModRules,
    emojis,
    trackedPanels,
  };
}

export function formatGuildInspection(snapshot: GuildInspection): string {
  const lines: string[] = [
    `OrderedBy Inspect — "${snapshot.guild.name}" (${snapshot.guild.id})`,
    `  Community: ${snapshot.guild.hasCommunity ? "yes" : "no"} | Boost Level: ${snapshot.guild.premiumTier} | Banner Feature: ${snapshot.guild.hasBannerFeature ? "yes" : "no"}`,
    `  Bot Highest Role: "${snapshot.bot.highestRole.name}" (pos ${snapshot.bot.highestRole.position}) | Admin: ${snapshot.bot.isAdministrator ? "yes" : "no"}`,
    `  Totals: ${snapshot.summary.roles} roles, ${snapshot.summary.categories} categories, ${snapshot.summary.channels} channels, ${snapshot.summary.autoModRules} AutoMod rules, ${snapshot.summary.emojis} emojis, ${snapshot.summary.trackedPanels} tracked panels`,
    "",
    "Roles (top -> bottom):",
  ];

  for (const role of snapshot.roles) {
    const flags = [
      role.managed ? "managed" : null,
      role.trackedKey ? `key=${role.trackedKey}` : null,
      !role.editable ? "not-editable" : null,
    ]
      .filter(Boolean)
      .join(", ");
    lines.push(
      `  [pos ${role.position}] ${role.name} (${role.color})${flags ? ` [${flags}]` : ""}`,
    );
  }

  lines.push("", "Channels:");
  for (const cat of snapshot.categories) {
    const keySuffix = cat.trackedKey ? ` [key=${cat.trackedKey}]` : "";
    lines.push(`  [${cat.name}]${keySuffix}`);
    for (const ch of cat.channels) {
      const chKey = ch.trackedKey ? ` [key=${ch.trackedKey}]` : "";
      lines.push(`    - #${ch.name} (${ch.type})${chKey}`);
    }
  }

  if (snapshot.uncategorizedChannels.length > 0) {
    lines.push("  [Uncategorized]");
    for (const ch of snapshot.uncategorizedChannels) {
      const chKey = ch.trackedKey ? ` [key=${ch.trackedKey}]` : "";
      lines.push(`    - #${ch.name} (${ch.type})${chKey}`);
    }
  }

  if (snapshot.trackedPanels.length > 0) {
    lines.push("", "Tracked Panels:");
    for (const p of snapshot.trackedPanels) {
      lines.push(
        `  - ${p.key}: channel=${p.channelId} (${p.channelExists ? "ok" : "MISSING"}), msg=${p.messageId}, hash=${p.hash}`,
      );
    }
  }

  return lines.join("\n");
}
