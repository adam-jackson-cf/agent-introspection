import { type TrendWindowMode } from "../core/trends";
import { type SqlRow, compareCodePoint } from "./sql";
import { type LabelerVersionMarker } from "./theme-audits";
import { computeBucketDriftStatus } from "./theme-drift";
import {
  type ExtractRecord,
  collectHookEvents,
  extractFieldsForBucket,
  indexExtractInputs,
} from "./theme-extracts";
import { type ThemeQueryCaveat } from "./theme-queries";
import {
  type PortfolioThemeHealthEntry,
  computePortfolioThemeHealth,
  dailySeriesFromRollups,
  filterRollupsToRequestedWindow,
  mergeRegimeMarkers,
  telemetryShareRegimeMarkers,
} from "./theme-rollups";
import { type QueryLoadState, type ThemeFilterSpec } from "./theme-runner-load";

export {
  indexExtractInputs,
  type ExtractRecord,
  type PortfolioThemeHealthEntry,
};

export function buildWindowRollups(
  data: QueryLoadState,
  spec: ThemeFilterSpec,
  observationDate: string,
): Record<string, SqlRow[]> {
  const out: Record<string, SqlRow[]> = {};
  if (!data.exceedsSnapshot) return out;
  for (const [bname, rrows] of Object.entries(data.rollupsByBucket)) {
    const filtered = filterRollupsToRequestedWindow(
      rrows,
      spec,
      observationDate,
    );
    if (filtered.length > 0) out[bname] = filtered;
  }
  return out;
}
import {
  bucketHasTasks,
  bucketMatchesClassFilter,
  collectBucketNames,
  explicitExtractBuckets,
  firstTruthyBucketClass,
} from "./theme-runner-window";
import { type BucketData, THEME_REGISTRY, coerceBucket } from "./themes";

export type AsyncJevSliceRunner = (
  actionId: string,
  candidates: readonly Readonly<Record<string, unknown>>[],
) =>
  | Readonly<Record<string, unknown>>
  | Promise<Readonly<Record<string, unknown>>>;

export interface ThemeBuildContext {
  readonly windowsMeta: Record<string, unknown>;
  readonly observationDate: string;
  readonly extractsByBucket: Readonly<Record<string, ExtractRecord>>;
  readonly allExtracts: readonly (readonly [string, ExtractRecord])[];
  readonly extraCaveats: readonly ThemeQueryCaveat[];
  readonly telemetryAudits: Readonly<Record<string, SqlRow>>;
  readonly errorClustersByBucket: Readonly<Record<string, readonly SqlRow[]>>;
  readonly safetyEventsByBucket: Readonly<Record<string, readonly SqlRow[]>>;
  readonly safetyDailyByBucket: Readonly<Record<string, readonly SqlRow[]>>;
  readonly safetyTelemetryAvailable: boolean;
  readonly safetyDailyAvailable: boolean;
  readonly safetyCaveats: readonly ThemeQueryCaveat[];
  readonly safetyDailyCaveats: readonly ThemeQueryCaveat[];
  readonly instructionLoadsByBucket: Readonly<
    Record<string, readonly SqlRow[]>
  >;
  readonly hookExecutionsByBucket: Readonly<Record<string, readonly SqlRow[]>>;
  readonly probeRows: readonly SqlRow[];
  readonly rollupsByBucket: Readonly<Record<string, readonly SqlRow[]>>;
  readonly windowRollupsByBucket: Readonly<Record<string, readonly SqlRow[]>>;
  readonly labelMarkersByBucket: Readonly<
    Record<string, readonly LabelerVersionMarker[]>
  >;
}

