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
    path.join(ROOT, "configs/studio-example/blueprint.json"),
  );
  assert.ok(blueprint);

  const rendered = interpolateTemplate(
    "Welcome to {{brand.name}}! See {{#rules}}, {{#roles}}, {{@playtester}}, {{@alpha}}.",
    blueprint,
    {
      channelIds: { rules: "111" },
      roleIds: { playtester: "222" },
    },
  );

  assert.equal(
    rendered,
    "Welcome to Pinecone Studio! See <#111>, #roles, <@&222>, @Project Alpha.",
  );
});

test("All studio example panels render cleanly with deterministic hashes", () => {
  const { blueprint } = loadAndValidateBlueprint(
    path.join(ROOT, "configs/studio-example/blueprint.json"),
  );
  assert.ok(blueprint);

  const ctx = {
    channelIds: { rules: "10", roles: "11", general: "12" },
    roleIds: { playtester: "20", alpha: "21" },
  };

  for (const panel of blueprint.panels) {
    const first = renderPanel(panel, blueprint, ctx);
    const second = renderPanel(panel, blueprint, ctx);
    assert.equal(first.hash, second.hash, `Panel ${panel.key} hash must be deterministic`);
    assert.ok((first.payload.embeds?.length ?? 0) >= 1);
    assert.ok((first.payload.components?.length ?? 0) <= 5);
  }

  const changed = renderPanel(blueprint.panels[0]!, blueprint, {
    channelIds: { general: "999" },
    roleIds: {},
  });
  const orig = renderPanel(blueprint.panels[0]!, blueprint, ctx);
  assert.notEqual(changed.hash, orig.hash);
});

test("Permission overwrite resolution and diffing work accurately", () => {
  const resolved = resolvePermissionOverwrites(
    [
      { role: "@everyone", allow: ["ViewChannel"], deny: ["SendMessages"] },
      { role: "member", allow: ["SendMessages", "AddReactions"], deny: [] },
      { role: "missing", allow: ["ManageMessages"], deny: [] },
    ],
    "guild-1",
    { member: "role-member" },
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
  const studio = loadAndValidateBlueprint(
    path.join(ROOT, "configs/studio-example/blueprint.json"),
  ).blueprint!;
  const example = loadAndValidateBlueprint(
    path.join(ROOT, "configs/example/blueprint.json"),
  ).blueprint!;

  const studioCmds = buildSlashCommands(studio).map((c) => c.name);
  const exampleCmds = buildSlashCommands(example).map((c) => c.name);

  assert.ok(studioCmds.includes("games"));
  assert.ok(studioCmds.includes("feedback"));
  assert.ok(studioCmds.includes("server"));
  assert.ok(exampleCmds.includes("projects"));
  assert.ok(!exampleCmds.includes("games"));
});

test("State store persists and reloads atomically", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orderedby-test-"));
  try {
    const statePath = path.join(dir, "12345.json");
    const initial = loadGuildState(statePath, "12345", "studio-example");
    assert.equal(initial.guildId, "12345");

    initial.roles["admin"] = "999";
    initial.panels["rules-card"] = {
      channelId: "100",
      messageId: "200",
      hash: "abcdef0123456789",
    };
    saveGuildState(statePath, initial);

    const reloaded = loadGuildState(statePath, "12345", "studio-example");
    assert.equal(reloaded.roles["admin"], "999");
    assert.equal(reloaded.panels["rules-card"]?.messageId, "200");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Plan formatting produces readable diff output", () => {
  const plan = summarizePlan("guild-1", "studio-example", [
    { resource: "role", key: "admin", name: "Admin", action: "create", changes: ["color #FA3647"] },
    { resource: "channel", key: "general", name: "general", action: "noop", changes: [] },
  ]);
  const output = formatPlan(plan);
  assert.match(output, /OrderedBy Plan/);
  assert.match(output, /\+1 create/);
  assert.match(output, /\+ \[role\] admin: Admin/);
  assert.doesNotMatch(output, /general/);
});
