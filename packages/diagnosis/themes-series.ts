/**
 * Daily metric series derivation for AE-19 trend gating across TH-01..TH-13.
 *
 * Parity port of `_derive_daily_points` and task metric extractors in
 * `src/agent_introspection/diagnosis/themes.py`.
 */

import type { TrendDailyPoint } from "../core/trends";
import {
  asBool,
  asInt,
  asStr,
  compareStrings,
  envFailureCalls,
  faultWindowComplete,
  isAssistantCorrection,
  isDelegatingTask,
  num,
  parseIsoUtc,
  resolveFaultCutoff,
  roundTo,
  splitTelemetryCoverage,
  type BucketData,
  type RowRecord,
} from "./theme-builders-core";
import type { ThemeSpec } from "./themes-registry";
import {
  addTh13SafetyDailyToByDay,
  addTh13SafetyEventsToByDay,
  ensureDaySlot,
  type DaySlotMap,
} from "./themes-series-th13";

const DAY_KEYS = [
  "date",
  "start_day",
  "event_date_utc",
  "start_ts",
  "commit_ts",
] as const;

export function taskDay(row: RowRecord): string {
  for (const key of DAY_KEYS) {
    const val = row[key];
    if (typeof val === "string" && val.length >= 10) {
      return val.slice(0, 10);
    }
  }
  return "unknown";
}

function th06MetricPair(task: RowRecord): [number, number] {
  if (asBool(task["is_subagent"]) || !isDelegatingTask(task)) {
    return [0.0, 0.0];
  }
  return [asBool(task["errored"]) ? 1.0 : 0.0, 1.0];
}

function th02MetricPair(task: RowRecord): [number, number] {
  if (task["corrected_next"] === null || task["corrected_next"] === undefined) {
    return [0.0, 0.0];
  }
  return [
    asStr(task["correction_kind_next"], "") === "ignored_instruction"
      ? 1.0
      : 0.0,
    1.0,
  ];
}

function th03MetricPair(task: RowRecord): [number, number] {
  const failed = Math.max(0, asInt(task["failed_tool_calls"]));
  const measuredCalls =
    task["explicit_outcome_calls"] !== null &&
    task["explicit_outcome_calls"] !== undefined
      ? Math.max(0, asInt(task["explicit_outcome_calls"]))
      : Math.max(
          0,
          asInt(task["tool_calls"]) - asInt(task["unknown_outcome_calls"]),
        );
  if (measuredCalls <= 0) return [0.0, 0.0];
  return [Math.min(failed, measuredCalls), measuredCalls];
}

function th07MetricPair(task: RowRecord): [number, number] {
  if (
    asBool(task["is_subagent"]) ||
    task["corrected_next"] === null ||
    task["corrected_next"] === undefined
  ) {
    return [0.0, 0.0];
  }
  return [isAssistantCorrection(task) ? 1.0 : 0.0, 1.0];
}

function th09MetricPair(task: RowRecord): [number, number] {
  const cost = Math.max(0.0, num(task["cost_usd"]));
  return [
    asBool(task["errored"]) ? cost : 0.0,
    cost > 0 ? Math.max(cost, 1e-6) : 0.0,
  ];
}

type MetricPairFn = (task: RowRecord) => [number, number];

const TASK_METRIC_EXTRACTORS: Readonly<Record<string, MetricPairFn>> = {
  "TH-01": (t) => [asInt(t["abandoned_red_verify"]), 1.0],
  "TH-02": th02MetricPair,
  "TH-03": th03MetricPair,
  "TH-04": (t) =>
    asBool(t["is_subagent"]) ? [0.0, 0.0] : [asInt(t["errored"]), 1.0],
  "TH-05": (t) =>
    asBool(t["is_subagent"]) ? [0.0, 0.0] : [asInt(t["cache_cliff"]), 1.0],
  "TH-06": th06MetricPair,
  "TH-07": th07MetricPair,
  "TH-09": th09MetricPair,
  "TH-10": (t) => [asInt(t["gate_bypasses"]) > 0 ? 1.0 : 0.0, 1.0],
  "TH-11": (t) => [envFailureCalls(t) > 0 ? 1.0 : 0.0, 1.0],
  "TH-12": (t) => [
    asStr(t["project_bucket"], "") === "unattributed" ? 1.0 : 0.0,
    1.0,
  ],
  "TH-13": (t) => [
    asInt(t["policy_blocked_calls"]) + asInt(t["gate_bypasses"]),
    Math.max(0, asInt(t["tool_calls"])),
  ],
};

