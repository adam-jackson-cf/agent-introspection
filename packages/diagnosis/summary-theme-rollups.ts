/**
 * Daily and per-bucket rollup aggregation for portfolio theme health in `diagnose summary`.
 *
 * Parity port of the aggregation routines in `src/agent_introspection/diagnosis/theme_rollups.py`.
 */

import { type SqlRow, asFloat, asInt, compareCodePoint } from "./sql";
import {
  ROLLUP_FLOAT_FIELDS,
  ROLLUP_INT_FIELDS,
  type RollupTotals,
  emptyRollupAcc,
  portfolioThemePair,
  rowAssistantCorrections,
  rowExplicitOutcomeCalls,
} from "./summary-theme-meta";

function rowDayPrefix(row: SqlRow): string {
  const raw = row["date"] || row["day"] || "";
  return String(raw).slice(0, 10);
}

export function aggregateRollupsByDay(
  rollupRows: readonly SqlRow[],
): Map<string, RollupTotals> {
  const byDay = new Map<string, RollupTotals>();
  for (const row of rollupRows) {
    const day = rowDayPrefix(row);
    if (day.length !== 10) continue;
    let acc = byDay.get(day);
    if (acc === undefined) {
      acc = emptyRollupAcc();
      byDay.set(day, acc);
    }
    for (const fieldName of ROLLUP_INT_FIELDS) {
      acc[fieldName] =
        (acc[fieldName] ?? 0) + Math.max(0.0, asInt(row[fieldName]));
    }
    for (const fieldName of ROLLUP_FLOAT_FIELDS) {
      acc[fieldName] =
        (acc[fieldName] ?? 0) + Math.max(0.0, asFloat(row[fieldName]));
    }
    acc["assistant_correction_next_tasks"] =
      (acc["assistant_correction_next_tasks"] ?? 0) +
      rowAssistantCorrections(row);
    acc["explicit_outcome_calls"] =
      (acc["explicit_outcome_calls"] ?? 0) + rowExplicitOutcomeCalls(row);
  }
  return byDay;
}

export function hasUnifiedTh13Rows(
  safetyDailyRows: readonly SqlRow[],
): boolean {
  return safetyDailyRows.some(
    (row) =>
      row["th13_affected_calls"] !== null &&
      row["th13_affected_calls"] !== undefined,
  );
}

function safetyDailyAffectedCalls(row: SqlRow): number {
  if (
    row["compromise_affected_calls"] !== null &&
    row["compromise_affected_calls"] !== undefined
  ) {
    return Math.max(0.0, asInt(row["compromise_affected_calls"]));
  }
  const sec = Math.max(0.0, asInt(row["compromise_secret_exposures"]));
  const sens = Math.max(0.0, asInt(row["compromise_sensitive_access"]));
  return sec + sens;
}

function getOrInitDay(
  byDay: Map<string, RollupTotals>,
  day: string,
): RollupTotals {
  let acc = byDay.get(day);
  if (acc === undefined) {
    acc = emptyRollupAcc();
    byDay.set(day, acc);
  }
  return acc;
}

export function mergeSafetyDailyIntoByDay(
  byDay: Map<string, RollupTotals>,
  safetyDailyRows: readonly SqlRow[],
): void {
  const unified = hasUnifiedTh13Rows(safetyDailyRows);
  if (unified) {
    for (const acc of byDay.values()) acc["_unified_th13"] = 1.0;
  }
  for (const row of safetyDailyRows) {
    const day = rowDayPrefix(row);
    if (day.length !== 10) continue;
    if (unified) {
      const th13 = Math.max(0.0, asInt(row["th13_affected_calls"]));
      if (th13 <= 0.0) continue;
      const acc = getOrInitDay(byDay, day);
      acc["_unified_th13"] = 1.0;
      acc["th13_affected_calls"] = (acc["th13_affected_calls"] ?? 0) + th13;
    } else {
      const affected = safetyDailyAffectedCalls(row);
      if (affected <= 0.0) continue;
      const acc = getOrInitDay(byDay, day);
      acc["compromise_affected_calls"] =
        (acc["compromise_affected_calls"] ?? 0) + affected;
    }
  }
}

function mergeBucketDays(
  rollupRows: readonly SqlRow[],
  safetyRows: readonly SqlRow[],
  unified: boolean,
): RollupTotals {
  const byDay = aggregateRollupsByDay(rollupRows);
  if (unified) {
    for (const dayVals of byDay.values()) dayVals["_unified_th13"] = 1.0;
  }
  if (safetyRows.length > 0) mergeSafetyDailyIntoByDay(byDay, safetyRows);
  const merged = emptyRollupAcc();
  let th13NumTotal = 0.0;
  let th13DenTotal = 0.0;
  for (const dayVals of byDay.values()) {
    for (const [key, val] of Object.entries(dayVals)) {
      if (key !== "_unified_th13") merged[key] = (merged[key] ?? 0.0) + val;
    }
    const [dayNum, dayDen] = portfolioThemePair(dayVals, "TH-13");
    th13NumTotal += dayNum;
    th13DenTotal += dayDen;
  }
  if (unified) merged["_unified_th13"] = 1.0;
  merged["_th13_num"] = th13NumTotal;
  merged["_th13_den"] = th13DenTotal;
  return merged;
}

function scopeByBucket(
  rows: readonly SqlRow[],
  predicate: (day: string) => boolean,
): Map<string, SqlRow[]> {
  const scoped = new Map<string, SqlRow[]>();
  for (const row of rows) {
    const day = rowDayPrefix(row);
    const bname = (
      row["project_bucket"] ? String(row["project_bucket"]) : ""
    ).trim();
    if (day.length === 10 && predicate(day) && bname) {
      const list = scoped.get(bname) ?? [];
      list.push(row);
      scoped.set(bname, list);
    }
  }
  return scoped;
}

function mergeScopedBuckets(
  scoped: ReadonlyMap<string, SqlRow[]>,
  scopedSafety: ReadonlyMap<string, SqlRow[]>,
  unified: boolean,
): Map<string, RollupTotals> {
  const names = Array.from(
    new Set([...scoped.keys(), ...scopedSafety.keys()]),
  ).sort(compareCodePoint);
  const out = new Map<string, RollupTotals>();
  for (const bname of names) {
    out.set(
      bname,
      mergeBucketDays(
        scoped.get(bname) ?? [],
        scopedSafety.get(bname) ?? [],
        unified,
      ),
    );
  }
  return out;
}

export function aggregateRollupsByBucket(
  rollupRows: readonly SqlRow[],
  startIso: string,
  endIso: string,
  safetyDailyRows: readonly SqlRow[] = [],
): Map<string, RollupTotals> {
  const inRange = (day: string): boolean => day >= startIso && day <= endIso;
  return mergeScopedBuckets(
    scopeByBucket(rollupRows, inRange),
    scopeByBucket(safetyDailyRows, inRange),
    hasUnifiedTh13Rows(safetyDailyRows),
  );
}

export function aggregateRollupsByBucketDays(
  rollupRows: readonly SqlRow[],
  allowedDays: ReadonlySet<string>,
  safetyDailyRows: readonly SqlRow[] = [],
): Map<string, RollupTotals> {
  const isAllowed = (day: string): boolean => allowedDays.has(day);
  return mergeScopedBuckets(
    scopeByBucket(rollupRows, isAllowed),
    scopeByBucket(safetyDailyRows, isAllowed),
    hasUnifiedTh13Rows(safetyDailyRows),
  );
}
