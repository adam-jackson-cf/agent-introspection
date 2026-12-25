import { type WindowMode } from "../../src/contracts";
import { DEFAULT_PRIOR_DAYS, DEFAULT_RECENT_DAYS } from "../trend-classifier";
import { themeAlias, themeDenUnit } from "./overview-pockets";
import { safetyDailyCompromiseCte } from "./safety-helpers";
import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  bucketScope,
  cleanInteractiveScope,
  escapeClickHouseString,
  harnessFilter,
  orderRank,
} from "./sql-base";
import { trendWindowCte } from "./trend-query";
import {
  OVERVIEW_THEME_HEALTH_SPECS,
  OVERVIEW_THEME_IDS,
  type ThemeTrendSpec,
} from "./trend-specs";

const themeHealthBranch = (
  spec: ThemeTrendSpec,
  numCol: string,
  denCol: string,
  windowMode: WindowMode,
  sourceTable?: string,
): string => {
  const dailyTable = sourceTable ?? "daily";
  const windowedTable = sourceTable ?? "windowed";
  const source =
    windowMode === "active"
      ? `(
            SELECT
                rk.*,
                multiIf(
                    rk.active_day_rank <= 14, 'recent',
                    rk.active_day_rank <= 56, 'prior',
                    ''
                ) AS window_bucket
            FROM (
                SELECT
                    d.date AS date,
                    d.day_tasks AS day_tasks,
                    d.${numCol} AS ${numCol},
                    d.${denCol} AS ${denCol},
                    row_number() OVER (ORDER BY d.date DESC) AS active_day_rank
                FROM ${dailyTable} AS d
                WHERE d.${denCol} > 0
            ) AS rk
            WHERE rk.active_day_rank <= 56
        )`
      : windowedTable;
  return `SELECT
            '${spec.view}' AS view,
            '${spec.themeId}' AS theme_id,
            '${escapeClickHouseString(spec.themeLabel)}' AS theme_label,
            '${spec.metric}' AS metric,
            '${escapeClickHouseString(spec.metricLabel)}' AS metric_label,
            '${themeDenUnit(spec.denExpr)}' AS den_unit,
            toUInt64(count()) AS active_days,
            toUInt64(countIf(w.window_bucket = 'recent')) AS recent_active_days,
            toUInt64(countIf(w.window_bucket = 'prior')) AS prior_active_days,
            toUInt64(sum(w.day_tasks)) AS tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'recent')) AS recent_tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'prior')) AS prior_tasks,
            toFloat64(sumIf(w.${numCol}, w.window_bucket = 'recent')) AS recent_num,
            toFloat64(sumIf(w.${denCol}, w.window_bucket = 'recent')) AS recent_den,
            toFloat64(sumIf(w.${numCol}, w.window_bucket = 'prior')) AS prior_num,
            toFloat64(sumIf(w.${denCol}, w.window_bucket = 'prior')) AS prior_den,
            groupArray(toString(w.date)) AS _trend_dates,
            groupArray(toUInt64(w.day_tasks)) AS _trend_tasks,
            groupArray(toFloat64(w.${numCol})) AS _trend_num,
            groupArray(toFloat64(w.${denCol})) AS _trend_den
        FROM ${source} AS w`;
};

