import {
  type Client,
  EmbedBuilder,
  Events,
  type GuildTextBasedChannel,
  MessageFlags,
} from "discord.js";
import { interpolateTemplate, resolveBrandColor } from "../panels/render.js";
import { handleSlashCommand } from "./commands.js";
import {
  type BotContext,
  resolveChannel,
  resolveRoleId,
  sendModLog,
} from "./context.js";
import {
  handleButtonInteraction,
  handleModalSubmitInteraction,
  handleSelectMenuInteraction,
} from "./interactions.js";

export function registerFleetBotEvents(
  client: Client,
  contextsByGuildId: Map<string, BotContext>,
): void {
  const resolveCtx = (guildId: string | null | undefined): BotContext | undefined =>
    guildId ? contextsByGuildId.get(guildId) : undefined;

  client.on(Events.InteractionCreate, async (interaction) => {
    const ctx = resolveCtx(interaction.guildId);
    if (!ctx) return;
    try {
      if (interaction.isChatInputCommand()) {
        await handleSlashCommand(interaction, ctx);
      } else if (interaction.isButton()) {
        await handleButtonInteraction(interaction, ctx);
      } else if (interaction.isStringSelectMenu()) {
        await handleSelectMenuInteraction(interaction, ctx);
      } else if (interaction.isModalSubmit()) {
        await handleModalSubmitInteraction(interaction, ctx);
      }
    } catch (err) {
      console.error(`[interaction:${ctx.blueprint.id}] Unhandled error:`, err);
      const message = "Something went wrong handling that interaction. Check bot logs.";
      if (interaction.isRepliable()) {
        if (interaction.deferred || interaction.replied) {
          await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral }).catch(() => null);
        } else {
          await interaction.reply({ content: message, flags: MessageFlags.Ephemeral }).catch(() => null);
        }
      }
    }
  });

  client.on(Events.GuildMemberAdd, async (member) => {
    const ctx = resolveCtx(member.guild.id);
    if (!ctx) return;

    const joinRoles = ctx.blueprint.roles.filter((r) => r.assignOnJoin);
    for (const spec of joinRoles) {
      const roleId = resolveRoleId(member.guild, ctx, spec.key);
      if (roleId) {
        await member.roles.add(roleId, "OrderedBy auto-role on join").catch((err) => {
          console.warn(`[join:${ctx.blueprint.id}] Could not assign ${spec.name}: ${String(err)}`);
        });
      }
    }

    if (ctx.blueprint.bot.welcomeChannelKey && ctx.blueprint.bot.welcomeMessage) {
      const ch = resolveChannel(member.guild, ctx, ctx.blueprint.bot.welcomeChannelKey);
      if (ch?.isTextBased()) {
        const text = interpolateTemplate(ctx.blueprint.bot.welcomeMessage, ctx.blueprint, {
          channelIds: ctx.state.channels,
          roleIds: ctx.state.roles,
        }).replace(/\{\{user\}\}/g, `<@${member.id}>`);

        await (ch as GuildTextBasedChannel).send({ content: text }).catch((err) => {
          console.warn(`[welcome:${ctx.blueprint.id}] Failed to send welcome message: ${String(err)}`);
        });
      }
    }

    if (ctx.blueprint.bot.logging.memberJoinLeave) {
      await sendModLog(
        member.guild,
        ctx,
        new EmbedBuilder()
          .setColor(resolveBrandColor("success", ctx.blueprint))
          .setTitle("Member Joined")
          .setDescription(`<@${member.id}> (${member.user.tag})`)
          .setThumbnail(member.user.displayAvatarURL())
          .addFields({
            name: "Account Created",
            value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`,
            inline: true,
          })
          .setTimestamp(),
      );
    }
  });

  client.on(Events.GuildMemberRemove, async (member) => {
    const ctx = resolveCtx(member.guild.id);
    if (!ctx || !ctx.blueprint.bot.logging.memberJoinLeave) return;

    await sendModLog(
      member.guild,
      ctx,
      new EmbedBuilder()
        .setColor(resolveBrandColor("secondary", ctx.blueprint))
        .setTitle("Member Left")
        .setDescription(`<@${member.id}> (${member.user.tag})`)
        .setTimestamp(),
    );
  });

  const anyMsgDelete = [...contextsByGuildId.values()].some(
    (c) => c.blueprint.bot.logging.messageDelete,
  );
  if (anyMsgDelete) {
    client.on(Events.MessageDelete, async (message) => {
      const ctx = resolveCtx(message.guild?.id);
      if (!ctx || !ctx.blueprint.bot.logging.messageDelete) return;
      if (message.author?.bot) return;

      await sendModLog(
        message.guild!,
        ctx,
        new EmbedBuilder()
          .setColor(resolveBrandColor("danger", ctx.blueprint))
          .setTitle("Message Deleted")
          .addFields(
            { name: "Author", value: message.author ? `<@${message.author.id}>` : "Unknown", inline: true },
            { name: "Channel", value: `<#${message.channelId}>`, inline: true },
            { name: "Content", value: (message.content || "(empty or uncached)").slice(0, 1000) },
          )
          .setTimestamp(),
      );
    });
  }

  const anyMsgEdit = [...contextsByGuildId.values()].some(
    (c) => c.blueprint.bot.logging.messageEdit,
  );
  if (anyMsgEdit) {
    client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
      const guild = newMessage.guild ?? oldMessage.guild;
      const ctx = resolveCtx(guild?.id);
      if (!ctx || !ctx.blueprint.bot.logging.messageEdit) return;
      const author = newMessage.author ?? oldMessage.author;
      if (author?.bot) return;

      const before = oldMessage.content ?? "";
      const after = newMessage.content ?? "";
      if (before === after) return;

      await sendModLog(
        guild!,
        ctx,
        new EmbedBuilder()
          .setColor(resolveBrandColor("secondary", ctx.blueprint))
          .setTitle("Message Edited")
          .addFields(
            { name: "Author", value: author ? `<@${author.id}>` : "Unknown", inline: true },
            { name: "Channel", value: `<#${newMessage.channelId}>`, inline: true },
            { name: "Before", value: (before || "(uncached)").slice(0, 1000) },
            { name: "After", value: (after || "(empty)").slice(0, 1000) },
          )
          .setTimestamp(),
      );
    });
  }
}

export function registerBotEvents(client: Client, ctx: BotContext): void {
  registerFleetBotEvents(client, new Map([[ctx.state.guildId, ctx]]));
}
