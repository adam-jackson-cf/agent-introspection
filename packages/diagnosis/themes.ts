/**
 * Deterministic Stage 2 theme packet assembly (TH-01..TH-13) with AE-19 trend gating.
 *
 * Parity port of `src/agent_introspection/diagnosis/themes.py`.
 */

import {
  DEFAULT_PRIOR_DAYS as DEFAULT_BASELINE_DAYS,
  DEFAULT_RECENT_DAYS,
  MIN_TREND_ACTIVE_DAYS as MIN_ACTIVE_DAYS,
  MIN_TREND_TASKS as MIN_TOTAL_TASKS,
  NOT_APPLICABLE_ROUTE,
  PRIORITY_ROUTES,
  TREND_STATES,
  classifyTrendWithRegimes,
  type RegimeMarkerInput,
  type TrendDailyPoint,
  type TrendWindowMode,
} from "../core/trends";
import { THEME_BUILDERS } from "./theme-builders";
import {
  ENV_FAILURE_CATEGORIES,
  MAX_FLAGGED_EXAMPLES,
  asInt,
  asStr,
  caveat,
  compareStrings,
  giniCoefficient,
  isNonCodeBucket,
  parseIsoUtc,
  sanitizeText,
  sanitizeValue,
  type BucketData,
  type BucketDataInput,
  type MutableRow,
  type RowRecord,
} from "./theme-builders-core";
import {
  THEME_PACKET_SCHEMA_VERSION,
  THEME_REGISTRY,
  TREND_PRIORITY_ROUTES,
  coerceBucket,
  type JevSliceRunner,
  type ThemePacket,
  type ThemeSpec,
  type TrendGateFn,
  type TrendGateOptions,
} from "./themes-registry";
import { deriveDailyPoints } from "./themes-series";

export {
  DEFAULT_BASELINE_DAYS,
  DEFAULT_RECENT_DAYS,
  ENV_FAILURE_CATEGORIES,
  MAX_FLAGGED_EXAMPLES,
  MIN_ACTIVE_DAYS,
  MIN_TOTAL_TASKS,
  NOT_APPLICABLE_ROUTE,
  PRIORITY_ROUTES,
  THEME_PACKET_SCHEMA_VERSION,
  THEME_REGISTRY,
  TREND_PRIORITY_ROUTES,
  TREND_STATES,
  coerceBucket,
  deriveDailyPoints,
  giniCoefficient,
  parseIsoUtc,
  sanitizeText,
  type BucketData,
  type BucketDataInput,
  type JevSliceRunner,
  type ThemePacket,
  type ThemeSpec,
  type TrendGateFn,
  type TrendGateOptions,
};

export interface MakeTrendGateOptions {
  readonly asOf?: string | Date | null | undefined;
}

export interface BuildThemePacketOptions {
  readonly trendGate?: TrendGateFn | undefined;
  readonly jevRunner?: JevSliceRunner | undefined;
}

export interface BuildBucketThemePacketsOptions extends BuildThemePacketOptions {
  readonly themeIds?: readonly string[] | undefined;
}

function normalizeAsOf(asOf: string | Date | null | undefined): string | null {
  if (asOf === null || asOf === undefined) return null;
  if (asOf instanceof Date) return asOf.toISOString().slice(0, 10);
  return asOf;
}

/** Build an AE-19 `TrendGateFn` backed by `classifyTrendWithRegimes`. */
export function makeTrendGate(
  windowMode: TrendWindowMode,
  options: MakeTrendGateOptions = {},
): TrendGateFn {
  const asOf = normalizeAsOf(options.asOf);
  return (
    dailyPoints: readonly TrendDailyPoint[],
    gateOptions: TrendGateOptions = {},
  ): MutableRow =>
    classifyTrendWithRegimes(dailyPoints, {
      metricKind: "rate",
      lowerIsBetter: gateOptions.lowerIsBetter ?? true,
      windowMode,
      recentDays: gateOptions.recentDays ?? DEFAULT_RECENT_DAYS,
      priorDays: gateOptions.baselineDays ?? DEFAULT_BASELINE_DAYS,
      regimeMarkers: (gateOptions.regimeMarkers ??
        []) as readonly RegimeMarkerInput[],
      asOf,
    }) as unknown as MutableRow;
}

