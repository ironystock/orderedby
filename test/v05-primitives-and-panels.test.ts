import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ChannelType,
  Collection,
  type Guild,
  GuildDefaultMessageNotifications,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
  PermissionsBitField,
} from "discord.js";
import {
  handleButtonInteraction,
  handleModalSubmitInteraction,
} from "../src/bot/interactions.js";
import { CUSTOM_ID_PREFIX, renderPanel } from "../src/panels/render.js";
import { applyGuild, planGuild } from "../src/reconciler/engine.js";
import type { GuildBlueprint } from "../src/schema/blueprint.js";
import { validateBlueprintObject } from "../src/schema/validate.js";
import { createEmptyState } from "../src/state/store.js";

function makeV05MockGuild(features: string[] = ["COMMUNITY", "ROLE_ICONS"]) {
  let seq = 3000;
  const nextId = () => String(++seq);
  const guildId = "920000000000000001";
  const rolesCache = new Collection<string, any>();
  const channelsCache = new Collection<string, any>();
  const emojisCache = new Collection<string, any>();
  const stickersCache = new Collection<string, any>();
  const autoModCache = new Collection<string, any>();

  let welcomeScreenEdits = 0;
  let onboardingEdits = 0;
  let stickerCreates = 0;
  let stickerDeletes = 0;

  rolesCache.set(guildId, {
    id: guildId,
    name: "@everyone",
    color: 0,
    colors: { primaryColor: 0 },
    hexColor: "#000000",
    hoist: false,
    mentionable: false,
    permissions: new PermissionsBitField(0n),
    position: 0,
    managed: false,
    editable: false,
  });
  const botRole = {
    id: "920000000000000099",
    name: "OrderedBy",
    position: 50,
    managed: true,
    editable: false,
  };
  rolesCache.set(botRole.id, botRole);

  const makeChannel = (data: any) => {
    const id = data.id ?? nextId();
    const messages = new Collection<string, any>();
    const ch: any = {
      id,
      name: data.name,
      type: data.type,
      parentId: data.parent ?? data.parentId ?? null,
      position: data.position ?? channelsCache.size,
      topic: data.topic ?? null,
      nsfw: Boolean(data.nsfw),
      rateLimitPerUser: data.rateLimitPerUser ?? 0,
      userLimit: data.userLimit ?? 0,
      bitrate: data.bitrate ?? 64000,
      availableTags: [],
      permissionOverwrites: { cache: new Collection() },
      isTextBased() {
        return this.type === ChannelType.GuildText || this.type === ChannelType.GuildAnnouncement;
      },
      messages: {
        cache: messages,
        async fetch(msgId: string) {
          const m = messages.get(msgId);
          if (!m) throw new Error("Unknown Message");
          return m;
        },
      },
      async send(payload: any) {
        const msgId = nextId();
        const msg = {
          id: msgId,
          payload,
          pinned: false,
          async edit(next: any) {
            this.payload = next;
            return this;
          },
          async pin() {
            this.pinned = true;
          },
          async delete() {
            messages.delete(msgId);
          },
        };
        messages.set(msgId, msg);
        return msg;
      },
      async edit(patch: any) {
        if (patch.name !== undefined) this.name = patch.name;
        if (patch.bitrate !== undefined) this.bitrate = patch.bitrate;
        if (patch.userLimit !== undefined) this.userLimit = patch.userLimit;
        return this;
      },
      async delete() {
        channelsCache.delete(id);
      },
    };
    channelsCache.set(id, ch);
    return ch;
  };

  const guild: any = {
    id: guildId,
    name: "V05 Test Server",
    description: null,
    icon: null,
    banner: null,
    features,
    verificationLevel: GuildVerificationLevel.Low,
    defaultMessageNotifications: GuildDefaultMessageNotifications.OnlyMentions,
    explicitContentFilter: GuildExplicitContentFilter.AllMembers,
    systemChannelId: null,
    rulesChannelId: null,
    publicUpdatesChannelId: null,
    members: {
      async fetchMe() {
        return {
          permissions: new PermissionsBitField(PermissionsBitField.Flags.Administrator),
          roles: { highest: botRole },
        };
      },
    },
    roles: {
      cache: rolesCache,
      async fetch() {
        return rolesCache;
      },
      async create(data: any) {
        const id = nextId();
        const r: any = {
          id,
          name: data.name,
          color: data.colors?.primaryColor ?? 0,
          colors: { primaryColor: data.colors?.primaryColor ?? 0 },
          hexColor: "#5865f2",
          hoist: Boolean(data.hoist),
          mentionable: Boolean(data.mentionable),
          permissions: new PermissionsBitField(data.permissions ?? 0n),
          icon: data.icon ? "role-icon-hash" : null,
          unicodeEmoji: data.unicodeEmoji ?? null,
          position: rolesCache.size,
          managed: false,
          editable: true,
          async edit(patch: any) {
            if (patch.unicodeEmoji !== undefined) this.unicodeEmoji = patch.unicodeEmoji;
            if (patch.icon !== undefined) this.icon = "role-icon-hash-updated";
            return this;
          },
          async delete() {
            rolesCache.delete(id);
          },
        };
        rolesCache.set(id, r);
        return r;
      },
      async setPositions() {
        return rolesCache;
      },
    },
    channels: {
      cache: channelsCache,
      async fetch() {
        return channelsCache;
      },
      async create(data: any) {
        return makeChannel(data);
      },
    },
    emojis: {
      cache: emojisCache,
      async fetch() {
        return emojisCache;
      },
    },
    stickers: {
      cache: stickersCache,
      async fetch() {
        return stickersCache;
      },
      async create(data: any) {
        stickerCreates++;
        const id = nextId();
        const s = {
          id,
          name: data.name,
          tags: data.tags,
          async delete() {
            stickerDeletes++;
            stickersCache.delete(id);
          },
        };
        stickersCache.set(id, s);
        return s;
      },
    },
    autoModerationRules: {
      cache: autoModCache,
      async fetch() {
        return autoModCache;
      },
    },
    async edit() {
      return this;
    },
    async editWelcomeScreen() {
      welcomeScreenEdits++;
      return this;
    },
    async editOnboarding() {
      onboardingEdits++;
      return this;
    },
  };

  return {
    guild: guild as Guild,
    getStats: () => ({
      welcomeScreenEdits,
      onboardingEdits,
      stickerCreates,
      stickerDeletes,
    }),
  };
}

