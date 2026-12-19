/**
 * Date windowing, Best/Worst project pocket stats, and daily series builders for theme health.
 *
 * Parity port of the pocket helpers in `src/agent_introspection/diagnosis/theme_rollups.py`.
 */

import {
  type TrendDailyPoint,
  type TrendWindowMode,
  selectActiveDayWindowsWithAsOf,
} from "../core/trends";
import { compareCodePoint, roundHalfEven } from "./sql";
import { type RollupTotals, portfolioThemePair } from "./summary-theme-meta";

const DAY_MS = 86_400_000;

export interface PocketSummary {
  readonly qualifying_projects: number;
  readonly best_bucket: string | null;
  readonly best_rate: number | null;
  readonly worst_bucket: string | null;
  readonly worst_rate: number | null;
  readonly spread_pp: number | null;
}

export function toUtcIsoDate(asOf?: string | Date | null): string {
  if (typeof asOf === "string" && asOf.trim().length >= 10) {
    return asOf.trim().slice(0, 10);
  }
  if (asOf instanceof Date) {
    return asOf.toISOString().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const ms = Date.parse(`${isoDate.slice(0, 10)}T00:00:00.000Z`);
  return new Date(ms + deltaDays * DAY_MS).toISOString().slice(0, 10);
}

function isActiveTrendPoint(pt: TrendDailyPoint): boolean {
  return Number(pt.denominator ?? 0) > 0 || Number(pt.tasks ?? 0) > 0;
}

function selectCalendarWindowPoints(
  points: readonly TrendDailyPoint[],
  recentDays: number,
  priorDays: number,
  asOf: string,
): readonly [TrendDailyPoint[], TrendDailyPoint[]] {
  const dated = points
    .filter((pt) => pt.date.length >= 10 && isActiveTrendPoint(pt))
    .map((pt): readonly [string, TrendDailyPoint] => [pt.date.slice(0, 10), pt])
    .sort((a, b) => compareCodePoint(a[0], b[0]));
  if (dated.length === 0) return [[], []];
  const endMs = Date.parse(`${asOf}T00:00:00.000Z`);
  const recentStartMs = endMs - (recentDays - 1) * DAY_MS;
  const priorEndMs = recentStartMs - DAY_MS;
  const priorStartMs = priorEndMs - (priorDays - 1) * DAY_MS;
  const recent: TrendDailyPoint[] = [];
  const prior: TrendDailyPoint[] = [];
  for (const [isoDay, pt] of dated) {
    const dayMs = Date.parse(`${isoDay}T00:00:00.000Z`);
    if (dayMs >= recentStartMs && dayMs <= endMs) recent.push(pt);
    else if (dayMs >= priorStartMs && dayMs <= priorEndMs) prior.push(pt);
  }
  return [recent, prior];
}

export function selectWindowPoints(
  points: readonly TrendDailyPoint[],
  windowMode: TrendWindowMode,
  recentDays: number,
  priorDays: number,
  endIso: string,
): readonly [TrendDailyPoint[], TrendDailyPoint[]] {
  if (windowMode === "active_days") {
    return selectActiveDayWindowsWithAsOf(points, {
      recentDays,
      priorDays,
      asOf: endIso,
    });
  }
  return selectCalendarWindowPoints(points, recentDays, priorDays, endIso);
}

export function bucketPocketSummary(
  byBucket: ReadonlyMap<string, RollupTotals>,
  themeId: string,
  denUnit: string,
  minDen: number,
): PocketSummary {
  const qualified: (readonly [string, number, number])[] = [];
  for (const [bucketName, totals] of byBucket.entries()) {
    if (!bucketName) continue;
    const [num, den, tasksN] = portfolioThemePair(totals, themeId);
    if (den <= 0.0) continue;
    const ok = denUnit === "tokens" ? tasksN >= minDen : den >= minDen;
    if (ok) qualified.push([bucketName, num / den, den]);
  }
  if (qualified.length === 0) {
    return {
      qualifying_projects: 0,
      best_bucket: null,
      best_rate: null,
      worst_bucket: null,
      worst_rate: null,
      spread_pp: null,
    };
  }
  const best = [...qualified].sort(
    (a, b) => a[1] - b[1] || b[2] - a[2] || compareCodePoint(a[0], b[0]),
  )[0]!;
  if (qualified.length === 1) {
    return {
      qualifying_projects: 1,
      best_bucket: best[0],
      best_rate: roundHalfEven(best[1], 6),
      worst_bucket: null,
      worst_rate: null,
      spread_pp: 0.0,
    };
  }
  const worst = [...qualified].sort(
    (a, b) => b[1] - a[1] || b[2] - a[2] || compareCodePoint(a[0], b[0]),
  )[0]!;
  if (worst[1] <= best[1]) {
    return {
      qualifying_projects: qualified.length,
      best_bucket: best[0],
      best_rate: roundHalfEven(best[1], 6),
      worst_bucket: null,
      worst_rate: null,
      spread_pp: 0.0,
    };
  }
  return {
    qualifying_projects: qualified.length,
    best_bucket: best[0],
    best_rate: roundHalfEven(best[1], 6),
    worst_bucket: worst[0],
    worst_rate: roundHalfEven(worst[1], 6),
    spread_pp: roundHalfEven(100.0 * (worst[1] - best[1]), 2),
  };
}

export function portfolioDailyPoints(
  byDay: ReadonlyMap<string, RollupTotals>,
  themeId: string,
  continuous: boolean,
): TrendDailyPoint[] {
  const points: TrendDailyPoint[] = [];
  const sortedDays = Array.from(byDay.keys()).sort(compareCodePoint);
  for (const day of sortedDays) {
    const [num, den, tasksN] = portfolioThemePair(byDay.get(day)!, themeId);
    if (den <= 0.0) continue;
    points.push({
      date: day,
      numerator: num,
      denominator: den,
      tasks: tasksN,
      ...(continuous ? { weight_kind: "continuous" } : {}),
    });
  }
  return points;
}

export function portfolioThemeExtras(
  themeId: string,
  pocketTotals: RollupTotals,
): {
  readonly errored_spend_share?: number | null;
  readonly unattributed_rate?: number | null;
} {
  if (themeId === "TH-09") {
    const totUsd = pocketTotals["cost_usd"] ?? 0.0;
    return {
      errored_spend_share:
        totUsd > 0.0
          ? roundHalfEven((pocketTotals["errored_cost_usd"] ?? 0.0) / totUsd, 6)
          : null,
    };
  }
  if (themeId === "TH-12") {
    const totTasks = pocketTotals["tasks"] ?? 0.0;
    return {
      unattributed_rate:
        totTasks > 0.0
          ? roundHalfEven(
              (pocketTotals["_unattributed_tasks"] ?? 0.0) / totTasks,
              6,
            )
          : null,
    };
  }
  return {};
}
