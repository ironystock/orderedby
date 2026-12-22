import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Collection, Events, type Client } from "discord.js";
import { registerFleetBotEvents } from "../src/bot/events.js";
import { INIT_TEMPLATES, initProject } from "../src/cli/init.js";
import { loadAndValidateBlueprint } from "../src/schema/validate.js";
import {
  S3StateBackend,
  createStateBackend,
  parseS3Uri,
  signAwsV4Request,
} from "../src/state/backend.js";
import { createEmptyState } from "../src/state/store.js";

test("v0.6 S3StateBackend signs SigV4 requests, loads/saves JSON, and enforces ETag optimistic concurrency", async () => {
  assert.deepEqual(parseS3Uri("s3://my-bucket/orderedby/guild1.json"), {
    bucket: "my-bucket",
    key: "orderedby/guild1.json",
  });
  assert.throws(() => parseS3Uri("s3://missing-key"), /Invalid S3 URI/);

  const signed = signAwsV4Request({
    method: "GET",
    url: new URL("https://my-bucket.s3.us-east-1.amazonaws.com/orderedby/state.json"),
    region: "us-east-1",
    service: "s3",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    body: "",
    now: new Date("2026-01-01T00:00:00.000Z"),
  });
  assert.match(
    signed.Authorization!,
    /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20260101\/us-east-1\/s3\/aws4_request/,
  );

  // Mock S3 object store with ETag verification
  let storedBody: string | null = null;
  let storedETag = '"etag-1"';
  const mockFetch = (async (_input: unknown, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    assert.ok(headers.Authorization?.startsWith("AWS4-HMAC-SHA256"));

    if (method === "GET") {
      if (!storedBody) return new Response("Not Found", { status: 404 });
      return new Response(storedBody, { status: 200, headers: { etag: storedETag } });
    }
    if (method === "PUT") {
      if (headers["if-match"] && headers["if-match"] !== storedETag) {
        return new Response("Precondition Failed", { status: 412 });
      }
      storedBody = String(init?.body ?? "");
      storedETag = storedETag === '"etag-1"' ? '"etag-2"' : '"etag-3"';
      return new Response("", { status: 200, headers: { etag: storedETag } });
    }
    return new Response("Method Not Allowed", { status: 405 });
  }) as unknown as typeof fetch;

  const backend = createStateBackend(
    "s3://test-bucket/orderedby/g1.json",
    {
      ORDEREDBY_S3_ACCESS_KEY_ID: "test-key",
      ORDEREDBY_S3_SECRET_ACCESS_KEY: "test-secret",
      ORDEREDBY_S3_ENDPOINT: "https://r2.example.com",
    },
    mockFetch,
  );
  assert.ok(backend instanceof S3StateBackend);

  // Initial load on empty bucket returns empty state
  const first = await backend.load("g1", "bp1");
  assert.equal(first.exists, false);
  first.state.roles["admin"] = "r-1";
  await backend.save(first.state);

  // Reload sees persisted state + ETag
  const second = await backend.load("g1", "bp1");
  assert.equal(second.exists, true);
  assert.equal(second.state.roles["admin"], "r-1");

  // Simulate concurrent external modification -> ETag mismatch yields 412 conflict error
  storedETag = '"external-writer-etag"';
  await assert.rejects(() => backend.save(second.state), /State write conflict/);
});

