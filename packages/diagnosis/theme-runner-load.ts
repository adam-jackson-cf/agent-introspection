/**
 * ClickHouse query loaders for Stage 2 theme packet runner.
 *
 * Parity port of query orchestration in `src/agent_introspection/diagnosis/theme_runner.py`.
 */

import { type SqlRunner } from "../core/clickhouse";
import { type SqlRow, queryRows } from "./sql";
import {
  type LabelerVersionMarker,
  labelerVersionRegimeMarkers,
  themeProbeRuns,
  themeTelemetryAudit,
} from "./theme-audits";
import {
  type ThemeFilterSpec,
  type ThemeQueryCaveat,
  attachTaskToolOutcomes,
  hygieneClause,
  safetySourceExceedsSnapshot,
  themeErrorClusters,
  themeHookExecutions,
  themeInstructionLoads,
  themeSafetyDaily,
  themeSafetyEvents,
  themeSidecarJudges,
  themeTaskRows,
  themeToolsSql,
} from "./theme-queries";
import {
  MIN_TREND_LOOKBACK_DAYS,
  filterRollupsToRequestedWindow,
  rangeExceedsSnapshotWindow,
  themeRollupRows,
  usesLongitudinalRollups,
} from "./theme-rollups";
import {
  diffIsoDays,
  groupRowsByBucket,
  isValidIsoDate,
} from "./theme-runner-window";

export {
  filterRollupsToRequestedWindow,
  hygieneClause,
  type ThemeFilterSpec,
  type ThemeQueryCaveat,
};

export interface QueryLoadState {
  readonly tasksByBucket: Record<string, SqlRow[]>;
  readonly toolsByBucket: Record<string, SqlRow[]>;
  readonly judgesByBucket: Record<string, SqlRow[]>;
  readonly judgeCaveats: ThemeQueryCaveat[];
  readonly auditsByBucket: Record<string, SqlRow>;
  readonly clustersByBucket: Record<string, readonly SqlRow[]>;
  readonly instructionLoadsByBucket: Record<string, readonly SqlRow[]>;
  readonly hookExecutionsByBucket: Record<string, readonly SqlRow[]>;
  readonly safetyEventsByBucket: Record<string, readonly SqlRow[]>;
  readonly safetyCaveats: ThemeQueryCaveat[];
  readonly probeRows: readonly SqlRow[];
  readonly labelMarkers: Record<string, readonly LabelerVersionMarker[]>;
  readonly rollupsByBucket: Record<string, SqlRow[]>;
  readonly rollupCaveats: ThemeQueryCaveat[];
  readonly safetyDailyByBucket: Record<string, SqlRow[]>;
  readonly safetyDailyCaveats: ThemeQueryCaveat[];
  readonly safetyDailyAvailable: boolean;
  readonly safetyDailyBaselineDays: number | null;
  readonly exceedsSnapshot: boolean;
}

export interface LoadThemeQueryParams {
  readonly bucket: string;
  readonly selectedThemes: readonly string[];
  readonly days: number;
  readonly recentDays: number;
  readonly priorDays: number;
  readonly windowMode: string;
  readonly observationDate: string;
  readonly portfolio: boolean;
}

export async function loadSafetyDailyState(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
  windowOpts: readonly [string, number, boolean],
): Promise<
  readonly [
    Record<string, SqlRow[]>,
    ThemeQueryCaveat[],
    boolean,
    number | null,
  ]
> {
  const [obsDate, lookbackDays, unboundedActive] = windowOpts;
  const unboundedQuery = unboundedActive && !spec.since;
  const [byBucket, caveats] = await themeSafetyDaily(run, spec, bucket, {
    lookbackDays,
    unboundedLookback: unboundedQuery,
  });
  const available = !caveats.some((c) => c.code === "safety_daily_unavailable");
  if (!available) return [byBucket, caveats, false, null];
  if (spec.since) {
    const sinceDay = spec.since.slice(0, 10);
    if (isValidIsoDate(sinceDay)) {
      return [
        byBucket,
        caveats,
        true,
        Math.max(lookbackDays, diffIsoDays(obsDate, sinceDay) + 1),
      ];
    }
    return [byBucket, caveats, true, lookbackDays];
  }
  return [byBucket, caveats, true, lookbackDays];
}

