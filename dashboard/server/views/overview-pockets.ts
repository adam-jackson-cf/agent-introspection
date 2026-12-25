import { type WindowMode } from "../../src/contracts";
import { type PocketSpec } from "../theme-pockets";
import { DEFAULT_RECENT_DAYS } from "../trend-classifier";
import {
  SAFETY_COMPROMISE_AFFECTED_CALLS,
  SAFETY_TASK_ASOF_JOIN,
  SAFETY_TASK_ATTRIBUTED_DATE,
  safetyHygieneFilter,
} from "./safety-helpers";
import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  SAFETY_EVENTS_TABLE,
  bucketScope,
  cleanInteractiveScope,
  harnessFilter,
} from "./sql-base";
import { OVERVIEW_THEME_HEALTH_SPECS } from "./trend-specs";

export const themeDenUnit = (denExpr: string): string => {
  if (denExpr.includes("explicit_outcome_calls")) return "explicit calls";
  if (denExpr.includes("tool_calls")) return "tool calls";
  if (denExpr.includes("corrected_next_den")) return "labelled prompts";
  if (denExpr.includes("corrected_next_tasks")) return "corrected tasks";
  if (denExpr.includes("delegated_tasks")) return "delegated tasks";
  if (denExpr.includes("input_tokens")) return "tokens";
  return "tasks";
};

export const themeAlias = (themeId: string): string =>
  themeId.toLowerCase().replaceAll("-", "");

export const OVERVIEW_POCKET_SPECS: readonly PocketSpec[] =
  OVERVIEW_THEME_HEALTH_SPECS.map((spec) => ({
    themeId: spec.themeId,
    metric: spec.metric,
    alias: themeAlias(spec.themeId),
    denUnit: themeDenUnit(spec.denExpr),
  }));

