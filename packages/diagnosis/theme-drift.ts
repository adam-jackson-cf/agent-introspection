/**
 * PCA-Q / MEWMA drift detection and probe run summaries for Stage 2 theme packets.
 *
 * Parity port of `src/agent_introspection/diagnosis/theme_drift.py`.
 */

import { pcaQMeWmaDetect } from "../core/stats";
import { type SqlRow, asFloat, asInt, compareCodePoint } from "./sql";
import {
  type BucketProbeSummary,
  type ProbeEntrySummary,
  formatProbeEntry,
  probeEffectiveModel,
  resolveDriftOverallStatus,
  strOr,
  summarizeBucketProbes,
} from "./theme-drift-probes";

export {
  type BucketProbeSummary,
  type ProbeEntrySummary,
  formatProbeEntry,
  probeEffectiveModel,
  resolveDriftOverallStatus,
  summarizeBucketProbes,
};

export const DRIFT_FEATURE_NAMES = [
  "mean_duration_seconds",
  "mean_tool_calls",
  "tool_failure_rate",
  "errored_rate",
  "mean_cost_usd",
  "mean_peak_input_tokens",
  "mean_min_cache_rate",
] as const;

export type DriftFeatureName = (typeof DRIFT_FEATURE_NAMES)[number];

export interface SplitDriftWindowsOptions {
  readonly windowMode: string;
  readonly recentDays: number;
  readonly priorDays: number;
  readonly observationDate: string | Date;
}

export interface StratumSeries {
  readonly key: readonly [string, string, string];
  readonly series: [string, number[]][];
}

export interface StratumDriftEntry {
  harness: string;
  model: string;
  effort: string;
  status: string;
  alert: boolean;
  baseline_days: number;
  observed_days: number;
  first_alert_day: string | null;
  dominant_features: DriftFeatureName[];
  n_components: number;
  q_ucl: number | null;
  t2_ucl: number | null;
}

export interface BucketDriftStatus {
  status: string;
  window_mode: string;
  feature_names: DriftFeatureName[];
  strata: StratumDriftEntry[];
  probe_runs: BucketProbeSummary;
}

export interface ComputeBucketDriftOptions {
  readonly windowsMeta: SqlRow;
  readonly observationDate: string | Date;
  readonly probeRows: readonly SqlRow[];
}

const DAY_MS = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseValidIsoDateMs(dayStr: string): number | null {
  const match = ISO_DATE_RE.exec(dayStr);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt.getTime();
}

function normalizeObservationDate(value: string | Date): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value.trim().slice(0, 10);
}

/** Extract a 10-character UTC ISO date string from common row timestamp keys. */
export function rowDay(row: SqlRow): string {
  for (const key of ["date", "start_day", "event_date_utc", "start_ts"]) {
    const raw = row[key];
    if (typeof raw === "string" && raw.length >= 10) return raw.slice(0, 10);
  }
  return "";
}

/** Return true if a task row represents a subagent task. */
export function isSubagentRow(row: SqlRow): boolean {
  const val = row["is_subagent"];
  if (typeof val === "boolean") return val;
  return asInt(val) !== 0;
}

function splitCalendarDriftWindows(
  datedVecs: readonly (readonly [string, readonly number[]])[],
  obsIso: string,
  recentDays: number,
  priorDays: number,
): [number[][], number[][], string[]] {
  const obsMs = parseValidIsoDateMs(obsIso);
  if (obsMs === null) return [[], [], []];
  const recentStartMs = obsMs - (recentDays - 1) * DAY_MS;
  const priorEndMs = recentStartMs - DAY_MS;
  const priorStartMs = priorEndMs - (priorDays - 1) * DAY_MS;
  const baseline: number[][] = [];
  const observed: number[][] = [];
  const obsDays: string[] = [];
  for (const [dayStr, vec] of datedVecs) {
    const dayMs = parseValidIsoDateMs(dayStr);
    if (dayMs === null) continue;
    if (dayMs >= recentStartMs && dayMs <= obsMs) {
      observed.push([...vec]);
      obsDays.push(dayStr);
    } else if (dayMs >= priorStartMs && dayMs <= priorEndMs) {
      baseline.push([...vec]);
    }
  }
  return [baseline, observed, obsDays];
}

/** Partition dated feature vectors into baseline and observed windows. */
export function splitDriftWindows(
  datedVecs: readonly (readonly [string, readonly number[]])[],
  options: SplitDriftWindowsOptions,
): [number[][], number[][], string[]] {
  if (datedVecs.length === 0) return [[], [], []];
  const obsIso = normalizeObservationDate(options.observationDate);
  if (options.windowMode !== "active_days") {
    return splitCalendarDriftWindows(
      datedVecs,
      obsIso,
      options.recentDays,
      options.priorDays,
    );
  }
  const eligible = datedVecs
    .filter(([day]) => day <= obsIso)
    .sort((a, b) => compareCodePoint(a[0], b[0]));
  const recent = eligible.slice(-options.recentDays);
  const before =
    eligible.length > options.recentDays
      ? eligible.slice(0, -options.recentDays)
      : [];
  const prior = before.slice(-options.priorDays);
  return [
    prior.map(([, vec]) => [...vec]),
    recent.map(([, vec]) => [...vec]),
    recent.map(([day]) => day),
  ];
}

