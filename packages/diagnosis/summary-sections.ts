/**
 * Section query execution and aggregation for `diagnose summary`.
 *
 * Parity port of `_summary_error_categories`, `_summary_cost_snapshot_breakdowns`,
 * and `_collect_summary_sections` in `src/agent_introspection/diagnosis/summary.py`.
 */

import { type SqlRunner } from "../core/clickhouse";
import { DEFAULT_RECENT_DAYS, type TrendWindowMode } from "../core/trends";
import { SNAPSHOT_DAYS } from "../facts/schema-constants";
import { type FilterSpec, pct } from "./filters";
import { asInt, queryRows } from "./sql";
import {
  type SummaryBucketRow,
  type SummaryBucketTrend,
  type SummaryCostDragRow,
  type SummaryCostDrivers,
  type SummaryErrorCategory,
  type SummaryErrorHorizon,
  type SummaryHarnessRow,
  type SummaryOverview,
  type SummaryWorkTypeRow,
  computeBucketTrends,
  formatBucketRow,
  formatHarnessRow,
  summaryCostDrag,
  summaryOverview,
} from "./summary-format";
import { summarySafetyDaily } from "./summary-safety-daily";
import {
  summaryBucketDailySql,
  summaryBucketsSql,
  summaryCostDriversSql,
  summaryErrorCategoriesSql,
  summaryHarnessesSql,
  summaryOverviewSql,
  summaryWorkTypesSql,
} from "./summary-sql";
import {
  type PortfolioThemeHealthEntry,
  computePortfolioThemeHealth,
} from "./summary-theme-health";

export {
  computePortfolioThemeHealth,
  type PortfolioThemeHealthEntry,
  type PortfolioThemeHealthOptions,
} from "./summary-theme-health";
export {
  summaryHighlights,
  type SummaryBucketRow,
  type SummaryBucketTrend,
  type SummaryCostDragRow,
  type SummaryCostDrivers,
  type SummaryErrorCategory,
  type SummaryErrorHorizon,
  type SummaryHarnessRow,
  type SummaryOverview,
  type SummaryWorkTypeRow,
} from "./summary-format";

const COST_DRIVER_KEYS = [
  "cliff",
  "compaction",
  "correction",
  "errored",
  "recovery",
  "subagent",
  "verification",
] as const;

export interface SummarySections {
  readonly overview: SummaryOverview;
  readonly harnesses: SummaryHarnessRow[];
  readonly top_buckets: SummaryBucketRow[];
  readonly bucket_trends: SummaryBucketTrend[];
  readonly theme_health: PortfolioThemeHealthEntry[];
  readonly cost_drivers: SummaryCostDrivers;
  readonly cost_drag: SummaryCostDragRow[];
  readonly cost_by_work_type: SummaryWorkTypeRow[];
  readonly top_error_categories: SummaryErrorCategory[];
  readonly top_error_categories_horizon: SummaryErrorHorizon;
}

export async function summaryErrorCategories(
  run: SqlRunner,
  db: string,
  spec: FilterSpec,
): Promise<readonly [SummaryErrorCategory[], SummaryErrorHorizon]> {
  const errorRows = await queryRows(run, summaryErrorCategoriesSql(db, spec));
  const partial = spec.days > SNAPSHOT_DAYS;
  const extra = partial
    ? { snapshot_horizon_days: SNAPSHOT_DAYS, partial_horizon: true }
    : {};
  const categories: SummaryErrorCategory[] = errorRows.map((r) => ({
    error_category: String(r["error_category"]),
    calls: asInt(r["calls"]),
    tasks: asInt(r["tasks"]),
    sessions: asInt(r["sessions"]),
    ...extra,
  }));
  const horizon: SummaryErrorHorizon = {
    snapshot_horizon_days: SNAPSHOT_DAYS,
    requested_days: spec.days,
    partial_horizon: partial,
    ...(partial
      ? {
          note:
            `top_error_categories reads tool_calls_snapshot (last ${SNAPSHOT_DAYS} days); ` +
            `counts are truncated to ${SNAPSHOT_DAYS}d for --days ${spec.days}.`,
        }
      : {}),
  };
  return [categories, horizon];
}

export async function summaryCostSnapshotBreakdowns(
  run: SqlRunner,
  spec: FilterSpec,
): Promise<readonly [SummaryCostDrivers, SummaryWorkTypeRow[]]> {
  let drivers: SummaryCostDrivers = {};
  let workTypes: SummaryWorkTypeRow[] = [];
  try {
    const driverRows = await queryRows(run, summaryCostDriversSql(spec));
    const r0 = driverRows[0];
    if (r0 !== undefined && Object.hasOwn(r0, "cliff_tokens")) {
      const tot = asInt(r0["total_tokens"]);
      drivers = { tasks: asInt(r0["tasks"]), total_tokens: tot };
      for (const k of COST_DRIVER_KEYS) {
        const val = asInt(r0[`${k}_tokens`]);
        drivers[`${k}_tokens`] = val;
        drivers[`${k}_share_pct`] = pct(val, tot);
      }
    }
    const wtRows = await queryRows(run, summaryWorkTypesSql(spec));
    const validWt = wtRows.filter((r) => Object.hasOwn(r, "task_type"));
    const wtTotal = validWt.reduce((s, r) => s + asInt(r["total_tokens"]), 0);
    workTypes = validWt.map((r) => ({
      task_type: r["task_type"] ? String(r["task_type"]) : "unlabelled",
      tasks: asInt(r["tasks"]),
      total_tokens: asInt(r["total_tokens"]),
      token_share_pct: pct(asInt(r["total_tokens"]), wtTotal),
    }));
  } catch (err) {
    if (!(err instanceof Error)) throw err;
  }
  return [drivers, workTypes];
}

export async function collectSummarySections(
  run: SqlRunner,
  spec: FilterSpec,
  normMode: TrendWindowMode,
  asOf?: string | Date | null,
): Promise<SummarySections> {
  const db = spec.database ?? "introspection";
  const overviewRows = await queryRows(run, summaryOverviewSql(spec));
  const harnesses = (await queryRows(run, summaryHarnessesSql(spec))).map(
    formatHarnessRow,
  );
  const dailyRows = await queryRows(run, summaryBucketDailySql(spec));
  const [trendsByKey, bucketTrends] = computeBucketTrends(dailyRows, {
    asOf,
    windowMode: normMode,
  });
  const topBuckets = (await queryRows(run, summaryBucketsSql(spec))).map((r) =>
    formatBucketRow(r, trendsByKey),
  );
  const [topErr, topErrHorizon] = await summaryErrorCategories(run, db, spec);
  const safetyDaily = await summarySafetyDaily(run, spec, normMode);
  const [drivers, workTypes] = await summaryCostSnapshotBreakdowns(run, spec);
  return {
    overview: summaryOverview(overviewRows[0] ?? {}),
    harnesses,
    top_buckets: topBuckets,
    bucket_trends: bucketTrends,
    theme_health: computePortfolioThemeHealth(dailyRows, {
      safetyDailyRows: safetyDaily.rows,
      safetyDailyAvailable: safetyDaily.available,
      safetyDailyCaveats: safetyDaily.caveats,
      pocketDays: DEFAULT_RECENT_DAYS,
      windowMode: normMode,
      asOf,
    }),
    cost_drivers: drivers,
    cost_drag: summaryCostDrag(dailyRows, spec, asOf),
    cost_by_work_type: workTypes,
    top_error_categories: topErr,
    top_error_categories_horizon: topErrHorizon,
  };
}
