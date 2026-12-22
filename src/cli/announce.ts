import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  type Guild,
  type GuildTextBasedChannel,
} from "discord.js";
import { hexToInt, interpolateTemplate } from "../panels/render.js";
import type { GuildBlueprint } from "../schema/blueprint.js";
import type { GuildState } from "../state/store.js";

export interface AnnounceOptions {
  title: string;
  message: string;
  channelKeyOrId?: string;
  pingRoleKeyOrId?: string;
  url?: string;
  urlLabel?: string;
  footer?: string;
  publish?: boolean;
}

export interface AnnounceResult {
  ok: true;
  guildId: string;
  channelId: string;
  channelName: string;
  messageId: string;
  messageUrl: string;
  crossposted: boolean;
}

function resolveTargetChannel(
  guild: Guild,
  blueprint: GuildBlueprint,
  state: GuildState,
  channelKeyOrId?: string,
): GuildTextBasedChannel {
  const candidate = channelKeyOrId?.trim() || "announcements";

  // 1. Direct snowflake ID
  const direct = guild.channels.cache.get(candidate);
  if (direct && direct.isTextBased()) return direct as GuildTextBasedChannel;

  // 2. State key lookup
  const stateId = state.channels[candidate];
  if (stateId) {
    const byState = guild.channels.cache.get(stateId);
    if (byState && byState.isTextBased()) return byState as GuildTextBasedChannel;
  }

  // 3. Blueprint channel name match
  for (const cat of blueprint.categories) {
    const spec = cat.channels.find(
      (c) => c.key === candidate || c.name.toLowerCase() === candidate.toLowerCase(),
    );
    if (spec) {
      const byName = guild.channels.cache.find(
        (c) =>
          c.type !== ChannelType.GuildCategory &&
          c.name.toLowerCase() === spec.name.toLowerCase(),
      );
      if (byName && byName.isTextBased()) return byName as GuildTextBasedChannel;
    }
  }

  // 4. First announcement channel in guild if no explicit override was passed
  if (!channelKeyOrId) {
    const firstAnn = guild.channels.cache.find(
      (c) => c.type === ChannelType.GuildAnnouncement,
    );
    if (firstAnn && firstAnn.isTextBased()) return firstAnn as GuildTextBasedChannel;
  }

  throw new Error(
    `Could not resolve text/announcement channel "${candidate}" in guild ${guild.id}`,
  );
}

function resolvePingRoleId(
  guild: Guild,
  blueprint: GuildBlueprint,
  state: GuildState,
  roleKeyOrId?: string,
): string | undefined {
  if (!roleKeyOrId?.trim()) return undefined;
  const candidate = roleKeyOrId.trim();
  if (guild.roles.cache.has(candidate)) return candidate;
  if (state.roles[candidate]) return state.roles[candidate];
  const spec = blueprint.roles.find(
    (r) => r.key === candidate || r.name.toLowerCase() === candidate.toLowerCase(),
  );
  if (spec) {
    const found = guild.roles.cache.find(
      (r) => !r.managed && r.name.toLowerCase() === spec.name.toLowerCase(),
    );
    if (found) return found.id;
  }
  throw new Error(`Could not resolve ping role "${candidate}" in guild ${guild.id}`);
}

export async function postAnnouncement(
  guild: Guild,
  blueprint: GuildBlueprint,
  state: GuildState,
  options: AnnounceOptions,
): Promise<AnnounceResult> {
  await Promise.all([guild.channels.fetch(), guild.roles.fetch()]);

  const channel = resolveTargetChannel(guild, blueprint, state, options.channelKeyOrId);
  const pingRoleId = resolvePingRoleId(guild, blueprint, state, options.pingRoleKeyOrId);

  const mentionCtx = {
    channelIds: state.channels,
    roleIds: state.roles,
  };
  const title = interpolateTemplate(options.title, blueprint, mentionCtx);
  const body = interpolateTemplate(
    options.message.replace(/\\n/g, "\n"),
    blueprint,
    mentionCtx,
  );

  const embed = new EmbedBuilder()
    .setColor(hexToInt(blueprint.brand.accentColor))
    .setTitle(title)
    .setDescription(body)
    .setFooter({
      text: options.footer ?? blueprint.brand.footerText ?? blueprint.brand.name,
    })
    .setTimestamp();

  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  if (options.url) {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel(options.urlLabel ?? "Learn more")
          .setURL(options.url),
      ),
    );
  }

  const sent = await channel.send({
    content: pingRoleId ? `<@&${pingRoleId}>` : undefined,
    embeds: [embed],
    components,
  });

  let crossposted = false;
  if (options.publish && channel.type === ChannelType.GuildAnnouncement && "crosspost" in sent) {
    await (sent as { crosspost: () => Promise<unknown> })
      .crosspost()
      .then(() => {
        crossposted = true;
      })
      .catch(() => null);
  }

  return {
    ok: true,
    guildId: guild.id,
    channelId: channel.id,
    channelName: channel.name,
    messageId: sent.id,
    messageUrl: sent.url ?? `https://discord.com/channels/${guild.id}/${channel.id}/${sent.id}`,
    crossposted,
  };
}
