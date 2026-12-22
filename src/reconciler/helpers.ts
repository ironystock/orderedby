import {
  AutoModerationActionType,
  AutoModerationRuleKeywordPresetType,
  AutoModerationRuleTriggerType,
  ChannelType,
  ForumLayoutType,
  GuildDefaultMessageNotifications,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
  OverwriteType,
  type OverwriteData,
  PermissionsBitField,
  type PermissionFlagsBits,
  SortOrderType,
} from "discord.js";
import type {
  AutoModRuleSpec,
  ChannelSpec,
  GuildBlueprint,
  PermissionRule,
} from "../schema/blueprint.js";

export type PlanActionType = "create" | "update" | "delete" | "noop" | "warn";

export interface PlanItem {
  resource:
    | "server"
    | "role"
    | "category"
    | "channel"
    | "automod"
    | "emoji"
    | "sticker"
    | "panel";
  key: string;
  name: string;
  action: PlanActionType;
  targetId?: string;
  changes: string[];
}

export interface ReconcilePlan {
  guildId: string;
  blueprintId: string;
  items: PlanItem[];
  summary: {
    create: number;
    update: number;
    delete: number;
    noop: number;
    warn: number;
  };
}

export function summarizePlan(
  guildId: string,
  blueprintId: string,
  items: PlanItem[],
): ReconcilePlan {
  const summary = { create: 0, update: 0, delete: 0, noop: 0, warn: 0 };
  for (const item of items) {
    summary[item.action] += 1;
  }
  return { guildId, blueprintId, items, summary };
}

export function formatPlan(plan: ReconcilePlan, includeNoop = false): string {
  const symbol: Record<PlanActionType, string> = {
    create: "+",
    update: "~",
    delete: "-",
    noop: "=",
    warn: "!",
  };

  const lines: string[] = [
    `OrderedBy Plan — blueprint "${plan.blueprintId}" -> guild ${plan.guildId}`,
    `Summary: +${plan.summary.create} create, ~${plan.summary.update} update, -${plan.summary.delete} delete, =${plan.summary.noop} unchanged, !${plan.summary.warn} warnings`,
    "",
  ];

  for (const item of plan.items) {
    if (item.action === "noop" && !includeNoop) continue;
    const idSuffix = item.targetId ? ` (${item.targetId})` : "";
    lines.push(
      `  ${symbol[item.action]} [${item.resource}] ${item.key}: ${item.name}${idSuffix}`,
    );
    for (const change of item.changes) {
      lines.push(`      - ${change}`);
    }
  }

  if (
    plan.summary.create === 0 &&
    plan.summary.update === 0 &&
    plan.summary.delete === 0 &&
    plan.summary.warn === 0
  ) {
    lines.push("  Everything is in sync. No changes needed.");
  }

  return lines.join("\n");
}

export function permissionsToBitfield(names: string[]): bigint {
  let bits = 0n;
  const flags = PermissionsBitField.Flags as Record<string, bigint>;
  for (const name of names) {
    const bit = flags[name];
    if (bit !== undefined) {
      bits |= bit;
    }
  }
  return bits;
}

export function bitfieldToPermissions(bits: bigint): string[] {
  const result: string[] = [];
  const flags = PermissionsBitField.Flags as Record<string, bigint>;
  for (const [name, bit] of Object.entries(flags)) {
    if ((bits & bit) === bit) {
      result.push(name);
    }
  }
  return result.sort();
}

export function toDiscordChannelType(
  type: ChannelSpec["type"],
  hasCommunity: boolean,
):
  | ChannelType.GuildText
  | ChannelType.GuildAnnouncement
  | ChannelType.GuildForum
  | ChannelType.GuildVoice
  | ChannelType.GuildStageVoice {
  switch (type) {
    case "text":
      return ChannelType.GuildText;
    case "announcement":
      return hasCommunity ? ChannelType.GuildAnnouncement : ChannelType.GuildText;
    case "forum":
      return hasCommunity ? ChannelType.GuildForum : ChannelType.GuildText;
    case "voice":
      return ChannelType.GuildVoice;
    case "stage":
      return hasCommunity ? ChannelType.GuildStageVoice : ChannelType.GuildVoice;
  }
}

export function toVerificationLevel(
  level: GuildBlueprint["server"]["verificationLevel"],
): GuildVerificationLevel {
  switch (level) {
    case "none":
      return GuildVerificationLevel.None;
    case "low":
      return GuildVerificationLevel.Low;
    case "medium":
      return GuildVerificationLevel.Medium;
    case "high":
      return GuildVerificationLevel.High;
    case "very_high":
      return GuildVerificationLevel.VeryHigh;
  }
}

