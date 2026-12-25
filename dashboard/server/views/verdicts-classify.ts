import {
  toTrendState,
  type AnalyticalViewId,
  type Row,
  type WindowMode,
} from "../../src/contracts";
import { buildOverviewHighlights, buildThemePockets } from "../theme-pockets";
import {
  classifyTrendWindows,
  type TrendDailyPoint,
} from "../trend-classifier";
import { OVERVIEW_POCKET_SPECS } from "./overview-pockets";
import { TREND_ORDER } from "./sql-base";
import { THEME_TREND_SPECS } from "./trend-specs";
import {
  buildSparklineArrays,
  extractTrendWindows,
  isTaskSubsetDenominated,
  isTokenDenominated,
  stripTrendInternal,
  sumTrendTasks,
} from "./verdicts-windows";

type TrendRowOptions = {
  clampTasksToDen: boolean;
  continuousWeights: boolean;
  gatedSecondaries: readonly string[];
  includeSparkline?: boolean;
};

function secondaryTrendStates(
  row: Row,
  aliases: readonly string[],
  windowMode: WindowMode,
  asOf: string | undefined,
): Row {
  const states: Row = {};
  for (const alias of aliases) {
    const windows = extractTrendWindows(
      row,
      `_trend_${alias}`,
      true,
      windowMode,
      asOf,
    );
    if (windows === null) continue;
    states[`${alias}_trend_state`] = classifyTrendWindows(...windows, {
      metricKind: "rate",
      lowerIsBetter: true,
    }).trend_state;
  }
  return states;
}

function buildTrendTaskUpdates(
  clean: Row,
  totalTasks: number,
  recentWin: readonly TrendDailyPoint[],
  priorWin: readonly TrendDailyPoint[],
): Row {
  const out: Row = {};
  if ("tasks" in clean) out["tasks"] = totalTasks;
  if ("recent_tasks" in clean) out["recent_tasks"] = sumTrendTasks(recentWin);
  if ("prior_tasks" in clean) out["prior_tasks"] = sumTrendTasks(priorWin);
  return out;
}

function insufficientHistoryOverrides(clean: Row, trendState: string): Row {
  if (trendState !== "insufficient_history") return {};
  const overrides: Row = {};
  for (const key of [
    "recent_failure_rate",
    "prior_failure_rate",
    "recent_rate",
    "prior_rate",
    "rate_ratio",
    "recent_cache_hit_rate",
    "prior_cache_hit_rate",
    "recent_proactive_gap_rate",
    "prior_proactive_gap_rate",
    "recent_missed_rate",
    "prior_missed_rate",
    "prior_verify_rate",
  ]) {
    if (key in clean) overrides[key] = null;
  }
  return overrides;
}

function activeDayUpdates(
  clean: Row,
  activeDays: number,
  recentDays: number,
  priorDays: number,
): Row {
  const updates: Row = {};
  if ("active_days" in clean) updates["active_days"] = activeDays;
  if ("recent_active_days" in clean) updates["recent_active_days"] = recentDays;
  if ("prior_active_days" in clean) updates["prior_active_days"] = priorDays;
  return updates;
}

function classifyTrendRow(
  row: Row,
  windowMode: WindowMode,
  asOf: string | undefined,
  options: TrendRowOptions,
): Row {
  const windows = extractTrendWindows(
    row,
    "_trend",
    options.clampTasksToDen,
    windowMode,
    asOf,
  );
  if (windows === null) return row;
  const [recentWin, priorWin] = windows;
  const result = classifyTrendWindows(recentWin, priorWin, {
    metricKind: "rate",
    weightKind: options.continuousWeights ? "continuous" : "auto",
    lowerIsBetter: true,
  });
  const clean = stripTrendInternal(row);
  return {
    ...clean,
    trend_state: result.trend_state,
    ...secondaryTrendStates(row, options.gatedSecondaries, windowMode, asOf),
    ...(options.includeSparkline
      ? buildSparklineArrays(priorWin, recentWin)
      : {}),
    ...buildTrendTaskUpdates(clean, result.total_tasks, recentWin, priorWin),
    ...activeDayUpdates(
      clean,
      result.active_days,
      recentWin.length,
      priorWin.length,
    ),
    ...insufficientHistoryOverrides(clean, result.trend_state),
  };
}

