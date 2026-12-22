import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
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
import { OrderedByMcpServer } from "../src/mcp/server.js";
import { summarizePlan } from "../src/reconciler/helpers.js";

function makeMinimalMcpMockGuild(): Guild {
  const guildId = "600000000000000001";
  const rolesCache = new Collection<string, any>([
    [guildId, { id: guildId, name: "@everyone", hexColor: "#000000", color: 0, colors: { primaryColor: 0 }, position: 0, hoist: false, mentionable: false, managed: false, editable: false, permissions: new PermissionsBitField(0n) }],
    ["r-bot", { id: "r-bot", name: "OrderedBy", hexColor: "#5865f2", color: 0x5865f2, colors: { primaryColor: 0x5865f2 }, position: 20, hoist: false, mentionable: false, managed: true, editable: false, permissions: new PermissionsBitField(PermissionsBitField.Flags.Administrator) }],
  ]);
  const channelsCache = new Collection<string, any>();
  const emojisCache = new Collection<string, any>();
  const autoModCache = new Collection<string, any>();

  return {
    id: guildId,
    name: "MCP Mock Guild",
    description: null,
    memberCount: 5,
    icon: null,
    banner: null,
    premiumTier: 0,
    features: ["COMMUNITY"],
    verificationLevel: GuildVerificationLevel.Low,
    defaultMessageNotifications: GuildDefaultMessageNotifications.OnlyMentions,
    explicitContentFilter: GuildExplicitContentFilter.AllMembers,
    systemChannelId: null,
    rulesChannelId: null,
    publicUpdatesChannelId: null,
    members: {
      async fetchMe() {
        return {
          id: "bot-1",
          user: { tag: "OrderedBy#0001" },
          permissions: new PermissionsBitField(PermissionsBitField.Flags.Administrator),
          roles: { highest: rolesCache.get("r-bot") },
        };
      },
    },
    roles: {
      cache: rolesCache,
      async fetch() { return rolesCache; },
    },
    channels: {
      cache: channelsCache,
      async fetch() { return channelsCache; },
    },
    emojis: {
      cache: emojisCache,
      async fetch() { return emojisCache; },
    },
    autoModerationRules: {
      cache: autoModCache,
      async fetch() { return autoModCache; },
    },
  } as unknown as Guild;
}

test("OrderedByMcpServer completes stdio JSON-RPC lifecycle and handles errors cleanly", async () => {
  const server = new OrderedByMcpServer({
    defaultBlueprintPath: path.resolve("configs/example/blueprint.json"),
    defaultFleetManifestPath: path.resolve("configs/fleet.example.json"),
  });

  const input = new PassThrough();
  const output = new PassThrough();
  let collected = "";
  output.on("data", (chunk) => {
    collected += chunk.toString("utf8");
  });

  const servePromise = server.serveStdio(input, output);

  const requests = [
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
    }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "blueprint_validate", arguments: {} },
    }),
    JSON.stringify({ jsonrpc: "2.0", id: 5, method: "unknown/method" }),
    "{broken json",
  ];

  for (const line of requests) {
    input.write(`${line}\n`);
  }
  input.end();

  await servePromise;

  const responses = collected
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

  // 6 responses (notification produces no response)
  assert.equal(responses.length, 6);
  assert.equal(responses[0].id, 1);
  assert.equal(responses[0].result.protocolVersion, "2025-03-26");
  assert.equal(responses[0].result.serverInfo.name, "orderedby");

  assert.equal(responses[1].id, 2);
  assert.deepEqual(responses[1].result, {});

  assert.equal(responses[2].id, 3);
  const toolNames = responses[2].result.tools.map((t: any) => t.name);
  assert.ok(toolNames.includes("blueprint_validate"));
  assert.ok(toolNames.includes("guild_doctor"));
  assert.ok(toolNames.includes("guild_plan"));
  assert.ok(toolNames.includes("guild_inspect"));
  assert.ok(toolNames.includes("guild_export"));
  assert.ok(toolNames.includes("fleet_validate"));
  assert.ok(toolNames.includes("fleet_plan"));
  assert.ok(toolNames.includes("guild_apply"));
  assert.ok(toolNames.includes("commands_register"));

  assert.equal(responses[3].id, 4);
  assert.equal(responses[3].result.isError, false);
  assert.equal(responses[3].result.structuredContent.ok, true);
  assert.equal(responses[3].result.structuredContent.id, "example-community");

  assert.equal(responses[4].id, 5);
  assert.equal(responses[4].error.code, -32601);

  assert.equal(responses[5].error.code, -32700);
});

