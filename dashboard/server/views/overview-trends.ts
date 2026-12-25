import { type WindowMode } from "../../src/contracts";
import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  bucketScope,
  cleanInteractiveScope,
  harnessFilter,
} from "./sql-base";
import { trendWindowCte } from "./trend-query";
import { EXPLICIT_OUTCOME_DEN } from "./trend-specs";

export const overviewTrendsQuery = (windowMode: WindowMode): string => `WITH
    daily AS (
        SELECT
            r.project_bucket AS project_bucket,
            r.bucket_class AS bucket_class,
            r.date AS date,
            toUInt64(sum(r.tasks)) AS day_tasks,
            toUInt64(sum(r.tool_calls)) AS day_tool_calls,
            toUInt64(${EXPLICIT_OUTCOME_DEN}) AS day_explicit_outcome_calls,
            toUInt64(sum(r.failed_tool_calls)) AS day_failed_tool_calls,
            toUInt64(sum(r.edited_source_tasks)) AS day_edited_source_tasks,
            toUInt64(sum(r.verified_tasks)) AS day_verified_tasks,
            toUInt64(sum(r.corrected_next_tasks)) AS day_corrected_next_tasks,
            toUInt64(sum(r.corrected_next_den)) AS day_corrected_next_den,
            toUInt64(sum(r.input_tokens + r.output_tokens)) AS day_total_tokens
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${cleanInteractiveScope("r")}
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
        GROUP BY r.project_bucket, r.bucket_class, r.date
        HAVING day_tasks > 0
    ),
${trendWindowCte(windowMode, "d.project_bucket, d.bucket_class", "d.day_explicit_outcome_calls > 0")},
    agg AS (
        SELECT
            w.project_bucket AS project_bucket,
            w.bucket_class AS bucket_class,
            toUInt64(count()) AS active_days,
            toUInt64(countIf(w.window_bucket = 'recent')) AS recent_active_days,
            toUInt64(countIf(w.window_bucket = 'prior')) AS prior_active_days,
            toUInt64(sum(w.day_tasks)) AS tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'recent')) AS recent_tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'prior')) AS prior_tasks,
            toUInt64(sumIf(w.day_tool_calls, w.window_bucket = 'recent')) AS recent_tool_calls,
            toUInt64(sumIf(w.day_explicit_outcome_calls, w.window_bucket = 'recent')) AS recent_explicit_outcome_calls,
            toUInt64(sumIf(w.day_explicit_outcome_calls, w.window_bucket = 'prior')) AS prior_explicit_outcome_calls,
            toUInt64(sumIf(w.day_failed_tool_calls, w.window_bucket = 'recent')) AS recent_failed_tool_calls,
            toUInt64(sumIf(w.day_failed_tool_calls, w.window_bucket = 'prior')) AS prior_failed_tool_calls,
            toUInt64(sumIf(w.day_edited_source_tasks, w.window_bucket = 'recent')) AS recent_edited_source_tasks,
            toUInt64(sumIf(w.day_edited_source_tasks, w.window_bucket = 'prior')) AS prior_edited_source_tasks,
            toUInt64(sumIf(w.day_verified_tasks, w.window_bucket = 'recent')) AS recent_verified_tasks,
            toUInt64(sumIf(w.day_verified_tasks, w.window_bucket = 'prior')) AS prior_verified_tasks,
            toUInt64(sumIf(w.day_corrected_next_tasks, w.window_bucket = 'recent')) AS recent_corrected_next_tasks,
            toUInt64(sumIf(w.day_corrected_next_tasks, w.window_bucket = 'prior')) AS prior_corrected_next_tasks,
            toUInt64(sumIf(w.day_corrected_next_den, w.window_bucket = 'recent')) AS recent_corrected_next_den,
            toUInt64(sumIf(w.day_corrected_next_den, w.window_bucket = 'prior')) AS prior_corrected_next_den,
            toUInt64(sum(w.day_total_tokens)) AS total_tokens,
            toUInt64(sumIf(w.day_total_tokens, w.window_bucket = 'recent')) AS recent_total_tokens,
            toUInt64(sumIf(w.day_total_tokens, w.window_bucket = 'prior')) AS prior_total_tokens,
            groupArray(toString(w.date)) AS _trend_dates,
            groupArray(toUInt64(w.day_tasks)) AS _trend_tasks,
            groupArray(toFloat64(w.day_failed_tool_calls)) AS _trend_num,
            groupArray(toFloat64(w.day_explicit_outcome_calls)) AS _trend_den
        FROM windowed AS w
        GROUP BY w.project_bucket, w.bucket_class
    ),
    scored AS (
        SELECT
            a.project_bucket AS project_bucket,
            a.bucket_class AS bucket_class,
            a.active_days AS active_days,
            a.recent_active_days AS recent_active_days,
            a.prior_active_days AS prior_active_days,
            a.tasks AS tasks,
            a.recent_tasks AS recent_tasks,
            a.prior_tasks AS prior_tasks,
            a.recent_tool_calls AS recent_tool_calls,
            a.recent_explicit_outcome_calls AS recent_explicit_outcome_calls,
            if(
                a.recent_explicit_outcome_calls > 0,
                toNullable(toFloat64(a.recent_failed_tool_calls) / toFloat64(a.recent_explicit_outcome_calls)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_failure_rate,
            if(
                a.prior_explicit_outcome_calls > 0,
                toNullable(toFloat64(a.prior_failed_tool_calls) / toFloat64(a.prior_explicit_outcome_calls)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_failure_rate,
            if(
                a.recent_edited_source_tasks > 0,
                toNullable(toFloat64(a.recent_verified_tasks) / toFloat64(a.recent_edited_source_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_verify_rate,
            if(
                a.prior_edited_source_tasks > 0,
                toNullable(toFloat64(a.prior_verified_tasks) / toFloat64(a.prior_edited_source_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_verify_rate,
            if(
                a.recent_corrected_next_den > 0,
                toNullable(toFloat64(a.recent_corrected_next_tasks) / toFloat64(a.recent_corrected_next_den)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_correction_rate,
            if(
                a.prior_corrected_next_den > 0,
                toNullable(toFloat64(a.prior_corrected_next_tasks) / toFloat64(a.prior_corrected_next_den)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_correction_rate,
            a.total_tokens AS total_tokens,
            a.recent_total_tokens AS recent_total_tokens,
            if(
                a.recent_tasks > 0,
                toNullable(toFloat64(a.recent_total_tokens) / toFloat64(a.recent_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_tokens_per_task,
            if(
                a.prior_tasks > 0,
                toNullable(toFloat64(a.prior_total_tokens) / toFloat64(a.prior_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_tokens_per_task,
            if(
                a.recent_explicit_outcome_calls > 0 AND a.prior_explicit_outcome_calls > 0 AND a.prior_failed_tool_calls > 0,
                toNullable(
                    (toFloat64(a.recent_failed_tool_calls) / toFloat64(a.recent_explicit_outcome_calls))
                    / (toFloat64(a.prior_failed_tool_calls) / toFloat64(a.prior_explicit_outcome_calls))
                ),
                CAST(NULL, 'Nullable(Float64)')
            ) AS rate_ratio,
            a._trend_dates AS _trend_dates,
            a._trend_tasks AS _trend_tasks,
            a._trend_num AS _trend_num,
            a._trend_den AS _trend_den
        FROM agg AS a
    )
SELECT
    s.project_bucket AS project_bucket,
    s.bucket_class AS bucket_class,
    toLowCardinality('${windowMode === "active" ? "active_days" : "calendar"}') AS window_mode,
    s.active_days AS active_days,
    s.recent_active_days AS recent_active_days,
    s.prior_active_days AS prior_active_days,
    s.tasks AS tasks,
    s.recent_tasks AS recent_tasks,
    s.prior_tasks AS prior_tasks,
    s.recent_tool_calls AS recent_tool_calls,
    s.recent_explicit_outcome_calls AS recent_explicit_outcome_calls,
    s.recent_failure_rate * 100.0 AS recent_failure_rate,
    s.prior_failure_rate * 100.0 AS prior_failure_rate,
    s.recent_verify_rate * 100.0 AS recent_verify_rate,
    s.prior_verify_rate * 100.0 AS prior_verify_rate,
    s.recent_correction_rate * 100.0 AS recent_correction_rate,
    s.prior_correction_rate * 100.0 AS prior_correction_rate,
    s.total_tokens AS total_tokens,
    s.recent_total_tokens AS recent_total_tokens,
    s.recent_tokens_per_task AS recent_tokens_per_task,
    s.prior_tokens_per_task AS prior_tokens_per_task,
    s.rate_ratio AS rate_ratio,
    toLowCardinality('insufficient_history') AS trend_state,
    s._trend_dates AS _trend_dates,
    s._trend_tasks AS _trend_tasks,
    s._trend_num AS _trend_num,
    s._trend_den AS _trend_den
FROM scored AS s
ORDER BY s.tasks DESC, s.project_bucket ASC`;