const trendRowOptions = (
  viewId: AnalyticalViewId,
  dataset: "trends" | "theme_health" | "trend",
  row: Row,
): TrendRowOptions => ({
  clampTasksToDen: isTaskSubsetDenominated(viewId, dataset, row),
  continuousWeights: isTokenDenominated(viewId, dataset, row),
  includeSparkline: viewId === "overview",
  gatedSecondaries:
    dataset === "trend" && viewId !== "overview"
      ? (THEME_TREND_SPECS[viewId].secondaries ?? [])
          .filter((sec) => sec.trendGate)
          .map((sec) => sec.alias)
      : [],
});

const trendStateRank = (row: Row): number => {
  const idx = TREND_ORDER.indexOf(toTrendState(row["trend_state"]));
  return idx < 0 ? TREND_ORDER.length : idx;
};

function sortOverviewTrends(rows: Row[]): Row[] {
  return rows.toSorted((a, b) => {
    const rankDiff = trendStateRank(a) - trendStateRank(b);
    if (rankDiff !== 0) return rankDiff;
    const taskDiff = Number(b["tasks"] ?? 0) - Number(a["tasks"] ?? 0);
    if (taskDiff !== 0) return taskDiff;
    return String(a["project_bucket"] ?? "").localeCompare(
      String(b["project_bucket"] ?? ""),
    );
  });
}

const asOfFromEndIso = (endIso: string): string | undefined => {
  const ms = Date.parse(endIso);
  return Number.isFinite(ms)
    ? new Date(ms - 1000).toISOString().slice(0, 10)
    : undefined;
};

export function applyTrendClassificationToViewData(
  id: AnalyticalViewId,
  data: Record<string, Row[]>,
  windowMode: WindowMode,
  endIso: string,
): Record<string, Row[]> {
  const asOf = asOfFromEndIso(endIso);
  if (id === "overview") {
    const trends = sortOverviewTrends(
      (data["trends"] ?? []).map((row) =>
        classifyTrendRow(
          row,
          windowMode,
          asOf,
          trendRowOptions(id, "trends", row),
        ),
      ),
    );
    const themeHealth = (data["theme_health"] ?? []).map((row) =>
      classifyTrendRow(
        row,
        windowMode,
        asOf,
        trendRowOptions(id, "theme_health", row),
      ),
    );
    const themePockets =
      "theme_pockets" in data
        ? buildThemePockets(data["theme_pockets"] ?? [], OVERVIEW_POCKET_SPECS)
        : undefined;
    const highlights = buildOverviewHighlights(
      themeHealth,
      themePockets ?? [],
      trends,
    );
    return themePockets
      ? {
          ...data,
          trends,
          theme_health: themeHealth,
          theme_pockets: themePockets,
          highlights,
        }
      : { ...data, trends, theme_health: themeHealth, highlights };
  }
  const scopeRow = data["scope_totals"]?.[0];
  const trend = (data["trend"] ?? []).map((row, idx) => {
    const classified = classifyTrendRow(
      row,
      windowMode,
      asOf,
      trendRowOptions(id, "trend", row),
    );
    if (idx !== 0 || !scopeRow) return classified;
    return {
      ...classified,
      unfiltered_tasks: scopeRow["unfiltered_tasks"],
      unfiltered_tool_calls: scopeRow["unfiltered_tool_calls"],
      unfiltered_edited_source_tasks:
        scopeRow["unfiltered_edited_source_tasks"],
      unfiltered_labelled_tasks: scopeRow["unfiltered_labelled_tasks"],
    };
  });
  return { ...data, trend };
}
