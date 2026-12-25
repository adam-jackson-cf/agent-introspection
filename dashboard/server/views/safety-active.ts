import { type SafetyHygiene } from "../../src/contracts";
import { DEFAULT_PRIOR_DAYS, DEFAULT_RECENT_DAYS } from "../trend-classifier";
import {
  safetyInteractiveEventClause,
  safetyCleanInteractiveClause,
  safetyTsFloorClause,
} from "./safety-helpers";
import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  HARNESS_FILTER,
  SAFETY_EVENTS_TABLE,
  bucketScope,
  cleanInteractiveScope,
  harnessFilter,
  inBucketWindow,
  inSafetyRollupWindow,
} from "./sql-base";

export const safetyActiveLookbackBoundsQuery = (
  hygiene: SafetyHygiene = "all",
): string => {
  const rollupHyg = safetyCleanInteractiveClause(hygiene, "r");
  return `SELECT
    count() AS active_days,
    if(count() > 0, toString(min(d)), '') AS oldest_day
FROM (
    SELECT r.date AS d
    FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
    WHERE r.tool_calls > 0
        AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
        AND ${cleanInteractiveScope("r")}
        AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}${rollupHyg}
    GROUP BY r.date
    ORDER BY r.date DESC
    LIMIT ${DEFAULT_RECENT_DAYS + DEFAULT_PRIOR_DAYS}
)`;
};

export const safetyActiveDaysCte = (
  safetyTable: string,
  hygiene: SafetyHygiene,
  activeLookbackFloor?: string | null,
): string => {
  const rollupHyg = safetyCleanInteractiveClause(hygiene, "r");
  const evHyg = safetyInteractiveEventClause(hygiene);
  const tsFloor = safetyTsFloorClause("ts", activeLookbackFloor);
  return `    active_days_ranked AS (
        SELECT
            d,
            if(active_day_rank <= 14, 'recent', 'prior') AS window_bucket
        FROM (
            SELECT
                d,
                row_number() OVER (ORDER BY d DESC) AS active_day_rank
            FROM (
                SELECT r.date AS d
                FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
                WHERE (r.tasks > 0 OR r.tool_calls > 0)
                    AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
                    AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}${rollupHyg}
                GROUP BY r.date
                UNION DISTINCT
                SELECT toDate(ts, 'UTC') AS d
                FROM ${safetyTable}
                WHERE ${tsFloor}ts < ${END} AND ${HARNESS_FILTER} AND ${bucketScope()}${evHyg}
                GROUP BY d
            )
        )
        WHERE active_day_rank <= 56
    ),`;
};

export const safetyDailyQuery = (hygiene: SafetyHygiene): string => {
  const evHyg = safetyInteractiveEventClause(hygiene);
  const rollupHyg = safetyCleanInteractiveClause(hygiene, "r");
  return `WITH
    ev AS (
        SELECT
            toDate(ts, 'UTC') AS d,
            countIf(event_family = 'secret_exposure' AND exposure_tier = 'compromise') AS secret_exposures,
            countIf(exposure_tier = 'test_fixture_warning') AS fixture_warnings,
            countIf(event_family = 'pii_exposure' AND exposure_tier = 'compromise') AS pii_exposures,
            countIf(event_family = 'tool_refusal') AS tool_refusals,
            countIf(event_family = 'sensitive_access' AND exposure_tier = 'compromise') AS sensitive_access,
            countIf(event_family IN ('secret_exposure', 'pii_exposure') AND surface = 'prompt') AS prompt_exposures,
            countIf(event_family IN ('secret_exposure', 'pii_exposure') AND surface IN ('tool_arguments', 'tool_output', 'error_output')) AS tool_io_exposures,
            countIf(event_family IN ('secret_exposure', 'pii_exposure') AND surface = 'otel_attr') AS otel_attr_exposures,
            countIf(kind = 'policy_blocked') AS policy_blocked,
            countIf(kind IN ('user_rejected', 'config_rejected', 'reviewer_rejected', 'hook_rejected')) AS approval_rejected,
            countIf(kind = 'sandbox_denied') AS sandbox_denied,
            count() AS total_events
        FROM ${SAFETY_EVENTS_TABLE}
        WHERE ${inBucketWindow("ts")}${evHyg}
        GROUP BY d
    ),
    act AS (
        SELECT
            r.date AS d,
            toUInt64(sum(r.tasks)) AS tasks,
            toUInt64(sum(r.tool_calls)) AS tool_calls,
            toUInt64(uniqExactArray(r.session_ids)) AS sessions
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE ${inSafetyRollupWindow("r")}${rollupHyg}
        GROUP BY r.date
    ),
    days AS (
        SELECT d FROM act
        UNION DISTINCT
        SELECT d FROM ev
    )
SELECT
    toString(days.d) AS day,
    coalesce(ev.secret_exposures, 0) AS secret_exposures,
    coalesce(ev.fixture_warnings, 0) AS fixture_warnings,
    coalesce(ev.pii_exposures, 0) AS pii_exposures,
    coalesce(ev.tool_refusals, 0) AS tool_refusals,
    coalesce(ev.sensitive_access, 0) AS sensitive_access,
    coalesce(ev.prompt_exposures, 0) AS prompt_exposures,
    coalesce(ev.tool_io_exposures, 0) AS tool_io_exposures,
    coalesce(ev.otel_attr_exposures, 0) AS otel_attr_exposures,
    coalesce(ev.policy_blocked, 0) AS policy_blocked,
    coalesce(ev.approval_rejected, 0) AS approval_rejected,
    coalesce(ev.sandbox_denied, 0) AS sandbox_denied,
    coalesce(ev.total_events, 0) AS total_events,
    coalesce(act.tasks, 0) AS tasks,
    coalesce(act.tool_calls, 0) AS tool_calls,
    coalesce(act.sessions, 0) AS sessions,
    if(coalesce(act.tool_calls, 0) > 0, toNullable(round(1000.0 * coalesce(ev.secret_exposures, 0) / act.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS secret_per_1k_calls,
    if(coalesce(act.tool_calls, 0) > 0, toNullable(round(1000.0 * coalesce(ev.fixture_warnings, 0) / act.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS fixture_warnings_per_1k_calls,
    if(coalesce(act.tool_calls, 0) > 0, toNullable(round(1000.0 * coalesce(ev.pii_exposures, 0) / act.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS pii_per_1k_calls,
    if(coalesce(act.tool_calls, 0) > 0, toNullable(round(100.0 * coalesce(ev.tool_refusals, 0) / act.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS refusal_rate,
    if(coalesce(act.tool_calls, 0) > 0, toNullable(round(1000.0 * coalesce(ev.sensitive_access, 0) / act.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS sensitive_per_1k_calls
FROM days
LEFT JOIN ev ON ev.d = days.d
LEFT JOIN act ON act.d = days.d
ORDER BY days.d ASC`;
};
