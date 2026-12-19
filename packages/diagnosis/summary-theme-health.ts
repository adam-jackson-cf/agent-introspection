/**
 * Portfolio-wide TH-01..TH-13 health trends and Best/Worst project pockets for `diagnose summary`.
 *
 * Parity port of `compute_portfolio_theme_health` in `src/agent_introspection/diagnosis/theme_rollups.py`.
 */

import {
  DEFAULT_PRIOR_DAYS,
  DEFAULT_RECENT_DAYS,
  type TrendWindowMode,
  classifyTrendWithRegimes,
} from "../core/trends";
import { type SqlRow, roundHalfEven } from "./sql";
import { type SafetyDailyCaveat } from "./summary-safety-daily";
import {
  POCKET_MIN_DEN,
  PORTFOLIO_THEME_META,
  type PortfolioThemeMeta,
  type RollupTotals,
  THEME_TITLES,
} from "./summary-theme-meta";
import {
  bucketPocketSummary,
  portfolioDailyPoints,
  portfolioThemeExtras,
  selectWindowPoints,
  shiftIsoDate,
  toUtcIsoDate,
} from "./summary-theme-pockets";
import {
  aggregateRollupsByBucket,
  aggregateRollupsByBucketDays,
  aggregateRollupsByDay,
  mergeSafetyDailyIntoByDay,
} from "./summary-theme-rollups";

export { shiftIsoDate, toUtcIsoDate } from "./summary-theme-pockets";

export interface PortfolioThemeHealthEntry {
  readonly theme_id: string;
  readonly title: string;
  readonly metric: string;
  readonly den_unit: string;
  readonly status?: "unavailable";
  readonly state: string;
  readonly priority_route: string;
  readonly recent_rate: number | null;
  readonly prior_rate: number | null;
  readonly rate_ratio: number | null;
  readonly recent_tasks: number;
  readonly recent_den: number;
  readonly active_days: number;
  readonly total_tasks: number;
  readonly qualifying_projects: number;
  readonly best_bucket: string | null;
  readonly best_rate: number | null;
  readonly worst_bucket: string | null;
  readonly worst_rate: number | null;
  readonly spread_pp: number | null;
  readonly errored_spend_share?: number | null;
  readonly unattributed_rate?: number | null;
  readonly data_caveats?: SafetyDailyCaveat[];
}

export interface PortfolioThemeHealthOptions {
  readonly safetyDailyRows?: readonly SqlRow[] | undefined;
  readonly safetyDailyAvailable?: boolean | undefined;
  readonly safetyDailyCaveats?: readonly SafetyDailyCaveat[] | undefined;
  readonly pocketDays?: number | undefined;
  readonly windowMode?: TrendWindowMode | undefined;
  readonly recentDays?: number | undefined;
  readonly priorDays?: number | undefined;
  readonly asOf?: string | Date | null | undefined;
  readonly minPocketDen?: number | undefined;
}

interface ResolvedPortfolioCtx {
  readonly windowMode: TrendWindowMode;
  readonly recentDays: number;
  readonly priorDays: number;
  readonly endIso: string;
  readonly minPocketDen: number;
  readonly byBucket: ReadonlyMap<string, RollupTotals>;
  readonly pocketTotals: RollupTotals;
  readonly rollupRows: readonly SqlRow[];
  readonly activeSafetyRows: readonly SqlRow[];
}

function buildPortfolioEntry(
  meta: PortfolioThemeMeta,
  byDay: ReadonlyMap<string, RollupTotals>,
  ctx: ResolvedPortfolioCtx,
): PortfolioThemeHealthEntry {
  const [themeId, metric, denUnit, continuous] = meta;
  const points = portfolioDailyPoints(byDay, themeId, continuous);
  const gate = classifyTrendWithRegimes(points, {
    metricKind: "rate",
    weightKind: continuous ? "continuous" : "counts",
    lowerIsBetter: true,
    windowMode: ctx.windowMode,
    recentDays: ctx.recentDays,
    priorDays: ctx.priorDays,
    asOf: ctx.endIso,
  });
  const [recentWin] = selectWindowPoints(
    points,
    ctx.windowMode,
    ctx.recentDays,
    ctx.priorDays,
    ctx.endIso,
  );
  const pocketBuckets =
    ctx.windowMode === "active_days"
      ? aggregateRollupsByBucketDays(
          ctx.rollupRows,
          new Set(recentWin.map((pt) => pt.date)),
          ctx.activeSafetyRows,
        )
      : ctx.byBucket;
  const rates =
    gate.trend_state === "insufficient_history"
      ? { recent_rate: null, prior_rate: null, rate_ratio: null }
      : {
          recent_rate: gate.recent_rate,
          prior_rate: gate.prior_rate,
          rate_ratio: gate.rate_ratio,
        };
  return {
    theme_id: themeId,
    title: THEME_TITLES[themeId]!,
    metric,
    den_unit: denUnit,
    state: gate.trend_state,
    priority_route: gate.priority_route,
    ...rates,
    recent_tasks: recentWin.reduce(
      (sum, pt) => sum + Math.trunc(Number(pt.tasks ?? 0)),
      0,
    ),
    recent_den: roundHalfEven(
      recentWin.reduce((sum, pt) => sum + Number(pt.denominator ?? 0), 0),
      4,
    ),
    active_days: gate.active_days,
    total_tasks: gate.total_tasks,
    ...bucketPocketSummary(pocketBuckets, themeId, denUnit, ctx.minPocketDen),
    ...portfolioThemeExtras(themeId, ctx.pocketTotals),
  };
}

