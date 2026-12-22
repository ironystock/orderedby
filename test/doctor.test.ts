import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ChannelType,
  Collection,
  type Guild,
  PermissionsBitField,
} from "discord.js";
import {
  classifyLoginError,
  diagnoseGuild,
  formatDoctorReport,
  runDoctor,
} from "../src/cli/doctor.js";
import type { GuildBlueprint } from "../src/schema/blueprint.js";
import { createEmptyState, saveGuildState } from "../src/state/store.js";

function makeBlueprint(overrides: Partial<GuildBlueprint> = {}): GuildBlueprint {
  return {
    schemaVersion: "1",
    id: "doctor-test",
    brand: {
      name: "Doctor Test",
      tagline: "Diagnostic test blueprint",
      accentColor: "#5865F2",
      secondaryColor: "#57F287",
      successColor: "#43B581",
      dangerColor: "#ED4245",
      links: [],
      projects: [],
    },
    server: {
      name: "Doctor Test",
      description: "Test description",
      verificationLevel: "low",
      defaultMessageNotifications: "only_mentions",
      explicitContentFilter: "all_members",
      rulesChannelKey: "rules",
      ...overrides.server,
    },
    roles: [
      {
        key: "admin",
        name: "Admin",
        color: "#ED4245",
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
        color: "#99AAB5",
        hoist: false,
        mentionable: false,
        permissions: ["SendMessages"],
        category: "member",
        selfAssignable: false,
        assignOnJoin: false,
        assignOnRulesAccept: true,
      },
    ],
    categories: [
      {
        key: "info",
        name: "INFO",
        permissions: [],
        channels: [
          {
            key: "rules",
            name: "rules",
            type: "text",
            slowmodeSeconds: 0,
            nsfw: false,
          },
          {
            key: "news",
            name: "news",
            type: "announcement",
            slowmodeSeconds: 0,
            nsfw: false,
          },
        ],
      },
    ],
    panels: [],
    autoMod: [],
    emojis: [],
    stickers: [],
    bot: {
      staffRoleKeys: ["admin"],
      adminRoleKeys: ["admin"],
      catalogCommand: { name: "projects", description: "Projects" },
      feedback: { enabled: false },
      logging: {
        memberJoinLeave: true,
        messageDelete: false,
        messageEdit: false,
        modActions: true,
      },
      ...overrides.bot,
    },
  };
}

function makeDoctorMockGuild(opts: {
  features?: string[];
  premiumTier?: number;
  botPermissions?: bigint;
  botRolePosition?: number;
  roles?: Array<{ id: string; name: string; position: number; managed?: boolean; editable?: boolean }>;
  channels?: Array<{ id: string; name: string; type: ChannelType }>;
} = {}): Guild {
  const guildId = "800000000000000001";
  const rolesCache = new Collection<string, any>();
  const channelsCache = new Collection<string, any>();
  const emojisCache = new Collection<string, any>();
  const autoModCache = new Collection<string, any>();

  rolesCache.set(guildId, {
    id: guildId,
    name: "@everyone",
    position: 0,
    managed: false,
    editable: false,
  });

  const botRole = {
    id: "800000000000000099",
    name: "OrderedBy",
    position: opts.botRolePosition ?? 20,
    managed: true,
    editable: false,
  };
  rolesCache.set(botRole.id, botRole);

  for (const r of opts.roles ?? []) {
    rolesCache.set(r.id, {
      id: r.id,
      name: r.name,
      position: r.position,
      managed: Boolean(r.managed),
      editable: r.editable ?? r.position < botRole.position,
    });
  }

  for (const ch of opts.channels ?? []) {
    channelsCache.set(ch.id, ch);
  }

  const botPermissions = new PermissionsBitField(
    opts.botPermissions ?? PermissionsBitField.Flags.Administrator,
  );

  return {
    id: guildId,
    name: "Doctor Test Guild",
    features: opts.features ?? ["COMMUNITY", "BANNER"],
    premiumTier: opts.premiumTier ?? 2,
    members: {
      async fetchMe() {
        return {
          permissions: botPermissions,
          roles: { highest: botRole },
        };
      },
    },
    roles: {
      cache: rolesCache,
      async fetch() {
        return rolesCache;
      },
    },
    channels: {
      cache: channelsCache,
      async fetch() {
        return channelsCache;
      },
    },
    emojis: {
      cache: emojisCache,
      async fetch() {
        return emojisCache;
      },
    },
    autoModerationRules: {
      cache: autoModCache,
      async fetch() {
        return autoModCache;
      },
    },
  } as unknown as Guild;
}

test("classifyLoginError identifies disallowed intents and invalid token clearly", () => {
  const bp = makeBlueprint();
  const intentErr = Object.assign(new Error("Used disallowed intents"), { code: 4014 });
  const classifiedIntent = classifyLoginError(intentErr, bp);
  assert.match(classifiedIntent.remediation, /Server Members Intent/);
  assert.doesNotMatch(classifiedIntent.remediation, /Message Content Intent/);

  const bpWithMsgLogging = makeBlueprint({
    bot: {
      staffRoleKeys: ["admin"],
      adminRoleKeys: ["admin"],
      catalogCommand: { name: "projects", description: "Projects" },
      feedback: { enabled: false },
      logging: {
        memberJoinLeave: true,
        messageDelete: true,
        messageEdit: false,
        modActions: true,
      },
    },
  });
  const classifiedWithMsg = classifyLoginError(intentErr, bpWithMsgLogging);
  assert.match(classifiedWithMsg.remediation, /Message Content Intent/);

  const tokenErr = Object.assign(new Error("An invalid token was provided."), {
    code: "TokenInvalid",
  });
  const classifiedToken = classifyLoginError(tokenErr, bp);
  assert.match(classifiedToken.message, /DISCORD_TOKEN/);
});

