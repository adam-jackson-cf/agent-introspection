/**
 * ClickHouse-backed spool, hook-freshness, and harness-attribution diagnostics
 * for doctor.
 * Ported from `src/agent_introspection/host/doctor_pipeline.py`.
 */

import type { SqlRunner } from "../core/clickhouse";
import { DATABASE, loadRegistry } from "../facts/registry";
import { check, cliCommand, type Check } from "./doctor-harness";
import { errorTypeName } from "./doctor-harness-types";
import {
  hookFreshnessCheck,
  type HookProducerEntry,
} from "./doctor-pipeline-hooks";
import {
  ATTRIBUTION_MIN_TASKS_24H,
  ATTRIBUTION_MIN_TASKS_7D,
  ATTRIBUTION_WARN_RATIO,
  ATTRIBUTION_WINDOW_DAYS,
  fleetSpoolFindings,
  fleetSpoolSummary,
  HOOK_FRESHNESS_WINDOW_DAYS,
  HOOK_OUTAGE_LAG_SECONDS,
  isLegacyCliVersion,
  isPipelineQueryError,
  parseJsonRows,
  SPOOL_GAP_FLOOR,
  SPOOL_GAP_FRACTION,
  toOptionalInt,
  type FleetSpoolSummary,
  type SpoolHostEntry,
} from "./doctor-pipeline-spool";
import { loadProfiles } from "./profiles";

export {
  ATTRIBUTION_MIN_TASKS_24H,
  ATTRIBUTION_MIN_TASKS_7D,
  ATTRIBUTION_WARN_RATIO,
  ATTRIBUTION_WINDOW_DAYS,
  HOOK_FRESHNESS_WINDOW_DAYS,
  HOOK_OUTAGE_LAG_SECONDS,
  SPOOL_GAP_FLOOR,
  SPOOL_GAP_FRACTION,
  fleetSpoolFindings,
  fleetSpoolSummary,
  hookFreshnessCheck,
  isLegacyCliVersion,
  type FleetSpoolSummary,
  type HookProducerEntry,
  type SpoolHostEntry,
};

export interface HarnessAttributionEntry {
  readonly harness: string;
  readonly profile: string;
  readonly tasks_24h: number;
  readonly unattributed_24h: number;
  readonly unattributed_ratio_24h: number;
  readonly tasks_7d: number;
  readonly unattributed_7d: number;
  readonly unattributed_ratio_7d: number;
  readonly drop_24h: boolean;
  readonly drop_7d: boolean;
  readonly drop: boolean;
}

function harnessProfileMap(): Map<string, string> {
  const registry = loadRegistry();
  const known = loadProfiles(registry);
  const map = new Map<string, string>();
  for (const profile of known) {
    for (const alias of [
      ...profile.registryKeys,
      ...profile.serviceNames,
      profile.key,
    ]) {
      map.set(alias, profile.key);
    }
  }
  return map;
}

function intField(row: Readonly<Record<string, unknown>>, key: string): number {
  return toOptionalInt(row[key]) ?? 0;
}

function unattributedRatio(unattributed: number, total: number): number {
  return total > 0 ? unattributed / total : 0;
}

function evaluateHarnessAttribution(
  row: Readonly<Record<string, unknown>>,
  profileMap: ReadonlyMap<string, string>,
): HarnessAttributionEntry | null {
  const harness = String(row["harness"] ?? "").trim();
  if (!harness) return null;
  const tasks24h = intField(row, "tasks_24h");
  const unattributed24h = intField(row, "unattributed_24h");
  const tasks7d = intField(row, "tasks_7d");
  const unattributed7d = intField(row, "unattributed_7d");
  const ratio24h = unattributedRatio(unattributed24h, tasks24h);
  const ratio7d = unattributedRatio(unattributed7d, tasks7d);
  const drop24h =
    tasks24h >= ATTRIBUTION_MIN_TASKS_24H && ratio24h >= ATTRIBUTION_WARN_RATIO;
  const drop7d =
    tasks7d >= ATTRIBUTION_MIN_TASKS_7D && ratio7d >= ATTRIBUTION_WARN_RATIO;
  return {
    harness,
    profile: profileMap.get(harness) ?? "",
    tasks_24h: tasks24h,
    unattributed_24h: unattributed24h,
    unattributed_ratio_24h: Math.round(ratio24h * 10000) / 10000,
    tasks_7d: tasks7d,
    unattributed_7d: unattributed7d,
    unattributed_ratio_7d: Math.round(ratio7d * 10000) / 10000,
    drop_24h: drop24h,
    drop_7d: drop7d,
    drop: drop24h || drop7d,
  };
}