test("v0.5 reconciles stage channels, bitrate, role icons, stickers, welcome screen, onboarding, and self-heals deleted panels", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-v05-"));
  try {
    const stickerPath = path.join(dir, "wave.png");
    writeFileSync(stickerPath, Buffer.from("sticker-v1"));

    const rawBlueprint = {
      schemaVersion: "1" as const,
      id: "v05-guild",
      brand: {
        name: "V05 Studio",
        tagline: "Testing v0.5 primitives",
        accentColor: "#5865F2",
        links: [],
        projects: [],
      },
      server: {
        name: "V05 Test Server",
        welcomeScreen: {
          enabled: true,
          description: "Welcome!",
          channels: [{ channelKey: "general", description: "Say hi!", emoji: "👋" }],
        },
        onboarding: {
          enabled: true,
          mode: "default" as const,
          defaultChannelKeys: ["general"],
          prompts: [
            {
              title: "Pick a region",
              singleSelect: true,
              required: false,
              inOnboarding: true,
              type: "multiple_choice" as const,
              options: [{ title: "Americas", roleKeys: ["na"] }],
            },
          ],
        },
      },
      roles: [
        {
          key: "na",
          name: "Americas",
          color: "#5865F2",
          selfAssignable: true,
          unicodeEmoji: "🌎",
        },
        {
          key: "eu",
          name: "Europe",
          color: "#57F287",
          selfAssignable: true,
        },
        {
          key: "playtester",
          name: "Playtester",
          color: "#FEE75C",
          selfAssignable: false,
        },
      ],
      categories: [
        {
          key: "community",
          name: "COMMUNITY",
          permissions: [],
          channels: [
            { key: "general", name: "general", type: "text" as const },
            { key: "staff-review", name: "staff-review", type: "text" as const },
            { key: "townhall", name: "Town Hall", type: "stage" as const, bitrate: 96000 },
          ],
        },
      ],
      panels: [
        {
          key: "region-panel",
          channelKey: "general",
          pin: false,
          embeds: [{ title: "Region", description: "Choose one", color: "accent" as const }],
          components: [
            { type: "role_buttons" as const, roleKeys: ["na", "eu"], exclusive: true },
            {
              type: "application_form" as const,
              label: "Apply for Playtest",
              modalTitle: "Playtester Application",
              reviewChannelKey: "staff-review",
              grantRoleKey: "playtester",
              fields: [
                { key: "why", label: "Why join?", style: "paragraph" as const, required: true },
              ],
            },
          ],
        },
      ],
      stickers: [{ key: "wave", name: "Wave", tags: "wave", imagePath: "./wave.png" }],
    };

    const validated = validateBlueprintObject(rawBlueprint, dir);
    assert.equal(validated.ok, true, JSON.stringify(validated.errors));
    const bp = validated.blueprint!;

    const { guild, getStats } = makeV05MockGuild(["COMMUNITY", "ROLE_ICONS"]);
    const statePath = path.join(dir, "state.json");
    const state = createEmptyState(guild.id, bp.id);

    await applyGuild(guild, bp, state, statePath, { baseDir: dir });

    const stageCh = guild.channels.cache.get(state.channels["townhall"]!) as any;
    assert.equal(stageCh.type, ChannelType.GuildStageVoice);
    assert.equal(stageCh.bitrate, 96000);
    assert.equal(getStats().welcomeScreenEdits, 1);
    assert.equal(getStats().onboardingEdits, 1);
    assert.equal(getStats().stickerCreates, 1);

    // Idempotent second plan
    const cleanPlan = await planGuild(guild, bp, state, { baseDir: dir });
    assert.equal(cleanPlan.summary.create, 0);
    assert.equal(cleanPlan.summary.update, 0);

    // Manually delete the panel message -> planGuild must detect missing message and recreate!
    const generalCh = guild.channels.cache.get(state.channels["general"]!) as any;
    generalCh.messages.cache.delete(state.panels["region-panel"]!.messageId);

    const healPlan = await planGuild(guild, bp, state, { baseDir: dir });
    const panelItem = healPlan.items.find((i) => i.resource === "panel" && i.key === "region-panel");
    assert.equal(panelItem?.action, "create");
    assert.match(panelItem?.changes[0] ?? "", /missing in channel/);

    // Sticker asset update + prune
    writeFileSync(stickerPath, Buffer.from("sticker-v2"));
    await applyGuild(guild, bp, state, statePath, { baseDir: dir });
    assert.equal(getStats().stickerDeletes, 1);
    assert.equal(getStats().stickerCreates, 2);

    bp.stickers = [];
    await applyGuild(guild, bp, state, statePath, { baseDir: dir, prune: true });
    assert.equal(getStats().stickerDeletes, 2);
    assert.equal(Object.keys(state.stickers).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.5 exclusive role_buttons and application_form review workflow work end-to-end", async () => {
  const validated = validateBlueprintObject(
    {
      schemaVersion: "1",
      id: "ux-test",
      brand: { name: "UX Test", tagline: "Interactive test", accentColor: "#5865F2" },
      server: { name: "UX Test" },
      roles: [
        { key: "staff", name: "Staff", color: "#ED4245" },
        { key: "na", name: "NA", color: "#5865F2", selfAssignable: true },
        { key: "eu", name: "EU", color: "#57F287", selfAssignable: true },
        { key: "tester", name: "Tester", color: "#FEE75C" },
      ],
      categories: [
        {
          key: "main",
          name: "MAIN",
          channels: [
            { key: "roles", name: "roles", type: "text" },
            { key: "review", name: "review", type: "text" },
          ],
        },
      ],
      panels: [
        {
          key: "main-panel",
          channelKey: "roles",
          embeds: [{ title: "Pick", description: "Choose", color: "accent" }],
          components: [
            { type: "role_buttons", roleKeys: ["na", "eu"], exclusive: true },
            {
              type: "application_form",
              label: "Apply",
              modalTitle: "Beta Access",
              reviewChannelKey: "review",
              grantRoleKey: "tester",
              fields: [{ key: "platform", label: "Platform" }],
            },
          ],
        },
      ],
      bot: { staffRoleKeys: ["staff"] },
    },
    process.cwd(),
  );
  assert.equal(validated.ok, true);
  const bp: GuildBlueprint = validated.blueprint!;

  const rendered = renderPanel(bp.panels[0]!, bp, { channelIds: {}, roleIds: {} });
  assert.equal(rendered.payload.components?.length, 2);

  // Mock guild & member for exclusive role switch (member currently has "na", clicks "eu")
  const memberRoles = new Set<string>(["role-na"]);
  const guildRoles = new Collection<string, any>([
    ["role-staff", { id: "role-staff", name: "Staff", managed: false }],
    ["role-na", { id: "role-na", name: "NA", managed: false }],
    ["role-eu", { id: "role-eu", name: "EU", managed: false }],
    ["role-tester", { id: "role-tester", name: "Tester", managed: false }],
  ]);

  const reviewMessages: any[] = [];
  const reviewCh: any = {
    id: "ch-review",
    name: "review",
    isTextBased: () => true,
    async send(payload: any) {
      reviewMessages.push(payload);
      return { id: "rev-msg-1" };
    },
  };

  const applicantRoles = new Set<string>();
  const mockGuild: any = {
    id: "g-1",
    name: "UX Test",
    ownerId: "owner-1",
    roles: { cache: guildRoles },
    channels: { cache: new Collection([["ch-review", reviewCh]]) },
    members: {
      async fetch(id: string) {
        if (id === "applicant-1") {
          return {
            id: "applicant-1",
            roles: {
              cache: applicantRoles,
              async add(rid: string) {
                applicantRoles.add(rid);
              },
            },
          };
        }
        return null;
      },
    },
  };

  const state = createEmptyState("g-1", bp.id);
  state.roles = { staff: "role-staff", na: "role-na", eu: "role-eu", tester: "role-tester" };
  state.channels = { review: "ch-review" };
  const ctx = { blueprint: bp, baseDir: process.cwd(), state, statePath: "/tmp/s.json" };

  let replyText = "";
  const toggleInteraction: any = {
    customId: `${CUSTOM_ID_PREFIX.ROLE_TOGGLE}eu`,
    guild: mockGuild,
    member: {
      id: "user-1",
      guild: mockGuild,
      roles: {
        cache: memberRoles,
        async add(rid: string) {
          memberRoles.add(rid);
        },
        async remove(rid: string) {
          memberRoles.delete(rid);
        },
      },
    },
    async reply(opts: any) {
      replyText = opts.content;
    },
  };

  await handleButtonInteraction(toggleInteraction, ctx);
  assert.equal(memberRoles.has("role-eu"), true);
  assert.equal(memberRoles.has("role-na"), false, "Exclusive sibling role NA should be removed");
  assert.match(replyText, /Added \*\*EU\*\*/);
  assert.match(replyText, /removed \*\*NA\*\*/);

  // Submit application modal
  let editReplyText = "";
  const modalInteraction: any = {
    customId: "ob:app:modal:main-panel:1",
    guild: mockGuild,
    user: { id: "applicant-1", tag: "Applicant#0001" },
    fields: { getTextInputValue: () => "PC / Steam" },
    async deferReply() {},
    async editReply(opts: any) {
      editReplyText = opts.content;
    },
  };
  await handleModalSubmitInteraction(modalInteraction, ctx);
  assert.equal(reviewMessages.length, 1);
  assert.match(editReplyText, /submitted for staff review/);

  // Staff approves application -> grants tester role
  let updatedMsg: any = null;
  const approveInteraction: any = {
    customId: `${CUSTOM_ID_PREFIX.APP_APPROVE}main-panel:1:applicant-1`,
    guild: mockGuild,
    user: { id: "staff-1", tag: "Staff#0001" },
    member: {
      id: "staff-1",
      guild: mockGuild,
      permissions: new PermissionsBitField(PermissionsBitField.Flags.Administrator),
      roles: { cache: new Collection([["role-staff", {}]]) },
    },
    message: { embeds: [] },
    client: { users: { async fetch() { return null; } } },
    async update(payload: any) {
      updatedMsg = payload;
    },
  };
  await handleButtonInteraction(approveInteraction, ctx);
  assert.equal(applicantRoles.has("role-tester"), true, "Approved applicant should receive Tester role");
  assert.ok(updatedMsg);
});
