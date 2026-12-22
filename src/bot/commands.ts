import { existsSync } from "node:fs";
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  type ChatInputCommandInteraction,
  EmbedBuilder,
  type ForumChannel,
  type GuildMember,
  type GuildTextBasedChannel,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type TextChannel,
} from "discord.js";
import { diagnoseGuild, formatDoctorReport, summarizeChecks } from "../cli/doctor.js";
import { hexToInt, resolveBrandColor } from "../panels/render.js";
import { applyGuild, planGuild } from "../reconciler/engine.js";
import { formatPlan } from "../reconciler/helpers.js";
import { formatGuildInspection, inspectGuild } from "../reconciler/inspector.js";
import type { GuildBlueprint } from "../schema/blueprint.js";
import {
  type BotContext,
  isAdmin,
  isStaff,
  resolveChannel,
  resolveRoleId,
  sendModLog,
} from "./context.js";

export function buildSlashCommands(blueprint: GuildBlueprint) {
  const catalogName = blueprint.bot.catalogCommand.name;
  const catalogDesc = blueprint.bot.catalogCommand.description;

  const catalogCmd = new SlashCommandBuilder()
    .setName(catalogName)
    .setDescription(catalogDesc);

  const linksCmd = new SlashCommandBuilder()
    .setName("links")
    .setDescription(`Official links for ${blueprint.brand.name}`);

  const announceCmd = new SlashCommandBuilder()
    .setName("announce")
    .setDescription("Post a branded announcement embed (Staff)")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption((opt) =>
      opt.setName("title").setDescription("Announcement headline").setRequired(true).setMaxLength(200),
    )
    .addStringOption((opt) =>
      opt.setName("message").setDescription("Announcement body (use \\n for new lines)").setRequired(true).setMaxLength(3500),
    )
    .addChannelOption((opt) =>
      opt
        .setName("channel")
        .setDescription("Target channel (defaults to current or #announcements)")
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
    )
    .addRoleOption((opt) =>
      opt.setName("ping_role").setDescription("Optional role to mention"),
    )
    .addStringOption((opt) =>
      opt.setName("url").setDescription("Optional call-to-action link URL"),
    );

  const modCmd = new SlashCommandBuilder()
    .setName("mod")
    .setDescription("Staff moderation utilities")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((sub) =>
      sub
        .setName("timeout")
        .setDescription("Timeout a member")
        .addUserOption((o) => o.setName("user").setDescription("Member").setRequired(true))
        .addIntegerOption((o) =>
          o.setName("minutes").setDescription("Duration in minutes (1-40320)").setRequired(true).setMinValue(1).setMaxValue(40320),
        )
        .addStringOption((o) => o.setName("reason").setDescription("Reason")),
    )
    .addSubcommand((sub) =>
      sub
        .setName("kick")
        .setDescription("Kick a member")
        .addUserOption((o) => o.setName("user").setDescription("Member").setRequired(true))
        .addStringOption((o) => o.setName("reason").setDescription("Reason")),
    )
    .addSubcommand((sub) =>
      sub
        .setName("ban")
        .setDescription("Ban a member")
        .addUserOption((o) => o.setName("user").setDescription("Member").setRequired(true))
        .addStringOption((o) => o.setName("reason").setDescription("Reason"))
        .addIntegerOption((o) =>
          o.setName("delete_days").setDescription("Delete recent message days (0-7)").setMinValue(0).setMaxValue(7),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("purge")
        .setDescription("Bulk delete recent messages in this channel")
        .addIntegerOption((o) =>
          o.setName("count").setDescription("Number of messages (1-100)").setRequired(true).setMinValue(1).setMaxValue(100),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("slowmode")
        .setDescription("Set channel slowmode in seconds (0 to disable)")
        .addIntegerOption((o) =>
          o.setName("seconds").setDescription("Slowmode seconds (0-21600)").setRequired(true).setMinValue(0).setMaxValue(21600),
        ),
    );

  const serverCmd = new SlashCommandBuilder()
    .setName("server")
    .setDescription("Inspect or reconcile server blueprint (Admin)")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((sub) =>
      sub.setName("status").setDescription("Show server & blueprint sync status"),
    )
    .addSubcommand((sub) =>
      sub.setName("doctor").setDescription("Run live preflight diagnostics on this server"),
    )
    .addSubcommand((sub) =>
      sub.setName("inspect").setDescription("Inspect live roles, channels, AutoMod, and tracked panels"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("plan")
        .setDescription("Dry-run blueprint diff against live server")
        .addBooleanOption((o) => o.setName("prune").setDescription("Preview deletions of removed tracked resources")),
    )
    .addSubcommand((sub) =>
      sub
        .setName("sync")
        .setDescription("Apply blueprint to live server")
        .addBooleanOption((o) => o.setName("prune").setDescription("Delete tracked resources removed from blueprint")),
    );

  const commands = [catalogCmd, linksCmd, announceCmd, modCmd, serverCmd];

  if (blueprint.bot.feedback.enabled) {
    const feedbackCmd = new SlashCommandBuilder()
      .setName("feedback")
      .setDescription("Submit feedback or a bug report")
      .addStringOption((opt) =>
        opt
          .setName("category")
          .setDescription("Type of report")
          .setRequired(true)
          .addChoices(
            { name: "Bug Report", value: "Bug" },
            { name: "Feature / Idea", value: "Idea" },
            { name: "General Feedback", value: "Feedback" },
          ),
      )
      .addStringOption((opt) =>
        opt.setName("title").setDescription("Short summary").setRequired(true).setMaxLength(90),
      )
      .addStringOption((opt) =>
        opt.setName("details").setDescription("Steps, context, or thoughts").setRequired(true).setMaxLength(1800),
      );

    if (blueprint.brand.projects.length > 0) {
      feedbackCmd.addStringOption((opt) => {
        opt.setName("project").setDescription("Which project this is about").setRequired(false);
        for (const proj of blueprint.brand.projects.slice(0, 25)) {
          opt.addChoices({ name: proj.name, value: proj.key });
        }
        return opt;
      });
    }

    commands.push(feedbackCmd);
  }

  return commands.map((c) => c.toJSON());
}

export async function handleSlashCommand(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  if (!interaction.guild || !interaction.member) {
    await interaction.reply({
      content: "This command can only be used inside a server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member = interaction.member as GuildMember;
  const name = interaction.commandName;

  if (name === ctx.blueprint.bot.catalogCommand.name) {
    await handleCatalogCommand(interaction, ctx);
    return;
  }
  if (name === "links") {
    await handleLinksCommand(interaction, ctx);
    return;
  }
  if (name === "feedback") {
    await handleFeedbackCommand(interaction, ctx);
    return;
  }
  if (name === "announce") {
    if (!isStaff(member, ctx)) {
      await interaction.reply({ content: "Staff permissions required.", flags: MessageFlags.Ephemeral });
      return;
    }
    await handleAnnounceCommand(interaction, ctx);
    return;
  }
  if (name === "mod") {
    if (!isStaff(member, ctx)) {
      await interaction.reply({ content: "Staff permissions required.", flags: MessageFlags.Ephemeral });
      return;
    }
    await handleModCommand(interaction, ctx);
    return;
  }
  if (name === "server") {
    if (!isAdmin(member, ctx)) {
      await interaction.reply({ content: "Admin permissions required.", flags: MessageFlags.Ephemeral });
      return;
    }
    await handleServerCommand(interaction, ctx);
  }
}

async function handleCatalogCommand(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const { brand } = ctx.blueprint;
  const embed = new EmbedBuilder()
    .setColor(hexToInt(brand.accentColor))
    .setTitle(brand.name)
    .setDescription(brand.tagline);

  for (const proj of brand.projects) {
    const extras: string[] = [];
    if (proj.url) extras.push(`[Open](${proj.url})`);
    if (proj.channelKey) {
      const ch = resolveChannel(interaction.guild!, ctx, proj.channelKey);
      if (ch) extras.push(`<#${ch.id}>`);
    }
    const suffix = extras.length > 0 ? `\n${extras.join(" · ")}` : "";
    embed.addFields({
      name: `${proj.name} — ${proj.status}`,
      value: `${proj.summary}${suffix}`,
    });
  }

  if (brand.footerText) embed.setFooter({ text: brand.footerText });

  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  if (brand.links.length > 0) {
    const row = new ActionRowBuilder<ButtonBuilder>();
    for (const link of brand.links.slice(0, 5)) {
      const btn = new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel(link.label)
        .setURL(link.url);
      if (link.emoji) btn.setEmoji(link.emoji);
      row.addComponents(btn);
    }
    components.push(row);
  }

  await interaction.reply({ embeds: [embed], components });
}

async function handleLinksCommand(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const { brand } = ctx.blueprint;
  const lines = brand.links.map((l) =>
    `${l.emoji ? `${l.emoji} ` : ""}**[${l.label}](${l.url})**${l.description ? ` — ${l.description}` : ""}`,
  );
  if (brand.contactEmail) {
    lines.push(`**Contact** — \`${brand.contactEmail}\``);
  }

  const embed = new EmbedBuilder()
    .setColor(hexToInt(brand.accentColor))
    .setTitle(`${brand.name} — Links`)
    .setDescription(lines.join("\n") || "No links configured.");

  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function handleFeedbackCommand(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const category = interaction.options.getString("category", true);
  const title = interaction.options.getString("title", true);
  const details = interaction.options.getString("details", true);
  const projectKey = interaction.options.getString("project") ?? undefined;

  const project = projectKey
    ? ctx.blueprint.brand.projects.find((p) => p.key === projectKey)
    : undefined;
  const targetChannelKey =
    project?.feedbackChannelKey ?? ctx.blueprint.bot.feedback.defaultChannelKey;

  if (!targetChannelKey) {
    await interaction.reply({
      content: "No feedback channel is configured for that selection.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const target = resolveChannel(interaction.guild!, ctx, targetChannelKey);
  if (!target) {
    await interaction.reply({
      content: `Feedback channel "${targetChannelKey}" could not be found.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const embed = new EmbedBuilder()
    .setColor(resolveBrandColor("accent", ctx.blueprint))
    .setTitle(`[${category}] ${title}`)
    .setDescription(details)
    .addFields(
      { name: "Submitted by", value: `<@${interaction.user.id}>`, inline: true },
      ...(project ? [{ name: "Project", value: project.name, inline: true }] : []),
    )
    .setTimestamp();

  if (target.type === ChannelType.GuildForum) {
    const forum = target as ForumChannel;
    const matchingTag = forum.availableTags.find(
      (t) => t.name.toLowerCase() === category.toLowerCase(),
    );
    const thread = await forum.threads.create({
      name: `[${category}] ${title}`.slice(0, 100),
      appliedTags: matchingTag ? [matchingTag.id] : [],
      message: { embeds: [embed] },
    });
    await interaction.reply({
      content: `Thanks! Your ${category.toLowerCase()} was posted in <#${thread.id}>.`,
      flags: MessageFlags.Ephemeral,
    });
  } else if (target.isTextBased()) {
    const msg = await (target as GuildTextBasedChannel).send({ embeds: [embed] });
    await interaction.reply({
      content: `Thanks! Your ${category.toLowerCase()} was posted in <#${target.id}> (${msg.url}).`,
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function handleAnnounceCommand(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const title = interaction.options.getString("title", true);
  const message = interaction.options.getString("message", true).replace(/\\n/g, "\n");
  const channelOpt = interaction.options.getChannel("channel");
  const pingRole = interaction.options.getRole("ping_role");
  const url = interaction.options.getString("url");

  const fallbackChannel =
    resolveChannel(interaction.guild!, ctx, "announcements") ?? interaction.channel;
  const target = (channelOpt ?? fallbackChannel) as GuildTextBasedChannel | null;

  if (!target || !("send" in target)) {
    await interaction.reply({
      content: "Could not resolve a valid announcement channel.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const embed = new EmbedBuilder()
    .setColor(hexToInt(ctx.blueprint.brand.accentColor))
    .setTitle(title)
    .setDescription(message)
    .setFooter({
      text: `${ctx.blueprint.brand.name} · Posted by ${interaction.user.username}`,
    })
    .setTimestamp();

  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  if (url) {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("Learn more").setURL(url),
      ),
    );
  }

  const sent = await target.send({
    content: pingRole ? `<@&${pingRole.id}>` : undefined,
    embeds: [embed],
    components,
  });

  await interaction.reply({
    content: `Announcement published in <#${target.id}> (${sent.url}).`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handleModCommand(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const sub = interaction.options.getSubcommand(true);
  const guild = interaction.guild!;

  const logEmbed = new EmbedBuilder()
    .setColor(resolveBrandColor("danger", ctx.blueprint))
    .setTimestamp()
    .setFooter({ text: `Moderator: ${interaction.user.tag}` });

  if (sub === "timeout") {
    const user = interaction.options.getUser("user", true);
    const minutes = interaction.options.getInteger("minutes", true);
    const reason = interaction.options.getString("reason") ?? "No reason provided";
    const target = await guild.members.fetch(user.id).catch(() => null);
    if (!target) {
      await interaction.reply({ content: "Member not found in this server.", flags: MessageFlags.Ephemeral });
      return;
    }
    await target.timeout(minutes * 60_000, `${reason} (by ${interaction.user.tag})`);
    logEmbed
      .setTitle("Member Timed Out")
      .addFields(
        { name: "Member", value: `<@${user.id}> (${user.tag})`, inline: true },
        { name: "Duration", value: `${minutes} minute(s)`, inline: true },
        { name: "Reason", value: reason },
      );
    await sendModLog(guild, ctx, logEmbed);
    await interaction.reply({
      content: `Timed out ${user.tag} for ${minutes} minute(s).`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === "kick") {
    const user = interaction.options.getUser("user", true);
    const reason = interaction.options.getString("reason") ?? "No reason provided";
    const target = await guild.members.fetch(user.id).catch(() => null);
    if (!target) {
      await interaction.reply({ content: "Member not found in this server.", flags: MessageFlags.Ephemeral });
      return;
    }
    await target.kick(`${reason} (by ${interaction.user.tag})`);
    logEmbed
      .setTitle("Member Kicked")
      .addFields(
        { name: "Member", value: `<@${user.id}> (${user.tag})`, inline: true },
        { name: "Reason", value: reason },
      );
    await sendModLog(guild, ctx, logEmbed);
    await interaction.reply({ content: `Kicked ${user.tag}.`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (sub === "ban") {
    const user = interaction.options.getUser("user", true);
    const reason = interaction.options.getString("reason") ?? "No reason provided";
    const deleteDays = interaction.options.getInteger("delete_days") ?? 0;
    await guild.members.ban(user.id, {
      deleteMessageSeconds: deleteDays * 86400,
      reason: `${reason} (by ${interaction.user.tag})`,
    });
    logEmbed
      .setTitle("Member Banned")
      .addFields(
        { name: "User", value: `<@${user.id}> (${user.tag})`, inline: true },
        { name: "Reason", value: reason },
      );
    await sendModLog(guild, ctx, logEmbed);
    await interaction.reply({ content: `Banned ${user.tag}.`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (sub === "purge") {
    const count = interaction.options.getInteger("count", true);
    const ch = interaction.channel as TextChannel | null;
    if (!ch || !("bulkDelete" in ch)) {
      await interaction.reply({ content: "Cannot bulk delete in this channel.", flags: MessageFlags.Ephemeral });
      return;
    }
    const deleted = await ch.bulkDelete(count, true);
    logEmbed
      .setTitle("Messages Purged")
      .addFields(
        { name: "Channel", value: `<#${ch.id}>`, inline: true },
        { name: "Count", value: `${deleted.size}`, inline: true },
      );
    await sendModLog(guild, ctx, logEmbed);
    await interaction.reply({
      content: `Deleted ${deleted.size} message(s).`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === "slowmode") {
    const seconds = interaction.options.getInteger("seconds", true);
    const ch = interaction.channel as TextChannel | null;
    if (!ch || !("setRateLimitPerUser" in ch)) {
      await interaction.reply({ content: "Cannot set slowmode in this channel.", flags: MessageFlags.Ephemeral });
      return;
    }
    await ch.setRateLimitPerUser(seconds, `Set by ${interaction.user.tag}`);
    logEmbed
      .setTitle("Slowmode Updated")
      .addFields(
        { name: "Channel", value: `<#${ch.id}>`, inline: true },
        { name: "Slowmode", value: `${seconds}s`, inline: true },
      );
    await sendModLog(guild, ctx, logEmbed);
    await interaction.reply({
      content: seconds === 0 ? "Slowmode disabled." : `Slowmode set to ${seconds}s.`,
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function handleServerCommand(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const sub = interaction.options.getSubcommand(true);
  const guild = interaction.guild!;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (sub === "status") {
    const plan = await planGuild(guild, ctx.blueprint, ctx.state, {
      baseDir: ctx.baseDir,
    });
    const embed = new EmbedBuilder()
      .setColor(hexToInt(ctx.blueprint.brand.accentColor))
      .setTitle(`${guild.name} — OrderedBy Status`)
      .addFields(
        { name: "Blueprint", value: `\`${ctx.blueprint.id}\``, inline: true },
        { name: "Members", value: `${guild.memberCount}`, inline: true },
        {
          name: "Community Enabled",
          value: guild.features.includes("COMMUNITY") ? "Yes" : "No",
          inline: true,
        },
        {
          name: "Drift Summary",
          value: `+${plan.summary.create} create · ~${plan.summary.update} update · =${plan.summary.noop} synced · !${plan.summary.warn} warnings`,
        },
        {
          name: "Tracked Resources",
          value: `Roles: ${Object.keys(ctx.state.roles).length} · Categories: ${Object.keys(ctx.state.categories).length} · Channels: ${Object.keys(ctx.state.channels).length} · Panels: ${Object.keys(ctx.state.panels).length}`,
        },
      )
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
    return;
  }

  if (sub === "doctor") {
    const checks = await diagnoseGuild(guild, ctx.blueprint, {
      statePath: ctx.statePath,
      stateExists: existsSync(ctx.statePath),
      state: ctx.state,
    });
    const summary = summarizeChecks(checks);
    const text = formatDoctorReport({
      ok: summary.fail === 0,
      blueprintPath: ctx.blueprint.id,
      guildId: guild.id,
      statePath: ctx.statePath,
      offline: false,
      summary,
      checks,
    });
    if (text.length <= 1850) {
      await interaction.editReply({ content: `\`\`\`\n${text}\n\`\`\`` });
    } else {
      await interaction.editReply({
        content: `Doctor finished (${summary.pass} pass, ${summary.warn} warn, ${summary.fail} fail). Full report attached.`,
        files: [new AttachmentBuilder(Buffer.from(`${text}\n`, "utf8"), { name: "doctor.txt" })],
      });
    }
    return;
  }

  if (sub === "inspect") {
    const snapshot = await inspectGuild(guild, ctx.state);
    const text = formatGuildInspection(snapshot);
    if (text.length <= 1850) {
      await interaction.editReply({ content: `\`\`\`\n${text}\n\`\`\`` });
    } else {
      await interaction.editReply({
        content: `Inspected "${snapshot.guild.name}" (${snapshot.summary.roles} roles, ${snapshot.summary.channels} channels). Full snapshot attached.`,
        files: [new AttachmentBuilder(Buffer.from(`${text}\n`, "utf8"), { name: "inspect.txt" })],
      });
    }
    return;
  }

  if (sub === "plan") {
    const prune = interaction.options.getBoolean("prune") ?? false;
    const plan = await planGuild(guild, ctx.blueprint, ctx.state, {
      baseDir: ctx.baseDir,
      prune,
    });
    const text = formatPlan(plan);
    if (text.length <= 1850) {
      await interaction.editReply({ content: `\`\`\`\n${text}\n\`\`\`` });
    } else {
      await interaction.editReply({
        content: `Plan summary: +${plan.summary.create} create, ~${plan.summary.update} update, -${plan.summary.delete} delete, !${plan.summary.warn} warnings. Full diff attached.`,
        files: [new AttachmentBuilder(Buffer.from(`${text}\n`, "utf8"), { name: "plan.txt" })],
      });
    }
    return;
  }

  if (sub === "sync") {
    const prune = interaction.options.getBoolean("prune") ?? false;
    const report = await applyGuild(guild, ctx.blueprint, ctx.state, ctx.statePath, {
      baseDir: ctx.baseDir,
      prune,
    });

    const lines = [
      `Applied ${report.applied.length} change(s), ${report.warnings.length} warning(s), ${report.errors.length} error(s).`,
      ...report.applied,
      ...report.warnings.map((w) => `! ${w}`),
      ...report.errors.map((e) => `X ${e}`),
    ];
    const fullText = lines.join("\n");

    const logEmbed = new EmbedBuilder()
      .setColor(resolveBrandColor("success", ctx.blueprint))
      .setTitle("Blueprint Synced")
      .setDescription(`\`\`\`\n${fullText.slice(0, 3800)}\n\`\`\``)
      .setFooter({ text: `Triggered by ${interaction.user.tag}` })
      .setTimestamp();
    await sendModLog(guild, ctx, logEmbed);

    if (fullText.length <= 1850) {
      await interaction.editReply({
        content: `\`\`\`\n${fullText}\n\`\`\``,
      });
    } else {
      await interaction.editReply({
        content: `Applied ${report.applied.length} change(s), ${report.warnings.length} warning(s), ${report.errors.length} error(s). Full log attached.`,
        files: [new AttachmentBuilder(Buffer.from(`${fullText}\n`, "utf8"), { name: "sync.txt" })],
      });
    }
  }
}

export function getSelfAssignableRoleIds(
  guild: NonNullable<ChatInputCommandInteraction["guild"]>,
  ctx: BotContext,
  roleKeys: string[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const key of roleKeys) {
    const id = resolveRoleId(guild, ctx, key);
    if (id) map.set(key, id);
  }
  return map;
}
