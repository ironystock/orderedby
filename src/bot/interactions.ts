import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ButtonInteraction,
  ChannelType,
  EmbedBuilder,
  type GuildMember,
  MessageFlags,
  ModalBuilder,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  TextInputBuilder,
  TextInputStyle,
  type TextChannel,
  type ThreadChannel,
} from "discord.js";
import {
  CUSTOM_ID_PREFIX,
  hexToInt,
  interpolateTemplate,
  resolveBrandColor,
} from "../panels/render.js";
import {
  type BotContext,
  isStaff,
  resolveChannel,
  resolveRoleId,
  sendModLog,
} from "./context.js";

const SUPPORT_MODAL_PREFIX = "ob:support:modal:";
const APP_MODAL_PREFIX = "ob:app:modal:";

function normalizeCustomId(id: string): string {
  // Backwards-compatible support for panels/threads created under the pre-rename "gf:" prefix
  return id.startsWith("gf:") ? `ob:${id.slice(3)}` : id;
}

export async function handleButtonInteraction(
  interaction: ButtonInteraction,
  ctx: BotContext,
): Promise<void> {
  if (!interaction.guild || !interaction.member) return;
  const member = interaction.member as GuildMember;
  const id = normalizeCustomId(interaction.customId);

  // 1. Accept rules button
  if (id === CUSTOM_ID_PREFIX.RULES_ACCEPT) {
    const rolesToGrant = ctx.blueprint.roles.filter((r) => r.assignOnRulesAccept);
    if (rolesToGrant.length === 0) {
      await interaction.reply({
        content: "Rules acknowledged. Welcome aboard!",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const grantedNames: string[] = [];
    const alreadyHad: string[] = [];
    for (const spec of rolesToGrant) {
      const roleId = resolveRoleId(interaction.guild, ctx, spec.key);
      if (!roleId) continue;
      if (member.roles.cache.has(roleId)) {
        alreadyHad.push(spec.name);
      } else {
        await member.roles.add(roleId, "Accepted server rules");
        grantedNames.push(spec.name);
      }
    }

    const msg =
      grantedNames.length > 0
        ? `Thanks for reading the rules! Granted **${grantedNames.join(", ")}**.`
        : `You already have **${alreadyHad.join(", ")}** — you're all set!`;
    await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral });
    return;
  }

  // 2. Toggle single self-assignable role
  if (id.startsWith(CUSTOM_ID_PREFIX.ROLE_TOGGLE)) {
    const roleKey = id.slice(CUSTOM_ID_PREFIX.ROLE_TOGGLE.length);
    const spec = ctx.blueprint.roles.find((r) => r.key === roleKey);
    if (!spec || !spec.selfAssignable) {
      await interaction.reply({
        content: "That role is not currently self-assignable.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const roleId = resolveRoleId(interaction.guild, ctx, roleKey);
    if (!roleId) {
      await interaction.reply({
        content: `Role **${spec.name}** isn't synced yet. Ask staff to run \`/server sync\`.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (member.roles.cache.has(roleId)) {
      await member.roles.remove(roleId, "Self-unassigned via role panel");
      await interaction.reply({
        content: `Removed **${spec.name}**.`,
        flags: MessageFlags.Ephemeral,
      });
    } else {
      // Check if this role belongs to an exclusive role_buttons group
      const removedSiblings: string[] = [];
      for (const panel of ctx.blueprint.panels) {
        for (const comp of panel.components) {
          if (
            comp.type === "role_buttons" &&
            comp.exclusive &&
            comp.roleKeys.includes(roleKey)
          ) {
            for (const siblingKey of comp.roleKeys) {
              if (siblingKey === roleKey) continue;
              const siblingId = resolveRoleId(interaction.guild, ctx, siblingKey);
              if (siblingId && member.roles.cache.has(siblingId)) {
                await member.roles.remove(siblingId, "Switched exclusive role via panel");
                const sibSpec = ctx.blueprint.roles.find((r) => r.key === siblingKey);
                if (sibSpec) removedSiblings.push(sibSpec.name);
              }
            }
          }
        }
      }

      await member.roles.add(roleId, "Self-assigned via role panel");
      const suffix =
        removedSiblings.length > 0
          ? ` (removed **${removedSiblings.join(", ")}**)`
          : "";
      await interaction.reply({
        content: `Added **${spec.name}**!${suffix}`,
        flags: MessageFlags.Ephemeral,
      });
    }
    return;
  }

  // 2b. Open application / intake form modal
  if (id.startsWith(CUSTOM_ID_PREFIX.APP_OPEN)) {
    const rest = id.slice(CUSTOM_ID_PREFIX.APP_OPEN.length);
    const [panelKey, idxStr] = rest.split(":");
    const panel = ctx.blueprint.panels.find((p) => p.key === panelKey);
    const comp = panel?.components[Number(idxStr)];
    if (!comp || comp.type !== "application_form") {
      await interaction.reply({
        content: "This application form is out of date. Ask staff to run `/server sync`.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const modal = new ModalBuilder()
      .setCustomId(`${APP_MODAL_PREFIX}${panelKey}:${idxStr}`)
      .setTitle(comp.modalTitle);

    for (const field of comp.fields.slice(0, 5)) {
      const input = new TextInputBuilder()
        .setCustomId(field.key)
        .setLabel(field.label)
        .setStyle(
          field.style === "paragraph" ? TextInputStyle.Paragraph : TextInputStyle.Short,
        )
        .setMaxLength(field.maxLength)
        .setRequired(field.required);
      if (field.placeholder) input.setPlaceholder(field.placeholder);
      modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
    }

    await interaction.showModal(modal);
    return;
  }

  // 2c. Approve or Deny an application submission (Staff only)
  if (
    id.startsWith(CUSTOM_ID_PREFIX.APP_APPROVE) ||
    id.startsWith(CUSTOM_ID_PREFIX.APP_DENY)
  ) {
    if (!isStaff(member, ctx)) {
      await interaction.reply({
        content: "Only staff can review applications.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const isApprove = id.startsWith(CUSTOM_ID_PREFIX.APP_APPROVE);
    const prefix = isApprove ? CUSTOM_ID_PREFIX.APP_APPROVE : CUSTOM_ID_PREFIX.APP_DENY;
    const [panelKey, idxStr, applicantId] = id.slice(prefix.length).split(":");
    const panel = ctx.blueprint.panels.find((p) => p.key === panelKey);
    const comp = panel?.components[Number(idxStr)];

    let roleGrantNote = "";
    if (isApprove && comp?.type === "application_form" && comp.grantRoleKey && applicantId) {
      const roleId = resolveRoleId(interaction.guild, ctx, comp.grantRoleKey);
      const applicantMember = await interaction.guild.members
        .fetch(applicantId)
        .catch(() => null);
      if (roleId && applicantMember) {
        await applicantMember.roles.add(roleId, `Application approved by ${interaction.user.tag}`);
        const roleSpec = ctx.blueprint.roles.find((r) => r.key === comp.grantRoleKey);
        roleGrantNote = ` Granted **${roleSpec?.name ?? comp.grantRoleKey}**.`;
      }
    }

    const statusLabel = isApprove ? "Approved" : "Denied";
    const statusColor = resolveBrandColor(isApprove ? "success" : "danger", ctx.blueprint);

    const existingEmbed = interaction.message.embeds[0];
    const updatedEmbed = existingEmbed
      ? EmbedBuilder.from(existingEmbed)
      : new EmbedBuilder().setTitle("Application");
    updatedEmbed
      .setColor(statusColor)
      .setFooter({ text: `${statusLabel} by ${interaction.user.tag}` })
      .setTimestamp();

    const disabledRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`ob:app:done:approve:${applicantId ?? "0"}`)
        .setLabel(isApprove ? "Approved" : "Approve")
        .setStyle(ButtonStyle.Success)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId(`ob:app:done:deny:${applicantId ?? "0"}`)
        .setLabel(!isApprove ? "Denied" : "Deny")
        .setStyle(ButtonStyle.Danger)
        .setDisabled(true),
    );

    await interaction.update({
      embeds: [updatedEmbed],
      components: [disabledRow],
    });

    if (applicantId) {
      const applicantUser = await interaction.client.users.fetch(applicantId).catch(() => null);
      if (applicantUser) {
        await applicantUser
          .send(
            `Your **${comp?.type === "application_form" ? comp.modalTitle : "application"}** in **${interaction.guild.name}** was **${statusLabel.toLowerCase()}**.${roleGrantNote}`,
          )
          .catch(() => null);
      }
    }

    await sendModLog(
      interaction.guild,
      ctx,
      new EmbedBuilder()
        .setColor(statusColor)
        .setTitle(`Application ${statusLabel}`)
        .addFields(
          { name: "Applicant", value: applicantId ? `<@${applicantId}>` : "Unknown", inline: true },
          { name: "Reviewed by", value: `<@${interaction.user.id}>`, inline: true },
          ...(roleGrantNote ? [{ name: "Role", value: roleGrantNote.trim() }] : []),
        )
        .setTimestamp(),
    );
    return;
  }

  // 3. Open support ticket modal
  if (id.startsWith(CUSTOM_ID_PREFIX.SUPPORT_OPEN)) {
    const panelKey = id.slice(CUSTOM_ID_PREFIX.SUPPORT_OPEN.length);
    const panel = ctx.blueprint.panels.find((p) => p.key === panelKey);
    const comp = panel?.components.find((c) => c.type === "support_ticket");
    const modalTitle =
      comp?.type === "support_ticket" && comp.modalTitle
        ? comp.modalTitle
        : `Contact ${ctx.blueprint.brand.name}`;

    const modal = new ModalBuilder()
      .setCustomId(`${SUPPORT_MODAL_PREFIX}${panelKey}`)
      .setTitle(modalTitle);

    const subjectInput = new TextInputBuilder()
      .setCustomId("subject")
      .setLabel("What do you need help with?")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("Account sign-in, bug report, community question...")
      .setMaxLength(80)
      .setRequired(true);

    const detailsInput = new TextInputBuilder()
      .setCustomId("details")
      .setLabel("Details")
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder("Include any helpful context (game, browser/device, error message).")
      .setMaxLength(1500)
      .setRequired(true);

    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(subjectInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(detailsInput),
    );

    await interaction.showModal(modal);
    return;
  }

  // 4. Close support thread (supports both legacy "gf:support:close" and "gf:support:close:<userId>")
  if (
    id === CUSTOM_ID_PREFIX.SUPPORT_CLOSE ||
    id.startsWith(`${CUSTOM_ID_PREFIX.SUPPORT_CLOSE}:`)
  ) {
    const ch =
      interaction.channel ??
      (interaction.channelId
        ? await interaction.client.channels.fetch(interaction.channelId).catch(() => null)
        : null);
    if (!ch || !ch.isThread()) {
      await interaction.reply({
        content: "This button only works inside a support thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const thread = ch as ThreadChannel;
    const openerId = id.startsWith(`${CUSTOM_ID_PREFIX.SUPPORT_CLOSE}:`)
      ? id.slice(CUSTOM_ID_PREFIX.SUPPORT_CLOSE.length + 1)
      : undefined;
    const normalizedUser = interaction.user.username
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-");
    const isOwner =
      (openerId !== undefined && openerId === interaction.user.id) ||
      thread.ownerId === interaction.user.id ||
      thread.name.includes(interaction.user.username.toLowerCase()) ||
      (normalizedUser.length > 0 && thread.name.includes(normalizedUser));
    if (!isOwner && !isStaff(member, ctx)) {
      await interaction.reply({
        content: "Only staff or the thread opener can close this support thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      content: `Support thread closed by <@${interaction.user.id}>. Archiving and locking now.`,
    });

    const transcriptFiles: AttachmentBuilder[] = [];
    try {
      const fetched = await thread.messages.fetch({ limit: 100 });
      if (fetched.size > 0) {
        const lines = [...fetched.values()]
          .reverse()
          .map((m) => {
            const ts = m.createdAt.toISOString();
            const author = m.author?.tag ?? m.author?.id ?? "unknown";
            const body = m.content || (m.embeds.length > 0 ? `[${m.embeds.length} embed(s)]` : "");
            return `[${ts}] ${author}: ${body}`;
          });
        const safeName = thread.name.replace(/[^a-z0-9-_]+/gi, "-").slice(0, 60) || "support";
        transcriptFiles.push(
          new AttachmentBuilder(Buffer.from(`${lines.join("\n")}\n`, "utf8"), {
            name: `transcript-${safeName}.txt`,
          }),
        );
      }
    } catch {
      // Transcript export is best-effort; never block closing the thread
    }

    await sendModLog(
      interaction.guild,
      ctx,
      new EmbedBuilder()
        .setColor(resolveBrandColor("secondary", ctx.blueprint))
        .setTitle("Support Thread Closed")
        .addFields(
          { name: "Thread", value: `${thread.name} (<#${thread.id}>)`, inline: true },
          { name: "Closed by", value: `<@${interaction.user.id}>`, inline: true },
        )
        .setTimestamp(),
      transcriptFiles,
    );

    await thread.setLocked(true, `Closed by ${interaction.user.tag}`).catch(() => null);
    await thread.setArchived(true, `Closed by ${interaction.user.tag}`).catch(() => null);
    return;
  }

  console.warn(`[interaction] Unhandled button customId: ${id}`);
}

export async function handleSelectMenuInteraction(
  interaction: StringSelectMenuInteraction,
  ctx: BotContext,
): Promise<void> {
  if (!interaction.guild || !interaction.member) return;
  const id = normalizeCustomId(interaction.customId);
  if (!id.startsWith(CUSTOM_ID_PREFIX.ROLE_SELECT)) return;

  const member = interaction.member as GuildMember;
  const rest = id.slice(CUSTOM_ID_PREFIX.ROLE_SELECT.length);
  const [panelKey, idxStr] = rest.split(":");
  const panel = ctx.blueprint.panels.find((p) => p.key === panelKey);
  const comp = panel?.components[Number(idxStr)];

  if (!comp || comp.type !== "role_select") {
    await interaction.reply({
      content: "This role menu is out of date. Ask staff to run `/server sync`.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const selectedKeys = new Set(interaction.values);
  const added: string[] = [];
  const removed: string[] = [];

  for (const roleKey of comp.roleKeys) {
    const spec = ctx.blueprint.roles.find((r) => r.key === roleKey);
    if (!spec || !spec.selfAssignable) continue;
    const roleId = resolveRoleId(interaction.guild, ctx, roleKey);
    if (!roleId) continue;

    const hasRole = member.roles.cache.has(roleId);
    const wantsRole = selectedKeys.has(roleKey);

    if (wantsRole && !hasRole) {
      await member.roles.add(roleId, "Self-assigned via role select menu");
      added.push(spec.name);
    } else if (!wantsRole && hasRole) {
      await member.roles.remove(roleId, "Self-unassigned via role select menu");
      removed.push(spec.name);
    }
  }

  const parts: string[] = [];
  if (added.length > 0) parts.push(`Added: **${added.join(", ")}**`);
  if (removed.length > 0) parts.push(`Removed: **${removed.join(", ")}**`);

  await interaction.reply({
    content: parts.length > 0 ? parts.join("\n") : "Your roles are unchanged.",
    flags: MessageFlags.Ephemeral,
  });
}

export async function handleModalSubmitInteraction(
  interaction: ModalSubmitInteraction,
  ctx: BotContext,
): Promise<void> {
  if (!interaction.guild) return;
  const id = normalizeCustomId(interaction.customId);

  if (id.startsWith(APP_MODAL_PREFIX)) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const [panelKey, idxStr] = id.slice(APP_MODAL_PREFIX.length).split(":");
    const panel = ctx.blueprint.panels.find((p) => p.key === panelKey);
    const comp = panel?.components[Number(idxStr)];

    if (!comp || comp.type !== "application_form") {
      await interaction.editReply({
        content: "This application form is no longer active.",
      });
      return;
    }

    const reviewCh = resolveChannel(interaction.guild, ctx, comp.reviewChannelKey);
    if (!reviewCh || !reviewCh.isTextBased()) {
      await interaction.editReply({
        content: `Review channel "${comp.reviewChannelKey}" could not be found.`,
      });
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(hexToInt(ctx.blueprint.brand.accentColor))
      .setTitle(`Application: ${comp.modalTitle}`)
      .setDescription(`Submitted by <@${interaction.user.id}> (${interaction.user.tag})`)
      .setTimestamp();

    for (const field of comp.fields.slice(0, 5)) {
      const value = interaction.fields.getTextInputValue(field.key)?.trim() || "(none)";
      embed.addFields({ name: field.label, value: value.slice(0, 1024) });
    }

    const reviewRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${CUSTOM_ID_PREFIX.APP_APPROVE}${panelKey}:${idxStr}:${interaction.user.id}`)
        .setLabel("Approve")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`${CUSTOM_ID_PREFIX.APP_DENY}${panelKey}:${idxStr}:${interaction.user.id}`)
        .setLabel("Deny")
        .setStyle(ButtonStyle.Danger),
    );

    await (reviewCh as TextChannel).send({
      embeds: [embed],
      components: [reviewRow],
    });

    await interaction.editReply({
      content: "Thanks! Your application has been submitted for staff review.",
    });
    return;
  }

  if (!id.startsWith(SUPPORT_MODAL_PREFIX)) return;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const supportCfg = ctx.blueprint.bot.support;
  const subject = interaction.fields.getTextInputValue("subject").trim();
  const details = interaction.fields.getTextInputValue("details").trim();

  const targetChannel = supportCfg
    ? resolveChannel(interaction.guild, ctx, supportCfg.channelKey)
    : interaction.channel;

  if (!targetChannel || targetChannel.type !== ChannelType.GuildText) {
    await interaction.editReply({
      content: "Support channel is not configured as a text channel.",
    });
    return;
  }

  const textChannel = targetChannel as TextChannel;
  const threadName = `support-${interaction.user.username}-${subject}`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 95);

  let thread: ThreadChannel;
  try {
    thread = await textChannel.threads.create({
      name: threadName,
      type: ChannelType.PrivateThread,
      autoArchiveDuration: supportCfg?.autoArchiveMinutes ?? 4320,
      invitable: false,
      reason: `Support ticket opened by ${interaction.user.tag}`,
    });
  } catch {
    // Fallback to public thread if guild lacks Boost Level 2 private threads
    thread = await textChannel.threads.create({
      name: threadName,
      type: ChannelType.PublicThread,
      autoArchiveDuration: supportCfg?.autoArchiveMinutes ?? 4320,
      reason: `Support ticket opened by ${interaction.user.tag}`,
    });
  }

  await thread.members.add(interaction.user.id).catch(() => null);

  const staffRoleKeys = supportCfg?.staffRoleKeys ?? ctx.blueprint.bot.staffRoleKeys;
  const staffMentions = staffRoleKeys
    .map((k) => resolveRoleId(interaction.guild!, ctx, k))
    .filter((id): id is string => Boolean(id))
    .map((id) => `<@&${id}>`)
    .join(" ");

  const welcomeCopy = supportCfg?.welcomeMessage
    ? interpolateTemplate(supportCfg.welcomeMessage, ctx.blueprint, {
        channelIds: ctx.state.channels,
        roleIds: ctx.state.roles,
      })
    : `Thanks for reaching out, <@${interaction.user.id}>. A member of the team will follow up here shortly.`;

  const embed = new EmbedBuilder()
    .setColor(hexToInt(ctx.blueprint.brand.accentColor))
    .setTitle(subject)
    .setDescription(details)
    .addFields({ name: "Opened by", value: `<@${interaction.user.id}>`, inline: true })
    .setTimestamp();

  const closeRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${CUSTOM_ID_PREFIX.SUPPORT_CLOSE}:${interaction.user.id}`)
      .setLabel("Close Support Thread")
      .setStyle(ButtonStyle.Secondary)
      .setEmoji("🔒"),
  );

  await thread.send({
    content: `<@${interaction.user.id}> ${staffMentions}\n${welcomeCopy}`.trim(),
    embeds: [embed],
    components: [closeRow],
  });

  await sendModLog(
    interaction.guild,
    ctx,
    new EmbedBuilder()
      .setColor(hexToInt(ctx.blueprint.brand.accentColor))
      .setTitle("Support Thread Opened")
      .addFields(
        { name: "User", value: `<@${interaction.user.id}>`, inline: true },
        { name: "Thread", value: `<#${thread.id}>`, inline: true },
        { name: "Subject", value: subject },
      )
      .setTimestamp(),
  );

  await interaction.editReply({
    content: `Opened your support thread: <#${thread.id}>`,
  });
}