function accumulateTaskRow(acc: number[], task: SqlRow): void {
  acc[0] = (acc[0] ?? 0) + 1.0;
  acc[1] = (acc[1] ?? 0) + Math.max(0.0, asFloat(task["duration_seconds"]));
  acc[2] = (acc[2] ?? 0) + Math.max(0.0, asInt(task["tool_calls"]));
  acc[3] = (acc[3] ?? 0) + Math.max(0.0, asInt(task["failed_tool_calls"]));
  acc[4] = (acc[4] ?? 0) + (asInt(task["errored"]) !== 0 ? 1.0 : 0.0);
  acc[5] = (acc[5] ?? 0) + Math.max(0.0, asFloat(task["cost_usd"]));
  acc[6] = (acc[6] ?? 0) + Math.max(0.0, asFloat(task["peak_input_tokens"]));
  acc[7] = (acc[7] ?? 0) + Math.max(0.0, asFloat(task["min_cache_rate"]));
}

function compareTriple(
  a: readonly [string, string, string],
  b: readonly [string, string, string],
): number {
  return (
    compareCodePoint(a[0], b[0]) ||
    compareCodePoint(a[1], b[1]) ||
    compareCodePoint(a[2], b[2])
  );
}

function toDaySeries(
  byDay: ReadonlyMap<string, number[]>,
): [string, number[]][] {
  const series: [string, number[]][] = [];
  for (const day of Array.from(byDay.keys()).sort(compareCodePoint)) {
    const acc = byDay.get(day)!;
    const n = acc[0]!;
    if (n <= 0.0) continue;
    const tools = acc[2]!;
    series.push([
      day,
      [
        acc[1]! / n,
        tools / n,
        tools > 0.0 ? acc[3]! / tools : 0.0,
        acc[4]! / n,
        acc[5]! / n,
        acc[6]! / n,
        acc[7]! / n,
      ],
    ]);
  }
  return series;
}

/** Build per-stratum `(harness, model, effort)` sorted daily 7-feature vectors. */
export function dailyStratumVectors(
  rootTasks: readonly SqlRow[],
): StratumSeries[] {
  const buckets = new Map<
    string,
    { key: readonly [string, string, string]; byDay: Map<string, number[]> }
  >();
  for (const task of rootTasks) {
    const day = rowDay(task);
    if (day.length !== 10) continue;
    const key: readonly [string, string, string] = [
      strOr(task["harness"], "unknown"),
      strOr(task["model"], "unknown"),
      strOr(task["effort"], "default"),
    ];
    const mapKey = JSON.stringify(key);
    let entry = buckets.get(mapKey);
    if (entry === undefined) {
      entry = { key, byDay: new Map<string, number[]>() };
      buckets.set(mapKey, entry);
    }
    let acc = entry.byDay.get(day);
    if (acc === undefined) {
      acc = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
      entry.byDay.set(day, acc);
    }
    accumulateTaskRow(acc, task);
  }
  return Array.from(buckets.values())
    .sort((a, b) => compareTriple(a.key, b.key))
    .map(({ key, byDay }) => ({ key, series: toDaySeries(byDay) }));
}

function buildStratumEntry(
  stratum: StratumSeries,
  splitOpts: SplitDriftWindowsOptions,
): StratumDriftEntry {
  const [hName, mName, effortVal] = stratum.key;
  const [baseVecs, obsVecs, obsDays] = splitDriftWindows(
    stratum.series,
    splitOpts,
  );
  const detection = pcaQMeWmaDetect(baseVecs, obsVecs, { lam: 0.25 });
  const domNames: DriftFeatureName[] = [];
  for (const idx of detection.dominant_feature_indices) {
    if (idx >= 0 && idx < DRIFT_FEATURE_NAMES.length) {
      domNames.push(DRIFT_FEATURE_NAMES[idx]!);
    }
  }
  const firstIdx = detection.first_alert_index;
  const firstDay =
    typeof firstIdx === "number" && firstIdx >= 0 && firstIdx < obsDays.length
      ? obsDays[firstIdx]!
      : null;
  return {
    harness: hName,
    model: mName,
    effort: effortVal,
    status: detection.status,
    alert: Boolean(detection.triggered),
    baseline_days: baseVecs.length,
    observed_days: obsVecs.length,
    first_alert_day: firstDay,
    dominant_features: domNames,
    n_components: detection.n_components,
    q_ucl: detection.q_ucl,
    t2_ucl: detection.t2_ucl,
  };
}

/** Compute per-stratum PCA-Q / MEWMA drift detection and probe summary for one bucket. */
export function computeBucketDriftStatus(
  taskRows: readonly SqlRow[],
  options: ComputeBucketDriftOptions,
): BucketDriftStatus {
  const windowMode = strOr(options.windowsMeta["window_mode"], "calendar");
  const splitOpts: SplitDriftWindowsOptions = {
    windowMode,
    recentDays: asInt(options.windowsMeta["recent_days"], 14),
    priorDays: asInt(options.windowsMeta["prior_days"], 42),
    observationDate: options.observationDate,
  };
  const rootTasks = taskRows.filter((task) => !isSubagentRow(task));
  const strataOut = dailyStratumVectors(rootTasks).map((stratum) =>
    buildStratumEntry(stratum, splitOpts),
  );
  const probeSummary = summarizeBucketProbes(rootTasks, options.probeRows);
  return {
    status: resolveDriftOverallStatus(
      strataOut as unknown as readonly Readonly<Record<string, unknown>>[],
      probeSummary as unknown as Readonly<Record<string, unknown>>,
    ),
    window_mode: windowMode,
    feature_names: [...DRIFT_FEATURE_NAMES],
    strata: strataOut,
    probe_runs: probeSummary,
  };
}
