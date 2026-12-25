import {
  type SafetyHygiene,
  type ThemeViewId,
  type WindowMode,
} from "../../src/contracts";
import { safetyDailyCompromiseCte } from "./safety-helpers";
import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  bucketScope,
  cleanInteractiveScope,
  escapeClickHouseString,
  harnessFilter,
} from "./sql-base";
import {
  THEME_TREND_SPECS,
  type SecondaryMetricSpec,
  type ThemeTrendSpec,
} from "./trend-specs";

export const trendWindowCte = (
  windowMode: WindowMode,
  partitionBy?: string,
  activeWhere?: string,
): string =>
  windowMode === "active"
    ? `    ranked AS (
        SELECT
            d.*,
            row_number() OVER (${partitionBy ? `PARTITION BY ${partitionBy} ` : ""}ORDER BY d.date DESC) AS active_day_rank
        FROM daily AS d${activeWhere ? `\n        WHERE ${activeWhere}` : ""}
    ),
    windowed AS (
        SELECT
            rk.*,
            multiIf(
                rk.active_day_rank <= 14, 'recent',
                rk.active_day_rank <= 56, 'prior',
                ''
            ) AS window_bucket
        FROM ranked AS rk
        WHERE rk.active_day_rank <= 56
    )`
    : `    as_of AS (
        SELECT toDate(${END} - INTERVAL 1 SECOND) AS ref_date
    ),
    windowed AS (
        SELECT
            d.*,
            multiIf(
                d.date >= a.ref_date - INTERVAL 13 DAY AND d.date <= a.ref_date, 'recent',
                d.date >= a.ref_date - INTERVAL 55 DAY AND d.date < a.ref_date - INTERVAL 13 DAY, 'prior',
                ''
            ) AS window_bucket
        FROM daily AS d
        CROSS JOIN as_of AS a
        WHERE d.date >= a.ref_date - INTERVAL 55 DAY AND d.date <= a.ref_date
    )`;

export const secArrays = (
  sec: SecondaryMetricSpec,
  indent: string,
  source: (part: "num" | "den") => string,
): string =>
  sec.trendGate
    ? `,\n${indent}${source("num")} AS _trend_${sec.alias}_num,\n${indent}${source("den")} AS _trend_${sec.alias}_den`
    : "";

export const themeTrendDailyCte = (
  view: ThemeViewId,
  spec: ThemeTrendSpec,
  windowMode: WindowMode,
  sec: {
    daily: string;
    passThrough: string;
    activeLookbackFloor?: string | null | undefined;
    hygiene?: SafetyHygiene | undefined;
  },
): string => {
  const dailySelect = `        SELECT
            r.date AS date,
            toUInt64(sum(r.tasks)) AS day_tasks,
            ${spec.numExpr} AS day_num,
            ${spec.denExpr} AS day_den${sec.daily ? `,\n${sec.daily}` : ""}
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${
          view === "safety"
            ? sec.hygiene === "interactive"
              ? "r.is_clean_interactive = 1"
              : sec.hygiene === "all"
                ? "1"
                : cleanInteractiveScope("r")
            : cleanInteractiveScope("r")
        }
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
        GROUP BY r.date
        HAVING day_tasks > 0 OR day_den > 0`;
  if (view !== "safety") return `    daily AS (\n${dailySelect}\n    ),`;
  return `    daily_base AS (\n${dailySelect}\n    ),
${safetyDailyCompromiseCte(windowMode, sec.activeLookbackFloor, sec.hygiene)}
    daily AS (
        SELECT
            if(d.date != toDate(0), d.date, se.date) AS date,
            d.day_tasks AS day_tasks,
            coalesce(se.safety_compromise_events, 0.0) AS day_num,
            greatest(d.day_den, coalesce(se.safety_compromise_events, 0.0)) AS day_den${sec.passThrough ? `,\n${sec.passThrough}` : ""}
        FROM daily_base AS d
        FULL OUTER JOIN safety_daily AS se ON se.date = d.date
    ),`;
};