function th08DailyPoints(bucket: BucketData): TrendDailyPoint[] {
  if (!bucket.fault_telemetry_available) return [];
  const cutoffIso = resolveFaultCutoff(bucket);
  const cutoffEpoch = cutoffIso ? parseIsoUtc(cutoffIso) : null;
  const byDay: DaySlotMap = new Map();
  const [measured] = splitTelemetryCoverage(bucket);
  for (const row of measured) {
    if (!faultWindowComplete(row, cutoffEpoch, 7)) continue;
    const day = taskDay(row);
    if (day === "unknown") continue;
    const vals = ensureDaySlot(byDay, day);
    vals[0] += asBool(row["fault_7d"]) ? 1.0 : 0.0;
    vals[1] += 1.0;
    vals[2] += 1.0;
  }
  return [...byDay.entries()]
    .sort((a, b) => compareStrings(a[0], b[0]))
    .map(([date, vals]) => ({
      date,
      numerator: vals[0],
      denominator: vals[1],
      tasks: roundTo(vals[2], 0),
    }));
}

function resolveProvidedSeries(
  spec: ThemeSpec,
  bucket: BucketData,
): TrendDailyPoint[] | null {
  const byId = bucket.daily_series[spec.theme_id];
  const byMetric = bucket.daily_series[spec.primary_metric];
  const provided = byId && byId.length > 0 ? byId : byMetric;
  if (!provided || provided.length === 0) return null;
  return provided.map((point) =>
    spec.weight_kind === "continuous"
      ? ({ weight_kind: "continuous", ...point } as unknown as TrendDailyPoint)
      : ({ ...point } as unknown as TrendDailyPoint),
  );
}

function attachTh13DailyEvents(byDay: DaySlotMap, bucket: BucketData): void {
  if (bucket.safety_daily_rows.length > 0) {
    addTh13SafetyDailyToByDay(byDay, bucket.safety_daily_rows);
  } else if (bucket.safety_events.length > 0) {
    addTh13SafetyEventsToByDay(
      byDay,
      bucket.safety_events,
      bucket.tasks,
      taskDay,
    );
  }
}

function formatDailyPoint(
  date: string,
  vals: readonly [number, number, number],
  isContinuous: boolean,
): TrendDailyPoint {
  const point: TrendDailyPoint = {
    date,
    numerator: vals[0],
    denominator: vals[1],
    tasks: roundTo(vals[2], 0),
  };
  if (isContinuous) point.weight_kind = "continuous";
  return point;
}

/** Derive daily AE-19 trend points for one `(spec, bucket)`. */
export function deriveDailyPoints(
  spec: ThemeSpec,
  bucket: BucketData,
): TrendDailyPoint[] {
  const provided = resolveProvidedSeries(spec, bucket);
  if (provided) return provided;
  if (spec.theme_id === "TH-08") return th08DailyPoints(bucket);
  const extractor = TASK_METRIC_EXTRACTORS[spec.theme_id]!;
  const byDay: DaySlotMap = new Map();
  for (const task of bucket.tasks) {
    const day = taskDay(task);
    if (day === "unknown") continue;
    const [numerator, denominator] = extractor(task);
    if (denominator <= 0.0) continue;
    const vals = ensureDaySlot(byDay, day);
    vals[0] += numerator;
    vals[1] += denominator;
    vals[2] += 1.0;
  }
  if (spec.theme_id === "TH-13") attachTh13DailyEvents(byDay, bucket);
  const isContinuous = spec.weight_kind === "continuous";
  return [...byDay.entries()]
    .sort((a, b) => compareStrings(a[0], b[0]))
    .map(([date, vals]) => formatDailyPoint(date, vals, isContinuous));
}
