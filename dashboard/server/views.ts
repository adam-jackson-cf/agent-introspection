import type {
  AnalyticalViewId,
  SafetyHygiene,
  WindowMode,
} from "../src/contracts";
import {
  overviewQueries,
  overviewThemeHealthQuery,
  overviewThemePocketsQuery,
  overviewTrendsQuery,
} from "./views/overview";
import {
  safetyActiveLookbackBoundsQuery,
  safetyByHarnessQuery,
  safetyByKindQuery,
  safetyByModelQuery,
  safetyByProjectQuery,
  safetyByTaskTypeQuery,
  safetyByToolQuery,
  safetyQueries,
  safetySummaryQuery,
} from "./views/safety";
import {
  SESSION_BOUNDS_QUERY,
  SESSION_CALLS_PAGE_QUERIES,
  SESSION_PAGE_SIZE,
  SESSION_PREDATES_SNAPSHOT_QUERY,
  SESSION_QUERIES,
  SESSION_SAFETY_PAGE_QUERIES,
  SESSION_SIGNALS_PAGE_QUERIES,
} from "./views/session";
import {
  BUCKET_CLASS_FILTER,
  BUCKET_FILTER,
  bucketClassFilter,
  bucketFilter,
  bucketScope,
  cleanInteractiveScope,
  ENABLED_HARNESSES,
  escapeClickHouseString,
  FACET_QUERIES,
  HARNESS_FILTER,
  inWindow,
  MIN_RATE_N,
  probeExecError,
  WINDOW_SCOPE_TOTALS,
  type ViewQueries,
} from "./views/sql-base";
import { STATIC_THEME_QUERIES } from "./views/static-themes";
import { themeTrendQuery } from "./views/trend-query";
import {
  OVERVIEW_THEME_HEALTH_SPECS,
  THEME_TREND_SPECS,
} from "./views/trend-specs";
import {
  applyTrendClassificationToViewData,
  buildOverviewVerdict,
  buildThemeVerdict,
} from "./views/verdicts";

export {
  applyTrendClassificationToViewData,
  BUCKET_CLASS_FILTER,
  BUCKET_FILTER,
  bucketClassFilter,
  bucketFilter,
  bucketScope,
  buildOverviewVerdict,
  buildThemeVerdict,
  cleanInteractiveScope,
  ENABLED_HARNESSES,
  escapeClickHouseString,
  FACET_QUERIES,
  HARNESS_FILTER,
  inWindow,
  MIN_RATE_N,
  OVERVIEW_THEME_HEALTH_SPECS,
  overviewQueries,
  overviewThemeHealthQuery,
  overviewThemePocketsQuery,
  overviewTrendsQuery,
  probeExecError,
  safetyActiveLookbackBoundsQuery,
  safetyByHarnessQuery,
  safetyByKindQuery,
  safetyByModelQuery,
  safetyByProjectQuery,
  safetyByTaskTypeQuery,
  safetyByToolQuery,
  safetyQueries,
  safetySummaryQuery,
  SESSION_BOUNDS_QUERY,
  SESSION_CALLS_PAGE_QUERIES,
  SESSION_PAGE_SIZE,
  SESSION_PREDATES_SNAPSHOT_QUERY,
  SESSION_QUERIES,
  SESSION_SAFETY_PAGE_QUERIES,
  SESSION_SIGNALS_PAGE_QUERIES,
  THEME_TREND_SPECS,
  themeTrendQuery,
  type ViewQueries,
};

export const viewQueriesFor = (
  id: AnalyticalViewId,
  windowMode: WindowMode = "calendar",
  options?: {
    hygiene?: SafetyHygiene;
    activeLookbackFloor?: string | null;
  },
): ViewQueries => {
  const floor = options?.activeLookbackFloor ?? null;
  if (id === "overview") return overviewQueries(windowMode, floor);
  if (id === "safety") {
    return safetyQueries(windowMode, options?.hygiene ?? "all", floor);
  }
  return {
    trend: themeTrendQuery(id, windowMode, floor),
    scope_totals: WINDOW_SCOPE_TOTALS,
    ...STATIC_THEME_QUERIES[id],
  };
};

export const VIEW_QUERIES: Record<AnalyticalViewId, ViewQueries> = {
  overview: viewQueriesFor("overview", "calendar"),
  verification: viewQueriesFor("verification", "calendar"),
  instruction: viewQueriesFor("instruction", "calendar"),
  tools: viewQueriesFor("tools", "calendar"),
  models: viewQueriesFor("models", "calendar"),
  context: viewQueriesFor("context", "calendar"),
  friction: viewQueriesFor("friction", "calendar"),
  cost: viewQueriesFor("cost", "calendar"),
  safety: viewQueriesFor("safety", "calendar"),
};