async function loadOptionalThemeSources(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  params: LoadThemeQueryParams,
  selectedSet: ReadonlySet<string>,
): Promise<{
  readonly clustersByBucket: Record<string, readonly SqlRow[]>;
  readonly instructionLoadsByBucket: Record<string, readonly SqlRow[]>;
  readonly hookExecutionsByBucket: Record<string, readonly SqlRow[]>;
  readonly safetyEventsByBucket: Record<string, readonly SqlRow[]>;
  readonly safetyCaveats: ThemeQueryCaveat[];
  readonly probeRows: readonly SqlRow[];
}> {
  const { bucket, recentDays, observationDate } = params;
  const clustersByBucket = selectedSet.has("TH-03")
    ? ((await themeErrorClusters(run, spec, bucket)) as unknown as Record<
        string,
        readonly SqlRow[]
      >)
    : {};
  const instructionLoadsByBucket = selectedSet.has("TH-02")
    ? await themeInstructionLoads(run, spec, bucket)
    : {};
  const hookExecutionsByBucket = selectedSet.has("TH-10")
    ? await themeHookExecutions(run, spec, bucket)
    : {};
  const [safetyEventsByBucket, safetyCaveats] = selectedSet.has("TH-13")
    ? await themeSafetyEvents(run, spec, bucket, {
        useLive: safetySourceExceedsSnapshot(spec, { observationDate }),
      })
    : [{}, []];
  const probeRows = selectedSet.has("TH-04")
    ? await themeProbeRuns(run, spec, recentDays)
    : [];
  return {
    clustersByBucket,
    instructionLoadsByBucket,
    hookExecutionsByBucket,
    safetyEventsByBucket,
    safetyCaveats,
    probeRows,
  };
}

async function loadLongitudinalSources(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  params: LoadThemeQueryParams,
  selectedSet: ReadonlySet<string>,
): Promise<{
  readonly rollupsByBucket: Record<string, SqlRow[]>;
  readonly rollupCaveats: ThemeQueryCaveat[];
  readonly safetyDailyByBucket: Record<string, SqlRow[]>;
  readonly safetyDailyCaveats: ThemeQueryCaveat[];
  readonly safetyDailyAvailable: boolean;
  readonly safetyDailyBaselineDays: number | null;
  readonly exceedsSnapshot: boolean;
}> {
  const { bucket, days, recentDays, priorDays, windowMode, observationDate } =
    params;
  const exceedsSnapshot = rangeExceedsSnapshotWindow(spec, observationDate);
  const trendLookback = Math.max(
    recentDays + priorDays,
    MIN_TREND_LOOKBACK_DAYS,
  );
  const effectiveLookback = spec.since
    ? trendLookback
    : Math.max(days, trendLookback);
  const unboundedActive = windowMode === "active_days" && !spec.since;
  const shouldLoadRollups =
    params.portfolio ||
    usesLongitudinalRollups(spec, observationDate, {
      trendLookbackDays: trendLookback,
      windowMode,
    });
  const [rollupsByBucket, rollupCaveats] = shouldLoadRollups
    ? await themeRollupRows(run, spec, bucket, {
        lookbackDays: effectiveLookback,
        unboundedLookback: unboundedActive,
      })
    : [{}, []];
  const [
    safetyDailyByBucket,
    safetyDailyCaveats,
    safetyDailyAvailable,
    safetyDailyBaselineDays,
  ] =
    params.portfolio || selectedSet.has("TH-13")
      ? await loadSafetyDailyState(run, spec, bucket, [
          observationDate,
          effectiveLookback,
          unboundedActive,
        ])
      : [{}, [], true, null];
  return {
    rollupsByBucket,
    rollupCaveats,
    safetyDailyByBucket,
    safetyDailyCaveats,
    safetyDailyAvailable,
    safetyDailyBaselineDays,
    exceedsSnapshot,
  };
}

export async function loadThemeQueryData(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  params: LoadThemeQueryParams,
): Promise<QueryLoadState> {
  const { bucket, selectedThemes } = params;
  const selectedSet = new Set(selectedThemes);
  const tasksByBucket = groupRowsByBucket(
    await attachTaskToolOutcomes(
      run,
      spec,
      await themeTaskRows(run, spec, bucket),
      bucket,
    ),
  );
  const toolsByBucket = groupRowsByBucket(
    await queryRows(run, themeToolsSql(spec, bucket)),
  );
  const [judgesByBucket, judgeCaveats] = await themeSidecarJudges(
    run,
    spec,
    bucket,
  );
  const auditsByBucket = await themeTelemetryAudit(run, spec, bucket);
  const optional = await loadOptionalThemeSources(
    run,
    spec,
    params,
    selectedSet,
  );
  const labelMarkers = await labelerVersionRegimeMarkers(run, spec, bucket);
  const longitudinal = await loadLongitudinalSources(
    run,
    spec,
    params,
    selectedSet,
  );
  return {
    tasksByBucket,
    toolsByBucket,
    judgesByBucket,
    judgeCaveats,
    auditsByBucket,
    ...optional,
    labelMarkers,
    ...longitudinal,
  };
}