test("OrderedByMcpServer --read-only hides and rejects mutating tools", async () => {
  const server = new OrderedByMcpServer({
    readOnly: true,
    defaultBlueprintPath: path.resolve("configs/example/blueprint.json"),
  });

  const listRes = (await server.handleMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
  })) as any;
  const names: string[] = listRes.result.tools.map((t: any) => t.name);
  assert.equal(names.includes("guild_apply"), false);
  assert.equal(names.includes("commands_register"), false);
  assert.equal(names.includes("guild_plan"), true);

  const callRes = (await server.handleMessage({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "guild_apply", arguments: {} },
  })) as any;
  assert.equal(callRes.result.isError, true);
  assert.match(callRes.result.content[0].text, /--read-only/);
});

test("OrderedByMcpServer runs guild tools with mocked guild and redacts secrets in errors", async () => {
  const fakeToken = "MTIzNDU2Nzg5MC5TEST_SECRET_TOKEN_VALUE";
  const mockGuild = makeMinimalMcpMockGuild();

  const server = new OrderedByMcpServer({
    defaultBlueprintPath: path.resolve("configs/example/blueprint.json"),
    defaultFleetManifestPath: path.resolve("configs/fleet.example.json"),
    env: {
      DISCORD_TOKEN: fakeToken,
      DISCORD_CLIENT_ID: "555555555555555555",
      DISCORD_GUILD_ID: mockGuild.id,
    },
    withGuild: async (_token, _guildId, _bp, fn) => await fn(mockGuild),
    registerCommands: async () => 6,
    fleetPlanFetcher: async (resolved, bp) =>
      summarizePlan(resolved.guildId ?? mockGuild.id, bp.id, []),
  });

  // guild_inspect
  const inspectRes = (await server.handleMessage({
    jsonrpc: "2.0",
    id: 10,
    method: "tools/call",
    params: { name: "guild_inspect", arguments: {} },
  })) as any;
  assert.equal(inspectRes.result.isError, false);
  assert.equal(inspectRes.result.structuredContent.guild.name, "MCP Mock Guild");

  // guild_plan
  const planRes = (await server.handleMessage({
    jsonrpc: "2.0",
    id: 11,
    method: "tools/call",
    params: { name: "guild_plan", arguments: {} },
  })) as any;
  assert.equal(planRes.result.isError, false);
  assert.ok(planRes.result.structuredContent.summary.create > 0);

  // guild_export
  const exportRes = (await server.handleMessage({
    jsonrpc: "2.0",
    id: 12,
    method: "tools/call",
    params: { name: "guild_export", arguments: {} },
  })) as any;
  assert.equal(exportRes.result.isError, false);
  assert.equal(exportRes.result.structuredContent.server.name, "MCP Mock Guild");

  // commands_register
  const regRes = (await server.handleMessage({
    jsonrpc: "2.0",
    id: 13,
    method: "tools/call",
    params: { name: "commands_register", arguments: {} },
  })) as any;
  assert.equal(regRes.result.isError, false);
  assert.equal(regRes.result.structuredContent.registeredCount, 6);

  // fleet_validate & fleet_plan
  const fleetValRes = (await server.handleMessage({
    jsonrpc: "2.0",
    id: 14,
    method: "tools/call",
    params: { name: "fleet_validate", arguments: {} },
  })) as any;
  assert.equal(fleetValRes.result.structuredContent.ok, true);

  const fleetPlanRes = (await server.handleMessage({
    jsonrpc: "2.0",
    id: 15,
    method: "tools/call",
    params: { name: "fleet_plan", arguments: {} },
  })) as any;
  assert.equal(fleetPlanRes.result.structuredContent.ok, true);

  // Secret redaction on error
  const leakyServer = new OrderedByMcpServer({
    defaultBlueprintPath: path.resolve("configs/example/blueprint.json"),
    env: {
      DISCORD_TOKEN: fakeToken,
      DISCORD_GUILD_ID: mockGuild.id,
    },
    withGuild: async () => {
      throw new Error(`Auth failed for token=${fakeToken}`);
    },
  });
  const errRes = (await leakyServer.handleMessage({
    jsonrpc: "2.0",
    id: 16,
    method: "tools/call",
    params: { name: "guild_inspect", arguments: {} },
  })) as any;
  assert.equal(errRes.result.isError, true);
  assert.equal(errRes.result.content[0].text.includes(fakeToken), false);
  assert.match(errRes.result.content[0].text, /\[REDACTED\]/);
});
