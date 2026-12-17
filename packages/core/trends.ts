/**
 * Trend classification and regime-marker alignment matching
 * `src/agent_introspection/diagnosis/trends.py`.
 *
 * Re-exports all shared primitives from `dashboard/server/trend-classifier.ts`
 * and adds the Python-only `asOf` active-day selection, regime-marker alignment,
 * and full `classify_trend` dictionary shape.
 *
 * Pure ES2022 / Node >=18 compatible with zero third-party dependencies.
 */

import {
  DEFAULT_PRIOR_DAYS,
  DEFAULT_RECENT_DAYS,
  PRIORITY_ROUTES,
  classifyTrendWindows,
  type ClassifyTrendOptions,
  type TrendClassification,
  type TrendDailyPoint,
} from "../../dashboard/server/trend-classifier";

export {
  CONTINUOUS_IMPROVE_REL,
  CONTINUOUS_RESOLVED_REL,
  CONTINUOUS_WORSEN_REL,
  DEFAULT_PRIOR_DAYS,
  DEFAULT_RECENT_DAYS,
  MIN_TREND_ACTIVE_DAYS,
  MIN_TREND_TASKS,
  MK_ALPHA,
  PRIORITY_ROUTES,
  RATE_MIN_ABS_CHANGE,
  RATE_MIN_REL_CHANGE,
  RATE_RESOLVED_NEAR_ZERO_MAX,
  RATE_RESOLVED_NEAR_ZERO_REDUCTION,
  RATE_RESOLVED_REDUCTION,
  SPIKE_MAD_SIGMA_MULT,
  SPIKE_MAX_FRACTION,
  SPIKE_MIN_MAX_DAYS,
  SPIKE_RATE_ADD,
  SPIKE_RATE_MEDIAN_DRIFT_MAX,
  SPIKE_RATE_MULT,
  classifyTrend,
  classifyTrendWindows,
  erfc,
  mannKendallTest,
  selectActiveDayWindows,
  theilSenSlope,
  weightedRatioInterval,
  wilsonInterval,
  type ClassifyTrendOptions,
  type MannKendallResult,
  type TrendClassification,
  type TrendDailyPoint,
  type TrendMetricKind,
  type TrendWeightKind,
  type TrendWindowMode,
} from "../../dashboard/server/trend-classifier";

export const TREND_STATES = [
  "improving_resolved",
  "improving_partial",
  "persistent_flat",
  "worsening_emerging",
  "episodic_spike",
  "insufficient_history",
] as const;

export type TrendState = (typeof TREND_STATES)[number];

export const NOT_APPLICABLE_ROUTE = "not_applicable" as const;

export const VALID_PRIORITY_ROUTES: ReadonlySet<string> = new Set([
  ...Object.values(PRIORITY_ROUTES),
  NOT_APPLICABLE_ROUTE,
]);

export interface ActiveDayWindowOptions {
  readonly recentDays?: number | undefined;
  readonly priorDays?: number | undefined;
  readonly asOf?: string | null | undefined;
}

export type RegimeMarkerInput = Readonly<Record<string, unknown>> & {
  readonly date?: string | null | undefined;
  readonly ts?: string | null | undefined;
  readonly kind?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly label?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly summary?: string | null | undefined;
};

export type AlignedRegimeMarker = Record<string, unknown> & {
  date: string;
  kind: string;
  label: string;
};

export interface ClassifyTrendWithRegimesOptions extends ClassifyTrendOptions {
  readonly regimeMarkers?: readonly RegimeMarkerInput[] | undefined;
}

export type TrendClassificationWithRegimes = TrendClassification & {
  regime_markers: AlignedRegimeMarker[];
};

const DAY_MS = 86_400_000;