test("v0.6 blueprint composition via extends merges brand, roles, categories, channels, and rebases parent assets", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "orderedby-v06-extends-"));
  try {
    const baseDir = path.join(root, "shared");
    const childDir = path.join(root, "games", "alpha");
    mkdirSync(path.join(baseDir, "assets"), { recursive: true });
    mkdirSync(childDir, { recursive: true });
    writeFileSync(path.join(baseDir, "assets", "studio-icon.png"), Buffer.from("png"));

    writeFileSync(
      path.join(baseDir, "base.blueprint.json"),
      JSON.stringify(
        {
          schemaVersion: "1",
          id: "studio-base",
          brand: {
            name: "Studio Base",
            tagline: "Shared studio tagline",
            accentColor: "#FF982D",
            footerText: "Studio Footer",
          },
          server: {
            name: "Base Server",
            iconPath: "./assets/studio-icon.png",
          },
          roles: [
            { key: "admin", name: "Admin", color: "#FA3647", permissions: ["Administrator"] },
            { key: "member", name: "Member", color: "#99AAB5", assignOnRulesAccept: true },
          ],
          categories: [
            {
              key: "info",
              name: "INFO",
              channels: [{ key: "rules", name: "rules", type: "text" }],
            },
          ],
          bot: {
            staffRoleKeys: ["admin"],
            adminRoleKeys: ["admin"],
          },
        },
        null,
        2,
      ),
    );

    const childPath = path.join(childDir, "blueprint.json");
    writeFileSync(
      childPath,
      JSON.stringify(
        {
          extends: "../../shared/base.blueprint.json",
          schemaVersion: "1",
          id: "alpha-game",
          brand: {
            name: "Alpha Game",
          },
          server: {
            name: "Alpha Game Official",
          },
          roles: [
            { key: "member", name: "Alpha Player", color: "#57F287", assignOnRulesAccept: true },
            { key: "playtester", name: "Playtester", color: "#FEE75C", selfAssignable: true },
          ],
          categories: [
            {
              key: "info",
              name: "INFO",
              channels: [{ key: "announcements", name: "announcements", type: "announcement" }],
            },
            {
              key: "game",
              name: "GAME",
              channels: [{ key: "general", name: "general", type: "text" }],
            },
          ],
        },
        null,
        2,
      ),
    );

    const result = loadAndValidateBlueprint(childPath);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    const bp = result.blueprint!;
    assert.equal(bp.id, "alpha-game");
    assert.equal(bp.brand.name, "Alpha Game");
    assert.equal(bp.brand.tagline, "Shared studio tagline");
    assert.equal(bp.brand.accentColor, "#FF982D");
    assert.equal(bp.roles.length, 3);
    assert.equal(bp.roles.find((r) => r.key === "member")?.name, "Alpha Player");
    assert.equal(bp.categories.length, 2);
    assert.deepEqual(
      bp.categories[0]!.channels.map((c) => c.key),
      ["rules", "announcements"],
    );

    // Circular extends must fail cleanly instead of stack-overflowing
    const loopA = path.join(root, "loop-a.json");
    const loopB = path.join(root, "loop-b.json");
    writeFileSync(loopA, JSON.stringify({ extends: "./loop-b.json", schemaVersion: "1", id: "a" }));
    writeFileSync(loopB, JSON.stringify({ extends: "./loop-a.json", schemaVersion: "1", id: "b" }));
    const circular = loadAndValidateBlueprint(loopA);
    assert.equal(circular.ok, false);
    assert.match(circular.errors[0]?.message ?? "", /Circular blueprint extends/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v0.6 registerFleetBotEvents routes events to the matching guild context cleanly", async () => {
  const client = new EventEmitter() as unknown as Client;
  const bpA = loadAndValidateBlueprint(path.resolve("configs/example/blueprint.json")).blueprint!;
  const bpB = loadAndValidateBlueprint(path.resolve("configs/oss-example/blueprint.json")).blueprint!;

  const stateA = createEmptyState("guild-A", bpA.id);
  const stateB = createEmptyState("guild-B", bpB.id);
  stateA.channels["mod-log"] = "log-A";
  stateB.channels["mod-log"] = "log-B";

  const logsA: any[] = [];
  const logsB: any[] = [];

  registerFleetBotEvents(
    client,
    new Map([
      ["guild-A", { blueprint: bpA, baseDir: process.cwd(), state: stateA, statePath: "/tmp/a.json" }],
      ["guild-B", { blueprint: bpB, baseDir: process.cwd(), state: stateB, statePath: "/tmp/b.json" }],
    ]),
  );

  const makeMockMember = (guildId: string, logChannelId: string, sink: any[]) => ({
    id: `u-${guildId}`,
    user: {
      tag: `User#${guildId}`,
      createdTimestamp: Date.now() - 10000,
      displayAvatarURL: () => "https://example.com/a.png",
    },
    roles: { async add() {} },
    guild: {
      id: guildId,
      roles: { cache: new Collection() },
      channels: {
        cache: new Collection([
          [
            logChannelId,
            {
              id: logChannelId,
              isTextBased: () => true,
              async send(payload: any) {
                sink.push(payload);
              },
            },
          ],
        ]),
      },
    },
  });

  (client as unknown as EventEmitter).emit(
    Events.GuildMemberAdd,
    makeMockMember("guild-A", "log-A", logsA),
  );
  (client as unknown as EventEmitter).emit(
    Events.GuildMemberAdd,
    makeMockMember("guild-B", "log-B", logsB),
  );
  (client as unknown as EventEmitter).emit(
    Events.GuildMemberAdd,
    makeMockMember("guild-unknown", "log-X", []),
  );

  // Flush microtasks
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(logsA.length, 1);
  assert.equal(logsB.length, 1);
});

test("v0.6 all expanded starter templates (minimal, studio, oss, saas, creator) init and validate cleanly", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "orderedby-v06-templates-"));
  try {
    assert.deepEqual([...INIT_TEMPLATES], ["minimal", "studio", "oss", "saas", "creator"]);
    for (const template of INIT_TEMPLATES) {
      const dir = path.join(root, template);
      const res = initProject({
        targetDir: dir,
        template,
        deployTarget: "none",
        name: `Sample ${template}`,
      });
      const validation = loadAndValidateBlueprint(res.blueprintPath);
      assert.equal(
        validation.ok,
        true,
        `Template "${template}" failed validation: ${JSON.stringify(validation.errors)}`,
      );
      assert.equal(validation.warnings.length, 0);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
