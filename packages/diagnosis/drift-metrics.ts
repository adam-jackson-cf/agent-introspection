/**
 * Univariate metrics, control-chart evaluation, and status classification for `diagnose drift`.
 *
 * Parity port of the univariate calculators in `src/agent_introspection/diagnosis/drift.py`.
 */

import {
  MIN_RATE_N,
  type MixMedianStratum,
  type MixRateStratum,
  baselineStats,
  cusumDetect,
  ewmaDetect,
  mixAdjustedMedian,
  mixAdjustedRate,
  rateComparison,
} from "../core/stats";
import {
  DAILY_CONTROL_SPECS,
  DRIFT_MEDIAN_SPECS,
  DRIFT_RATE_SPECS,
  type DriftControlChart,
  type DriftHits,
  type DriftMetricsSections,
  type DriftSignal,
  SIGNIFICANT_WATCH_METRICS,
  type ScalarDelta,
  type TaskTypeWindowMap,
  type WindowRowMap,
} from "./drift-specs";
import { roundOpt } from "./filters";
import {
  type SqlRow,
  asInt,
  asOptFloat,
  compareCodePoint,
  roundHalfEven,
} from "./sql";

export * from "./drift-specs";

export function buildRateStrata(
  byTaskType: TaskTypeWindowMap,
  nKey: string,
  denKey: string,
): readonly [MixRateStratum[], readonly [number, number, number, number]] {
  const strata: MixRateStratum[] = [];
  let totRn = 0;
  let totRd = 0;
  let totBn = 0;
  let totBd = 0;
  const taskTypes = Array.from(byTaskType.keys()).sort(compareCodePoint);
  for (const taskType of taskTypes) {
    const windows = byTaskType.get(taskType)!;
    const rec = windows["recent"] ?? {};
    const base = windows["baseline"] ?? {};
    const rn = asInt(rec[nKey]);
    const rd = asInt(rec[denKey]);
    const bn = asInt(base[nKey]);
    const bd = asInt(base[denKey]);
    totRn += rn;
    totRd += rd;
    totBn += bn;
    totBd += bd;
    strata.push({
      task_type: taskType,
      recent_n: rn,
      recent_den: rd,
      base_n: bn,
      base_den: bd,
    });
  }
  return [strata, [totRn, totRd, totBn, totBd]];
}

export function buildMedianStrata(
  byTaskType: TaskTypeWindowMap,
  medKey: string,
  denKey: string,
): MixMedianStratum[] {
  const strata: MixMedianStratum[] = [];
  const taskTypes = Array.from(byTaskType.keys()).sort(compareCodePoint);
  for (const taskType of taskTypes) {
    const windows = byTaskType.get(taskType)!;
    const rec = windows["recent"] ?? {};
    const base = windows["baseline"] ?? {};
    strata.push({
      task_type: taskType,
      recent_median: asOptFloat(rec[medKey]),
      recent_den: asInt(rec[denKey]),
      base_median: asOptFloat(base[medKey]),
      base_den: asInt(base[denKey]),
    });
  }
  return strata;
}

export function scalarDelta(
  recent: number | null,
  baseline: number | null,
): ScalarDelta {
  const rVal = roundOpt(recent, 4);
  const bVal = roundOpt(baseline, 4);
  const delta =
    rVal !== null && bVal !== null ? roundHalfEven(rVal - bVal, 4) : null;
  const pctChange =
    delta !== null && bVal !== null && bVal !== 0.0
      ? roundHalfEven((100.0 * delta) / bVal, 2)
      : null;
  return { recent: rVal, baseline: bVal, delta, pct_change: pctChange };
}

function ratedCallsCount(callRow: SqlRow): number {
  const rated = callRow["rated_calls"];
  return rated !== null && rated !== undefined
    ? asInt(rated)
    : asInt(callRow["calls"]);
}

function populateRateMetrics(
  sections: DriftMetricsSections,
  byTaskType: TaskTypeWindowMap,
): DriftSignal[] {
  const watchSignals: DriftSignal[] = [];
  for (const [section, metric, nKey, denKey, adverse] of DRIFT_RATE_SPECS) {
    const [strata, [rn, rd, bn, bd]] = buildRateStrata(
      byTaskType,
      nKey,
      denKey,
    );
    const comp = rateComparison(rn, rd, bn, bd);
    const mix = mixAdjustedRate(strata);
    sections[section][metric] = { ...comp, mix_adjusted: mix };
    const delta = comp.delta_pp;
    const isAdverse =
      delta !== null &&
      ((adverse === "up" && delta > 0) || (adverse === "down" && delta < 0));
    if (
      SIGNIFICANT_WATCH_METRICS.has(metric) &&
      comp.significant &&
      isAdverse
    ) {
      watchSignals.push({
        metric,
        detector: "wilson_ci",
        direction: adverse,
        delta_pp: delta,
      });
    }
  }
  return watchSignals;
}

