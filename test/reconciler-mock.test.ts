import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
  OverwriteType,
  PermissionsBitField,
} from "discord.js";
import { applyGuild, planGuild } from "../src/reconciler/engine.js";
import { exportGuildToBlueprint } from "../src/reconciler/exporter.js";
import type { GuildBlueprint } from "../src/schema/blueprint.js";
import { validateBlueprintObject } from "../src/schema/validate.js";
import { createEmptyState, loadGuildState } from "../src/state/store.js";

interface MockCallCounts {
  guildEdits: number;
  rolePositionSets: number;
  autoModEdits: number;
  panelSends: number;
  panelEdits: number;
}

function makePermissionOverwrites(overwrites: Array<{ id: string; allow?: bigint; deny?: bigint; type?: number }> = []) {
  const cache = new Collection<string, { id: string; type: number; allow: PermissionsBitField; deny: PermissionsBitField }>();
  for (const ow of overwrites) {
    cache.set(ow.id, {
      id: ow.id,
      type: ow.type ?? OverwriteType.Role,
      allow: new PermissionsBitField(ow.allow ?? 0n),
      deny: new PermissionsBitField(ow.deny ?? 0n),
    });
  }
  return { cache };
}

function createMockGuild(opts: { features?: string[]; name?: string } = {}) {
  let seq = 1000;
  const nextId = () => String(++seq);
  const counts: MockCallCounts = {
    guildEdits: 0,
    rolePositionSets: 0,
    autoModEdits: 0,
    panelSends: 0,
    panelEdits: 0,
  };

  const rolesCache = new Collection<string, any>();
  const channelsCache = new Collection<string, any>();
  const emojisCache = new Collection<string, any>();
  const autoModCache = new Collection<string, any>();

  const guildId = "900000000000000001";

  const makeRole = (data: {
    id?: string;
    name: string;
    color?: number;
    hoist?: boolean;
    mentionable?: boolean;
    permissions?: PermissionsBitField | bigint;
    position: number;
    managed?: boolean;
    editable?: boolean;
  }) => {
    const id = data.id ?? nextId();
    const colorNum = data.color ?? 0;
    const role: any = {
      id,
      name: data.name,
      color: colorNum,
      colors: { primaryColor: colorNum },
      get hexColor() {
        return `#${this.colors.primaryColor.toString(16).padStart(6, "0")}`;
      },
      hoist: Boolean(data.hoist),
      mentionable: Boolean(data.mentionable),
      permissions:
        data.permissions instanceof PermissionsBitField
          ? data.permissions
          : new PermissionsBitField(data.permissions ?? 0n),
      position: data.position,
      managed: Boolean(data.managed),
      editable: data.editable ?? true,
      lastEditPayload: null as any,
      async edit(patch: any) {
        this.lastEditPayload = patch;
        if (patch.name !== undefined) this.name = patch.name;
        const primary = patch.colors?.primaryColor ?? patch.color;
        if (primary !== undefined) {
          this.color = primary;
          this.colors = { primaryColor: primary };
        }
        if (patch.hoist !== undefined) this.hoist = patch.hoist;
        if (patch.mentionable !== undefined) this.mentionable = patch.mentionable;
        if (patch.permissions !== undefined) {
          this.permissions = new PermissionsBitField(patch.permissions);
        }
        return this;
      },
      async delete() {
        rolesCache.delete(this.id);
      },
    };
    rolesCache.set(id, role);
    return role;
  };

  // @everyone + bot managed role high up
  makeRole({ id: guildId, name: "@everyone", position: 0, editable: false });
  const botRole = makeRole({
    id: "900000000000000099",
    name: "OrderedBy Bot",
    position: 50,
    managed: true,
    editable: false,
  });

  const makeChannel = (data: any) => {
    const id = data.id ?? nextId();
    const messages = new Collection<string, any>();
    const channel: any = {
      id,
      name: data.name,
      type: data.type,
      parentId: data.parent ?? data.parentId ?? null,
      position: data.position ?? channelsCache.size,
      topic: data.topic ?? null,
      nsfw: Boolean(data.nsfw),
      rateLimitPerUser: data.rateLimitPerUser ?? 0,
      userLimit: data.userLimit ?? 0,
      availableTags: (data.availableTags ?? []).map((t: any, idx: number) => ({
        id: String(idx + 1),
        name: t.name,
        moderated: Boolean(t.moderated),
        emoji: t.emoji ?? null,
      })),
      permissionOverwrites: makePermissionOverwrites(data.permissionOverwrites ?? []),
      isTextBased() {
        return (
          this.type === ChannelType.GuildText ||
          this.type === ChannelType.GuildAnnouncement
        );
      },
      messages: {
        cache: messages,
        async fetch(msgId: string) {
          const found = messages.get(msgId);
          if (!found) throw new Error("Unknown Message");
          return found;
        },
      },
      async send(payload: any) {
        counts.panelSends++;
        const msgId = nextId();
        const msg: any = {
          id: msgId,
          payload,
          pinned: false,
          async edit(nextPayload: any) {
            counts.panelEdits++;
            this.payload = nextPayload;
            return this;
          },
          async pin() {
            this.pinned = true;
          },
        };
        messages.set(msgId, msg);
        return msg;
      },
      async edit(patch: any) {
        if (patch.name !== undefined) this.name = patch.name;
        if (patch.parent !== undefined) this.parentId = patch.parent;
        if (patch.topic !== undefined) this.topic = patch.topic;
        if (patch.nsfw !== undefined) this.nsfw = patch.nsfw;
        if (patch.rateLimitPerUser !== undefined) this.rateLimitPerUser = patch.rateLimitPerUser;
        if (patch.userLimit !== undefined) this.userLimit = patch.userLimit;
        if (patch.availableTags !== undefined) {
          this.availableTags = patch.availableTags.map((t: any, idx: number) => ({
            id: String(idx + 1),
            name: t.name,
            moderated: Boolean(t.moderated),
            emoji: t.emoji ?? null,
          }));
        }
        if (patch.permissionOverwrites !== undefined) {
          this.permissionOverwrites = makePermissionOverwrites(patch.permissionOverwrites);
        }
        return this;
      },
      async delete() {
        channelsCache.delete(this.id);
      },
    };
    channelsCache.set(id, channel);
    return channel;
  };

  const makeAutoMod = (data: any) => {
    const id = nextId();
    const toMap = (ids: string[] = []) => {
      const col = new Collection<string, any>();
      for (const x of ids) col.set(x, { id: x });
      return col;
    };
    const normalizeActions = (actions: any[] = []) =>
      actions.map((a) => ({
        type: a.type,
        metadata: {
          channelId: a.metadata?.channel ?? a.metadata?.channelId ?? null,
          customMessage: a.metadata?.customMessage ?? null,
          durationSeconds: a.metadata?.durationSeconds ?? null,
        },
      }));
    const normalizeMeta = (m: any = {}) => ({
      keywordFilter: [...(m.keywordFilter ?? [])],
      regexPatterns: [...(m.regexPatterns ?? [])],
      presets: [...(m.presets ?? [])],
      allowList: [...(m.allowList ?? [])],
      mentionTotalLimit: m.mentionTotalLimit ?? null,
      mentionRaidProtectionEnabled: false,
    });

    const rule: any = {
      id,
      name: data.name,
      enabled: data.enabled ?? true,
      eventType: data.eventType,
      triggerType: data.triggerType,
      triggerMetadata: normalizeMeta(data.triggerMetadata),
      actions: normalizeActions(data.actions),
      exemptRoles: toMap(data.exemptRoles),
      exemptChannels: toMap(data.exemptChannels),
      async edit(patch: any) {
        counts.autoModEdits++;
        if (patch.name !== undefined) this.name = patch.name;
        if (patch.enabled !== undefined) this.enabled = patch.enabled;
        if (patch.triggerMetadata !== undefined) {
          this.triggerMetadata = normalizeMeta(patch.triggerMetadata);
        }
        if (patch.actions !== undefined) {
          this.actions = normalizeActions(patch.actions);
        }
        if (patch.exemptRoles !== undefined) this.exemptRoles = toMap(patch.exemptRoles);
        if (patch.exemptChannels !== undefined) {
          this.exemptChannels = toMap(patch.exemptChannels);
        }
        return this;
      },
    };
    autoModCache.set(id, rule);
    return rule;
  };

  const guild: any = {
    id: guildId,
    name: opts.name ?? "Old Server Name",
    description: null as string | null,
    icon: "existing-icon",
    banner: null as string | null,
    features: opts.features ?? ["COMMUNITY"],
    verificationLevel: GuildVerificationLevel.None,
    defaultMessageNotifications: GuildDefaultMessageNotifications.AllMessages,
    explicitContentFilter: GuildExplicitContentFilter.Disabled,
    systemChannelId: null as string | null,
    rulesChannelId: null as string | null,
    publicUpdatesChannelId: null as string | null,
    members: {
      async fetchMe() {
        return {
          roles: {
            highest: botRole,
          },
        };
      },
    },
    roles: {
      cache: rolesCache,
      async fetch() {
        return rolesCache;
      },
      async create(data: any) {
        const primary = data.colors?.primaryColor ?? data.color ?? 0;
        const created = makeRole({
          name: data.name,
          color: primary,
          hoist: data.hoist,
          mentionable: data.mentionable,
          permissions: data.permissions,
          position: rolesCache.size,
        });
        created.lastCreatePayload = data;
        return created;
      },
      async setPositions(updates: Array<{ role: string; position: number }>) {
        counts.rolePositionSets++;
        for (const u of updates) {
          const r = rolesCache.get(u.role);
          if (r) r.position = u.position;
        }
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
      async create(data: any) {
        const id = nextId();
        const emoji = { id, name: data.name };
        emojisCache.set(id, emoji);
        return emoji;
      },
    },
    autoModerationRules: {
      cache: autoModCache,
      async fetch() {
        return autoModCache;
      },
      async create(data: any) {
        return makeAutoMod(data);
      },
    },
    async edit(patch: any) {
      counts.guildEdits++;
      if (patch.name !== undefined) this.name = patch.name;
      if (patch.description !== undefined) this.description = patch.description;
      if (patch.verificationLevel !== undefined) this.verificationLevel = patch.verificationLevel;
      if (patch.defaultMessageNotifications !== undefined) {
        this.defaultMessageNotifications = patch.defaultMessageNotifications;
      }
      if (patch.explicitContentFilter !== undefined) {
        this.explicitContentFilter = patch.explicitContentFilter;
      }
      if (patch.systemChannel !== undefined) this.systemChannelId = patch.systemChannel;
      if (patch.rulesChannel !== undefined) this.rulesChannelId = patch.rulesChannel;
      if (patch.publicUpdatesChannel !== undefined) {
        this.publicUpdatesChannelId = patch.publicUpdatesChannel;
      }
      return this;
    },
  };

  return { guild: guild as Guild, counts, makeRole, makeChannel, botRole };
}

function makeSampleBlueprint(): GuildBlueprint {
  return {
    schemaVersion: "1",
    id: "test-studio",
    brand: {
      name: "Test Studio",
      tagline: "Unit test blueprint",
      accentColor: "#FF982D",
      secondaryColor: "#FFD150",
      successColor: "#43B581",
      dangerColor: "#FA3647",
      links: [{ label: "Site", url: "https://example.com" }],
      projects: [],
    },
    server: {
      name: "TEST STUDIO_",
      description: "Official test server",
      verificationLevel: "low",
      defaultMessageNotifications: "only_mentions",
      explicitContentFilter: "all_members",
      systemChannelKey: "general",
      rulesChannelKey: "rules",
      publicUpdatesChannelKey: "mod-log",
    },
    roles: [
      {
        key: "admin",
        name: "Admin",
        color: "#FA3647",
        hoist: true,
        mentionable: false,
        permissions: ["Administrator"],
        category: "staff",
        selfAssignable: false,
        assignOnJoin: false,
        assignOnRulesAccept: false,
      },
      {
        key: "member",
        name: "Member",
        color: "#FFF4DC",
        hoist: false,
        mentionable: false,
        permissions: ["SendMessages", "AddReactions"],
        category: "community",
        selfAssignable: false,
        assignOnJoin: false,
        assignOnRulesAccept: true,
      },
    ],
    categories: [
      {
        key: "info",
        name: "INFO",
        permissions: [
          { role: "@everyone", allow: ["ViewChannel"], deny: ["SendMessages"] },
          { role: "admin", allow: ["SendMessages"], deny: [] },
        ],
        channels: [
          {
            key: "rules",
            name: "rules",
            type: "text",
            topic: "Read the rules",
            slowmodeSeconds: 0,
            nsfw: false,
          },
          {
            key: "news",
            name: "news",
            type: "announcement",
            topic: "Studio news",
            slowmodeSeconds: 0,
            nsfw: false,
          },
        ],
      },
      {
        key: "chat",
        name: "CHAT",
        permissions: [
          { role: "@everyone", allow: [], deny: ["SendMessages"] },
          { role: "member", allow: ["ViewChannel", "SendMessages"], deny: [] },
        ],
        channels: [
          {
            key: "general",
            name: "general",
            type: "text",
            topic: "General chat",
            slowmodeSeconds: 0,
            nsfw: false,
          },
          {
            key: "bugs",
            name: "bugs",
            type: "forum",
            topic: "Report bugs",
            slowmodeSeconds: 0,
            nsfw: false,
            forumTags: [
              { name: "Bug", moderated: false },
              { name: "Fixed", moderated: true },
            ],
          },
          {
            key: "lounge",
            name: "Lounge",
            type: "voice",
            slowmodeSeconds: 0,
            nsfw: false,
            userLimit: 10,
          },
          {
            key: "mod-log",
            name: "mod-log",
            type: "text",
            topic: "Mod logs",
            slowmodeSeconds: 0,
            nsfw: false,
          },
        ],
      },
    ],
    panels: [
      {
        key: "rules-card",
        channelKey: "rules",
        pin: true,
        embeds: [
          {
            title: "Rules for {{server.name}}",
            description: "Welcome to {{brand.name}} — check {{#general}} after agreeing.",
            color: "accent",
            fields: [],
          },
        ],
        components: [{ type: "rules_accept", label: "I Agree", style: "success" }],
      },
    ],
    autoMod: [
      {
        key: "block-invites",
        name: "Block Invites",
        enabled: true,
        trigger: {
          type: "keyword",
          keywords: ["discord.gg/*"],
          regexPatterns: [],
          allowList: [],
        },
        exemptRoleKeys: ["admin"],
        exemptChannelKeys: ["mod-log"],
        actions: [
          { type: "block_message", customMessage: "No invites." },
          { type: "alert", channelKey: "mod-log" },
        ],
      },
    ],
    emojis: [],
    stickers: [],
    bot: {
      staffRoleKeys: ["admin"],
      adminRoleKeys: ["admin"],
      modLogChannelKey: "mod-log",
      catalogCommand: { name: "projects", description: "Projects" },
      feedback: { enabled: true, defaultChannelKey: "bugs" },
      logging: {
        memberJoinLeave: true,
        messageDelete: false,
        messageEdit: false,
        modActions: true,
      },
    },
  };
}

test("planGuild + applyGuild scaffolds a mock guild and is strictly idempotent on second run", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-mock-"));
  try {
    const statePath = path.join(dir, "state.json");
    const blueprint = makeSampleBlueprint();
    const { guild, counts } = createMockGuild({ features: ["COMMUNITY"] });
    const state = createEmptyState(guild.id, blueprint.id);

    const firstPlan = await planGuild(guild, blueprint, state, { baseDir: dir });
    assert.equal(firstPlan.summary.create, 12); // 2 roles + 2 cats + 6 channels + 1 automod + 1 panel
    assert.equal(firstPlan.summary.update, 1); // server profile
    assert.equal(firstPlan.summary.warn, 0);

    const report1 = await applyGuild(guild, blueprint, state, statePath, { baseDir: dir });
    assert.equal(report1.errors.length, 0);
    assert.equal(report1.warnings.length, 0);
    assert.equal(counts.guildEdits, 1);
    assert.equal(counts.panelSends, 1);
    assert.equal(counts.autoModEdits, 0);

    // Verify new roles used colors.primaryColor instead of deprecated color
    const adminRole = guild.roles.cache.get(state.roles["admin"]!) as any;
    assert.deepEqual(adminRole.lastCreatePayload.colors, { primaryColor: 0xfa3647 });
    assert.equal("color" in adminRole.lastCreatePayload, false);

    // Second plan & apply must be completely no-op with zero API writes
    const reloadedState = loadGuildState(statePath, guild.id, blueprint.id);
    const secondPlan = await planGuild(guild, blueprint, reloadedState, { baseDir: dir });
    assert.equal(secondPlan.summary.create, 0);
    assert.equal(secondPlan.summary.update, 0);
    assert.equal(secondPlan.summary.warn, 0);
    assert.equal(secondPlan.summary.noop, 13);

    const prevCounts = { ...counts };
    const report2 = await applyGuild(guild, blueprint, reloadedState, statePath, { baseDir: dir });
    assert.equal(report2.applied.length, 0);
    assert.equal(report2.warnings.length, 0);
    assert.equal(report2.errors.length, 0);
    assert.deepEqual(counts, prevCounts, "Second apply must perform zero guild/role/automod/panel writes");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("planGuild + applyGuild detects targeted AutoMod, topic, and panel edits in-place", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-edit-"));
  try {
    const statePath = path.join(dir, "state.json");
    const blueprint = makeSampleBlueprint();
    const { guild, counts } = createMockGuild({ features: ["COMMUNITY"] });
    const state = createEmptyState(guild.id, blueprint.id);

    await applyGuild(guild, blueprint, state, statePath, { baseDir: dir });

    // Mutate topic, AutoMod keyword list, and panel embed copy
    blueprint.categories[1]!.channels[0]!.topic = "Updated general chat topic";
    if (blueprint.autoMod[0]!.trigger.type === "keyword") {
      blueprint.autoMod[0]!.trigger.keywords.push("discord.com/invite/*");
    }
    blueprint.panels[0]!.embeds[0]!.title = "Updated Rules Title";

    const editPlan = await planGuild(guild, blueprint, state, { baseDir: dir });
    assert.equal(editPlan.summary.update, 3);
    assert.equal(editPlan.summary.create, 0);

    const prevSends = counts.panelSends;
    const prevGuildEdits = counts.guildEdits;
    const report = await applyGuild(guild, blueprint, state, statePath, { baseDir: dir });
    assert.equal(report.applied.length, 3);
    assert.equal(counts.autoModEdits, 1);
    assert.equal(counts.panelEdits, 1);
    assert.equal(counts.panelSends, prevSends, "Panel should edit in-place, not re-post");
    assert.equal(counts.guildEdits, prevGuildEdits, "Unchanged server profile must not call guild.edit");

    const postPlan = await planGuild(guild, blueprint, state, { baseDir: dir });
    assert.equal(postPlan.summary.update, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyGuild reorders out-of-order editable roles and skips non-editable roles safely", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-roles-"));
  try {
    const statePath = path.join(dir, "state.json");
    const blueprint = makeSampleBlueprint();
    const { guild, counts, makeRole } = createMockGuild({ features: ["COMMUNITY"] });

    // Pre-create roles in reverse order (member higher than admin)
    const admin = makeRole({ name: "Admin", color: 0xfa3647, hoist: true, permissions: 8n, position: 2 });
    const member = makeRole({ name: "Member", color: 0xfff4dc, position: 5 });

    const state = createEmptyState(guild.id, blueprint.id);
    await applyGuild(guild, blueprint, state, statePath, { baseDir: dir });

    assert.equal(counts.rolePositionSets, 1);
    assert.ok(admin.position > member.position, "Admin should be ordered above Member");

    // Second apply should see them already ordered and skip setPositions
    await applyGuild(guild, blueprint, state, statePath, { baseDir: dir });
    assert.equal(counts.rolePositionSets, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyGuild with prune removes only state-tracked deleted resources and leaves untracked ones", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-prune-"));
  try {
    const statePath = path.join(dir, "state.json");
    const blueprint = makeSampleBlueprint();
    const { guild, makeChannel } = createMockGuild({ features: ["COMMUNITY"] });
    const untracked = makeChannel({ name: "manual-channel", type: ChannelType.GuildText });

    const state = createEmptyState(guild.id, blueprint.id);
    await applyGuild(guild, blueprint, state, statePath, { baseDir: dir });

    // Remove the voice channel from blueprint
    blueprint.categories[1]!.channels = blueprint.categories[1]!.channels.filter(
      (c) => c.key !== "lounge",
    );

    const prunePlan = await planGuild(guild, blueprint, state, { baseDir: dir, prune: true });
    assert.equal(prunePlan.summary.delete, 1);

    const report = await applyGuild(guild, blueprint, state, statePath, {
      baseDir: dir,
      prune: true,
    });
    assert.ok(report.applied.some((line) => line.startsWith("- channel")));
    assert.equal(state.channels["lounge"], undefined);
    assert.ok(guild.channels.cache.has(untracked.id), "Untracked channel must never be pruned");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Non-Community guild warns and falls back announcement/forum channels to text", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-nocomm-"));
  try {
    const statePath = path.join(dir, "state.json");
    const blueprint = makeSampleBlueprint();
    const { guild } = createMockGuild({ features: [] });
    const state = createEmptyState(guild.id, blueprint.id);

    const plan = await planGuild(guild, blueprint, state, { baseDir: dir });
    assert.equal(plan.summary.warn, 2); // news (announcement) + bugs (forum)

    await applyGuild(guild, blueprint, state, statePath, { baseDir: dir });
    const newsCh = guild.channels.cache.get(state.channels["news"]!);
    const bugsCh = guild.channels.cache.get(state.channels["bugs"]!);
    assert.equal(newsCh?.type, ChannelType.GuildText);
    assert.equal(bugsCh?.type, ChannelType.GuildText);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exportGuildToBlueprint produces a schema-valid blueprint matching the live mock guild", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-export-"));
  try {
    const statePath = path.join(dir, "state.json");
    const blueprint = makeSampleBlueprint();
    const { guild } = createMockGuild({ features: ["COMMUNITY"] });
    const state = createEmptyState(guild.id, blueprint.id);

    await applyGuild(guild, blueprint, state, statePath, { baseDir: dir });

    const exported = await exportGuildToBlueprint(guild);
    const validation = validateBlueprintObject(exported, dir);
    assert.equal(validation.ok, true, `Export validation errors: ${JSON.stringify(validation.errors)}`);
    assert.equal(exported.server.name, "TEST STUDIO_");
    assert.equal(exported.roles.length, 2);
    assert.equal(exported.categories.length, 2);
    assert.equal(exported.server.systemChannelKey, "general");
    assert.equal(exported.server.rulesChannelKey, "rules");
    assert.equal(exported.server.publicUpdatesChannelKey, "mod-log");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