function buildDailySeriesForBucket(
  name: string,
  rollupRows: readonly SqlRow[],
  ctx: ThemeBuildContext,
): Record<string, readonly SqlRow[]> {
  if (rollupRows.length === 0) return {};
  const safetyRows = ctx.safetyDailyAvailable
    ? (ctx.safetyDailyByBucket[name] ?? [])
    : [];
  const series = dailySeriesFromRollups(
    name,
    rollupRows,
    safetyRows,
  ) as unknown as Record<string, readonly SqlRow[]>;
  if (!ctx.safetyDailyAvailable) delete series["TH-13"];
  return series;
}

function listFor(
  map: Readonly<Record<string, readonly SqlRow[]>>,
  name: string,
): readonly SqlRow[] {
  return map[name] ?? [];
}

/** Assemble a `BucketData` model for one bucket from ClickHouse queries and extract JSONs. */
export function buildBucketData(
  name: string,
  taskRows: readonly SqlRow[],
  toolRows: readonly SqlRow[],
  judgeRows: readonly SqlRow[],
  ctx: ThemeBuildContext,
): BucketData {
  const rollupRows = listFor(ctx.rollupsByBucket, name);
  const bucketClass = firstTruthyBucketClass(taskRows, rollupRows);
  const [
    ae18Base,
    gitMarkers,
    astSnaps,
    faults,
    faultCutoff,
    jevCands,
    telemetryAvailable,
    extractCaveats,
  ] = extractFieldsForBucket(ctx.extractsByBucket[name], ctx.observationDate);
  const telemetryMarkers = telemetryShareRegimeMarkers(taskRows, rollupRows);
  const labelMarkers = ctx.labelMarkersByBucket[name] ?? [];
  const markers = mergeRegimeMarkers(
    gitMarkers,
    telemetryMarkers as unknown as readonly SqlRow[],
    labelMarkers as unknown as readonly SqlRow[],
  );
  const driftStatus = computeBucketDriftStatus(taskRows, {
    windowsMeta: ctx.windowsMeta,
    observationDate: ctx.observationDate,
    probeRows: ctx.probeRows,
  });
  return coerceBucket({
    project_bucket: name,
    bucket_class: bucketClass,
    windows: { ...ctx.windowsMeta },
    ae18_baseline: ae18Base,
    regime_markers: markers,
    tasks: taskRows,
    tool_calls: toolRows,
    ast_snapshots: astSnaps,
    fault_linkages: faults,
    fault_observation_cutoff: faultCutoff,
    fault_telemetry_available: telemetryAvailable,
    hook_events: collectHookEvents(ctx.allExtracts, name, ctx.observationDate),
    hook_executions: listFor(ctx.hookExecutionsByBucket, name),
    instruction_loads: listFor(ctx.instructionLoadsByBucket, name),
    error_clusters: listFor(ctx.errorClustersByBucket, name),
    drift_status: driftStatus as unknown as SqlRow,
    sidecar_judges: judgeRows,
    safety_events: listFor(ctx.safetyEventsByBucket, name),
    safety_daily_rows: listFor(ctx.safetyDailyByBucket, name),
    safety_telemetry_available: ctx.safetyTelemetryAvailable,
    safety_daily_available: ctx.safetyDailyAvailable,
    safety_caveats: ctx.safetyCaveats as unknown as readonly SqlRow[],
    safety_daily_caveats:
      ctx.safetyDailyCaveats as unknown as readonly SqlRow[],
    telemetry_audit: { ...ctx.telemetryAudits[name] },
    daily_series: buildDailySeriesForBucket(name, rollupRows, ctx),
    rollup_rows: listFor(ctx.windowRollupsByBucket, name),
    jev_candidates: jevCands,
    extra_caveats: [
      ...(ctx.extraCaveats as unknown as readonly SqlRow[]),
      ...extractCaveats,
    ],
  });
}