export const overviewThemePocketsQuery = (windowMode: WindowMode): string => {
  const safetyTable = SAFETY_EVENTS_TABLE;
  const taskJoin = SAFETY_TASK_ASOF_JOIN;
  const hygieneFilter = safetyHygieneFilter();
  const metricCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
    const alias = themeAlias(spec.themeId);
    return `            ${spec.numExpr} AS ${alias}_num,\n            ${spec.denExpr} AS ${alias}_den`;
  }).join(",\n");
  const joinedCalendarCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
    const alias = themeAlias(spec.themeId);
    const numSelect =
      alias === "th13"
        ? `            coalesce(sp.safety_compromise_events, 0.0) AS th13_num`
        : `            p.${alias}_num AS ${alias}_num`;
    const denSelect =
      alias === "th13"
        ? `            greatest(p.th13_den, coalesce(sp.safety_compromise_events, 0.0)) AS th13_den`
        : `            p.${alias}_den AS ${alias}_den`;
    return `${numSelect},\n${denSelect}`;
  }).join(",\n");
  const summedCalendarCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
    const alias = themeAlias(spec.themeId);
    return `    toFloat64(sum(dm.${alias}_num)) AS ${alias}_num,\n    toFloat64(sum(dm.${alias}_den)) AS ${alias}_den`;
  }).join(",\n");
  if (windowMode === "active") {
    const nonTh13Specs = OVERVIEW_THEME_HEALTH_SPECS.filter(
      (spec) => themeAlias(spec.themeId) !== "th13",
    );
    const dailyDenCols = nonTh13Specs
      .map(
        (spec) => `        ${spec.denExpr} AS ${themeAlias(spec.themeId)}_den`,
      )
      .join(",\n");
    const themeRecentFlags = nonTh13Specs
      .map((spec) => {
        const alias = themeAlias(spec.themeId);
        return `        (d.${alias}_den > 0 AND row_number() OVER (PARTITION BY (d.${alias}_den > 0) ORDER BY d.date DESC) <= ${DEFAULT_RECENT_DAYS}) AS ${alias}_recent`;
      })
      .join(",\n");
    const projMetricCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
      const alias = themeAlias(spec.themeId);
      return `        ${spec.numExpr} AS ${alias}_num,\n        ${spec.denExpr} AS ${alias}_den`;
    }).join(",\n");
    const mergedProjMetricCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
      const alias = themeAlias(spec.themeId);
      const numSelect =
        alias === "th13"
          ? `        coalesce(sp.safety_compromise_events, 0.0) AS th13_num`
          : `        pb.${alias}_num AS ${alias}_num`;
      const denSelect =
        alias === "th13"
          ? `        greatest(pb.th13_den, coalesce(sp.safety_compromise_events, 0.0)) AS th13_den`
          : `        pb.${alias}_den AS ${alias}_den`;
      return `${numSelect},\n${denSelect}`;
    }).join(",\n");
    const aggMetricCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
      const alias = themeAlias(spec.themeId);
      const flag = alias === "th13" ? "p.th13_recent" : `dr.${alias}_recent`;
      return `    toFloat64(sumIf(p.${alias}_num, ${flag})) AS ${alias}_num,\n    toFloat64(sumIf(p.${alias}_den, ${flag})) AS ${alias}_den`;
    }).join(",\n");
    const anyDenPositive = OVERVIEW_THEME_HEALTH_SPECS.map(
      (spec) => `${themeAlias(spec.themeId)}_den > 0`,
    ).join(" OR ");
    return `WITH
    safety_daily_proj AS (
        SELECT
            ${SAFETY_TASK_ATTRIBUTED_DATE} AS date,
            se.project_bucket AS project_bucket,
            se.bucket_class AS bucket_class,
            ${SAFETY_COMPROMISE_AFFECTED_CALLS} AS safety_compromise_events
        FROM ${safetyTable} AS se
        ${taskJoin}
        WHERE toDate(se.ts) <= toDate(${END} - INTERVAL 1 SECOND) + INTERVAL 1 DAY
            AND ${harnessFilter("se.harness")} AND ${bucketScope("se")}
            AND ${hygieneFilter}
            AND se.project_bucket != ''
        GROUP BY date, se.project_bucket, se.bucket_class
        HAVING date <= toDate(${END} - INTERVAL 1 SECOND) AND safety_compromise_events > 0
    ),
    daily_totals AS (
        SELECT
            r.date AS date,
${dailyDenCols}
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${cleanInteractiveScope("r")}
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
        GROUP BY r.date
        HAVING sum(r.tasks) > 0 OR sum(r.input_tokens + r.output_tokens) > 0
    ),
    daily_ranks AS (
        SELECT
            d.date AS date,
            row_number() OVER (ORDER BY d.date DESC) <= ${DEFAULT_RECENT_DAYS} AS any_recent,
${themeRecentFlags}
        FROM daily_totals AS d
    ),
    daily_proj_base AS (
        SELECT
            r.date AS date,
            r.project_bucket AS project_bucket,
            r.bucket_class AS bucket_class,
            toUInt64(sum(r.tasks)) AS tasks,
${projMetricCols}
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${cleanInteractiveScope("r")}
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
            AND r.project_bucket != ''
        GROUP BY r.date, r.project_bucket, r.bucket_class
    ),
    daily_proj AS (
        SELECT
            if(pb.date != toDate(0), pb.date, sp.date) AS date,
            if(pb.project_bucket != '', pb.project_bucket, sp.project_bucket) AS project_bucket,
            if(pb.bucket_class != '', pb.bucket_class, sp.bucket_class) AS bucket_class,
            pb.tasks AS tasks,
${mergedProjMetricCols}
        FROM daily_proj_base AS pb
        FULL OUTER JOIN safety_daily_proj AS sp
            ON sp.date = pb.date AND sp.project_bucket = pb.project_bucket AND sp.bucket_class = pb.bucket_class
    ),
    daily_proj_scored AS (
        SELECT
            *,
            sum(th13_den) OVER (PARTITION BY date) AS date_th13_den
        FROM daily_proj
    ),
    daily_proj_ranked AS (
        SELECT
            *,
            (date_th13_den > 0 AND dense_rank() OVER (PARTITION BY (date_th13_den > 0) ORDER BY date DESC) <= ${DEFAULT_RECENT_DAYS}) AS th13_recent
        FROM daily_proj_scored
    )
SELECT
    p.project_bucket AS project_bucket,
    p.bucket_class AS bucket_class,
    toUInt64(sumIf(p.tasks, dr.any_recent)) AS tasks,
${aggMetricCols}
FROM daily_proj_ranked AS p
LEFT JOIN daily_ranks AS dr ON dr.date = p.date
GROUP BY p.project_bucket, p.bucket_class
HAVING tasks > 0 OR ${anyDenPositive}`;
  }
  return `WITH
    as_of AS (
        SELECT toDate(${END} - INTERVAL 1 SECOND) AS ref_date
    ),
    proj_daily AS (
        SELECT
            r.date AS date,
            r.project_bucket AS project_bucket,
            r.bucket_class AS bucket_class,
            toUInt64(sum(r.tasks)) AS tasks,
${metricCols}
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        CROSS JOIN as_of AS a
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${cleanInteractiveScope("r")}
            AND r.date >= a.ref_date - INTERVAL ${DEFAULT_RECENT_DAYS - 1} DAY AND r.date <= a.ref_date
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
            AND r.project_bucket != ''
        GROUP BY r.date, r.project_bucket, r.bucket_class
    ),
    safety_daily_proj AS (
        SELECT
            spd.event_date AS date,
            spd.project_bucket AS project_bucket,
            spd.bucket_class AS bucket_class,
            spd.safety_compromise_events AS safety_compromise_events
        FROM (
            SELECT
                ${SAFETY_TASK_ATTRIBUTED_DATE} AS event_date,
                se.project_bucket AS project_bucket,
                se.bucket_class AS bucket_class,
                ${SAFETY_COMPROMISE_AFFECTED_CALLS} AS safety_compromise_events
            FROM ${safetyTable} AS se
            ${taskJoin}
            CROSS JOIN as_of AS a
            WHERE toDate(se.ts) >= a.ref_date - INTERVAL ${DEFAULT_RECENT_DAYS - 1} DAY
                AND toDate(se.ts) <= a.ref_date + INTERVAL 1 DAY
                AND ${harnessFilter("se.harness")} AND ${bucketScope("se")}
                AND ${hygieneFilter}
                AND se.project_bucket != ''
            GROUP BY event_date, se.project_bucket, se.bucket_class
        ) AS spd
        CROSS JOIN as_of AS a
        WHERE spd.event_date >= a.ref_date - INTERVAL ${DEFAULT_RECENT_DAYS - 1} DAY
            AND spd.event_date <= a.ref_date
            AND spd.safety_compromise_events > 0
    ),
    daily_merged AS (
        SELECT
            if(p.project_bucket != '', p.project_bucket, sp.project_bucket) AS project_bucket,
            if(p.bucket_class != '', p.bucket_class, sp.bucket_class) AS bucket_class,
            p.tasks AS tasks,
${joinedCalendarCols}
        FROM proj_daily AS p
        FULL OUTER JOIN safety_daily_proj AS sp
            ON sp.date = p.date AND sp.project_bucket = p.project_bucket AND sp.bucket_class = p.bucket_class
    )
SELECT
    dm.project_bucket AS project_bucket,
    dm.bucket_class AS bucket_class,
    toUInt64(sum(dm.tasks)) AS tasks,
${summedCalendarCols}
FROM daily_merged AS dm
GROUP BY dm.project_bucket, dm.bucket_class
HAVING tasks > 0 OR th09_den > 0 OR th13_den > 0`;
};
