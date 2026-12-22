import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildSlashCommands } from "../src/bot/commands.js";
import { interpolateTemplate, renderPanel } from "../src/panels/render.js";
import {
  formatPlan,
  overwritesDiffer,
  resolvePermissionOverwrites,
  summarizePlan,
} from "../src/reconciler/helpers.js";
import { loadAndValidateBlueprint } from "../src/schema/validate.js";
import { loadGuildState, saveGuildState } from "../src/state/store.js";

const ROOT = path.resolve(import.meta.dirname, "..");

test("Template interpolation resolves channel IDs, role IDs, and fallbacks", () => {
  const { blueprint } = loadAndValidateBlueprint(
    path.join(ROOT, "configs/rectangl-games/blueprint.json"),
  );
  assert.ok(blueprint);

  const rendered = interpolateTemplate(
    "Welcome to {{brand.name}}! See {{#rules}}, {{#roles}}, {{@playtester}}, {{@indelible}}.",
    blueprint,
    {
      channelIds: { rules: "111" },
      roleIds: { playtester: "222" },
    },
  );

  assert.equal(
    rendered,
    "Welcome to Rectangl Games! See <#111>, #roles, <@&222>, @Indelible.",
  );
});

test("All Rectangl Games panels render cleanly with deterministic hashes", () => {
  const { blueprint } = loadAndValidateBlueprint(
    path.join(ROOT, "configs/rectangl-games/blueprint.json"),
  );
  assert.ok(blueprint);

  const ctx = {
    channelIds: { rules: "10", roles: "11", "indelible-daily": "12" },
    roleIds: { playtester: "20", indelible: "21" },
  };

  for (const panel of blueprint.panels) {
    const first = renderPanel(panel, blueprint, ctx);
    const second = renderPanel(panel, blueprint, ctx);
    assert.equal(first.hash, second.hash, `Panel ${panel.key} hash must be deterministic`);
    assert.ok((first.payload.embeds?.length ?? 0) >= 1);
    assert.ok((first.payload.components?.length ?? 0) <= 5);
  }

  const changed = renderPanel(blueprint.panels[0]!, blueprint, {
    channelIds: { rules: "999" },
    roleIds: {},
  });
  const orig = renderPanel(blueprint.panels[0]!, blueprint, ctx);
  assert.notEqual(changed.hash, orig.hash);
});

test("Permission overwrite resolution and diffing work accurately", () => {
  const resolved = resolvePermissionOverwrites(
    [
      { role: "@everyone", allow: ["ViewChannel"], deny: ["SendMessages"] },
      { role: "player", allow: ["SendMessages", "AddReactions"], deny: [] },
      { role: "missing", allow: ["ManageMessages"], deny: [] },
    ],
    "guild-1",
    { player: "role-player" },
  );

  assert.deepEqual(resolved.missingRoles, ["missing"]);
  assert.equal(resolved.normalized.length, 2);
  assert.equal(overwritesDiffer(resolved.normalized, resolved.normalized), false);
  assert.equal(
    overwritesDiffer(resolved.normalized, [resolved.normalized[0]!]),
    true,
  );
});

test("Slash commands adapt to blueprint catalogCommand and projects", () => {
  const rectangl = loadAndValidateBlueprint(
    path.join(ROOT, "configs/rectangl-games/blueprint.json"),
  ).blueprint!;
  const example = loadAndValidateBlueprint(
    path.join(ROOT, "configs/example/blueprint.json"),
  ).blueprint!;

  const rectanglCmds = buildSlashCommands(rectangl).map((c) => c.name);
  const exampleCmds = buildSlashCommands(example).map((c) => c.name);

  assert.ok(rectanglCmds.includes("games"));
  assert.ok(rectanglCmds.includes("feedback"));
  assert.ok(rectanglCmds.includes("server"));
  assert.ok(exampleCmds.includes("projects"));
  assert.ok(!exampleCmds.includes("games"));
});

test("State store persists and reloads atomically", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "guildforge-test-"));
  try {
    const statePath = path.join(dir, "12345.json");
    const initial = loadGuildState(statePath, "12345", "rectangl-games");
    assert.equal(initial.guildId, "12345");

    initial.roles["founder"] = "999";
    initial.panels["welcome-card"] = {
      channelId: "100",
      messageId: "200",
      hash: "abcdef0123456789",
    };
    saveGuildState(statePath, initial);

    const reloaded = loadGuildState(statePath, "12345", "rectangl-games");
    assert.equal(reloaded.roles["founder"], "999");
    assert.equal(reloaded.panels["welcome-card"]?.messageId, "200");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Plan formatting produces readable diff output", () => {
  const plan = summarizePlan("guild-1", "rectangl-games", [
    { resource: "role", key: "founder", name: "Founder", action: "create", changes: ["color #FA3647"] },
    { resource: "channel", key: "general", name: "general", action: "noop", changes: [] },
  ]);
  const output = formatPlan(plan);
  assert.match(output, /\+1 create/);
  assert.match(output, /\+ \[role\] founder: Founder/);
  assert.doesNotMatch(output, /general/);
});
