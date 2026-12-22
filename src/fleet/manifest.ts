import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";
import { defaultStatePath } from "../state/store.js";

export const DEFAULT_FLEET_MANIFEST = "orderedby.fleet.json";

export const fleetGuildEntrySchema = z.object({
  key: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, "Fleet guild key must be lowercase alphanumeric with - or _"),
  blueprint: z.string().min(1),
  guildId: z.string().min(1).optional(),
  guildIdEnv: z.string().min(1).default("DISCORD_GUILD_ID"),
  tokenEnv: z.string().min(1).default("DISCORD_TOKEN"),
  clientIdEnv: z.string().min(1).default("DISCORD_CLIENT_ID"),
  state: z.string().min(1).optional(),
  envFile: z.string().min(1).optional(),
  enabled: z.boolean().default(true),
});

export const fleetManifestSchema = z.object({
  schemaVersion: z.literal("1").default("1"),
  name: z.string().min(1).max(100).default("OrderedBy Fleet"),
  guilds: z.array(fleetGuildEntrySchema).min(1),
});

export type FleetGuildEntry = z.infer<typeof fleetGuildEntrySchema>;
export type FleetManifest = z.infer<typeof fleetManifestSchema>;

export interface ResolvedFleetGuild {
  key: string;
  enabled: boolean;
  blueprintPath: string;
  guildId?: string;
  token?: string;
  clientId?: string;
  statePath?: string;
  envFilePath?: string;
  envFileMissing: boolean;
}

export interface LoadedFleetManifest {
  manifestPath: string;
  baseDir: string;
  manifest: FleetManifest;
}

export function loadFleetManifest(filePath: string): LoadedFleetManifest {
  const absPath = path.resolve(filePath);
  if (!existsSync(absPath)) {
    throw new Error(`Fleet manifest not found: ${absPath}`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(absPath, "utf8"));
  } catch (err) {
    throw new Error(
      `Invalid JSON in fleet manifest (${absPath}): ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const parsed = fleetManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid fleet manifest (${absPath}): ${details}`);
  }

  const seenKeys = new Set<string>();
  for (const entry of parsed.data.guilds) {
    if (seenKeys.has(entry.key)) {
      throw new Error(`Duplicate fleet guild key "${entry.key}" in ${absPath}`);
    }
    seenKeys.add(entry.key);
  }

  return {
    manifestPath: absPath,
    baseDir: path.dirname(absPath),
    manifest: parsed.data,
  };
}

export function resolveFleetGuild(
  entry: FleetGuildEntry,
  baseDir: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): ResolvedFleetGuild {
  const blueprintPath = path.resolve(baseDir, entry.blueprint);
  const envFilePath = entry.envFile ? path.resolve(baseDir, entry.envFile) : undefined;
  let envFileVars: Record<string, string> = {};
  let envFileMissing = false;

  if (envFilePath) {
    if (existsSync(envFilePath)) {
      envFileVars = dotenv.parse(readFileSync(envFilePath, "utf8"));
    } else {
      envFileMissing = true;
    }
  }

  // Per-guild envFile overrides process.env so multiple projects can coexist safely.
  const lookup = (varName: string): string | undefined => {
    const val = envFileVars[varName] ?? baseEnv[varName];
    return val?.trim() || undefined;
  };

  const guildId = entry.guildId?.trim() || lookup(entry.guildIdEnv);
  const token = lookup(entry.tokenEnv);
  const clientId = lookup(entry.clientIdEnv);

  const statePath = entry.state
    ? path.resolve(baseDir, entry.state)
    : envFileVars.ORDEREDBY_STATE_FILE
      ? path.resolve(path.dirname(envFilePath!), envFileVars.ORDEREDBY_STATE_FILE)
      : guildId
        ? defaultStatePath(guildId, baseDir)
        : undefined;

  return {
    key: entry.key,
    enabled: entry.enabled,
    blueprintPath,
    guildId,
    token,
    clientId,
    statePath,
    envFilePath,
    envFileMissing,
  };
}
