import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEPLOY_TARGETS,
  PUBLIC_SCHEMA_URL,
  formatInitResult,
  initProject,
  slugifyIdentifier,
} from "../src/cli/init.js";
import { loadAndValidateBlueprint } from "../src/schema/validate.js";

test("slugifyIdentifier normalizes project names safely", () => {
  assert.equal(slugifyIdentifier("Acme Indie Studio!"), "acme-indie-studio");
  assert.equal(slugifyIdentifier("  ___  "), "my-server");
});

test("initProject scaffolds valid blueprints for all deploy targets", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "orderedby-init-targets-"));
  try {
    for (const target of DEPLOY_TARGETS) {
      const targetDir = path.join(root, `proj-${target}`);
      const result = initProject({
        targetDir,
        template: target === "fly" ? "studio" : "minimal",
        deployTarget: target,
        name: `Test ${target} Project`,
      });

      assert.equal(result.deployTarget, target);
      assert.equal(existsSync(result.blueprintPath), true);
      assert.equal(existsSync(path.join(targetDir, "assets", ".gitkeep")), true);
      assert.equal(existsSync(path.join(targetDir, ".env.example")), true);
      assert.equal(existsSync(path.join(targetDir, ".gitignore")), true);

      const bp = JSON.parse(readFileSync(result.blueprintPath, "utf8")) as Record<string, unknown>;
      assert.equal(bp.$schema, PUBLIC_SCHEMA_URL);
      assert.equal(bp.id, `test-${target}-project`);
      assert.equal((bp.brand as Record<string, unknown>).name, `Test ${target} Project`);
      assert.equal((bp.server as Record<string, unknown>).name, `Test ${target} Project`);

      const validation = loadAndValidateBlueprint(result.blueprintPath);
      assert.equal(
        validation.ok,
        true,
        `Generated blueprint for ${target} failed validation: ${JSON.stringify(validation.errors)}`,
      );
      assert.equal(validation.warnings.length, 0);

      // Verify target-specific deploy files and app name substitution
      if (target === "fly") {
        const flyToml = readFileSync(path.join(targetDir, "fly.toml"), "utf8");
        assert.match(flyToml, /app = "test-fly-project-discord-bot"/);
        assert.equal(existsSync(path.join(targetDir, "Dockerfile")), true);
      } else if (target === "compose") {
        const compose = readFileSync(path.join(targetDir, "docker-compose.yml"), "utf8");
        assert.match(compose, /container_name: test-compose-project-discord-bot/);
        assert.match(compose, /replicas: 1/);
      } else if (target === "railway") {
        const railway = readFileSync(path.join(targetDir, "railway.toml"), "utf8");
        assert.match(railway, /numReplicas = 1/);
      } else if (target === "render") {
        const render = readFileSync(path.join(targetDir, "render.yaml"), "utf8");
        assert.match(render, /name: test-render-project-discord-bot/);
        assert.match(render, /type: worker/);
      } else if (target === "systemd") {
        const unit = readFileSync(path.join(targetDir, "orderedby.service"), "utf8");
        assert.match(unit, /test-systemd-project-discord-bot/);
        assert.equal(existsSync(path.join(targetDir, "orderedby.env.example")), true);
      } else if (target === "none") {
        assert.equal(existsSync(path.join(targetDir, "Dockerfile")), false);
      }

      const formatted = formatInitResult(result);
      assert.match(formatted, /Initialized OrderedBy workspace/);
      assert.match(formatted, /Next steps:/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("initProject refuses to overwrite existing files unless --force is set", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "orderedby-init-force-"));
  try {
    const dir = path.join(root, "discord");
    initProject({
      targetDir: dir,
      template: "minimal",
      deployTarget: "fly",
      name: "Initial Server",
    });

    assert.throws(
      () =>
        initProject({
          targetDir: dir,
          template: "studio",
          deployTarget: "fly",
          name: "Overwrite Attempt",
        }),
      /Refusing to overwrite existing file/,
    );

    const overwritten = initProject({
      targetDir: dir,
      template: "studio",
      deployTarget: "compose",
      name: "Forced Server",
      appName: "custom-app-name",
      force: true,
    });
    assert.equal(overwritten.appName, "custom-app-name");
    const bp = JSON.parse(readFileSync(overwritten.blueprintPath, "utf8")) as Record<string, unknown>;
    assert.equal(bp.id, "forced-server");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