export const overviewThemeHealthQuery = (
  windowMode: WindowMode,
  activeLookbackFloor?: string | null,
): string => {
  const branches = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
    const alias = themeAlias(spec.themeId);
    const sourceTable =
      alias === "th13"
        ? windowMode === "active"
          ? "daily_th13"
          : "windowed_th13"
        : undefined;
    return themeHealthBranch(
      spec,
      `${alias}_num`,
      `${alias}_den`,
      windowMode,
      sourceTable,
    );
  }).join("\n        UNION ALL\n        ");
  const dailyCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
    const alias = themeAlias(spec.themeId);
    return `            ${spec.numExpr} AS ${alias}_num,\n            ${spec.denExpr} AS ${alias}_den`;
  }).join(",\n");
  const windowCte =
    windowMode === "active"
      ? `    verify_prior AS (
        SELECT
            if(sumIf(w.verify_den, w.active_day_rank > 14 AND w.active_day_rank <= 56) > 0,
               toNullable(100.0 * sumIf(w.verify_num, w.active_day_rank > 14 AND w.active_day_rank <= 56) / sumIf(w.verify_den, w.active_day_rank > 14 AND w.active_day_rank <= 56)),
               CAST(NULL, 'Nullable(Float64)')) AS prior_verify_rate
        FROM (
            SELECT
                d.verify_num AS verify_num,
                d.verify_den AS verify_den,
                row_number() OVER (ORDER BY d.date DESC) AS active_day_rank
            FROM daily AS d
            WHERE d.verify_den > 0
        ) AS w
        WHERE w.active_day_rank <= 56
    ),`
      : `${trendWindowCte(windowMode)},
    windowed_th13 AS (
        SELECT
            d.*,
            multiIf(
                d.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL ${DEFAULT_RECENT_DAYS - 1} DAY, 'recent',
                d.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL ${DEFAULT_RECENT_DAYS + DEFAULT_PRIOR_DAYS - 1} DAY, 'prior',
                ''
            ) AS window_bucket
        FROM daily_th13 AS d
        WHERE d.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL ${DEFAULT_RECENT_DAYS + DEFAULT_PRIOR_DAYS - 1} DAY
            AND d.date <= toDate(${END} - INTERVAL 1 SECOND)
    ),
    verify_prior AS (
        SELECT
            if(sumIf(w.verify_den, w.window_bucket = 'prior') > 0,
               toNullable(100.0 * sumIf(w.verify_num, w.window_bucket = 'prior') / sumIf(w.verify_den, w.window_bucket = 'prior')),
               CAST(NULL, 'Nullable(Float64)')) AS prior_verify_rate
        FROM windowed AS w
    ),`;
  return `WITH
    daily AS (
        SELECT
            r.date AS date,
            toUInt64(sum(r.tasks)) AS day_tasks,
            toFloat64(sum(r.verified_tasks)) AS verify_num,
            toFloat64(sum(r.edited_source_tasks)) AS verify_den,
${dailyCols}
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${cleanInteractiveScope("r")}
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
        GROUP BY r.date
        HAVING day_tasks > 0 OR th09_den > 0
    ),
${safetyDailyCompromiseCte(windowMode, activeLookbackFloor)}
    daily_th13 AS (
        SELECT
            if(d.date != toDate(0), d.date, se.date) AS date,
            d.day_tasks AS day_tasks,
            coalesce(se.safety_compromise_events, 0.0) AS th13_num,
            greatest(d.th13_den, coalesce(se.safety_compromise_events, 0.0)) AS th13_den
        FROM daily AS d
        FULL OUTER JOIN safety_daily AS se ON se.date = d.date
    ),
${windowCte}
    agg AS (
        ${branches}
    ),
    scored AS (
        SELECT
            a.view AS view,
            a.theme_id AS theme_id,
            a.theme_label AS theme_label,
            a.metric AS metric,
            a.metric_label AS metric_label,
            a.den_unit AS den_unit,
            a.active_days AS active_days,
            a.recent_active_days AS recent_active_days,
            a.prior_active_days AS prior_active_days,
            a.tasks AS tasks,
            a.recent_tasks AS recent_tasks,
            a.prior_tasks AS prior_tasks,
            a.recent_num AS recent_num,
            a.recent_den AS recent_den,
            a.prior_num AS prior_num,
            a.prior_den AS prior_den,
            if(a.recent_den > 0, toNullable(a.recent_num / a.recent_den), CAST(NULL, 'Nullable(Float64)')) AS recent_rate,
            if(a.prior_den > 0, toNullable(a.prior_num / a.prior_den), CAST(NULL, 'Nullable(Float64)')) AS prior_rate,
            if(
                a.recent_den > 0 AND a.prior_den > 0 AND a.prior_num > 0,
                toNullable((a.recent_num / a.recent_den) / (a.prior_num / a.prior_den)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS rate_ratio,
            a._trend_dates AS _trend_dates,
            a._trend_tasks AS _trend_tasks,
            a._trend_num AS _trend_num,
            a._trend_den AS _trend_den
        FROM agg AS a
    )
SELECT
    s.view AS view,
    s.theme_id AS theme_id,
    s.theme_label AS theme_label,
    s.metric AS metric,
    s.metric_label AS metric_label,
    s.den_unit AS den_unit,
    toLowCardinality('${windowMode === "active" ? "active_days" : "calendar"}') AS window_mode,
    s.active_days AS active_days,
    s.recent_active_days AS recent_active_days,
    s.prior_active_days AS prior_active_days,
    s.tasks AS tasks,
    s.recent_tasks AS recent_tasks,
    s.prior_tasks AS prior_tasks,
    s.recent_num AS recent_num,
    s.recent_den AS recent_den,
    s.prior_num AS prior_num,
    s.prior_den AS prior_den,
    s.recent_rate * 100.0 AS recent_rate,
    s.prior_rate * 100.0 AS prior_rate,
    s.rate_ratio AS rate_ratio,
    if(s.theme_id = 'TH-01', vp.prior_verify_rate, CAST(NULL, 'Nullable(Float64)')) AS prior_verify_rate,
    toLowCardinality('insufficient_history') AS trend_state,
    s._trend_dates AS _trend_dates,
    s._trend_tasks AS _trend_tasks,
    s._trend_num AS _trend_num,
    s._trend_den AS _trend_den
FROM scored AS s
CROSS JOIN verify_prior AS vp
ORDER BY ${orderRank(OVERVIEW_THEME_IDS, "theme_id")}`;
};