function formatAttributionDrop(entry: HarnessAttributionEntry): string {
  const pct7d = (entry.unattributed_ratio_7d * 100).toFixed(1);
  const pct24h = (entry.unattributed_ratio_24h * 100).toFixed(1);
  if (entry.drop_7d && entry.drop_24h) {
    return (
      `${entry.harness}: ${entry.unattributed_7d}/${entry.tasks_7d} (${pct7d}%) unattributed in ` +
      `${ATTRIBUTION_WINDOW_DAYS}d (${entry.unattributed_24h}/${entry.tasks_24h}, ${pct24h}% in 24h)`
    );
  }
  if (entry.drop_7d) {
    return (
      `${entry.harness}: ${entry.unattributed_7d}/${entry.tasks_7d} (${pct7d}%) unattributed in ` +
      `${ATTRIBUTION_WINDOW_DAYS}d`
    );
  }
  return (
    `${entry.harness}: ${entry.unattributed_24h}/${entry.tasks_24h} (${pct24h}%) unattributed in 24h ` +
    `(${entry.unattributed_7d}/${entry.tasks_7d}, ${pct7d}% in ${ATTRIBUTION_WINDOW_DAYS}d)`
  );
}

function dedupeStrings(items: readonly string[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

function attributionFix(
  drops: readonly HarnessAttributionEntry[],
  configPath?: string | null,
): string {
  const affectedProfiles = dedupeStrings(
    drops.map((entry) => entry.profile).filter(Boolean),
  );
  const base = "verify hook/plugin workdir emission and session attribution";
  if (affectedProfiles.length === 0) return base;
  const reconfigure = affectedProfiles
    .map((key) => `\`${cliCommand(`harness configure ${key}`, configPath)}\``)
    .join(" and ");
  return `${base}, and rerun ${reconfigure}`;
}

/** Check per-harness root task project attribution in `task_diagnostics_snapshot`. */
export async function harnessAttributionCheck(
  run: SqlRunner,
  options?: { readonly configPath?: string | null | undefined },
): Promise<Check> {
  const sql =
    "SELECT toString(harness) AS harness, " +
    "countIf(start_ts > now() - INTERVAL 1 DAY) AS tasks_24h, " +
    "countIf(start_ts > now() - INTERVAL 1 DAY " +
    "AND (bucket_class = 'unattributed' OR project_bucket = 'unattributed')) " +
    "AS unattributed_24h, " +
    "count() AS tasks_7d, " +
    "countIf(bucket_class = 'unattributed' OR project_bucket = 'unattributed') " +
    "AS unattributed_7d " +
    `FROM ${DATABASE}.task_diagnostics_snapshot FINAL ` +
    `WHERE start_ts > now() - INTERVAL ${ATTRIBUTION_WINDOW_DAYS} DAY ` +
    "AND is_subagent = 0 AND harness != '' " +
    "GROUP BY harness ORDER BY harness FORMAT JSONEachRow";
  let rows: Record<string, unknown>[];
  try {
    rows = parseJsonRows(await run(sql));
  } catch (error) {
    if (isPipelineQueryError(error)) {
      return check(
        "harness_attribution",
        "info",
        `not checked: ${errorTypeName(error)}`,
      );
    }
    throw error;
  }
  const profileMap = harnessProfileMap();
  const evaluated = rows
    .map((row) => evaluateHarnessAttribution(row, profileMap))
    .filter((entry): entry is HarnessAttributionEntry => entry !== null);
  const drops = evaluated.filter((entry) => entry.drop);
  if (drops.length > 0) {
    const reasons = drops.map(formatAttributionDrop).join("; ");
    return check(
      "harness_attribution",
      "warn",
      `harness attribution drop: ${reasons}`,
      attributionFix(drops, options?.configPath),
      { drops, harnesses: evaluated },
    );
  }
  if (evaluated.length > 0) {
    const names = evaluated.map((entry) => entry.harness).join(", ");
    return check(
      "harness_attribution",
      "pass",
      `root task attribution healthy across ${names}`,
      "",
      { harnesses: evaluated },
    );
  }
  return check(
    "harness_attribution",
    "pass",
    `no root tasks in task_diagnostics_snapshot in the last ${ATTRIBUTION_WINDOW_DAYS} days`,
    "",
    { harnesses: evaluated },
  );
}

/** Run ClickHouse-backed pipeline health checks (hook freshness and harness attribution). */
export async function pipelineHealthChecks(
  run: SqlRunner | null,
  options?: {
    readonly noRun?: string | undefined;
    readonly configPath?: string | null | undefined;
  },
): Promise<Check[]> {
  if (run === null) {
    const reason = options?.noRun ?? "";
    return [
      check("hook_freshness", "info", `not checked: ${reason}`),
      check("harness_attribution", "info", `not checked: ${reason}`),
    ];
  }
  return [
    await hookFreshnessCheck(run, { configPath: options?.configPath }),
    await harnessAttributionCheck(run, { configPath: options?.configPath }),
  ];
}
