/**
 * Multivariate PCA Q + MEWMA scan and Stop-hook side-channel helpers for drift analysis.
 *
 * Parity port of the multivariate sections of `src/agent_introspection/diagnosis/drift.py`.
 */

import { type SqlRunner } from "../core/clickhouse";
import {
  type PcaQMeWmaResult,
  type StopHookSideChannelResult,
  pcaQMeWmaDetect,
  stopHookSideChannel,
} from "../core/stats";
import {
  MULTIVARIATE_ROWS_PER_WINDOW,
  driftMultivariateTasksSql,
  driftStopHookSql,
} from "./drift-sql";
import { type DriftSpec } from "./filters";
import {
  type SqlRow,
  asInt,
  asOptFloat,
  compareCodePoint,
  queryRows,
} from "./sql";

export const PCA_FEATURE_NAMES: readonly string[] = [
  "duration_seconds",
  "model_steps",
  "tool_calls",
  "failed_tool_calls",
  "reasoning_per_step",
  "min_cache_rate",
  "peak_input_tokens",
  "cost_usd",
];

export type MultivariateDriftEntry = PcaQMeWmaResult & {
  readonly harness: string;
  readonly model: string;
  readonly effort: string;
  readonly service_tier: string;
  readonly baseline_n: number;
  readonly observed_n: number;
  readonly baseline_total: number;
  readonly observed_total: number;
  readonly truncated: boolean;
  readonly feature_names: string[];
  readonly dominant_features: string[];
};

export interface MultivariateAlert {
  readonly detector: "pca_q_mewma";
  readonly harness: string;
  readonly model: string;
  readonly effort: string;
  readonly service_tier: string;
  readonly status: string;
  readonly dominant_features: string[];
  readonly baseline_n: number;
  readonly observed_n: number;
  readonly first_alert_index: number | null;
}

export type MultivariateDriftScanResult = readonly [
  MultivariateDriftEntry[],
  MultivariateAlert[],
  StopHookSideChannelResult,
];

type CohortTuple = readonly [string, string, string, string];

interface GroupedVectors {
  readonly key: CohortTuple;
  readonly baseline: number[][];
  readonly recent: number[][];
  baselineTotal: number;
  recentTotal: number;
}

function compareCohortTuple(a: CohortTuple, b: CohortTuple): number {
  return (
    compareCodePoint(a[0], b[0]) ||
    compareCodePoint(a[1], b[1]) ||
    compareCodePoint(a[2], b[2]) ||
    compareCodePoint(a[3], b[3])
  );
}

export function featureVector(row: SqlRow): number[] | null {
  const vec: number[] = [];
  for (const name of PCA_FEATURE_NAMES) {
    const val = asOptFloat(row[name]);
    if (val === null) return null;
    vec.push(val);
  }
  return vec;
}

function rowStr(row: SqlRow, key: string): string {
  const value = row[key];
  return value === undefined || value === null ? "" : String(value);
}

export function buildMultivariateDrift(
  rows: readonly SqlRow[],
): MultivariateDriftEntry[] {
  const grouped = new Map<string, GroupedVectors>();
  for (const row of rows) {
    const window = rowStr(row, "window");
    if (window !== "baseline" && window !== "recent") continue;
    const vec = featureVector(row);
    if (vec === null) continue;
    const key: CohortTuple = [
      rowStr(row, "harness"),
      rowStr(row, "model"),
      rowStr(row, "effort"),
      rowStr(row, "service_tier"),
    ];
    const id = key.join("\u0000");
    let bucket = grouped.get(id);
    if (bucket === undefined) {
      bucket = {
        key,
        baseline: [],
        recent: [],
        baselineTotal: 0,
        recentTotal: 0,
      };
      grouped.set(id, bucket);
    }
    const windowTotal = asInt(row["window_total"]);
    if (window === "baseline") {
      bucket.baseline.push(vec);
      bucket.baselineTotal = windowTotal;
    } else {
      bucket.recent.push(vec);
      bucket.recentTotal = windowTotal;
    }
  }
  const ordered = Array.from(grouped.values()).sort((a, b) =>
    compareCohortTuple(a.key, b.key),
  );
  return ordered.map((item) => {
    const [hName, mName, effortVal, tierVal] = item.key;
    const baselineTotal = Math.max(item.baseline.length, item.baselineTotal);
    const observedTotal = Math.max(item.recent.length, item.recentTotal);
    const detection = pcaQMeWmaDetect(item.baseline, item.recent, {
      lam: 0.25,
    });
    const domNames = detection.dominant_feature_indices
      .filter((idx) => idx >= 0 && idx < PCA_FEATURE_NAMES.length)
      .map((idx) => PCA_FEATURE_NAMES[idx]!);
    return {
      harness: hName,
      model: mName,
      effort: effortVal,
      service_tier: tierVal,
      baseline_n: item.baseline.length,
      observed_n: item.recent.length,
      baseline_total: baselineTotal,
      observed_total: observedTotal,
      truncated:
        Math.max(baselineTotal, observedTotal) > MULTIVARIATE_ROWS_PER_WINDOW,
      feature_names: [...PCA_FEATURE_NAMES],
      dominant_features: domNames,
      ...detection,
    };
  });
}

export function multivariateAlerts(
  multivariate: readonly MultivariateDriftEntry[],
): MultivariateAlert[] {
  const alerts: MultivariateAlert[] = [];
  for (const entry of multivariate) {
    if (!entry.triggered) continue;
    alerts.push({
      detector: "pca_q_mewma",
      harness: entry.harness,
      model: entry.model,
      effort: entry.effort,
      service_tier: entry.service_tier,
      status: entry.status,
      dominant_features: [...entry.dominant_features],
      baseline_n: asInt(entry.baseline_n),
      observed_n: asInt(entry.observed_n),
      first_alert_index: entry.first_alert_index,
    });
  }
  return alerts;
}

export function buildStopHookSideChannel(
  rows: readonly SqlRow[],
): StopHookSideChannelResult {
  const baselineMs: number[] = [];
  const observedMs: number[] = [];
  for (const row of rows) {
    const latency = asOptFloat(row["latency_ms"]);
    if (latency === null) continue;
    const window = rowStr(row, "window");
    if (window === "baseline") baselineMs.push(latency);
    else if (window === "recent") observedMs.push(latency);
  }
  return stopHookSideChannel(baselineMs, observedMs);
}

export async function multivariateDriftScan(
  run: SqlRunner,
  cfg: DriftSpec,
): Promise<MultivariateDriftScanResult> {
  const mvRows = await queryRows(run, driftMultivariateTasksSql(cfg));
  const stopHookRows = await queryRows(run, driftStopHookSql(cfg));
  const multivariate = buildMultivariateDrift(mvRows);
  return [
    multivariate,
    multivariateAlerts(multivariate),
    buildStopHookSideChannel(stopHookRows),
  ];
}
