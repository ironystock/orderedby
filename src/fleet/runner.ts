import { Events, type Guild } from "discord.js";
import { createDiscordClient } from "../bot/client.js";
import { type DoctorReport, runDoctor } from "../cli/doctor.js";
import { planGuild } from "../reconciler/engine.js";
import type { ReconcilePlan } from "../reconciler/helpers.js";
import type { GuildBlueprint } from "../schema/blueprint.js";
import { type ValidationResult, loadAndValidateBlueprint } from "../schema/validate.js";
import { defaultStatePath, loadGuildState } from "../state/store.js";
import {
  type LoadedFleetManifest,
  type ResolvedFleetGuild,
  loadFleetManifest,
  resolveFleetGuild,
} from "./manifest.js";

export interface FleetFilterOptions {
  only?: string[];
  env?: NodeJS.ProcessEnv;
}

export interface FleetValidateGuildResult {
  key: string;
  blueprintPath: string;
  ok: boolean;
  blueprintId: string | null;
  errors: ValidationResult["errors"];
  warnings: ValidationResult["warnings"];
}

export interface FleetValidateReport {
  ok: boolean;
  name: string;
  manifestPath: string;
  summary: {
    total: number;
    passed: number;
    failed: number;
    skipped: number;
  };
  results: FleetValidateGuildResult[];
}

export interface FleetDoctorGuildResult {
  key: string;
  ok: boolean;
  report: DoctorReport;
}

export interface FleetDoctorReport {
  ok: boolean;
  name: string;
  manifestPath: string;
  offline: boolean;
  summary: {
    total: number;
    passed: number;
    failed: number;
    skipped: number;
  };
  results: FleetDoctorGuildResult[];
}

export interface FleetPlanGuildResult {
  key: string;
  blueprintPath: string;
  guildId: string | null;
  ok: boolean;
  plan?: ReconcilePlan;
  error?: string;
}

export interface FleetPlanReport {
  ok: boolean;
  name: string;
  manifestPath: string;
  summary: {
    total: number;
    succeeded: number;
    failed: number;
    skipped: number;
    totalCreate: number;
    totalUpdate: number;
    totalDelete: number;
    totalWarn: number;
  };
  results: FleetPlanGuildResult[];
}