/** Canonical AE-19 trend gate delegating directly to `classifyTrendWithRegimes`. */
export function defaultTrendGate(
  dailyPoints: readonly TrendDailyPoint[],
  options: TrendGateOptions = {},
): MutableRow {
  return makeTrendGate("active_days")(dailyPoints, options);
}

function sanitizeMarkers(markers: readonly RowRecord[]): MutableRow[] {
  const cleaned: MutableRow[] = [];
  for (const marker of markers) {
    const sanitized = sanitizeValue({ ...marker });
    if (
      sanitized !== null &&
      typeof sanitized === "object" &&
      !Array.isArray(sanitized)
    ) {
      cleaned.push(sanitized as MutableRow);
    }
  }
  cleaned.sort((a, b) =>
    compareStrings(asStr(a["date"], ""), asStr(b["date"], "")),
  );
  return cleaned;
}

function normalizeAe19Gate(
  raw: RowRecord,
  markers: readonly RowRecord[],
): MutableRow {
  const state = asStr(raw["trend_state"], "insufficient_history");
  const fallbackRoute = Object.hasOwn(PRIORITY_ROUTES, state)
    ? PRIORITY_ROUTES[state as keyof typeof PRIORITY_ROUTES]
    : PRIORITY_ROUTES.insufficient_history;
  const route = asStr(raw["priority_route"], "") || fallbackRoute;
  const rawMarkers = raw["regime_markers"];
  const cleanedMarkers = Array.isArray(rawMarkers)
    ? sanitizeMarkers(rawMarkers as readonly RowRecord[])
    : sanitizeMarkers(markers);
  return {
    trend_state: state,
    priority_route: route,
    recent_rate: raw["recent_rate"] ?? null,
    prior_rate: raw["prior_rate"] ?? null,
    slope: raw["slope"] ?? null,
    rate_ratio: raw["rate_ratio"] ?? null,
    wilson_overlap: raw["wilson_overlap"] ?? null,
    regime_markers: cleanedMarkers,
    active_days: asInt(raw["active_days"], 0),
    total_tasks: asInt(raw["total_tasks"], 0),
  };
}

function collectJevSlices(
  spec: ThemeSpec,
  bucket: BucketData,
  jevRunner: JevSliceRunner | undefined,
): MutableRow[] {
  const existing = bucket.jev_slices[spec.theme_id] ?? [];
  const slices = existing.map(
    (item) => sanitizeValue({ ...item }) as MutableRow,
  );
  if (!jevRunner) return slices;
  for (const actionId of spec.optional_jev_actions) {
    const candidates = bucket.jev_candidates[actionId];
    if (candidates && candidates.length > 0) {
      slices.push(
        sanitizeValue({ ...jevRunner(actionId, candidates) }) as MutableRow,
      );
    }
  }
  return slices;
}

function collectCaveats(
  spec: ThemeSpec,
  bucket: BucketData,
  themeCaveats: readonly Record<string, unknown>[],
): MutableRow[] {
  const caveats: MutableRow[] = themeCaveats.map((c) => ({ ...c }));
  if (spec.requires_code_repo && isNonCodeBucket(bucket)) {
    caveats.unshift(
      caveat(
        "not_applicable",
        `${spec.theme_id} (${spec.title}) requires a code repository; bucket ` +
          `'${bucket.project_bucket}' (class='${bucket.bucket_class}', tier='${bucket.tier}') ` +
          "is non-code and must not be scored as a code or verification failure.",
      ),
    );
  }
  for (const raw of bucket.extra_caveats) {
    if (typeof raw === "string") {
      caveats.push(caveat("context_note", raw));
    } else {
      caveats.push(sanitizeValue({ ...raw }) as MutableRow);
    }
  }
  return caveats;
}