export function toMessageNotifications(
  value: GuildBlueprint["server"]["defaultMessageNotifications"],
): GuildDefaultMessageNotifications {
  return value === "all_messages"
    ? GuildDefaultMessageNotifications.AllMessages
    : GuildDefaultMessageNotifications.OnlyMentions;
}

export function toExplicitContentFilter(
  value: GuildBlueprint["server"]["explicitContentFilter"],
): GuildExplicitContentFilter {
  switch (value) {
    case "disabled":
      return GuildExplicitContentFilter.Disabled;
    case "members_without_roles":
      return GuildExplicitContentFilter.MembersWithoutRoles;
    case "all_members":
      return GuildExplicitContentFilter.AllMembers;
  }
}

export function toForumSortOrder(
  value: ChannelSpec["defaultSortOrder"],
): SortOrderType | null {
  if (!value) return null;
  return value === "creation_date"
    ? SortOrderType.CreationDate
    : SortOrderType.LatestActivity;
}

export function toForumLayout(
  value: ChannelSpec["defaultForumLayout"],
): ForumLayoutType {
  switch (value) {
    case "list_view":
      return ForumLayoutType.ListView;
    case "gallery_view":
      return ForumLayoutType.GalleryView;
    default:
      return ForumLayoutType.NotSet;
  }
}

export function toAutoModTriggerType(
  trigger: AutoModRuleSpec["trigger"],
): AutoModerationRuleTriggerType {
  switch (trigger.type) {
    case "keyword":
      return AutoModerationRuleTriggerType.Keyword;
    case "spam":
      return AutoModerationRuleTriggerType.Spam;
    case "keyword_preset":
      return AutoModerationRuleTriggerType.KeywordPreset;
    case "mention_spam":
      return AutoModerationRuleTriggerType.MentionSpam;
  }
}

export function toAutoModPresetType(
  preset: "profanity" | "sexual_content" | "slurs",
): AutoModerationRuleKeywordPresetType {
  switch (preset) {
    case "profanity":
      return AutoModerationRuleKeywordPresetType.Profanity;
    case "sexual_content":
      return AutoModerationRuleKeywordPresetType.SexualContent;
    case "slurs":
      return AutoModerationRuleKeywordPresetType.Slurs;
  }
}

export function toAutoModActionType(
  action: AutoModRuleSpec["actions"][number],
): AutoModerationActionType {
  switch (action.type) {
    case "block_message":
      return AutoModerationActionType.BlockMessage;
    case "alert":
      return AutoModerationActionType.SendAlertMessage;
    case "timeout":
      return AutoModerationActionType.Timeout;
  }
}

export interface NormalizedOverwrite {
  id: string;
  allow: bigint;
  deny: bigint;
}

export function resolvePermissionOverwrites(
  rules: PermissionRule[],
  guildId: string,
  roleIds: Record<string, string>,
): { overwrites: OverwriteData[]; normalized: NormalizedOverwrite[]; missingRoles: string[] } {
  const merged = new Map<string, { allow: bigint; deny: bigint }>();
  const missingRoles: string[] = [];

  for (const rule of rules) {
    const targetId = rule.role === "@everyone" ? guildId : roleIds[rule.role];
    if (!targetId) {
      missingRoles.push(rule.role);
      continue;
    }
    const existing = merged.get(targetId) ?? { allow: 0n, deny: 0n };
    existing.allow |= permissionsToBitfield(rule.allow);
    existing.deny |= permissionsToBitfield(rule.deny);
    merged.set(targetId, existing);
  }

  const overwrites: OverwriteData[] = [];
  const normalized: NormalizedOverwrite[] = [];

  for (const [id, { allow, deny }] of merged.entries()) {
    overwrites.push({
      id,
      type: OverwriteType.Role,
      allow: new PermissionsBitField(allow),
      deny: new PermissionsBitField(deny),
    });
    normalized.push({ id, allow, deny });
  }

  normalized.sort((a, b) => a.id.localeCompare(b.id));
  return { overwrites, normalized, missingRoles };
}

export function overwritesDiffer(
  desired: NormalizedOverwrite[],
  actual: NormalizedOverwrite[],
): boolean {
  const actualRoleOnly = [...actual].sort((a, b) => a.id.localeCompare(b.id));
  if (desired.length !== actualRoleOnly.length) return true;
  for (let i = 0; i < desired.length; i++) {
    const d = desired[i]!;
    const a = actualRoleOnly[i]!;
    if (d.id !== a.id || d.allow !== a.allow || d.deny !== a.deny) {
      return true;
    }
  }
  return false;
}

export function normalizeChannelName(name: string, type: ChannelSpec["type"]): string {
  if (type === "voice" || type === "stage") return name;
  return name.toLowerCase().replace(/\s+/g, "-");
}

export type PermissionFlagName = keyof typeof PermissionFlagsBits;
