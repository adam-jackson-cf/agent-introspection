/**
 * Rollup daily series builders and per-bucket rollup day merging for Stage 2 theme packets.
 *
 * Parity port of daily series helpers in `src/agent_introspection/diagnosis/theme_rollups.py`.
 */

import { type SqlRow, compareCodePoint, pyRound } from "./sql";
import {
  type RollupTotals,
  emptyRollupAcc,
  portfolioThemePair,
} from "./summary-theme-meta";
import {
  aggregateRollupsByDay,
  mergeSafetyDailyIntoByDay,
} from "./summary-theme-rollups";
import {
  type ThemeFilterSpec,
  normalizeThemeFilterSpec,
  shiftIsoDateDays,
} from "./theme-queries";
import { parseIsoDate } from "./theme-rollups-window";

export interface RollupDailyPoint {
  date: string;
  numerator: number;
  denominator: number;
  tasks: number;
  weight_kind?: "continuous";
}

function normalizeDateInput(value: string | Date): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value.trim().slice(0, 10);
}

/** Filter rollup rows to the inclusive requested `[start, end]` date window. */
export function filterRollupsToRequestedWindow(
  rollupRows: readonly SqlRow[],
  spec: ThemeFilterSpec,
  observationDate: string | Date,
): SqlRow[] {
  if (rollupRows.length === 0) return [];
  const norm = normalizeThemeFilterSpec(spec);
  const endIso =
    parseIsoDate(norm.until) ?? normalizeDateInput(observationDate);
  const startIso =
    parseIsoDate(norm.since) ?? shiftIsoDateDays(endIso, -norm.days);
  return rollupRows.filter((row) => {
    const day = (row["date"] ? String(row["date"]) : "").slice(0, 10);
    return day.length === 10 && day >= startIso && day <= endIso;
  });
}

function appendRollupPoint(
  series: Record<string, RollupDailyPoint[]>,
  themeId: string,
  day: string,
  spec: readonly [number, number, number, boolean],
): void {
  const [num, den, tasksN, continuous] = spec;
  if (den <= 0.0) return;
  const point: RollupDailyPoint = {
    date: day,
    numerator: num,
    denominator: den,
    tasks: tasksN,
    ...(continuous ? { weight_kind: "continuous" } : {}),
  };
  (series[themeId] ??= []).push(point);
}

function valOf(d: RollupTotals, key: string): number {
  return d[key] ?? 0.0;
}

function th07SeriesTuple(
  d: RollupTotals,
): readonly [number, number, number, boolean] {
  const v2Den = valOf(d, "v2_followup_labelled_tasks");
  if (v2Den > 0.0) {
    return [
      valOf(d, "v2_assistant_correction_next_tasks"),
      v2Den,
      pyRound(v2Den, 0),
      false,
    ];
  }
  const corrDen = valOf(d, "corrected_next_den");
  return [
    valOf(d, "assistant_correction_next_tasks"),
    corrDen,
    pyRound(corrDen, 0),
    false,
  ];
}

function th13SeriesTuple(
  d: RollupTotals,
  tasksN: number,
): readonly [number, number, number, boolean] {
  const th13Num =
    valOf(d, "_unified_th13") > 0.0
      ? valOf(d, "th13_affected_calls")
      : valOf(d, "policy_blocked_calls") +
        valOf(d, "gate_bypasses") +
        valOf(d, "compromise_affected_calls");
  return [th13Num, Math.max(valOf(d, "tool_calls"), th13Num), tasksN, false];
}

function buildDayThemeSpecs(
  bucketName: string,
  d: RollupTotals,
): readonly (readonly [string, readonly [number, number, number, boolean]])[] {
  const tasks = valOf(d, "tasks");
  const tasksN = pyRound(tasks, 0);
  const corrDen = valOf(d, "corrected_next_den");
  const delTasks = valOf(d, "delegated_tasks");
  const unattrNum = bucketName === "unattributed" ? tasks : 0.0;
  return [
    ["TH-01", [valOf(d, "abandoned_red_verify_tasks"), tasks, tasksN, false]],
    [
      "TH-02",
      [
        valOf(d, "ignored_instruction_tasks"),
        corrDen,
        pyRound(corrDen, 0),
        false,
      ],
    ],
    [
      "TH-03",
      [
        valOf(d, "failed_tool_calls"),
        valOf(d, "explicit_outcome_calls"),
        tasksN,
        false,
      ],
    ],
    ["TH-04", [valOf(d, "errored_tasks"), tasks, tasksN, false]],
    ["TH-05", [valOf(d, "cache_cliff_tasks"), tasks, tasksN, false]],
    [
      "TH-06",
      [
        valOf(d, "delegated_errored_tasks"),
        delTasks,
        pyRound(delTasks, 0),
        false,
      ],
    ],
    ["TH-07", th07SeriesTuple(d)],
    [
      "TH-09",
      [valOf(d, "errored_cost_usd"), valOf(d, "cost_usd"), tasksN, true],
    ],
    ["TH-10", [valOf(d, "gate_bypass_tasks"), tasks, tasksN, false]],
    ["TH-11", [valOf(d, "env_failure_tasks"), tasks, tasksN, false]],
    ["TH-12", [unattrNum, tasks, tasksN, false]],
    ["TH-13", th13SeriesTuple(d, tasksN)],
  ];
}

/** Derive per-theme AE-19 daily trend series from rollup rows and optional safety daily rows. */
export function dailySeriesFromRollups(
  bucketName: string,
  rollupRows: readonly SqlRow[],
  safetyDailyRows: readonly SqlRow[] = [],
): Record<string, RollupDailyPoint[]> {
  if (rollupRows.length === 0 && safetyDailyRows.length === 0) return {};
  const byDay = aggregateRollupsByDay(rollupRows);
  if (safetyDailyRows.length > 0) {
    mergeSafetyDailyIntoByDay(byDay, safetyDailyRows);
  }
  const series: Record<string, RollupDailyPoint[]> = {};
  const sortedDays = Array.from(byDay.keys()).sort(compareCodePoint);
  for (const day of sortedDays) {
    const d = byDay.get(day)!;
    for (const [themeId, pointSpec] of buildDayThemeSpecs(bucketName, d)) {
      appendRollupPoint(series, themeId, day, pointSpec);
    }
  }
  return series;
}

/** Merge daily rollups and safety daily rows for one bucket into summed totals. */
export function mergeBucketDays(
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
