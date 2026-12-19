/**
 * Attribution-completeness caveat checks for CLI diagnosis views.
 *
 * Parity port of `src/agent_introspection/diagnosis/attribution_guard.py`.
 */

import { type SqlRunner } from "../core/clickhouse";
import {
  type SqlRow,
  asInt,
  harnessClause,
  roundHalfEven,
  queryRows,
  validateDb,
} from "./sql";

export const HARNESS_UNATTRIBUTED_WARN_RATIO = 0.5;
export const HARNESS_MIN_TASKS = 10;
export const OVERALL_UNATTRIBUTED_WARN_RATIO = 0.25;
export const OVERALL_MIN_TASKS = 20;

const REMEDIATION =
  "Inspect `agent-introspection doctor` and hook/plugin `workdir` capture, " +
  "or re-run with `--include-unattributed`.";

export interface AffectedHarness {
  readonly harness: string;
  readonly unattributed_tasks: number;
  readonly total_tasks: number;
  readonly unattributed_share_pct: number;
}

export interface HarnessAttributionCaveat {
  readonly code: "harness_attribution_drop";
  readonly severity: "warning";
  readonly message: string;
  readonly affected_harnesses: AffectedHarness[];
}

export interface OverallAttributionCaveat {
  readonly code: "high_unattributed_share";
  readonly severity: "warning";
  readonly message: string;
  readonly unattributed_tasks: number;
  readonly total_tasks: number;
  readonly unattributed_share_pct: number;
}

export type AttributionCaveat =
  HarnessAttributionCaveat | OverallAttributionCaveat;

export interface AttributionCaveatsOptions {
  readonly database: string;
  readonly days: number;
  readonly harness?: string | undefined;
  readonly includeUnattributed?: boolean | undefined;
  readonly includeAllClasses?: boolean | undefined;
  readonly bucket?: string | undefined;
}

export function attributionSql(
  database: string,
  spanDays: number,
  harness: string,
): string {
  return (
    "SELECT\n" +
    "    r.harness AS harness,\n" +
    "    sum(r.tasks) AS tasks,\n" +
    "    sumIf(r.tasks, r.bucket_class = 'unattributed' " +
    "OR r.project_bucket = 'unattributed') AS unattributed_tasks\n" +
    `FROM ${database}.daily_anchor_rollups AS r FINAL\n` +
    `WHERE r.date >= toDate(now(), 'UTC') - INTERVAL ${spanDays - 1} DAY\n` +
    `  AND ${harnessClause(harness, database, "r.")}\n` +
    "  AND r.harness != ''\n" +
    "GROUP BY r.harness\n" +
    "ORDER BY unattributed_tasks DESC, tasks DESC, harness ASC\n" +
    "FORMAT JSONEachRow\n"
  );
}

interface ParsedAttributionSummary {
  readonly affected: AffectedHarness[];
  readonly totalTasks: number;
  readonly unattributedTotal: number;
}

function summarizeAttributionRows(
  rows: readonly SqlRow[],
): ParsedAttributionSummary {
  const affected: AffectedHarness[] = [];
  let totalTasks = 0;
  let unattributedTotal = 0;
  for (const row of rows) {
    if (!Object.hasOwn(row, "unattributed_tasks")) {
      continue;
    }
    const rawHarness = row["harness"];
    const hName = (rawHarness ? String(rawHarness) : "").trim();
    const tasks = asInt(row["tasks"]);
    if (!hName || tasks <= 0) {
      continue;
    }
    const unattr = Math.max(
      0,
      Math.min(asInt(row["unattributed_tasks"]), tasks),
    );
    totalTasks += tasks;
    unattributedTotal += unattr;
    const ratio = unattr / tasks;
    if (
      tasks >= HARNESS_MIN_TASKS &&
      ratio >= HARNESS_UNATTRIBUTED_WARN_RATIO
    ) {
      affected.push({
        harness: hName,
        unattributed_tasks: unattr,
        total_tasks: tasks,
        unattributed_share_pct: roundHalfEven(100.0 * ratio, 1),
      });
    }
  }
  return { affected, totalTasks, unattributedTotal };
}

export function evaluateAttributionRows(
  rows: readonly SqlRow[],
  span: number,
): AttributionCaveat[] {
  const { affected, totalTasks, unattributedTotal } =
    summarizeAttributionRows(rows);
  const caveats: AttributionCaveat[] = [];
  if (affected.length > 0) {
    const summary = affected
      .map(
        (item) =>
          `${item.harness} (${item.unattributed_tasks}/${item.total_tasks}, ` +
          `${item.unattributed_share_pct.toFixed(1)}%)`,
      )
      .join(", ");
    caveats.push({
      code: "harness_attribution_drop",
      severity: "warning",
      message:
        `Attribution drop in the last ${span}d: ${summary} tasks are unattributed ` +
        `and excluded from default attributed views. ${REMEDIATION}`,
      affected_harnesses: affected,
    });
  }
  if (totalTasks >= OVERALL_MIN_TASKS) {
    const overallRatio = unattributedTotal / totalTasks;
    if (overallRatio >= OVERALL_UNATTRIBUTED_WARN_RATIO) {
      const sharePct = roundHalfEven(100.0 * overallRatio, 1);
      caveats.push({
        code: "high_unattributed_share",
        severity: "warning",
        message:
          `${unattributedTotal}/${totalTasks} tasks (${sharePct.toFixed(1)}%) in the ` +
          `last ${span}d are unattributed and excluded from default attributed views. ` +
          REMEDIATION,
        unattributed_tasks: unattributedTotal,
        total_tasks: totalTasks,
        unattributed_share_pct: sharePct,
      });
    }
  }
  return caveats;
}

/** Warn when recent unattributed task volume indicates broken attribution hidden by defaults. */
export async function attributionCompletenessCaveats(
  run: SqlRunner,
  options: AttributionCaveatsOptions,
): Promise<AttributionCaveat[]> {
  if (
    options.includeUnattributed ||
    options.includeAllClasses ||
    options.bucket === "unattributed"
  ) {
    return [];
  }
  let rows: SqlRow[];
  let span: number;
  try {
    const db = validateDb(options.database);
    span = Math.min(Math.max(1, Math.trunc(options.days)), 30);
    rows = await queryRows(
      run,
      attributionSql(db, span, options.harness ?? ""),
    );
  } catch (err) {
    if (err instanceof Error) {
      return [];
    }
    throw err;
  }
  return evaluateAttributionRows(rows, span);
}