export const themeTrendQuery = (
  view: ThemeViewId,
  windowMode: WindowMode,
  activeLookbackFloor?: string | null,
  hygiene?: SafetyHygiene,
): string => {
  const spec = THEME_TREND_SPECS[view];
  const secondaries = spec.secondaries ?? [];
  const secDaily = secondaries
    .map(
      (sec) =>
        `            ${sec.numExpr} AS day_${sec.alias}_num,\n            ${sec.denExpr} AS day_${sec.alias}_den`,
    )
    .join(",\n");
  const secAgg = secondaries
    .map(
      (sec) =>
        `            toFloat64(sumIf(w.day_${sec.alias}_num, w.window_bucket = 'recent')) AS recent_${sec.alias}_num,\n            toFloat64(sumIf(w.day_${sec.alias}_den, w.window_bucket = 'recent')) AS recent_${sec.alias}_den,\n            toFloat64(sumIf(w.day_${sec.alias}_num, w.window_bucket = 'prior')) AS prior_${sec.alias}_num,\n            toFloat64(sumIf(w.day_${sec.alias}_den, w.window_bucket = 'prior')) AS prior_${sec.alias}_den${secArrays(sec, "            ", (part) => `groupArray(toFloat64(w.day_${sec.alias}_${part}))`)}`,
    )
    .join(",\n");
  const secScored = secondaries
    .map(
      (sec) =>
        `            if(a.recent_${sec.alias}_den > 0, toNullable(100.0 * a.recent_${sec.alias}_num / a.recent_${sec.alias}_den), CAST(NULL, 'Nullable(Float64)')) AS recent_${sec.alias},\n            if(a.prior_${sec.alias}_den > 0, toNullable(100.0 * a.prior_${sec.alias}_num / a.prior_${sec.alias}_den), CAST(NULL, 'Nullable(Float64)')) AS prior_${sec.alias}${secArrays(sec, "            ", (part) => `a._trend_${sec.alias}_${part}`)}`,
    )
    .join(",\n");
  const secOut = secondaries
    .map(
      (sec) =>
        `    s.recent_${sec.alias} AS recent_${sec.alias},\n    s.prior_${sec.alias} AS prior_${sec.alias}${secArrays(sec, "    ", (part) => `s._trend_${sec.alias}_${part}`)}`,
    )
    .join(",\n");

  const secPassThrough = secondaries
    .map(
      (sec) =>
        `            d.day_${sec.alias}_num AS day_${sec.alias}_num,\n            d.day_${sec.alias}_den AS day_${sec.alias}_den`,
    )
    .join(",\n");
  const dailyCte = themeTrendDailyCte(view, spec, windowMode, {
    daily: secDaily,
    passThrough: secPassThrough,
    activeLookbackFloor,
    hygiene,
  });

  return `WITH
${dailyCte}
${trendWindowCte(windowMode, undefined, "d.day_den > 0")},
    agg AS (
        SELECT
            toUInt64(count()) AS active_days,
            toUInt64(countIf(w.window_bucket = 'recent')) AS recent_active_days,
            toUInt64(countIf(w.window_bucket = 'prior')) AS prior_active_days,
            toUInt64(sum(w.day_tasks)) AS tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'recent')) AS recent_tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'prior')) AS prior_tasks,
            toFloat64(sumIf(w.day_num, w.window_bucket = 'recent')) AS recent_num,
            toFloat64(sumIf(w.day_den, w.window_bucket = 'recent')) AS recent_den,
            toFloat64(sumIf(w.day_num, w.window_bucket = 'prior')) AS prior_num,
            toFloat64(sumIf(w.day_den, w.window_bucket = 'prior')) AS prior_den,
            groupArray(toString(w.date)) AS _trend_dates,
            groupArray(toUInt64(w.day_tasks)) AS _trend_tasks,
            groupArray(toFloat64(w.day_num)) AS _trend_num,
            groupArray(toFloat64(w.day_den)) AS _trend_den${secAgg ? `,\n${secAgg}` : ""}
        FROM windowed AS w
    ),
    scored AS (
        SELECT
            a.active_days AS active_days,
            a.recent_active_days AS recent_active_days,
            a.prior_active_days AS prior_active_days,
            a.tasks AS tasks,
            a.recent_tasks AS recent_tasks,
            a.prior_tasks AS prior_tasks,
            a.recent_den AS recent_den,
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
            a._trend_den AS _trend_den${secScored ? `,\n${secScored}` : ""}
        FROM agg AS a
    )
SELECT
    '${spec.view}' AS view,
    '${spec.themeId}' AS theme_id,
    '${escapeClickHouseString(spec.themeLabel)}' AS theme_label,
    '${spec.metric}' AS metric,
    '${escapeClickHouseString(spec.metricLabel)}' AS metric_label,
    toLowCardinality('${windowMode === "active" ? "active_days" : "calendar"}') AS window_mode,
    s.active_days AS active_days,
    s.recent_active_days AS recent_active_days,
    s.prior_active_days AS prior_active_days,
    s.tasks AS tasks,
    s.recent_tasks AS recent_tasks,
    s.prior_tasks AS prior_tasks,
    s.recent_den AS recent_den,
    s.prior_den AS prior_den,
    s.recent_rate * 100.0 AS recent_rate,
    s.prior_rate * 100.0 AS prior_rate,
    s.rate_ratio AS rate_ratio,
    toLowCardinality('insufficient_history') AS trend_state,
    s._trend_dates AS _trend_dates,
    s._trend_tasks AS _trend_tasks,
    s._trend_num AS _trend_num,
    s._trend_den AS _trend_den${secOut ? `,\n${secOut}` : ""}
FROM scored AS s`;
};