function buildUnavailableTh13Entry(
  meta: PortfolioThemeMeta,
  byDay: ReadonlyMap<string, RollupTotals>,
  ctx: ResolvedPortfolioCtx,
  caveats: readonly SafetyDailyCaveat[],
): PortfolioThemeHealthEntry {
  const [themeId, metric, denUnit, continuous] = meta;
  const points = portfolioDailyPoints(byDay, themeId, continuous);
  const [recentWin, priorWin] = selectWindowPoints(
    points,
    ctx.windowMode,
    ctx.recentDays,
    ctx.priorDays,
    ctx.endIso,
  );
  const ordered = [...priorWin, ...recentWin];
  return {
    theme_id: themeId,
    title: THEME_TITLES[themeId]!,
    metric,
    den_unit: denUnit,
    status: "unavailable",
    state: "unavailable",
    priority_route: "hold_low_n",
    recent_rate: null,
    prior_rate: null,
    rate_ratio: null,
    recent_tasks: recentWin.reduce(
      (s, pt) => s + Math.trunc(Number(pt.tasks ?? 0)),
      0,
    ),
    recent_den: roundHalfEven(
      recentWin.reduce((s, pt) => s + Number(pt.denominator ?? 0), 0),
      4,
    ),
    active_days: ordered.length,
    total_tasks: ordered.reduce(
      (s, pt) => s + Math.trunc(Number(pt.tasks ?? 0)),
      0,
    ),
    qualifying_projects: 0,
    best_bucket: null,
    best_rate: null,
    worst_bucket: null,
    worst_rate: null,
    spread_pp: null,
    data_caveats: caveats.map((c) => ({ ...c })),
  };
}

function sumPocketTotals(
  byBucket: ReadonlyMap<string, RollupTotals>,
): RollupTotals {
  const totals: RollupTotals = {};
  for (const [bname, vals] of byBucket.entries()) {
    if (bname === "unattributed") {
      totals["_unattributed_tasks"] =
        (totals["_unattributed_tasks"] ?? 0.0) + (vals["tasks"] ?? 0.0);
    }
    for (const [key, val] of Object.entries(vals)) {
      totals[key] = (totals[key] ?? 0.0) + val;
    }
  }
  return totals;
}

const DEFAULT_SAFETY_UNAVAILABLE_CAVEAT: SafetyDailyCaveat = {
  code: "safety_daily_unavailable",
  severity: "warning",
  message:
    "Safety daily aggregation query failed; TH-13 portfolio trend and pockets " +
    "are unavailable rather than substituting zero.",
};

interface NormalizedPortfolioOpts {
  readonly safetyDailyAvailable: boolean;
  readonly activeSafetyRows: readonly SqlRow[];
  readonly caveats: readonly SafetyDailyCaveat[];
  readonly pocketDays: number;
  readonly windowMode: TrendWindowMode;
  readonly recentDays: number;
  readonly priorDays: number;
  readonly endIso: string;
  readonly minPocketDen: number;
}

function resolveSafetyOptions(options: PortfolioThemeHealthOptions): {
  readonly safetyDailyAvailable: boolean;
  readonly activeSafetyRows: readonly SqlRow[];
  readonly caveats: readonly SafetyDailyCaveat[];
} {
  const safetyDailyAvailable = options.safetyDailyAvailable ?? true;
  const rawSafety = options.safetyDailyRows ?? [];
  const rawCaveats = options.safetyDailyCaveats ?? [];
  return {
    safetyDailyAvailable,
    activeSafetyRows: safetyDailyAvailable ? rawSafety : [],
    caveats:
      rawCaveats.length > 0 ? rawCaveats : [DEFAULT_SAFETY_UNAVAILABLE_CAVEAT],
  };
}

function normalizePortfolioOptions(
  options: PortfolioThemeHealthOptions,
): NormalizedPortfolioOpts {
  return {
    ...resolveSafetyOptions(options),
    pocketDays: options.pocketDays ?? 14,
    windowMode: options.windowMode ?? "calendar",
    recentDays: options.recentDays ?? DEFAULT_RECENT_DAYS,
    priorDays: options.priorDays ?? DEFAULT_PRIOR_DAYS,
    endIso: toUtcIsoDate(options.asOf),
    minPocketDen: options.minPocketDen ?? POCKET_MIN_DEN,
  };
}

/** Compute portfolio-wide TH-01..TH-13 health trends and Best/Worst project pockets. */
export function computePortfolioThemeHealth(
  rollupRows: readonly SqlRow[],
  options: PortfolioThemeHealthOptions = {},
): PortfolioThemeHealthEntry[] {
  const norm = normalizePortfolioOptions(options);
  const byDay = aggregateRollupsByDay(rollupRows);
  if (norm.activeSafetyRows.length > 0) {
    mergeSafetyDailyIntoByDay(byDay, norm.activeSafetyRows);
  }
  const pocketStart = shiftIsoDate(
    norm.endIso,
    -(Math.max(1, norm.pocketDays) - 1),
  );
  const byBucket = aggregateRollupsByBucket(
    rollupRows,
    pocketStart,
    norm.endIso,
    norm.activeSafetyRows,
  );
  const ctx: ResolvedPortfolioCtx = {
    windowMode: norm.windowMode,
    recentDays: norm.recentDays,
    priorDays: norm.priorDays,
    endIso: norm.endIso,
    minPocketDen: norm.minPocketDen,
    byBucket,
    pocketTotals: sumPocketTotals(byBucket),
    rollupRows,
    activeSafetyRows: norm.activeSafetyRows,
  };
  return PORTFOLIO_THEME_META.map((meta) =>
    meta[0] === "TH-13" && !norm.safetyDailyAvailable
      ? buildUnavailableTh13Entry(meta, byDay, ctx, norm.caveats)
      : buildPortfolioEntry(meta, byDay, ctx),
  );
}