function selectFleetGuilds(
  loaded: LoadedFleetManifest,
  options: FleetFilterOptions,
): { selected: ResolvedFleetGuild[]; skipped: number } {
  const onlySet =
    options.only && options.only.length > 0 ? new Set(options.only) : null;

  if (onlySet) {
    const known = new Set(loaded.manifest.guilds.map((g) => g.key));
    const unknown = [...onlySet].filter((k) => !known.has(k));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown fleet guild key(s): ${unknown.join(", ")} (available: ${[...known].join(", ")})`,
      );
    }
  }

  const selected: ResolvedFleetGuild[] = [];
  let skipped = 0;

  for (const entry of loaded.manifest.guilds) {
    if (!entry.enabled || (onlySet && !onlySet.has(entry.key))) {
      skipped++;
      continue;
    }
    selected.push(resolveFleetGuild(entry, loaded.baseDir, options.env));
  }

  return { selected, skipped };
}

export function runFleetValidate(
  manifestPath: string,
  options: FleetFilterOptions = {},
): FleetValidateReport {
  const loaded = loadFleetManifest(manifestPath);
  const { selected, skipped } = selectFleetGuilds(loaded, options);

  const results: FleetValidateGuildResult[] = selected.map((guild) => {
    const validation = loadAndValidateBlueprint(guild.blueprintPath);
    return {
      key: guild.key,
      blueprintPath: guild.blueprintPath,
      ok: validation.ok,
      blueprintId: validation.blueprint?.id ?? null,
      errors: validation.errors,
      warnings: validation.warnings,
    };
  });

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;

  return {
    ok: failed === 0,
    name: loaded.manifest.name,
    manifestPath: loaded.manifestPath,
    summary: {
      total: results.length,
      passed,
      failed,
      skipped,
    },
    results,
  };
}

export async function runFleetDoctor(
  manifestPath: string,
  options: FleetFilterOptions & { offline?: boolean } = {},
): Promise<FleetDoctorReport> {
  const loaded = loadFleetManifest(manifestPath);
  const { selected, skipped } = selectFleetGuilds(loaded, options);
  const offline = Boolean(options.offline);

  const results: FleetDoctorGuildResult[] = [];
  for (const guild of selected) {
    const report = await runDoctor({
      blueprintPath: guild.blueprintPath,
      token: guild.token,
      clientId: guild.clientId,
      guildId: guild.guildId,
      statePath: guild.statePath,
      offline,
    });
    results.push({
      key: guild.key,
      ok: report.ok,
      report,
    });
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;

  return {
    ok: failed === 0,
    name: loaded.manifest.name,
    manifestPath: loaded.manifestPath,
    offline,
    summary: {
      total: results.length,
      passed,
      failed,
      skipped,
    },
    results,
  };
}

export type FleetPlanFetcher = (
  resolved: ResolvedFleetGuild,
  blueprint: GuildBlueprint,
  baseDir: string,
  prune: boolean,
) => Promise<ReconcilePlan>;

async function defaultLiveFleetPlan(
  resolved: ResolvedFleetGuild,
  blueprint: GuildBlueprint,
  baseDir: string,
  prune: boolean,
): Promise<ReconcilePlan> {
  if (!resolved.token) {
    throw new Error(`Missing bot token for fleet guild "${resolved.key}"`);
  }
  if (!resolved.guildId) {
    throw new Error(`Missing guildId for fleet guild "${resolved.key}"`);
  }

  const statePath = resolved.statePath ?? defaultStatePath(resolved.guildId);
  const state = loadGuildState(statePath, resolved.guildId, blueprint.id);
  const client = createDiscordClient(blueprint, false);

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out connecting to Discord Gateway")),
        15_000,
      );
      client.once(Events.ClientReady, () => {
        clearTimeout(timer);
        resolve();
      });
      client.once(Events.Error, (err) => {
        clearTimeout(timer);
        reject(err);
      });
      client.login(resolved.token!).catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const guild: Guild = await client.guilds.fetch(resolved.guildId);
    return await planGuild(guild, blueprint, state, { baseDir, prune });
  } finally {
    client.destroy();
  }
}

export async function runFleetPlan(
  manifestPath: string,
  options: FleetFilterOptions & {
    prune?: boolean;
    planFetcher?: FleetPlanFetcher;
  } = {},
): Promise<FleetPlanReport> {
  const loaded = loadFleetManifest(manifestPath);
  const { selected, skipped } = selectFleetGuilds(loaded, options);
  const prune = Boolean(options.prune);
  const fetcher = options.planFetcher ?? defaultLiveFleetPlan;

  const results: FleetPlanGuildResult[] = [];

  for (const entry of selected) {
    const validation = loadAndValidateBlueprint(entry.blueprintPath);
    if (!validation.ok || !validation.blueprint) {
      results.push({
        key: entry.key,
        blueprintPath: entry.blueprintPath,
        guildId: entry.guildId ?? null,
        ok: false,
        error: `Blueprint validation failed: ${validation.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`,
      });
      continue;
    }

    try {
      const plan = await fetcher(entry, validation.blueprint, validation.baseDir, prune);
      results.push({
        key: entry.key,
        blueprintPath: entry.blueprintPath,
        guildId: entry.guildId ?? plan.guildId,
        ok: true,
        plan,
      });
    } catch (err) {
      results.push({
        key: entry.key,
        blueprintPath: entry.blueprintPath,
        guildId: entry.guildId ?? null,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const succeeded = results.filter((r) => r.ok).length;
  const failed = results.length - succeeded;

  return {
    ok: failed === 0,
    name: loaded.manifest.name,
    manifestPath: loaded.manifestPath,
    summary: {
      total: results.length,
      succeeded,
      failed,
      skipped,
      totalCreate: results.reduce((sum, r) => sum + (r.plan?.summary.create ?? 0), 0),
      totalUpdate: results.reduce((sum, r) => sum + (r.plan?.summary.update ?? 0), 0),
      totalDelete: results.reduce((sum, r) => sum + (r.plan?.summary.delete ?? 0), 0),
      totalWarn: results.reduce((sum, r) => sum + (r.plan?.summary.warn ?? 0), 0),
    },
    results,
  };
}

export function formatFleetValidateReport(report: FleetValidateReport): string {
  const lines: string[] = [
    `OrderedBy Fleet Validate — "${report.name}" (${report.manifestPath})`,
    `Summary: ${report.summary.passed}/${report.summary.total} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped`,
    "",
  ];

  for (const r of report.results) {
    const status = r.ok ? "[PASS]" : "[FAIL]";
    lines.push(
      `  ${status} ${r.key}: ${r.blueprintId ?? "(invalid)"} (${r.blueprintPath}) — ${r.errors.length} error(s), ${r.warnings.length} warning(s)`,
    );
    for (const err of r.errors) {
      lines.push(`         x ${err.path}: ${err.message}`);
    }
    for (const warn of r.warnings) {
      lines.push(`         ! ${warn.path}: ${warn.message}`);
    }
  }

  return lines.join("\n");
}

export function formatFleetDoctorReport(report: FleetDoctorReport): string {
  const lines: string[] = [
    `OrderedBy Fleet Doctor — "${report.name}"${report.offline ? " (offline)" : ""}`,
    `Summary: ${report.summary.passed}/${report.summary.total} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped`,
    "",
  ];

  for (const r of report.results) {
    const status = r.ok ? "[PASS]" : "[FAIL]";
    const s = r.report.summary;
    lines.push(
      `  ${status} ${r.key}: ${s.pass} pass, ${s.warn} warn, ${s.fail} fail, ${s.skip} skip`,
    );
    for (const check of r.report.checks) {
      if (check.status === "fail" || check.status === "warn") {
        lines.push(`         [${check.status.toUpperCase()}] ${check.title}: ${check.message}`);
      }
    }
  }

  return lines.join("\n");
}

export function formatFleetPlanReport(report: FleetPlanReport): string {
  const lines: string[] = [
    `OrderedBy Fleet Plan — "${report.name}" (${report.manifestPath})`,
    `Summary: ${report.summary.succeeded}/${report.summary.total} planned, ${report.summary.failed} failed, ${report.summary.skipped} skipped | Total diff: +${report.summary.totalCreate} create, ~${report.summary.totalUpdate} update, -${report.summary.totalDelete} delete, !${report.summary.totalWarn} warnings`,
    "",
  ];

  for (const r of report.results) {
    if (!r.ok || !r.plan) {
      lines.push(`  [FAIL] ${r.key}: ${r.error ?? "Unknown error"}`);
      continue;
    }
    const s = r.plan.summary;
    lines.push(
      `  [OK]   ${r.key} (${r.guildId ?? r.plan.guildId}): +${s.create} create, ~${s.update} update, -${s.delete} delete, =${s.noop} unchanged, !${s.warn} warnings`,
    );
  }

  return lines.join("\n");
}
