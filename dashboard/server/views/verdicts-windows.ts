import {
  type AnalyticalViewId,
  type Row,
  type WindowMode,
} from "../../src/contracts";
import { toNum as positiveNumber } from "../theme-pockets";
import {
  DEFAULT_PRIOR_DAYS,
  DEFAULT_RECENT_DAYS,
  type TrendDailyPoint,
} from "../trend-classifier";

const AE19_DAY_MS = 86_400_000;
const AE19_WINDOW_DAYS = DEFAULT_RECENT_DAYS + DEFAULT_PRIOR_DAYS;
const NON_TASK_DEN_UNITS = new Set(["tool calls", "explicit calls", "tokens"]);
const NON_TASK_DEN_METRICS = new Set([
  "tool_failure_rate",
  "errored_token_share",
]);
const NON_TASK_DEN_THEMES = new Set(["TH-03", "TH-09"]);

export function isTaskSubsetDenominated(
  viewId: AnalyticalViewId,
  dataset: "trends" | "theme_health" | "trend",
  row: Row,
): boolean {
  if (dataset === "trends") return false;
  if (dataset === "trend") return viewId !== "tools" && viewId !== "cost";
  const denUnit = String(row["den_unit"] ?? "");
  if (denUnit !== "") return !NON_TASK_DEN_UNITS.has(denUnit);
  const metric = String(row["metric"] ?? "");
  if (metric !== "") return !NON_TASK_DEN_METRICS.has(metric);
  const themeId = String(row["theme_id"] ?? "");
  if (themeId !== "") return !NON_TASK_DEN_THEMES.has(themeId);
  return true;
}

export function isTokenDenominated(
  viewId: AnalyticalViewId,
  dataset: "trends" | "theme_health" | "trend",
  row: Row,
): boolean {
  if (dataset === "trends") return false;
  if (dataset === "trend") return viewId === "cost";
  return String(row["den_unit"] ?? "") === "tokens";
}

const arrayColumn = (row: Row, key: string): unknown[] => {
  const value = row[key];
  return Array.isArray(value) ? value : [];
};

type TrendBucket = "recent" | "prior" | "";

function activeDayBuckets(
  buckets: TrendBucket[],
  order: readonly number[],
): TrendBucket[] {
  for (let rank = 0; rank < order.length; rank += 1) {
    const idx = order[order.length - 1 - rank]!;
    if (rank < DEFAULT_RECENT_DAYS) buckets[idx] = "recent";
    else if (rank < AE19_WINDOW_DAYS) buckets[idx] = "prior";
  }
  return buckets;
}

function calendarBuckets(
  buckets: TrendBucket[],
  days: readonly string[],
  order: readonly number[],
  endDay: string,
): TrendBucket[] {
  const endMs = Date.parse(`${endDay}T00:00:00.000Z`);
  const recentStartMs = endMs - (DEFAULT_RECENT_DAYS - 1) * AE19_DAY_MS;
  const priorStartMs = endMs - (AE19_WINDOW_DAYS - 1) * AE19_DAY_MS;
  for (const idx of order) {
    const dayMs = Date.parse(`${days[idx]}T00:00:00.000Z`);
    if (dayMs >= recentStartMs && dayMs <= endMs) buckets[idx] = "recent";
    else if (dayMs >= priorStartMs && dayMs < recentStartMs)
      buckets[idx] = "prior";
  }
  return buckets;
}

function trendSqlBuckets(
  days: readonly string[],
  order: readonly number[],
  windowMode: WindowMode,
  asOf: string | undefined,
): TrendBucket[] {
  const buckets: TrendBucket[] = days.map(() => "");
  if (order.length === 0) return buckets;
  if (windowMode === "active") return activeDayBuckets(buckets, order);
  const endDay = asOf ?? days[order[order.length - 1]!]!;
  return calendarBuckets(buckets, days, order, endDay);
}

export function extractTrendWindows(
  row: Row,
  series: string,
  clampTasksToDen: boolean,
  windowMode: WindowMode,
  asOf: string | undefined,
): [TrendDailyPoint[], TrendDailyPoint[]] | null {
  const dates = row["_trend_dates"];
  if (!Array.isArray(dates)) return null;
  const tasks = arrayColumn(row, "_trend_tasks");
  const nums = arrayColumn(row, `${series}_num`);
  const dens = arrayColumn(row, `${series}_den`);
  const days = dates.map((value) => {
    const text = String(value ?? "");
    return text.length >= 10 ? text.slice(0, 10) : "";
  });
  const order = days
    .map((_, idx) => idx)
    .filter((idx) => days[idx] !== "")
    .toSorted((a, b) => days[a]!.localeCompare(days[b]!));
  const buckets = trendSqlBuckets(days, order, windowMode, asOf);
  const recent: TrendDailyPoint[] = [];
  const prior: TrendDailyPoint[] = [];
  for (const idx of order) {
    const bucket = buckets[idx];
    if (bucket === "") continue;
    const den = positiveNumber(dens[idx]);
    if (den <= 0) continue;
    const dayTasks = positiveNumber(tasks[idx]);
    const pointTasks = clampTasksToDen ? Math.min(dayTasks, den) : dayTasks;
    if (Math.trunc(pointTasks) <= 0) continue;
    (bucket === "recent" ? recent : prior).push({
      date: days[idx]!,
      tasks: pointTasks,
      numerator: Number(nums[idx] ?? 0),
      denominator: den,
    });
  }
  return [recent, prior];
}

export const sumTrendTasks = (pts: readonly TrendDailyPoint[]): number =>
  pts.reduce(
    (sum, pt) => sum + Math.max(0, Math.trunc(Number(pt.tasks ?? 0))),
    0,
  );

export function stripTrendInternal(row: Row): Row {
  const clean: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (!key.startsWith("_trend_")) clean[key] = value;
  }
  return clean;
}

export function buildSparklineArrays(
  priorWin: readonly TrendDailyPoint[],
  recentWin: readonly TrendDailyPoint[],
): Row {
  const combined = [
    ...priorWin.map((pt) => ({ pt, recent: 0 })),
    ...recentWin.map((pt) => ({ pt, recent: 1 })),
  ];
  return {
    spark_days: combined.map(({ pt }) => pt.date),
    spark_rates: combined.map(({ pt }) => {
      const den = Number(pt.denominator ?? 0);
      const numVal = Number(pt.numerator ?? 0);
      return den > 0 ? Math.round(((100 * numVal) / den) * 100) / 100 : null;
    }),
    spark_dens: combined.map(({ pt }) => Number(pt.denominator ?? 0)),
    spark_recent: combined.map(({ recent }) => recent),
  };
}