export function selectSortedBuckets(
  bucket: string,
  data: QueryLoadState,
  allowedClasses: ReadonlySet<string>,
  extractsByBucket: Readonly<Record<string, ExtractRecord>>,
  allExtracts: readonly (readonly [string, ExtractRecord])[],
): string[] {
  const explicitBuckets = explicitExtractBuckets(
    bucket,
    extractsByBucket,
    allExtracts,
  );
  if (bucket) explicitBuckets.add(bucket);
  const rawNames = collectBucketNames(
    bucket,
    [
      data.tasksByBucket,
      data.toolsByBucket,
      data.judgesByBucket,
      data.auditsByBucket,
      data.safetyEventsByBucket,
      data.rollupsByBucket,
    ],
    extractsByBucket,
    allExtracts,
  );
  return Array.from(rawNames)
    .filter(
      (name) =>
        bucketMatchesClassFilter(
          name,
          allowedClasses,
          data.tasksByBucket,
          data.rollupsByBucket,
          extractsByBucket,
        ) &&
        (explicitBuckets.has(name) ||
          bucketHasTasks(
            name,
            data.tasksByBucket,
            data.rollupsByBucket,
            data.exceedsSnapshot,
          )),
    )
    .sort(compareCodePoint);
}

export async function attachAsyncJevSlices(
  bucketModels: readonly BucketData[],
  selectedThemes: readonly string[],
  jevRunner: AsyncJevSliceRunner | null | undefined,
): Promise<BucketData[]> {
  if (!jevRunner) return [...bucketModels];
  return Promise.all(
    bucketModels.map(async (bucket) => {
      const jobs: Array<{
        themeId: string;
        actionId: string;
        candidates: readonly Readonly<Record<string, unknown>>[];
      }> = [];
      for (const themeId of selectedThemes) {
        const spec = THEME_REGISTRY[themeId]!;
        for (const actionId of spec.optional_jev_actions) {
          const candidates = bucket.jev_candidates[actionId];
          if (candidates && candidates.length > 0) {
            jobs.push({ themeId, actionId, candidates });
          }
        }
      }
      const results = await Promise.all(
        jobs.map(async (job) => ({
          themeId: job.themeId,
          evaluated: await jevRunner(job.actionId, job.candidates),
        })),
      );
      const slices: Record<string, Readonly<Record<string, unknown>>[]> = {};
      for (const { themeId, evaluated } of results) {
        (slices[themeId] ??= []).push(evaluated);
      }
      return { ...bucket, jev_slices: slices };
    }),
  );
}

export function buildPortfolioHealth(
  data: QueryLoadState,
  allowedClasses: ReadonlySet<string>,
  extractsByBucket: Readonly<Record<string, ExtractRecord>>,
  params: {
    readonly recentDays: number;
    readonly priorDays: number;
    readonly windowMode: TrendWindowMode;
    readonly observationDate: string;
  },
): PortfolioThemeHealthEntry[] {
  const matched = new Set<string>();
  for (const b of [
    ...Object.keys(data.rollupsByBucket),
    ...Object.keys(data.safetyDailyByBucket),
  ]) {
    if (
      bucketMatchesClassFilter(
        b,
        allowedClasses,
        data.tasksByBucket,
        data.rollupsByBucket,
        extractsByBucket,
      )
    ) {
      matched.add(b);
    }
  }
  const allRollupRows: SqlRow[] = [];
  for (const [b, rrows] of Object.entries(data.rollupsByBucket)) {
    if (matched.has(b)) allRollupRows.push(...rrows);
  }
  const allSafetyDailyRows: SqlRow[] = [];
  for (const [b, srows] of Object.entries(data.safetyDailyByBucket)) {
    if (matched.has(b)) allSafetyDailyRows.push(...srows);
  }
  return computePortfolioThemeHealth(allRollupRows, {
    safetyDailyRows: allSafetyDailyRows,
    safetyDailyAvailable: data.safetyDailyAvailable,
    safetyDailyCaveats: data.safetyDailyCaveats,
    pocketDays: params.recentDays,
    windowMode: params.windowMode,
    recentDays: params.recentDays,
    priorDays: params.priorDays,
    asOf: params.observationDate,
  });
}
