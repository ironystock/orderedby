import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AutoModerationActionType,
  AutoModerationRuleTriggerType,
  ChannelType,
  Collection,
  type Guild,
  GuildDefaultMessageNotifications,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
  PermissionsBitField,
} from "discord.js";
import { postAnnouncement } from "../src/cli/announce.js";
import { applyGuild, planGuild } from "../src/reconciler/engine.js";
import { exportGuildWithState } from "../src/reconciler/exporter.js";
import type { GuildBlueprint } from "../src/schema/blueprint.js";
import { validateBlueprintObject } from "../src/schema/validate.js";
import { createEmptyState } from "../src/state/store.js";

function makeV04MockGuild() {
  let seq = 2000;
  const nextId = () => String(++seq);
  const guildId = "910000000000000001";
  const rolesCache = new Collection<string, any>();
  const channelsCache = new Collection<string, any>();
  const emojisCache = new Collection<string, any>();
  const autoModCache = new Collection<string, any>();

  let channelPositionCalls = 0;
  let iconUploads = 0;
  let emojiCreates = 0;
  let emojiDeletes = 0;
  let autoModDeletes = 0;
  let panelDeletes = 0;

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
    id: "910000000000000099",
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
          url: `https://discord.com/channels/${guildId}/${id}/${msgId}`,
          pinned: false,
          crossposted: false,
          async edit(next: any) {
            this.payload = next;
            return this;
          },
          async pin() {
            this.pinned = true;
          },
          async crosspost() {
            this.crossposted = true;
          },
          async delete() {
            panelDeletes++;
            messages.delete(msgId);
          },
        };
        messages.set(msgId, msg);
        return msg;
      },
      async edit(patch: any) {
        if (patch.name !== undefined) this.name = patch.name;
        if (patch.parent !== undefined) this.parentId = patch.parent;
        if (patch.topic !== undefined) this.topic = patch.topic;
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
    name: "V04 Test Server",
    description: null,
    icon: null as string | null,
    banner: null as string | null,
    features: ["COMMUNITY", "BANNER"],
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
          position: rolesCache.size,
          managed: false,
          editable: true,
          async edit() {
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
      async setPositions(updates: Array<{ channel: string; position: number }>) {
        channelPositionCalls++;
        for (const u of updates) {
          const ch = channelsCache.get(u.channel);
          if (ch) ch.position = u.position;
        }
        return channelsCache;
      },
    },
    emojis: {
      cache: emojisCache,
      async fetch() {
        return emojisCache;
      },
      async create(data: any) {
        emojiCreates++;
        const id = nextId();
        const em = {
          id,
          name: data.name,
          async delete() {
            emojiDeletes++;
            emojisCache.delete(id);
          },
        };
        emojisCache.set(id, em);
        return em;
      },
    },
    autoModerationRules: {
      cache: autoModCache,
      async fetch() {
        return autoModCache;
      },
      async create(data: any) {
        const id = nextId();
        const rule = {
          id,
          name: data.name,
          enabled: data.enabled ?? true,
          triggerType: data.triggerType,
          triggerMetadata: {
            keywordFilter: data.triggerMetadata?.keywordFilter ?? [],
            regexPatterns: data.triggerMetadata?.regexPatterns ?? [],
            presets: data.triggerMetadata?.presets ?? [],
            allowList: data.triggerMetadata?.allowList ?? [],
            mentionTotalLimit: data.triggerMetadata?.mentionTotalLimit ?? null,
          },
          actions: (data.actions ?? []).map((a: any) => ({
            type: a.type,
            metadata: {
              channelId: a.metadata?.channel ?? null,
              customMessage: a.metadata?.customMessage ?? null,
              durationSeconds: a.metadata?.durationSeconds ?? null,
            },
          })),
          exemptRoles: new Collection(),
          exemptChannels: new Collection(),
          async edit() {
            return this;
          },
          async delete() {
            autoModDeletes++;
            autoModCache.delete(id);
          },
        };
        autoModCache.set(id, rule);
        return rule;
      },
    },
    async edit(patch: any) {
      if (patch.name !== undefined) this.name = patch.name;
      if (patch.icon !== undefined) {
        iconUploads++;
        this.icon = `icon-hash-${iconUploads}`;
      }
      if (patch.banner !== undefined) {
        this.banner = "banner-hash";
      }
      return this;
    },
  };

  return {
    guild: guild as Guild,
    makeChannel,
    getStats: () => ({
      channelPositionCalls,
      iconUploads,
      emojiCreates,
      emojiDeletes,
      autoModDeletes,
      panelDeletes,
    }),
  };
}