export function driftMetricsBundle(
  byTaskType: TaskTypeWindowMap,
  callWindows: WindowRowMap,
): readonly [DriftMetricsSections, DriftSignal[]] {
  const sections: DriftMetricsSections = {
    operational: {},
    thinking_depth: {},
    epistemic_thoroughness: {},
    proactiveness: {},
    outcome_fidelity: {},
  };
  const recCalls = callWindows["recent"] ?? {};
  const baseCalls = callWindows["baseline"] ?? {};
  sections.operational["ttft_p50"] = scalarDelta(
    asOptFloat(recCalls["ttft_p50"]),
    asOptFloat(baseCalls["ttft_p50"]),
  );
  sections.operational["output_rate"] = scalarDelta(
    asOptFloat(recCalls["output_rate"]),
    asOptFloat(baseCalls["output_rate"]),
  );
  sections.operational["call_error_rate"] = rateComparison(
    asInt(recCalls["failed_calls"]),
    ratedCallsCount(recCalls),
    asInt(baseCalls["failed_calls"]),
    ratedCallsCount(baseCalls),
  );
  const watchSignals = populateRateMetrics(sections, byTaskType);
  for (const [section, metric, medKey, denKey] of DRIFT_MEDIAN_SPECS) {
    sections[section][metric] = mixAdjustedMedian(
      buildMedianStrata(byTaskType, medKey, denKey),
    );
  }
  return [sections, watchSignals];
}

function splitChartSeries(
  rows: readonly SqlRow[],
  metric: string,
): readonly [number[], [string, number][]] {
  const baseVals: number[] = [];
  const recSeries: [string, number][] = [];
  for (const row of rows) {
    const val = asOptFloat(row[metric]);
    if (val === null) continue;
    if (row["window"] === "baseline") baseVals.push(val);
    else if (row["window"] === "recent") {
      recSeries.push([String(row["day"]), val]);
    }
  }
  return [baseVals, recSeries];
}

export function driftControlCharts(
  dailyTasks: readonly SqlRow[],
  dailyCalls: readonly SqlRow[],
): readonly [Record<string, DriftControlChart>, DriftSignal[], DriftSignal[]] {
  const charts: Record<string, DriftControlChart> = {};
  const cusumHits: DriftSignal[] = [];
  const ewmaHits: DriftSignal[] = [];
  for (const [metric, source, adverse] of DAILY_CONTROL_SPECS) {
    const rows = source === "tasks" ? dailyTasks : dailyCalls;
    const [baseVals, recSeries] = splitChartSeries(rows, metric);
    const [mean, std] = baselineStats(baseVals);
    const cusum = cusumDetect(recSeries, {
      baselineMean: mean,
      baselineStd: std,
    });
    const ewma = ewmaDetect(recSeries, {
      baselineMean: mean,
      baselineStd: std,
    });
    charts[metric] = {
      baseline_mean: baseVals.length > 0 ? roundHalfEven(mean, 4) : null,
      baseline_std: baseVals.length > 0 ? roundHalfEven(std, 4) : null,
      baseline_days: baseVals.length,
      recent_days: recSeries.length,
      cusum,
      ewma,
    };
    if (cusum.triggered && cusum.direction === adverse) {
      cusumHits.push({
        metric,
        detector: "cusum",
        direction: adverse,
        first_trigger_day: cusum.first_trigger_day,
        peak_stat: cusum.peak_stat,
      });
    }
    if (ewma.triggered && ewma.direction === adverse) {
      ewmaHits.push({
        metric,
        detector: "ewma",
        direction: adverse,
        first_trigger_day: ewma.first_trigger_day,
        latest_z: ewma.latest_z,
      });
    }
  }
  return [charts, cusumHits, ewmaHits];
}

export function driftStatus(
  baselineTasks: number,
  recentTasks: number,
  hits: DriftHits,
): readonly [string, DriftSignal[]] {
  const triggered = [...hits.pca, ...hits.cusum, ...hits.ewma, ...hits.watch];
  if (hits.pca.length > 0) return ["multivariate_drift", triggered];
  if (baselineTasks < MIN_RATE_N || recentTasks < MIN_RATE_N) {
    return ["insufficient_data", []];
  }
  if (hits.cusum.length > 0) return ["step_regression", triggered];
  if (hits.ewma.length > 0) return ["gradual_erosion", triggered];
  if (hits.watch.length > 0) return ["watch", triggered];
  return ["stable", []];
}