function compareCodePoint(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function finiteNonneg(value: unknown): number {
  if (typeof value === "boolean" || value === null || value === undefined) {
    return 0;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function pointTasks(point: TrendDailyPoint): number {
  if (point.tasks !== undefined && point.tasks !== null) {
    return Math.max(0, Math.trunc(Number(point.tasks)));
  }
  if (point.denominator === undefined || point.denominator === null) {
    return 0;
  }
  return Math.max(0, Math.trunc(Number(point.denominator)));
}

function pointIsActive(point: TrendDailyPoint): boolean {
  if (finiteNonneg(point.denominator) > 0) return true;
  if (point.tasks !== undefined && point.tasks !== null) {
    return pointTasks(point) > 0;
  }
  return false;
}

function pointDate(point: TrendDailyPoint): string {
  return typeof point.date === "string" && point.date.length >= 10
    ? point.date.slice(0, 10)
    : "";
}

function parseIsoDayMs(isoDay: string): number {
  return Date.parse(`${isoDay.slice(0, 10)}T00:00:00.000Z`);
}

function normalizeCutoff(asOf: string | null | undefined): string | null {
  return typeof asOf === "string" && asOf.length >= 10
    ? asOf.slice(0, 10)
    : null;
}

/** Select recent and prior windows from active days (`tasks > 0`) on or before `asOf`. */
export function selectActiveDayWindowsWithAsOf(
  dailyPoints: readonly TrendDailyPoint[],
  options: ActiveDayWindowOptions = {},
): [TrendDailyPoint[], TrendDailyPoint[]] {
  const recentDays = options.recentDays ?? DEFAULT_RECENT_DAYS;
  const priorDays = options.priorDays ?? DEFAULT_PRIOR_DAYS;
  if (recentDays < 1 || priorDays < 1) {
    throw new RangeError("recentDays and priorDays must be >= 1");
  }
  const cutoff = normalizeCutoff(options.asOf);
  const active = dailyPoints
    .filter((pt) => {
      if (!pointIsActive(pt)) return false;
      const day = pointDate(pt);
      return day !== "" && (cutoff === null || day <= cutoff);
    })
    .toSorted((a, b) => compareCodePoint(pointDate(a), pointDate(b)));
  const recent = active.slice(-recentDays);
  const beforeRecent =
    active.length > recentDays ? active.slice(0, -recentDays) : [];
  const prior = beforeRecent.slice(-priorDays);
  return [recent, prior];
}

function selectCalendarWindows(
  dailyPoints: readonly TrendDailyPoint[],
  recentDays: number,
  priorDays: number,
  asOf: string | null | undefined,
): [TrendDailyPoint[], TrendDailyPoint[]] {
  const dated = dailyPoints
    .map((pt): [string, TrendDailyPoint] => [pointDate(pt), pt])
    .filter(([day]) => day !== "")
    .toSorted((a, b) => compareCodePoint(a[0], b[0]));
  if (dated.length === 0) return [[], []];
  const cutoff = normalizeCutoff(asOf);
  const endMs = parseIsoDayMs(cutoff ?? dated[dated.length - 1]![0]);
  const recentStartMs = endMs - (recentDays - 1) * DAY_MS;
  const priorEndMs = recentStartMs - DAY_MS;
  const priorStartMs = priorEndMs - (priorDays - 1) * DAY_MS;
  const recent: TrendDailyPoint[] = [];
  const prior: TrendDailyPoint[] = [];
  for (const [isoDay, pt] of dated) {
    if (!pointIsActive(pt)) continue;
    const dayMs = parseIsoDayMs(isoDay);
    if (dayMs >= recentStartMs && dayMs <= endMs) {
      recent.push(pt);
    } else if (dayMs >= priorStartMs && dayMs <= priorEndMs) {
      prior.push(pt);
    }
  }
  return [recent, prior];
}

function firstTruthyString(
  candidates: readonly unknown[],
  fallback: string,
): string {
  for (const value of candidates) {
    if (value) return String(value);
  }
  return fallback;
}

function compareAlignedMarkers(
  a: AlignedRegimeMarker,
  b: AlignedRegimeMarker,
): number {
  return (
    compareCodePoint(a.date, b.date) ||
    compareCodePoint(a.kind, b.kind) ||
    compareCodePoint(a.label, b.label)
  );
}

/** Align regime-change markers falling within `[startDate, endDate]`. */
export function alignRegimeMarkers(
  regimeMarkers: readonly RegimeMarkerInput[],
  startDate: string,
  endDate: string,
): AlignedRegimeMarker[] {
  if (!startDate || !endDate || startDate > endDate) {
    return [];
  }
  const aligned: AlignedRegimeMarker[] = [];
  for (const marker of regimeMarkers) {
    const rawDate = firstTruthyString([marker.date, marker.ts], "");
    const isoDate = rawDate.slice(0, 10);
    if (isoDate.length !== 10 || isoDate < startDate || isoDate > endDate) {
      continue;
    }
    aligned.push({
      ...marker,
      date: isoDate,
      kind: firstTruthyString([marker.kind, marker.category], "unknown"),
      label: firstTruthyString(
        [marker.label, marker.description, marker.summary],
        "",
      ),
    });
  }
  return aligned.toSorted(compareAlignedMarkers);
}

const VALID_WINDOW_MODES = new Set<string>(["calendar", "active_days"]);
const VALID_WEIGHT_KINDS = new Set<string>(["auto", "counts", "continuous"]);

interface ValidatedTrendOptions {
  readonly windowMode: "calendar" | "active_days";
  readonly weightKind: "auto" | "counts" | "continuous";
  readonly recentDays: number;
  readonly priorDays: number;
}

function validateRegimeTrendOptions(
  options: ClassifyTrendWithRegimesOptions,
): ValidatedTrendOptions {
  const windowMode = options.windowMode ?? "calendar";
  const weightKind = options.weightKind ?? "auto";
  const recentDays = options.recentDays ?? DEFAULT_RECENT_DAYS;
  const priorDays = options.priorDays ?? DEFAULT_PRIOR_DAYS;
  if (!VALID_WINDOW_MODES.has(windowMode)) {
    throw new RangeError("window_mode must be 'calendar' or 'active_days'");
  }
  if (!VALID_WEIGHT_KINDS.has(weightKind)) {
    throw new RangeError(
      "weight_kind must be 'auto', 'counts', or 'continuous'",
    );
  }
  if (recentDays < 1 || priorDays < 1) {
    throw new RangeError("recent_days and prior_days must be >= 1");
  }
  return { windowMode, weightKind, recentDays, priorDays };
}

/** Classify an AE-19 longitudinal trend and attach aligned regime markers. */
export function classifyTrendWithRegimes(
  dailyPoints: readonly TrendDailyPoint[],
  options: ClassifyTrendWithRegimesOptions = {},
): TrendClassificationWithRegimes {
  const { windowMode, weightKind, recentDays, priorDays } =
    validateRegimeTrendOptions(options);

  const [recentWin, priorWin] =
    windowMode === "active_days"
      ? selectActiveDayWindowsWithAsOf(dailyPoints, {
          recentDays,
          priorDays,
          asOf: options.asOf,
        })
      : selectCalendarWindows(dailyPoints, recentDays, priorDays, options.asOf);

  const base = classifyTrendWindows(recentWin, priorWin, {
    metricKind: options.metricKind,
    weightKind,
    lowerIsBetter: options.lowerIsBetter,
    windowMode,
    recentDays,
    priorDays,
    asOf: options.asOf,
  });

  const ordered = [...priorWin, ...recentWin];
  const regimeMarkers =
    ordered.length > 0
      ? alignRegimeMarkers(
          options.regimeMarkers ?? [],
          pointDate(ordered[0]!),
          pointDate(ordered[ordered.length - 1]!),
        )
      : [];

  return {
    ...base,
    regime_markers: regimeMarkers,
  };
}
