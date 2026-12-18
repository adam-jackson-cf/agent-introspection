/**
 * Rollup-backed diagnostic summary with AE-19 bucket trends and PCA Q + MEWMA drift alerts.
 *
 * Parity port of `src/agent_introspection/diagnosis/summary.py`.
 */

import { type SqlRunner } from "../core/clickhouse";
import { type StopHookSideChannelResult } from "../core/stats";
import { type TrendWindowMode } from "../core/trends";
import { DATABASE } from "../facts/registry";
import {
  type AttributionCaveat,
  attributionCompletenessCaveats,
} from "./attribution-guard";
import { type MultivariateAlert, drift, multivariateDriftScan } from "./drift";
import { type FilterSpec, validateBucketClass } from "./filters";
import { SafetyPage, session } from "./session";
import { validateDb, validatePositive } from "./sql";
import {
  type SummarySections,
  collectSummarySections,
  summaryHighlights,
} from "./summary-sections";

export { SafetyPage, drift, session };
export {
  computePortfolioThemeHealth,
  type PortfolioThemeHealthEntry,
  type PortfolioThemeHealthOptions,
  type SummaryBucketRow,
  type SummaryBucketTrend,
  type SummaryCostDragRow,
  type SummaryCostDrivers,
  type SummaryErrorCategory,
  type SummaryErrorHorizon,
  type SummaryHarnessRow,
  type SummaryOverview,
  type SummaryWorkTypeRow,
} from "./summary-sections";

export interface SummaryOptions {
  readonly days?: number | undefined;
  readonly harness?: string | undefined;
  readonly bucket?: string | undefined;
  readonly bucketClass?: string | undefined;
  readonly includeUnattributed?: boolean | undefined;
  readonly includeAllClasses?: boolean | undefined;
  readonly windowMode?: string | undefined;
  readonly asOf?: string | Date | null | undefined;
  readonly database?: string | undefined;
}

export type SummaryResult = SummarySections & {
  readonly window_days: number;
  readonly window_mode: TrendWindowMode;
  readonly filters: {
    readonly harness: string;
    readonly bucket: string;
    readonly bucket_class: string;
    readonly include_unattributed: boolean;
    readonly include_all_classes: boolean;
    readonly window_mode: TrendWindowMode;
  };
  readonly drift_alerts: MultivariateAlert[];
  readonly stop_hook_side_channel: StopHookSideChannelResult;
  readonly highlights: string[];
  readonly data_caveats?: AttributionCaveat[];
};

function normalizeWindowMode(windowMode: string): TrendWindowMode {
  const norm = windowMode === "active" ? "active_days" : windowMode;
  if (norm !== "calendar" && norm !== "active_days") {
    throw new RangeError("window_mode must be 'calendar' or 'active_days'");
  }
  return norm;
}

interface ResolvedSummaryConfig {
  readonly db: string;
  readonly normMode: TrendWindowMode;
  readonly harness: string;
  readonly bucket: string;
  readonly bucketClass: string;
  readonly includeUnattributed: boolean;
  readonly includeAllClasses: boolean;
  readonly spec: FilterSpec;
}

function resolveSummaryConfig(options: SummaryOptions): ResolvedSummaryConfig {
  const db = validateDb(options.database ?? DATABASE);
  const normMode = normalizeWindowMode(options.windowMode ?? "calendar");
  const harness = options.harness ?? "";
  const bucket = options.bucket ?? "";
  const includeUnattributed = options.includeUnattributed ?? false;
  const includeAllClasses = options.includeAllClasses ?? false;
  const bucketClass = validateBucketClass(
    options.bucketClass ?? "",
    includeUnattributed,
  );
  const spec: FilterSpec = {
    days: validatePositive("days", options.days ?? 30),
    harness,
    bucket,
    bucketClass,
    includeUnattributed,
    includeAllClasses,
    database: db,
  };
  return {
    db,
    normMode,
    harness,
    bucket,
    bucketClass,
    includeUnattributed,
    includeAllClasses,
    spec,
  };
}

/** Rollup-backed diagnostic summary with AE-19 bucket trends and PCA Q + MEWMA drift alerts. */
export async function summary(
  run: SqlRunner,
  options: SummaryOptions = {},
): Promise<SummaryResult> {
  const cfg = resolveSummaryConfig(options);
  const sections = await collectSummarySections(
    run,
    cfg.spec,
    cfg.normMode,
    options.asOf,
  );
  const [, driftAlerts, stopHookSideChannel] = await multivariateDriftScan(
    run,
    {
      database: cfg.db,
      baselineDays: 45,
      recentDays: 14,
      harness: cfg.harness,
      bucket: cfg.bucket,
      bucketClass: cfg.bucketClass,
      includeUnattributed: cfg.includeUnattributed,
      includeAllClasses: cfg.includeAllClasses,
    },
  );
  const attrCaveats = await attributionCompletenessCaveats(run, {
    database: cfg.db,
    days: cfg.spec.days,
    harness: cfg.harness,
    includeUnattributed:
      cfg.includeUnattributed || cfg.bucketClass === "unattributed",
    includeAllClasses: cfg.includeAllClasses,
    bucket: cfg.bucket,
  });
  return {
    window_days: cfg.spec.days,
    window_mode: cfg.normMode,
    filters: {
      harness: cfg.harness,
      bucket: cfg.bucket,
      bucket_class: cfg.bucketClass,
      include_unattributed: cfg.includeUnattributed,
      include_all_classes: cfg.includeAllClasses,
      window_mode: cfg.normMode,
    },
    ...sections,
    drift_alerts: driftAlerts,
    stop_hook_side_channel: stopHookSideChannel,
    highlights: summaryHighlights(
      sections.overview,
      sections.bucket_trends,
      driftAlerts,
      stopHookSideChannel,
    ),
    ...(attrCaveats.length > 0 ? { data_caveats: attrCaveats } : {}),
  };
}
