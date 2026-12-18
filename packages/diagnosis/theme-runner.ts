/**
 * Stage 2 ClickHouse-to-ThemePacket runner (TH-01..TH-13 with AE-19 trend gating).
 *
 * Parity port of `src/agent_introspection/diagnosis/theme_runner.py`.
 */

import { type SqlRunner } from "../core/clickhouse";
import { attributionCompletenessCaveats } from "./attribution-guard";
import {
  type AsyncJevSliceRunner,
  type ExtractRecord,
  type ThemeBuildContext,
  attachAsyncJevSlices,
  buildBucketData,
  buildPortfolioHealth,
  buildWindowRollups,
  indexExtractInputs,
  selectSortedBuckets,
} from "./theme-runner-assemble";
import {
  type QueryLoadState,
  type ThemeQueryCaveat,
  loadSafetyDailyState,
  loadThemeQueryData,
} from "./theme-runner-load";
import {
  type NormalizedRunnerOptions,
  type ThemePacketsOptions,
  type ThemePacketsResult,
  normalizeRunnerOptions,
} from "./theme-runner-options";
import {
  asOfCutoff,
  bucketHasTasks,
  bucketMatchesClassFilter,
  collectBucketNames,
  defaultThemeHygiene,
  explicitExtractBuckets,
  groupRowsByBucket,
  observationDateFor,
  resolveBucketClass,
  resolveObservationWindow,
  resolveThemeSelection,
} from "./theme-runner-window";
import {
  THEME_PACKET_SCHEMA_VERSION,
  buildAllThemePackets,
  makeTrendGate,
} from "./themes";

export {
  asOfCutoff,
  bucketHasTasks,
  bucketMatchesClassFilter,
  buildBucketData,
  collectBucketNames,
  defaultThemeHygiene,
  explicitExtractBuckets,
  groupRowsByBucket,
  loadSafetyDailyState,
  observationDateFor,
  resolveBucketClass,
  resolveObservationWindow,
  resolveThemeSelection,
  type AsyncJevSliceRunner,
  type QueryLoadState,
  type ThemeBuildContext,
  type ThemePacketsOptions,
  type ThemePacketsResult,
};

function buildContext(
  data: QueryLoadState,
  norm: NormalizedRunnerOptions,
  extractsByBucket: Readonly<Record<string, ExtractRecord>>,
  allExtracts: readonly (readonly [string, ExtractRecord])[],
  extraCaveats: readonly ThemeQueryCaveat[],
): ThemeBuildContext {
  return {
    windowsMeta: {
      days: norm.days,
      recent_days: norm.recentDays,
      baseline_days: norm.priorDays,
      prior_days: norm.priorDays,
      window_mode: norm.windowMode,
      as_of: norm.observationDate,
      ...(data.safetyDailyBaselineDays !== null
        ? { safety_daily_baseline_days: data.safetyDailyBaselineDays }
        : {}),
    },
    observationDate: norm.observationDate,
    extractsByBucket,
    allExtracts,
    extraCaveats: [
      ...extraCaveats,
      ...data.judgeCaveats,
      ...data.rollupCaveats,
    ],
    telemetryAudits: data.auditsByBucket,
    errorClustersByBucket: data.clustersByBucket,
    safetyEventsByBucket: data.safetyEventsByBucket,
    safetyDailyByBucket: data.safetyDailyByBucket,
    safetyTelemetryAvailable: !data.safetyCaveats.some(
      (c) => c.code === "safety_events_unavailable",
    ),
    safetyDailyAvailable: data.safetyDailyAvailable,
    safetyCaveats: data.safetyCaveats,
    safetyDailyCaveats: data.safetyDailyCaveats,
    instructionLoadsByBucket: data.instructionLoadsByBucket,
    hookExecutionsByBucket: data.hookExecutionsByBucket,
    probeRows: data.probeRows,
    rollupsByBucket: data.rollupsByBucket,
    windowRollupsByBucket: buildWindowRollups(
      data,
      norm.spec,
      norm.observationDate,
    ),
    labelMarkersByBucket: data.labelMarkers,
  };
}

/** Stage 2 deterministic TH-01..TH-13 theme packets with AE-19 trend gating. */
export async function themePackets(
  run: SqlRunner,
  options: ThemePacketsOptions = {},
): Promise<ThemePacketsResult> {
  const norm = normalizeRunnerOptions(options);
  const data = await loadThemeQueryData(run, norm.spec, norm);
  const [extractsByBucket, allExtracts] = indexExtractInputs(
    options.extractData,
    options.extractByBucket,
  );
  const sortedNames = selectSortedBuckets(
    norm.bucket,
    data,
    norm.allowedClasses,
    extractsByBucket,
    allExtracts,
  );
  const ctx = buildContext(
    data,
    norm,
    extractsByBucket,
    allExtracts,
    options.extraCaveats ?? [],
  );
  const bucketModels = await attachAsyncJevSlices(
    sortedNames.map((name) =>
      buildBucketData(
        name,
        data.tasksByBucket[name] ?? [],
        data.toolsByBucket[name] ?? [],
        data.judgesByBucket[name] ?? [],
        ctx,
      ),
    ),
    norm.selectedThemes,
    options.jevRunner,
  );
  const packets = buildAllThemePackets(bucketModels, {
    themeIds: norm.selectedThemes,
    trendGate: makeTrendGate(norm.windowMode, { asOf: norm.observationDate }),
  });
  const attrCaveats = await attributionCompletenessCaveats(run, {
    database: norm.db,
    days: norm.days,
    harness: norm.harness,
    includeUnattributed:
      norm.includeUnattributed || norm.bucketClass === "unattributed",
    bucket: norm.bucket,
  });
  const topCaveats: Record<string, unknown>[] = [
    ...data.safetyCaveats.map((c) => ({ ...c })),
    ...data.safetyDailyCaveats.map((c) => ({ ...c })),
    ...attrCaveats.map((c) => ({ ...c })),
  ];
  return {
    schema_version: THEME_PACKET_SCHEMA_VERSION,
    window_days: norm.days,
    windows: {
      recent_days: norm.recentDays,
      prior_days: norm.priorDays,
      window_mode: norm.windowMode,
      as_of: norm.observationDate,
    },
    filters: {
      bucket: norm.bucket,
      bucket_class: norm.bucketClass,
      include_unattributed: norm.includeUnattributed,
      themes: norm.selectedThemes,
      harness: norm.harness,
      since: norm.since,
      until: norm.until,
      hygiene: norm.effectiveHygiene,
      safety_tier: norm.safetyTier,
    },
    jev_enabled: options.jevRunner != null,
    bucket_count: Object.keys(packets).length,
    packets,
    ...(topCaveats.length > 0 ? { data_caveats: topCaveats } : {}),
    ...(norm.portfolio
      ? {
          portfolio_theme_health: buildPortfolioHealth(
            data,
            norm.allowedClasses,
            extractsByBucket,
            norm,
          ),
        }
      : {}),
  };
}
