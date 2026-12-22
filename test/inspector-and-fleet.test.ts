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
import { loadFleetManifest, resolveFleetGuild } from "../src/fleet/manifest.js";
import {
  formatFleetDoctorReport,
  formatFleetPlanReport,
  formatFleetValidateReport,
  runFleetDoctor,
  runFleetPlan,
  runFleetValidate,
} from "../src/fleet/runner.js";
import { summarizePlan } from "../src/reconciler/helpers.js";
import { formatGuildInspection, inspectGuild } from "../src/reconciler/inspector.js";
import { createEmptyState } from "../src/state/store.js";

function makeInspectMockGuild(): Guild {
  const guildId = "700000000000000001";
  const rolesCache = new Collection<string, any>([
    [guildId, { id: guildId, name: "@everyone", hexColor: "#000000", position: 0, hoist: false, mentionable: false, managed: false, editable: false }],
    ["r-bot", { id: "r-bot", name: "OrderedBy", hexColor: "#5865f2", position: 10, hoist: false, mentionable: false, managed: true, editable: false }],
    ["r-admin", { id: "r-admin", name: "Admin", hexColor: "#ed4245", position: 8, hoist: true, mentionable: false, managed: false, editable: true }],
    ["r-member", { id: "r-member", name: "Member", hexColor: "#99aab5", position: 3, hoist: false, mentionable: false, managed: false, editable: true }],
  ]);

  const channelsCache = new Collection<string, any>([
    ["cat-1", { id: "cat-1", name: "COMMUNITY", type: ChannelType.GuildCategory, position: 0, parentId: null, isThread: () => false }],
    ["ch-gen", { id: "ch-gen", name: "general", type: ChannelType.GuildText, position: 0, parentId: "cat-1", topic: "Main chat", nsfw: false, rateLimitPerUser: 5, isThread: () => false }],
    ["ch-bugs", { id: "ch-bugs", name: "bugs", type: ChannelType.GuildForum, position: 1, parentId: "cat-1", topic: "Bug tracker", nsfw: false, rateLimitPerUser: 0, availableTags: [{ name: "Bug" }, { name: "Fixed" }], isThread: () => false }],
    ["ch-voice", { id: "ch-voice", name: "Lounge", type: ChannelType.GuildVoice, position: 2, parentId: "cat-1", nsfw: false, userLimit: 8, isThread: () => false }],
    ["ch-orphan", { id: "ch-orphan", name: "lobby", type: ChannelType.GuildText, position: 0, parentId: null, topic: null, nsfw: false, rateLimitPerUser: 0, isThread: () => false }],
  ]);

  const emojisCache = new Collection<string, any>([
    ["em-1", { id: "em-1", name: "logo", animated: false }],
  ]);

  const autoModCache = new Collection<string, any>([
    ["am-1", { id: "am-1", name: "Block Invites", enabled: true, triggerType: 1 }],
  ]);

  return {
    id: guildId,
    name: "Inspect Test Guild",
    description: "Inspectable test server",
    memberCount: 42,
    premiumTier: 2,
    features: ["COMMUNITY", "BANNER"],
    icon: "icon-hash",
    banner: null,
    systemChannelId: "ch-gen",
    rulesChannelId: null,
    publicUpdatesChannelId: null,
    members: {
      async fetchMe() {
        return {
          id: "bot-user-1",
          user: { tag: "OrderedBy#0001" },
          permissions: new PermissionsBitField(PermissionsBitField.Flags.Administrator),
          roles: { highest: rolesCache.get("r-bot") },
        };
      },
    },
    roles: { cache: rolesCache, async fetch() { return rolesCache; } },
    channels: { cache: channelsCache, async fetch() { return channelsCache; } },
    emojis: { cache: emojisCache, async fetch() { return emojisCache; } },
    autoModerationRules: { cache: autoModCache, async fetch() { return autoModCache; } },
  } as unknown as Guild;
}