/** Build a canonical deterministic ThemePacket JSON object for one `(bucket, themeId)`. */
export function buildThemePacket(
  themeId: string,
  bucketData: BucketDataInput | RowRecord,
  options: BuildThemePacketOptions = {},
): ThemePacket {
  if (!Object.hasOwn(THEME_REGISTRY, themeId)) {
    throw new RangeError(`unknown theme_id: ${themeId}`);
  }
  const spec = THEME_REGISTRY[themeId]!;
  const bucket = coerceBucket(bucketData);
  const gateFn = options.trendGate ?? defaultTrendGate;
  const recentDays = asInt(
    Object.hasOwn(bucket.windows, "recent_days")
      ? bucket.windows["recent_days"]
      : DEFAULT_RECENT_DAYS,
  );
  const baselineDays = asInt(
    Object.hasOwn(bucket.windows, "baseline_days")
      ? bucket.windows["baseline_days"]
      : DEFAULT_BASELINE_DAYS,
  );
  const dailyPoints = deriveDailyPoints(spec, bucket);
  const ae19Raw = gateFn(dailyPoints, {
    lowerIsBetter: spec.lower_is_better,
    regimeMarkers: bucket.regime_markers,
    recentDays,
    baselineDays,
  });
  let ae19Gate = normalizeAe19Gate(ae19Raw, bucket.regime_markers);
  if (spec.theme_id === "TH-13" && !bucket.safety_daily_available) {
    ae19Gate = {
      ...ae19Gate,
      trend_state: "unavailable",
      priority_route: "hold_low_n",
      recent_rate: null,
      prior_rate: null,
      slope: null,
      rate_ratio: null,
      wilson_overlap: null,
    };
  }
  const [rawTables, flagged, themeCaveats] = THEME_BUILDERS[themeId]!(bucket);
  const notApplicable = spec.requires_code_repo && isNonCodeBucket(bucket);
  if (notApplicable) {
    ae19Gate["priority_route"] = NOT_APPLICABLE_ROUTE;
  }
  const tables: MutableRow = { applicable: !notApplicable, ...rawTables };
  return {
    schema_version: THEME_PACKET_SCHEMA_VERSION,
    theme_id: spec.theme_id,
    title: spec.title,
    project_bucket: bucket.project_bucket,
    bucket_class: bucket.bucket_class,
    tier: bucket.tier,
    windows: sanitizeValue({
      recent_days: recentDays,
      baseline_days: baselineDays,
      ...bucket.windows,
    }) as MutableRow,
    ae18_baseline: sanitizeValue({ ...bucket.ae18_baseline }) as MutableRow,
    ae19_gate: ae19Gate,
    deterministic_tables: sanitizeValue(tables) as MutableRow,
    jev_slices: collectJevSlices(spec, bucket, options.jevRunner),
    flagged_examples: flagged.map((item) => sanitizeValue(item) as MutableRow),
    data_caveats: collectCaveats(spec, bucket, themeCaveats),
  };
}

/** Build deterministic theme packets for all (or selected) themes within one bucket. */
export function buildBucketThemePackets(
  bucketData: BucketDataInput | RowRecord,
  options: BuildBucketThemePacketsOptions = {},
): ThemePacket[] {
  const selected = options.themeIds ?? Object.keys(THEME_REGISTRY);
  return selected.map((themeId) =>
    buildThemePacket(themeId, bucketData, {
      trendGate: options.trendGate,
      jevRunner: options.jevRunner,
    }),
  );
}

/** Build per-bucket theme packets for a sequence of buckets keyed by `project_bucket`. */
export function buildAllThemePackets(
  buckets: readonly (BucketDataInput | RowRecord)[],
  options: BuildBucketThemePacketsOptions = {},
): Record<string, ThemePacket[]> {
  const output: Record<string, ThemePacket[]> = {};
  for (const rawBucket of buckets) {
    const bucket = coerceBucket(rawBucket);
    output[bucket.project_bucket] = buildBucketThemePackets(bucket, options);
  }
  return output;
}
