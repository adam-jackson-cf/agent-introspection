/**
 * PCA Q + MEWMA and control-chart drift analysis for `diagnose drift` and `diagnose summary`.
 *
 * Parity port of `src/agent_introspection/diagnosis/drift.py`.
 */

import { type SqlRunner } from "../core/clickhouse";
import { type StopHookSideChannelResult } from "../core/stats";
import { DATABASE } from "../facts/registry";
import {
  type AttributionCaveat,
  attributionCompletenessCaveats,
} from "./attribution-guard";
import {
  buildDriftEntry,
  indexDriftRows,
  matchingPcaSignals,
} from "./drift-index";
import { type DriftEntry, compareCohortKeys } from "./drift-metrics";
import {
  type MultivariateAlert,
  type MultivariateDriftEntry,
  multivariateDriftScan,
} from "./drift-multivariate";
import {
  driftCallsSql,
  driftDailyCallsSql,
  driftDailyTasksSql,
  driftTaskStrataSql,
} from "./drift-sql";
import { type DriftSpec, validateBucketClass } from "./filters";
import { queryRows, validateDb, validatePositive } from "./sql";

export { buildDriftEntry, indexDriftRows, matchingPcaSignals };
export {
  PCA_FEATURE_NAMES,
  buildMultivariateDrift,
  buildStopHookSideChannel,
  multivariateAlerts,
  multivariateDriftScan,
  type MultivariateAlert,
  type MultivariateDriftEntry,
  type MultivariateDriftScanResult,
} from "./drift-multivariate";
export {
  DAILY_CONTROL_SPECS,
  DRIFT_MEDIAN_SPECS,
  DRIFT_RATE_SPECS,
  SIGNIFICANT_WATCH_METRICS,
  buildMedianStrata,
  buildRateStrata,
  driftControlCharts,
  driftMetricsBundle,
  driftStatus,
  scalarDelta,
  type DriftControlChart,
  type DriftEntry,
  type DriftHits,
  type DriftIndex,
  type DriftMetricsSections,
  type DriftRateMetric,
  type DriftSignal,
  type ScalarDelta,
} from "./drift-metrics";

export interface DriftOptions {
  readonly model?: string | undefined;
  readonly harness?: string | undefined;
  readonly bucket?: string | undefined;
  readonly bucketClass?: string | undefined;
  readonly includeUnattributed?: boolean | undefined;
  readonly includeAllClasses?: boolean | undefined;
  readonly baselineDays?: number | undefined;
  readonly recentDays?: number | undefined;
  readonly byEffort?: boolean | undefined;
  readonly database?: string | undefined;
}

export interface DriftResult {
  readonly primary_detector: "pca_q_mewma";
  readonly windows: {
    readonly baseline_days: number;
    readonly recent_days: number;
  };
  readonly filters: {
    readonly model: string;
    readonly harness: string;
    readonly bucket: string;
    readonly bucket_class: string;
    readonly include_unattributed: boolean;
    readonly include_all_classes: boolean;
    readonly by_effort: boolean;
  };
  readonly alerts: MultivariateAlert[];
  readonly multivariate_drift: MultivariateDriftEntry[];
  readonly stop_hook_side_channel: StopHookSideChannelResult;
  readonly models: DriftEntry[];
  readonly data_caveats?: AttributionCaveat[];
}

interface ResolvedDriftConfig {
  readonly cfg: DriftSpec;
  readonly model: string;
  readonly harness: string;
  readonly bucket: string;
  readonly bucketClass: string;
  readonly includeUnattributed: boolean;
  readonly includeAllClasses: boolean;
  readonly byEffort: boolean;
}

function resolveDriftFilters(options: DriftOptions): {
  readonly model: string;
  readonly harness: string;
  readonly bucket: string;
  readonly includeUnattributed: boolean;
  readonly includeAllClasses: boolean;
  readonly byEffort: boolean;
} {
  return {
    model: options.model ?? "",
    harness: options.harness ?? "",
    bucket: options.bucket ?? "",
    includeUnattributed: options.includeUnattributed ?? false,
    includeAllClasses: options.includeAllClasses ?? false,
    byEffort: options.byEffort ?? false,
  };
}

function resolveDriftConfig(options: DriftOptions): ResolvedDriftConfig {
  const filters = resolveDriftFilters(options);
  const bucketClass = validateBucketClass(
    options.bucketClass ?? "",
    filters.includeUnattributed,
  );
  const cfg: DriftSpec = {
    database: validateDb(options.database ?? DATABASE),
    baselineDays: validatePositive("baseline_days", options.baselineDays ?? 60),
    recentDays: validatePositive("recent_days", options.recentDays ?? 14),
    ...filters,
    bucketClass,
  };
  return { cfg, ...filters, bucketClass };
}

/** PCA Q + MEWMA and Stop-hook drift detector with mix-adjusted structural-clean breakdown. */
export async function drift(
  run: SqlRunner,
  options: DriftOptions = {},
): Promise<DriftResult> {
  const resolved = resolveDriftConfig(options);
  const { cfg } = resolved;
  const [multivariate, alerts, stopHookSideChannel] =
    await multivariateDriftScan(run, cfg);
  const index = indexDriftRows(
    await queryRows(run, driftTaskStrataSql(cfg)),
    await queryRows(run, driftCallsSql(cfg)),
    await queryRows(run, driftDailyTasksSql(cfg)),
    await queryRows(run, driftDailyCallsSql(cfg)),
  );
  const sortedKeys = Array.from(index.cohortKeys.values()).sort(
    compareCohortKeys,
  );
  const modelsOut = sortedKeys.map((key) =>
    buildDriftEntry(key, index, alerts, resolved.byEffort),
  );
  const attrCaveats = await attributionCompletenessCaveats(run, {
    database: cfg.database,
    days: cfg.recentDays,
    harness: resolved.harness,
    includeUnattributed:
      resolved.includeUnattributed || resolved.bucketClass === "unattributed",
    includeAllClasses: resolved.includeAllClasses,
    bucket: resolved.bucket,
  });
  return {
    primary_detector: "pca_q_mewma",
    windows: {
      baseline_days: cfg.baselineDays,
      recent_days: cfg.recentDays,
    },
    filters: {
      model: resolved.model,
      harness: resolved.harness,
      bucket: resolved.bucket,
      bucket_class: resolved.bucketClass,
      include_unattributed: resolved.includeUnattributed,
      include_all_classes: resolved.includeAllClasses,
      by_effort: resolved.byEffort,
    },
    alerts,
    multivariate_drift: multivariate,
    stop_hook_side_channel: stopHookSideChannel,
    models: modelsOut,
    ...(attrCaveats.length > 0 ? { data_caveats: attrCaveats } : {}),
  };
}
