import {
  type AttachmentBuilder,
  type EmbedBuilder,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type GuildTextBasedChannel,
  PermissionFlagsBits,
} from "discord.js";
import type { GuildBlueprint } from "../schema/blueprint.js";
import type { GuildState } from "../state/store.js";

export interface BotContext {
  blueprint: GuildBlueprint;
  baseDir: string;
  state: GuildState;
  statePath: string;
}

export function resolveRoleId(
  guild: Guild,
  ctx: BotContext,
  roleKey: string,
): string | undefined {
  const fromState = ctx.state.roles[roleKey];
  if (fromState && guild.roles.cache.has(fromState)) {
    return fromState;
  }
  const spec = ctx.blueprint.roles.find((r) => r.key === roleKey);
  if (!spec) return undefined;
  const found = guild.roles.cache.find(
    (r) => !r.managed && r.name.toLowerCase() === spec.name.toLowerCase(),
  );
  if (found) {
    ctx.state.roles[roleKey] = found.id;
    return found.id;
  }
  return undefined;
}

export function resolveChannel(
  guild: Guild,
  ctx: BotContext,
  channelKey: string,
): GuildBasedChannel | undefined {
  const fromState = ctx.state.channels[channelKey];
  if (fromState) {
    const ch = guild.channels.cache.get(fromState);
    if (ch) return ch;
  }
  for (const cat of ctx.blueprint.categories) {
    const spec = cat.channels.find((c) => c.key === channelKey);
    if (!spec) continue;
    const found = guild.channels.cache.find(
      (c) => c.name.toLowerCase() === spec.name.toLowerCase(),
    );
    if (found) {
      ctx.state.channels[channelKey] = found.id;
      return found;
    }
  }
  return undefined;
}

export function memberHasAnyRoleKey(
  member: GuildMember,
  ctx: BotContext,
  roleKeys: string[],
): boolean {
  for (const key of roleKeys) {
    const id = resolveRoleId(member.guild, ctx, key);
    if (id && member.roles.cache.has(id)) return true;
  }
  return false;
}

export function isAdmin(member: GuildMember, ctx: BotContext): boolean {
  if (member.id === member.guild.ownerId) return true;
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  return memberHasAnyRoleKey(member, ctx, ctx.blueprint.bot.adminRoleKeys);
}

export function isStaff(member: GuildMember, ctx: BotContext): boolean {
  if (isAdmin(member, ctx)) return true;
  return memberHasAnyRoleKey(member, ctx, ctx.blueprint.bot.staffRoleKeys);
}

export async function sendModLog(
  guild: Guild,
  ctx: BotContext,
  embed: EmbedBuilder,
  files?: AttachmentBuilder[],
): Promise<void> {
  const key = ctx.blueprint.bot.modLogChannelKey;
  if (!key) return;
  const channel = resolveChannel(guild, ctx, key);
  if (!channel || !channel.isTextBased()) return;
  try {
    await (channel as GuildTextBasedChannel).send({
      embeds: [embed],
      files: files && files.length > 0 ? files : undefined,
    });
  } catch (err) {
    console.warn(`[mod-log] Failed to post log: ${String(err)}`);
  }
}