test("diagnoseGuild passes cleanly on a healthy Community + Boost Level 2 guild", async () => {
  const bp = makeBlueprint({
    server: {
      name: "Doctor Test",
      description: "Test description",
      verificationLevel: "low",
      defaultMessageNotifications: "only_mentions",
      explicitContentFilter: "all_members",
      rulesChannelKey: "rules",
      bannerPath: "./assets/banner.png",
    },
    bot: {
      staffRoleKeys: ["admin"],
      adminRoleKeys: ["admin"],
      support: {
        channelKey: "rules",
        buttonLabel: "Open Support",
        modalTitle: "Support",
        privateThreads: true,
      },
      catalogCommand: { name: "projects", description: "Projects" },
      feedback: { enabled: false },
      logging: {
        memberJoinLeave: true,
        messageDelete: false,
        messageEdit: false,
        modActions: true,
      },
    },
  });

  const guild = makeDoctorMockGuild({
    features: ["COMMUNITY", "BANNER"],
    premiumTier: 2,
    botRolePosition: 20,
    roles: [
      { id: "r1", name: "Admin", position: 10 },
      { id: "r2", name: "Member", position: 5 },
    ],
    channels: [
      { id: "c1", name: "INFO", type: ChannelType.GuildCategory },
      { id: "c2", name: "rules", type: ChannelType.GuildText },
      { id: "c3", name: "news", type: ChannelType.GuildAnnouncement },
    ],
  });

  const state = createEmptyState(guild.id, bp.id);
  state.roles = { admin: "r1", member: "r2" };
  state.categories = { info: "c1" };
  state.channels = { rules: "c2", news: "c3" };

  const checks = await diagnoseGuild(guild, bp, {
    statePath: "/tmp/state.json",
    stateExists: true,
    state,
  });

  assert.equal(checks.length, 5);
  for (const check of checks) {
    assert.equal(check.status, "pass", `Expected pass for ${check.id}, got ${check.status}: ${check.message}`);
  }
});

test("diagnoseGuild flags missing permissions, low role hierarchy, missing Community/Boost, and stale state", async () => {
  const bp = makeBlueprint({
    server: {
      name: "Doctor Test",
      description: "Test description",
      verificationLevel: "low",
      defaultMessageNotifications: "only_mentions",
      explicitContentFilter: "all_members",
      rulesChannelKey: "rules",
      bannerPath: "./assets/banner.png",
    },
  });

  const guild = makeDoctorMockGuild({
    features: [],
    premiumTier: 0,
    botPermissions: PermissionsBitField.Flags.SendMessages,
    botRolePosition: 3,
    roles: [{ id: "r1", name: "Admin", position: 10, editable: false }],
    channels: [],
  });

  const state = createEmptyState(guild.id, "other-blueprint-id");
  state.roles = { admin: "r1" };
  state.channels = { rules: "missing-channel-id" };

  const checks = await diagnoseGuild(guild, bp, {
    statePath: "/tmp/state.json",
    stateExists: true,
    state,
  });

  const byId = new Map(checks.map((c) => [c.id, c]));
  assert.equal(byId.get("bot_permissions")?.status, "fail");
  assert.equal(byId.get("role_hierarchy")?.status, "fail");
  assert.equal(byId.get("community_mode")?.status, "warn");
  assert.equal(byId.get("boost_level")?.status, "warn");
  assert.equal(byId.get("state_sync")?.status, "warn");
});

test("runDoctor --offline validates blueprint and local state without network access", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-doctor-offline-"));
  try {
    const statePath = path.join(dir, "state.json");
    const state = createEmptyState("1234567890", "example-community");
    saveGuildState(statePath, state);

    const report = await runDoctor({
      blueprintPath: path.resolve("configs/example/blueprint.json"),
      guildId: "1234567890",
      statePath,
      offline: true,
    });

    assert.equal(report.ok, true);
    assert.equal(report.offline, true);
    assert.equal(report.summary.fail, 0);
    assert.equal(report.summary.skip, 1);

    const text = formatDoctorReport(report);
    assert.match(text, /OrderedBy Doctor/);
    assert.match(text, /\[PASS\] Blueprint Validation/);
    assert.match(text, /\[SKIP\] Discord Gateway & Intents/);

    // Corrupt state file causes offline doctor failure
    writeFileSync(statePath, "{not valid json", "utf8");
    const badReport = await runDoctor({
      blueprintPath: path.resolve("configs/example/blueprint.json"),
      guildId: "1234567890",
      statePath,
      offline: true,
    });
    assert.equal(badReport.ok, false);
    assert.equal(badReport.summary.fail, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
