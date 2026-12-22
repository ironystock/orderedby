import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type MessageCreateOptions,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from "discord.js";
import type {
  EmbedSpec,
  GuildBlueprint,
  PanelComponentSpec,
  PanelSpec,
} from "../schema/blueprint.js";
import { hashPayload } from "../state/store.js";

export const CUSTOM_ID_PREFIX = {
  RULES_ACCEPT: "ob:rules:accept",
  ROLE_TOGGLE: "ob:role:toggle:",
  ROLE_SELECT: "ob:role:select:",
  SUPPORT_OPEN: "ob:support:open:",
  SUPPORT_CLOSE: "ob:support:close",
  APP_OPEN: "ob:app:open:",
  APP_APPROVE: "ob:app:approve:",
  APP_DENY: "ob:app:deny:",
} as const;

export interface MentionContext {
  channelIds: Record<string, string>;
  roleIds: Record<string, string>;
}

export function hexToInt(hex: string): number {
  return Number.parseInt(hex.replace(/^#/, ""), 16);
}

export function resolveBrandColor(
  color: EmbedSpec["color"],
  blueprint: GuildBlueprint,
): number {
  switch (color) {
    case "accent":
      return hexToInt(blueprint.brand.accentColor);
    case "secondary":
      return hexToInt(blueprint.brand.secondaryColor ?? blueprint.brand.accentColor);
    case "success":
      return hexToInt(blueprint.brand.successColor ?? "#43B581");
    case "danger":
      return hexToInt(blueprint.brand.dangerColor ?? "#FA3647");
    default:
      return hexToInt(color);
  }
}

export function interpolateTemplate(
  text: string,
  blueprint: GuildBlueprint,
  ctx: MentionContext,
): string {
  const channelNameByKey = new Map<string, string>();
  for (const cat of blueprint.categories) {
    for (const ch of cat.channels) {
      channelNameByKey.set(ch.key, ch.name);
    }
  }
  const roleNameByKey = new Map(blueprint.roles.map((r) => [r.key, r.name]));

  return text
    .replace(/\{\{#([a-z0-9-_]+)\}\}/g, (_m, key: string) => {
      const id = ctx.channelIds[key];
      if (id) return `<#${id}>`;
      const name = channelNameByKey.get(key);
      return name ? `#${name}` : `#${key}`;
    })
    .replace(/\{\{@([a-z0-9-_]+)\}\}/g, (_m, key: string) => {
      const id = ctx.roleIds[key];
      if (id) return `<@&${id}>`;
      const name = roleNameByKey.get(key);
      return name ? `@${name}` : `@${key}`;
    })
    .replace(/\{\{brand\.name\}\}/g, blueprint.brand.name)
    .replace(/\{\{brand\.tagline\}\}/g, blueprint.brand.tagline)
    .replace(/\{\{brand\.website\}\}/g, blueprint.brand.website ?? "")
    .replace(/\{\{brand\.contactEmail\}\}/g, blueprint.brand.contactEmail ?? "")
    .replace(/\{\{server\.name\}\}/g, blueprint.server.name);
}

function toButtonStyle(style: "primary" | "secondary" | "success" | "danger"): ButtonStyle {
  switch (style) {
    case "primary":
      return ButtonStyle.Primary;
    case "secondary":
      return ButtonStyle.Secondary;
    case "success":
      return ButtonStyle.Success;
    case "danger":
      return ButtonStyle.Danger;
  }
}

function buildEmbed(
  spec: EmbedSpec,
  blueprint: GuildBlueprint,
  ctx: MentionContext,
): EmbedBuilder {
  const embed = new EmbedBuilder().setColor(resolveBrandColor(spec.color, blueprint));

  if (spec.title) {
    embed.setTitle(interpolateTemplate(spec.title, blueprint, ctx));
  }
  if (spec.description) {
    embed.setDescription(interpolateTemplate(spec.description, blueprint, ctx));
  }
  if (spec.fields.length > 0) {
    embed.addFields(
      spec.fields.map((f) => ({
        name: interpolateTemplate(f.name, blueprint, ctx),
        value: interpolateTemplate(f.value, blueprint, ctx),
        inline: f.inline,
      })),
    );
  }
  const footerText = spec.footer ?? blueprint.brand.footerText;
  if (footerText) {
    embed.setFooter({ text: interpolateTemplate(footerText, blueprint, ctx) });
  }
  if (spec.imageUrl) {
    embed.setImage(spec.imageUrl);
  }
  if (spec.thumbnailUrl) {
    embed.setThumbnail(spec.thumbnailUrl);
  }

  return embed;
}

function buildComponentRows(
  panelKey: string,
  components: PanelComponentSpec[],
  blueprint: GuildBlueprint,
): ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] {
  const roleMap = new Map(blueprint.roles.map((r) => [r.key, r]));
  const rows: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];

  for (const [idx, comp] of components.entries()) {
    switch (comp.type) {
      case "rules_accept": {
        const btn = new ButtonBuilder()
          .setCustomId(CUSTOM_ID_PREFIX.RULES_ACCEPT)
          .setLabel(comp.label)
          .setStyle(toButtonStyle(comp.style));
        if (comp.emoji) btn.setEmoji(comp.emoji);
        rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(btn));
        break;
      }
      case "support_ticket": {
        const btn = new ButtonBuilder()
          .setCustomId(`${CUSTOM_ID_PREFIX.SUPPORT_OPEN}${panelKey}`)
          .setLabel(comp.label)
          .setStyle(toButtonStyle(comp.style));
        if (comp.emoji) btn.setEmoji(comp.emoji);
        rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(btn));
        break;
      }
      case "application_form": {
        const btn = new ButtonBuilder()
          .setCustomId(`${CUSTOM_ID_PREFIX.APP_OPEN}${panelKey}:${idx}`)
          .setLabel(comp.label)
          .setStyle(toButtonStyle(comp.style));
        if (comp.emoji) btn.setEmoji(comp.emoji);
        rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(btn));
        break;
      }
      case "link_buttons": {
        const row = new ActionRowBuilder<ButtonBuilder>();
        for (const item of comp.buttons) {
          const btn = new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setLabel(item.label)
            .setURL(item.url);
          if (item.emoji) btn.setEmoji(item.emoji);
          row.addComponents(btn);
        }
        rows.push(row);
        break;
      }
      case "role_buttons": {
        for (let i = 0; i < comp.roleKeys.length; i += 5) {
          const slice = comp.roleKeys.slice(i, i + 5);
          const row = new ActionRowBuilder<ButtonBuilder>();
          for (const roleKey of slice) {
            const role = roleMap.get(roleKey);
            if (!role) continue;
            const btn = new ButtonBuilder()
              .setCustomId(`${CUSTOM_ID_PREFIX.ROLE_TOGGLE}${role.key}`)
              .setLabel(role.name)
              .setStyle(toButtonStyle(comp.style));
            if (role.emoji) btn.setEmoji(role.emoji);
            row.addComponents(btn);
          }
          if (row.components.length > 0) {
            rows.push(row);
          }
        }
        break;
      }
      case "role_select": {
        const options: StringSelectMenuOptionBuilder[] = [];
        for (const roleKey of comp.roleKeys) {
          const role = roleMap.get(roleKey);
          if (!role) continue;
          const opt = new StringSelectMenuOptionBuilder()
            .setLabel(role.name)
            .setValue(role.key);
          if (role.description) opt.setDescription(role.description);
          if (role.emoji) opt.setEmoji(role.emoji);
          options.push(opt);
        }
        if (options.length > 0) {
          const maxValues = comp.exclusive
            ? 1
            : Math.min(comp.maxValues ?? options.length, options.length);
          const menu = new StringSelectMenuBuilder()
            .setCustomId(`${CUSTOM_ID_PREFIX.ROLE_SELECT}${panelKey}:${idx}`)
            .setPlaceholder(comp.placeholder)
            .setMinValues(Math.min(comp.minValues, maxValues))
            .setMaxValues(maxValues)
            .addOptions(options);
          rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu));
        }
        break;
      }
    }
  }

  return rows;
}

export interface RenderedPanel {
  payload: MessageCreateOptions;
  hash: string;
}

export function renderPanel(
  panel: PanelSpec,
  blueprint: GuildBlueprint,
  ctx: MentionContext,
): RenderedPanel {
  const content = panel.content
    ? interpolateTemplate(panel.content, blueprint, ctx)
    : undefined;
  const embeds = panel.embeds.map((e) => buildEmbed(e, blueprint, ctx));
  const components = buildComponentRows(panel.key, panel.components, blueprint);

  const canonical = {
    content: content ?? "",
    embeds: embeds.map((e) => e.toJSON()),
    components: components.map((r) => r.toJSON()),
    pin: panel.pin,
  };

  return {
    payload: {
      content: content ?? "",
      embeds,
      components,
    },
    hash: hashPayload(canonical),
  };
}
