import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const panelStateSchema = z.object({
  channelId: z.string(),
  messageId: z.string(),
  hash: z.string(),
});

export const guildStateSchema = z.object({
  version: z.literal(1).default(1),
  guildId: z.string(),
  blueprintId: z.string(),
  updatedAt: z.string(),
  roles: z.record(z.string(), z.string()).default({}),
  categories: z.record(z.string(), z.string()).default({}),
  channels: z.record(z.string(), z.string()).default({}),
  panels: z.record(z.string(), panelStateSchema).default({}),
  autoMod: z.record(z.string(), z.string()).default({}),
  emojis: z.record(z.string(), z.string()).default({}),
  stickers: z.record(z.string(), z.string()).default({}),
  assetHashes: z.record(z.string(), z.string()).default({}),
});

export type GuildState = z.infer<typeof guildStateSchema>;

export function createEmptyState(guildId: string, blueprintId: string): GuildState {
  return {
    version: 1,
    guildId,
    blueprintId,
    updatedAt: new Date().toISOString(),
    roles: {},
    categories: {},
    channels: {},
    panels: {},
    autoMod: {},
    emojis: {},
    stickers: {},
    assetHashes: {},
  };
}

export function defaultStatePath(guildId: string, cwd = process.cwd()): string {
  return path.resolve(cwd, "state", `${guildId}.json`);
}

export function loadGuildState(
  statePath: string,
  guildId: string,
  blueprintId: string,
): GuildState {
  if (!existsSync(statePath)) {
    return createEmptyState(guildId, blueprintId);
  }
  const raw = JSON.parse(readFileSync(statePath, "utf8"));
  return guildStateSchema.parse(raw);
}

export function saveGuildState(statePath: string, state: GuildState): void {
  const dir = path.dirname(statePath);
  mkdirSync(dir, { recursive: true });
  const updated: GuildState = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  const tmpPath = `${statePath}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
  renameSync(tmpPath, statePath);
}

export function hashPayload(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex")
    .slice(0, 16);
}

export function hashBuffer(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex").slice(0, 16);
}

export function hashAssetFile(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  return hashBuffer(readFileSync(filePath));
}