test("inspectGuild summarizes roles, channels, AutoMod, emojis, and tracked panels", async () => {
  const guild = makeInspectMockGuild();
  const state = createEmptyState(guild.id, "inspect-bp");
  state.roles = { admin: "r-admin" };
  state.categories = { community: "cat-1" };
  state.channels = { general: "ch-gen", bugs: "ch-bugs" };
  state.autoMod = { invites: "am-1" };
  state.emojis = { logo: "em-1" };
  state.panels = {
    "rules-panel": { channelId: "ch-gen", messageId: "m-1", hash: "abc123" },
    "stale-panel": { channelId: "deleted-ch", messageId: "m-2", hash: "def456" },
  };

  const snapshot = await inspectGuild(guild, state);
  assert.equal(snapshot.guild.name, "Inspect Test Guild");
  assert.equal(snapshot.guild.hasCommunity, true);
  assert.equal(snapshot.guild.hasBannerFeature, true);
  assert.equal(snapshot.bot.isAdministrator, true);
  assert.equal(snapshot.summary.roles, 3);
  assert.equal(snapshot.summary.categories, 1);
  assert.equal(snapshot.summary.channels, 4);
  assert.equal(snapshot.summary.trackedPanels, 2);

  // Roles sorted top-to-bottom
  assert.deepEqual(
    snapshot.roles.map((r) => r.name),
    ["OrderedBy", "Admin", "Member"],
  );
  assert.equal(snapshot.roles[1]?.trackedKey, "admin");
  assert.deepEqual(snapshot.categories[0]?.channels[1]?.forumTags, ["Bug", "Fixed"]);
  assert.equal(snapshot.categories[0]?.channels[2]?.userLimit, 8);
  assert.equal(snapshot.uncategorizedChannels.length, 1);
  assert.equal(snapshot.trackedPanels.find((p) => p.key === "rules-panel")?.channelExists, true);
  assert.equal(snapshot.trackedPanels.find((p) => p.key === "stale-panel")?.channelExists, false);

  const formatted = formatGuildInspection(snapshot);
  assert.match(formatted, /OrderedBy Inspect — "Inspect Test Guild"/);
  assert.match(formatted, /\[key=admin\]/);
  assert.match(formatted, /MISSING/);
});

test("fleet manifest validates bundled example and resolves per-guild envFile overrides", () => {
  const exampleReport = runFleetValidate(path.resolve("configs/fleet.example.json"));
  assert.equal(exampleReport.ok, true);
  assert.equal(exampleReport.summary.total, 2);
  assert.equal(exampleReport.summary.passed, 2);
  assert.equal(exampleReport.summary.failed, 0);
  assert.match(formatFleetValidateReport(exampleReport), /2\/2 passed/);

  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-fleet-"));
  try {
    writeFileSync(
      path.join(dir, "guild-a.env"),
      "DISCORD_TOKEN=secret-a-token\nDISCORD_GUILD_ID=111111111111111111\n",
      "utf8",
    );
    const manifestPath = path.join(dir, "orderedby.fleet.json");
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          schemaVersion: "1",
          name: "Custom Fleet",
          guilds: [
            {
              key: "alpha",
              blueprint: path.resolve("configs/example/blueprint.json"),
              envFile: "./guild-a.env",
            },
            {
              key: "beta",
              blueprint: path.resolve("configs/studio-example/blueprint.json"),
              enabled: false,
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const loaded = loadFleetManifest(manifestPath);
    const resolvedAlpha = resolveFleetGuild(loaded.manifest.guilds[0]!, loaded.baseDir, {
      DISCORD_TOKEN: "fallback-token",
      DISCORD_GUILD_ID: "999999",
    });
    assert.equal(resolvedAlpha.token, "secret-a-token");
    assert.equal(resolvedAlpha.guildId, "111111111111111111");
    assert.equal(resolvedAlpha.envFileMissing, false);

    // Filtering skips disabled entries and rejects unknown keys
    const filtered = runFleetValidate(manifestPath, { only: ["alpha"] });
    assert.equal(filtered.summary.total, 1);
    assert.equal(filtered.summary.skipped, 1);
    assert.throws(() => runFleetValidate(manifestPath, { only: ["nonexistent"] }), /Unknown fleet guild key/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runFleetDoctor --offline and runFleetPlan aggregate multi-guild results", async () => {
  const manifestPath = path.resolve("configs/fleet.example.json");
  const doctorReport = await runFleetDoctor(manifestPath, { offline: true });
  assert.equal(doctorReport.ok, true);
  assert.equal(doctorReport.summary.total, 2);
  assert.match(formatFleetDoctorReport(doctorReport), /OrderedBy Fleet Doctor/);

  const planReport = await runFleetPlan(manifestPath, {
    planFetcher: async (resolved, blueprint) =>
      summarizePlan(resolved.guildId ?? `mock-${resolved.key}`, blueprint.id, [
        {
          resource: "role",
          key: "member",
          name: "Member",
          action: "create",
          changes: ["new role"],
        },
      ]),
  });

  assert.equal(planReport.ok, true);
  assert.equal(planReport.summary.succeeded, 2);
  assert.equal(planReport.summary.totalCreate, 2);
  assert.match(formatFleetPlanReport(planReport), /\+2 create/);
});