test("v0.4 asset hashing detects icon and emoji file edits and re-uploads cleanly", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-v04-assets-"));
  try {
    const iconFile = path.join(dir, "icon.png");
    const emojiFile = path.join(dir, "logo.png");
    writeFileSync(iconFile, Buffer.from("icon-v1"));
    writeFileSync(emojiFile, Buffer.from("emoji-v1"));

    const bp: GuildBlueprint = {
      schemaVersion: "1",
      id: "asset-test",
      brand: {
        name: "Asset Test",
        tagline: "Testing hashed assets",
        accentColor: "#5865F2",
        links: [],
        projects: [],
      },
      server: {
        name: "V04 Test Server",
        iconPath: "./icon.png",
        verificationLevel: "low",
        defaultMessageNotifications: "only_mentions",
        explicitContentFilter: "all_members",
      },
      roles: [],
      categories: [],
      panels: [],
      autoMod: [],
      emojis: [{ key: "logo", name: "studio_logo", imagePath: "./logo.png" }],
      stickers: [],
      bot: {
        staffRoleKeys: [],
        adminRoleKeys: [],
        catalogCommand: { name: "projects", description: "Projects" },
        feedback: { enabled: false },
        logging: { memberJoinLeave: true, messageDelete: false, messageEdit: false, modActions: true },
      },
    };

    const { guild, getStats } = makeV04MockGuild();
    const statePath = path.join(dir, "state.json");
    const state = createEmptyState(guild.id, bp.id);

    await applyGuild(guild, bp, state, statePath, { baseDir: dir });
    assert.equal(getStats().iconUploads, 1);
    assert.equal(getStats().emojiCreates, 1);

    // Second plan is completely clean
    const cleanPlan = await planGuild(guild, bp, state, { baseDir: dir });
    assert.equal(cleanPlan.summary.update, 0);
    assert.equal(cleanPlan.summary.create, 0);

    // Mutate both icon and emoji bytes
    writeFileSync(iconFile, Buffer.from("icon-v2-changed"));
    writeFileSync(emojiFile, Buffer.from("emoji-v2-changed"));

    const diffPlan = await planGuild(guild, bp, state, { baseDir: dir });
    assert.equal(diffPlan.summary.update, 2);

    await applyGuild(guild, bp, state, statePath, { baseDir: dir });
    assert.equal(getStats().iconUploads, 2);
    assert.equal(getStats().emojiDeletes, 1);
    assert.equal(getStats().emojiCreates, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.4 reorders out-of-order channels and prunes removed panels, AutoMod, and emojis", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-v04-prune-"));
  try {
    const emojiFile = path.join(dir, "badge.png");
    writeFileSync(emojiFile, Buffer.from("badge-v1"));

    const bp: GuildBlueprint = {
      schemaVersion: "1",
      id: "prune-test",
      brand: { name: "Prune Test", tagline: "Testing full prune", accentColor: "#5865F2", links: [], projects: [] },
      server: {
        name: "V04 Test Server",
        verificationLevel: "low",
        defaultMessageNotifications: "only_mentions",
        explicitContentFilter: "all_members",
      },
      roles: [],
      categories: [
        {
          key: "main",
          name: "MAIN",
          permissions: [],
          channels: [
            { key: "announcements", name: "announcements", type: "announcement", slowmodeSeconds: 0, nsfw: false },
            { key: "general", name: "general", type: "text", slowmodeSeconds: 0, nsfw: false },
          ],
        },
      ],
      panels: [
        {
          key: "welcome-panel",
          channelKey: "general",
          pin: false,
          embeds: [{ title: "Welcome", description: "Hello", color: "accent", fields: [] }],
          components: [],
        },
      ],
      autoMod: [
        {
          key: "no-invites",
          name: "Block Invites",
          enabled: true,
          trigger: { type: "keyword", keywords: ["discord.gg/*"], regexPatterns: [], allowList: [] },
          exemptRoleKeys: [],
          exemptChannelKeys: [],
          actions: [{ type: "block_message" }],
        },
      ],
      emojis: [{ key: "badge", name: "badge", imagePath: "./badge.png" }],
      stickers: [],
      bot: {
        staffRoleKeys: [],
        adminRoleKeys: [],
        catalogCommand: { name: "projects", description: "Projects" },
        feedback: { enabled: false },
        logging: { memberJoinLeave: true, messageDelete: false, messageEdit: false, modActions: true },
      },
    };

    const { guild, getStats } = makeV04MockGuild();
    const statePath = path.join(dir, "state.json");
    const state = createEmptyState(guild.id, bp.id);

    await applyGuild(guild, bp, state, statePath, { baseDir: dir });

    // Flip live channel positions so blueprint order [announcements, general] is violated
    (guild.channels.cache.get(state.channels["announcements"]!) as any).position = 5;
    (guild.channels.cache.get(state.channels["general"]!) as any).position = 1;

    // Remove panel, AutoMod rule, and emoji from blueprint
    bp.panels = [];
    bp.autoMod = [];
    bp.emojis = [];

    const prunePlan = await planGuild(guild, bp, state, { baseDir: dir, prune: true });
    assert.equal(prunePlan.summary.delete, 3);

    await applyGuild(guild, bp, state, statePath, { baseDir: dir, prune: true });
    assert.equal(getStats().channelPositionCalls, 1);
    assert.equal(getStats().panelDeletes, 1);
    assert.equal(getStats().autoModDeletes, 1);
    assert.equal(getStats().emojiDeletes, 1);
    assert.equal(Object.keys(state.panels).length, 0);
    assert.equal(Object.keys(state.autoMod).length, 0);
    assert.equal(Object.keys(state.emojis).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.4 exportGuildWithState captures AutoMod, uncategorized channels, and adoption state; postAnnouncement publishes", async () => {
  const { guild, makeChannel } = makeV04MockGuild();
  makeChannel({ name: "orphan-lobby", type: ChannelType.GuildText, parentId: null });
  const cat = makeChannel({ name: "NEWS", type: ChannelType.GuildCategory });
  const ann = makeChannel({ name: "announcements", type: ChannelType.GuildAnnouncement, parentId: cat.id });
  await guild.autoModerationRules.create({
    name: "Mention Guard",
    eventType: 1,
    triggerType: AutoModerationRuleTriggerType.MentionSpam,
    triggerMetadata: { mentionTotalLimit: 6 },
    actions: [{ type: AutoModerationActionType.BlockMessage, metadata: { customMessage: "Too many mentions" } }],
  } as any);

  const { blueprint, state } = await exportGuildWithState(guild);
  const validation = validateBlueprintObject(blueprint, process.cwd());
  assert.equal(validation.ok, true, JSON.stringify(validation.errors));
  assert.equal(blueprint.autoMod.length, 1);
  assert.ok(blueprint.categories.some((c) => c.channels.some((ch) => ch.name === "orphan-lobby")));
  assert.equal(state.channels["announcements"], ann.id);
  assert.ok(state.autoMod["mention-guard"]);

  // Test CLI announce helper
  const posted = await postAnnouncement(guild, blueprint, state, {
    title: "v0.4.0 Released",
    message: "Check {{#announcements}} for details!",
    channelKeyOrId: "announcements",
    url: "https://example.com/releases/v0.4.0",
    publish: true,
  });
  assert.equal(posted.ok, true);
  assert.equal(posted.channelId, ann.id);
  assert.equal(posted.crossposted, true);
});
