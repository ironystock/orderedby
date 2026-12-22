import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  loadAndValidateBlueprint,
  validateBlueprintObject,
} from "../src/schema/validate.js";

const ROOT = path.resolve(import.meta.dirname, "..");

test("Studio example blueprint passes validation with zero errors or warnings", () => {
  const res = loadAndValidateBlueprint(
    path.join(ROOT, "configs/studio-example/blueprint.json"),
  );
  assert.equal(res.ok, true, `Unexpected errors: ${JSON.stringify(res.errors)}`);
  assert.equal(res.warnings.length, 0, `Unexpected warnings: ${JSON.stringify(res.warnings)}`);
  assert.ok(res.blueprint);
  assert.equal(res.blueprint.id, "studio-example");
  assert.equal(res.blueprint.bot.catalogCommand.name, "games");
});

test("Minimal example blueprint passes validation with zero errors or warnings", () => {
  const res = loadAndValidateBlueprint(
    path.join(ROOT, "configs/example/blueprint.json"),
  );
  assert.equal(res.ok, true, `Unexpected errors: ${JSON.stringify(res.errors)}`);
  assert.equal(res.warnings.length, 0);
  assert.ok(res.blueprint);
  assert.equal(res.blueprint.bot.catalogCommand.name, "projects");
});

test("Rejects broken cross-references and non-self-assignable panel roles", () => {
  const res = validateBlueprintObject(
    {
      schemaVersion: "1",
      id: "broken",
      brand: {
        name: "Broken",
        tagline: "Broken config",
        accentColor: "#FF982D",
      },
      server: {
        name: "Broken Server",
        iconPath: "does-not-exist.png",
      },
      roles: [
        {
          key: "admin",
          name: "Admin",
          color: "#FA3647",
          selfAssignable: false,
        },
      ],
      categories: [
        {
          key: "main",
          name: "MAIN",
          permissions: [{ role: "ghost-role", allow: ["ViewChannel"] }],
          channels: [{ key: "voice-1", name: "Voice", type: "voice" }],
        },
      ],
      panels: [
        {
          key: "bad-panel",
          channelKey: "voice-1",
          embeds: [{ title: "Hello" }],
          components: [{ type: "role_buttons", roleKeys: ["admin"] }],
        },
      ],
    },
    ROOT,
  );

  assert.equal(res.ok, false);
  const messages = res.errors.map((e) => e.message).join("\n");
  assert.match(messages, /Unknown role key "ghost-role"/);
  assert.match(messages, /Asset file not found/);
  assert.match(messages, /targets voice channel/);
  assert.match(messages, /selfAssignable is false/);
});
