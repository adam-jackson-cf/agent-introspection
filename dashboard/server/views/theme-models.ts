import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  DELEGATION_EVENTS_TABLE,
  EFFORT_RANK,
  END,
  HARNESS_FILTER,
  MODEL_CALLS_TABLE,
  MODEL_CALL_ATTEMPTS_TABLE,
  PROBE_RUNS_TABLE,
  START,
  TASK_DIAGNOSTICS_TABLE,
  bucketScope,
  cleanInteractiveScope,
  cleanSessionGuard,
  harnessFilter,
  inRollupWindow,
  inSessionWindow,
  probeExecError,
  rateOf,
  type ViewQueries,
} from "./sql-base";

export const MODELS_QUERIES: ViewQueries = {
  kpi: `WITH ${cleanInteractiveScope("r")} AS in_clean_scope
SELECT r.harness AS harness,
    toUInt64(sumIf(r.tasks, in_clean_scope)) AS tasks,
    toUInt64(sumIf(r.errored_tasks, in_clean_scope)) AS errored_tasks,
    ${rateOf("sumIf(r.errored_tasks, in_clean_scope)", "sumIf(r.tasks, in_clean_scope)")} AS errored_rate,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    toUInt64(sum(r.tasks)) AS structural_tasks,
    ${rateOf("sum(r.structural_clean_tasks)", "sum(r.tasks)")} AS structural_clean_rate,
    toUInt64(sumIf(r.delegated_tasks, in_clean_scope)) AS delegated_tasks,
    ${rateOf("sumIf(r.delegated_tasks, in_clean_scope)", "sumIf(r.tasks, in_clean_scope)")} AS delegated_task_share_rate,
    toUInt64(sumIf(r.delegated_errored_tasks, in_clean_scope)) AS delegated_errored_tasks,
    ${rateOf("sumIf(r.delegated_errored_tasks, in_clean_scope)", "sumIf(r.delegated_tasks, in_clean_scope)")} AS delegated_error_rate,
    toUInt64(sumIf(r.delegations, in_clean_scope)) AS delegations,
    toUInt64(sumIf(r.input_tokens + r.output_tokens, in_clean_scope)) AS total_tokens,
    toUInt64(sumIf(r.subagent_tokens, in_clean_scope)) AS subagent_tokens,
    ${rateOf("sumIf(r.subagent_tokens, in_clean_scope)", "sumIf(r.input_tokens + r.output_tokens, in_clean_scope)")} AS subagent_token_share,
    toUInt64(sumIf(r.reasoning_tokens, in_clean_scope)) AS reasoning_tokens,
    toUInt64(sumIf(r.model_steps, in_clean_scope)) AS model_steps,
    if(sumIf(r.tasks, in_clean_scope) > 0, sumIf(r.duration_seconds, in_clean_scope) / sumIf(r.tasks, in_clean_scope), NULL) AS avg_duration_seconds
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
  daily: `WITH ${cleanInteractiveScope("r")} AS in_clean_scope
SELECT toString(r.date) AS day,
    toUInt64(sumIf(r.tasks, in_clean_scope)) AS tasks,
    toUInt64(sumIf(r.errored_tasks, in_clean_scope)) AS errored_tasks,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    toUInt64(sum(r.tasks)) AS structural_tasks,
    ${rateOf("sumIf(r.errored_tasks, in_clean_scope)", "sumIf(r.tasks, in_clean_scope)")} AS errored_rate,
    ${rateOf("sum(r.structural_clean_tasks)", "sum(r.tasks)")} AS structural_clean_rate,
    toUInt64(sumIf(r.delegated_tasks, in_clean_scope)) AS delegated_tasks,
    toUInt64(sumIf(r.delegated_errored_tasks, in_clean_scope)) AS delegated_errored_tasks,
    ${rateOf("sumIf(r.delegated_errored_tasks, in_clean_scope)", "sumIf(r.delegated_tasks, in_clean_scope)")} AS delegated_error_rate,
    toUInt64(sumIf(r.reasoning_tokens, in_clean_scope)) AS reasoning_tokens
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}
GROUP BY r.date
HAVING structural_tasks > 0
ORDER BY r.date ASC`,
  by_model_effort: `WITH ${cleanInteractiveScope("r")} AS in_clean_scope
SELECT r.harness AS harness, if(r.model = '', 'unknown', r.model) AS model, r.effort AS effort,
    multiIf(r.service_tier = '', 'unreported', r.service_tier IN ('normal', 'default'), 'standard', toString(r.service_tier)) AS service_tier,
    toUInt64(sumIf(r.tasks, in_clean_scope)) AS tasks,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    toUInt64(sum(r.tasks)) AS structural_tasks,
    ${rateOf("sum(r.structural_clean_tasks)", "sum(r.tasks)")} AS structural_clean_rate,
    toUInt64(sumIf(r.errored_tasks, in_clean_scope)) AS errored_tasks,
    ${rateOf("sumIf(r.errored_tasks, in_clean_scope)", "sumIf(r.tasks, in_clean_scope)")} AS errored_rate,
    if(sumIf(r.tasks, in_clean_scope) > 0, sumIf(r.duration_seconds, in_clean_scope) / sumIf(r.tasks, in_clean_scope), NULL) AS duration_per_task,
    toUInt64(sumIf(r.input_tokens + r.output_tokens, in_clean_scope)) AS total_tokens,
    if(sumIf(r.tasks, in_clean_scope) > 0, toFloat64(sumIf(r.input_tokens + r.output_tokens, in_clean_scope)) / toFloat64(sumIf(r.tasks, in_clean_scope)), NULL) AS tokens_per_task,
    toUInt64(sumIf(r.reasoning_tokens, in_clean_scope)) AS reasoning_tokens,
    toUInt64(sumIf(r.model_steps, in_clean_scope)) AS model_steps,
    count() OVER () AS total_rows
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}
GROUP BY r.harness, model, r.effort, service_tier
HAVING structural_tasks > 0 OR total_tokens > 0
ORDER BY tasks DESC, structural_tasks DESC, total_tokens DESC, harness, model, ${EFFORT_RANK}, effort
LIMIT 200`,
  provider_latency: `WITH
    (duration_seconds IS NOT NULL AND duration_seconds >= 0.1 AND output_tokens IS NOT NULL) AS timed,
    (duration_seconds IS NOT NULL AND duration_seconds >= 0.1 AND output_tokens IS NOT NULL AND output_tokens >= 50) AS qualified,
    (duration_seconds IS NOT NULL AND duration_seconds >= 0.1 AND ttft_seconds IS NOT NULL AND (duration_seconds - ttft_seconds) >= 0.1 AND output_tokens IS NOT NULL AND output_tokens >= 50) AS gen_qualified
SELECT model, count() AS calls,
    countIf(outcome != 'cancelled') AS rated_calls,
    countIf(outcome = 'failed') AS failed,
    ${rateOf("failed", "rated_calls")} AS error_rate,
    countIf(stream_disconnect = 1) AS disconnects,
    countIf(response_model != '' AND response_model != model) AS mismatched_response_model,
    quantileExactIf(0.5)(ttft_seconds, ttft_seconds IS NOT NULL AND ttft_seconds > 0) AS ttft_p50,
    quantileExactIf(0.95)(ttft_seconds, ttft_seconds IS NOT NULL AND ttft_seconds > 0) AS ttft_p95,
    quantileExactIf(0.5)(duration_seconds, duration_seconds IS NOT NULL AND duration_seconds >= 0.1) AS p50,
    quantileExactIf(0.95)(duration_seconds, duration_seconds IS NOT NULL AND duration_seconds >= 0.1) AS p95,
    countIf(timed) AS timed_calls,
    countIf(qualified) AS rate_calls,
    countIf(gen_qualified) AS gen_calls,
    toUInt8(timed_calls >= 5) AS enough_calls,
    toUInt8(rate_calls >= 5) AS enough_rate_calls,
    toUInt8(gen_calls >= 5) AS enough_gen_calls,
    if(rate_calls >= 5, sumIf(output_tokens, qualified) / nullIf(sumIf(duration_seconds, qualified), 0), NULL) AS output_rate,
    if(rate_calls >= 5, quantileExactIf(0.5)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p50,
    if(rate_calls >= 5, quantileExactIf(0.1)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p10,
    if(gen_calls >= 5, quantileExactIf(0.5)(output_tokens / (duration_seconds - ttft_seconds), gen_qualified), NULL) AS tps_p50,
    count() OVER () AS total_rows
FROM ${MODEL_CALLS_TABLE}
WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} AND model != ''
GROUP BY model
ORDER BY calls DESC
LIMIT 30`,
  provider_errors: `SELECT harness, model, error_class, count() AS n,
    toString(max(ts)) AS last_seen, count() OVER () AS total_rows
FROM ${MODEL_CALLS_TABLE}
WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} AND outcome = 'failed'
GROUP BY harness, model, error_class
ORDER BY n DESC
LIMIT 25`,
  provider_retries: `SELECT harness, model, kind,
    count() AS events,
    quantileExactIf(0.5)(duration_seconds, duration_seconds IS NOT NULL) AS p50_seconds,
    quantileExactIf(0.95)(duration_seconds, duration_seconds IS NOT NULL) AS p95_seconds,
    toString(max(ts)) AS last_seen,
    count() OVER () AS total_rows
FROM ${MODEL_CALL_ATTEMPTS_TABLE}
WHERE ${inSessionWindow(MODEL_CALL_ATTEMPTS_TABLE)}
GROUP BY harness, model, kind
ORDER BY events DESC, harness, model, kind
LIMIT 30`,
  model_drift: `WITH
    windowed AS (
        SELECT
            r.harness AS harness,
            r.model AS model,
            toUInt64(sumIf(r.tasks, r.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS recent_tasks,
            toUInt64(sumIf(r.tasks, r.date < toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS prior_tasks,
            toUInt64(sumIf(r.errored_tasks, r.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS recent_errored,
            toUInt64(sumIf(r.errored_tasks, r.date < toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS prior_errored,
            toUInt64(sumIf(r.failed_tool_calls, r.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS recent_failed_tools,
            toUInt64(sumIf(r.failed_tool_calls, r.date < toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS prior_failed_tools,
            toUInt64(sumIf(if(r.explicit_outcome_calls > 0 OR r.policy_blocked_calls > 0, r.explicit_outcome_calls, r.tool_calls), r.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS recent_explicit_calls,
            toUInt64(sumIf(if(r.explicit_outcome_calls > 0 OR r.policy_blocked_calls > 0, r.explicit_outcome_calls, r.tool_calls), r.date < toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS prior_explicit_calls
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE r.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 55 DAY
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")}
            AND ${bucketScope("r")}
            AND ${cleanInteractiveScope("r")}
            AND r.model != ''
        GROUP BY r.harness, r.model
    )
SELECT
    harness,
    model,
    recent_tasks,
    prior_tasks,
    ${rateOf("recent_errored", "recent_tasks")} AS recent_error_rate,
    ${rateOf("prior_errored", "prior_tasks")} AS prior_error_rate,
    ${rateOf("recent_failed_tools", "recent_explicit_calls")} AS recent_tool_fail_rate,
    ${rateOf("prior_failed_tools", "prior_explicit_calls")} AS prior_tool_fail_rate,
    toUInt8(
        recent_tasks >= 20 AND prior_tasks >= 20 AND (
            (recent_error_rate IS NOT NULL AND prior_error_rate IS NOT NULL AND recent_error_rate >= prior_error_rate + 3.0 AND recent_error_rate >= prior_error_rate * 1.5)
            OR (recent_tool_fail_rate IS NOT NULL AND prior_tool_fail_rate IS NOT NULL AND recent_tool_fail_rate >= prior_tool_fail_rate + 3.0 AND recent_tool_fail_rate >= prior_tool_fail_rate * 1.5)
        )
    ) AS drift_alert
FROM windowed
WHERE recent_tasks >= 10 AND prior_tasks >= 10
ORDER BY drift_alert DESC, (coalesce(recent_error_rate, 0) - coalesce(prior_error_rate, 0)) DESC, recent_tasks DESC
LIMIT 20`,
  delegation_summary: `SELECT harness, project_bucket, bucket_class,
    uniqExact(root_session_id) AS sessions,
    toUInt64(count()) AS delegation_calls,
    toUInt8(max(depth)) AS max_depth,
    uniqExactIf(child_id, child_id != '') AS child_sessions,
    count() OVER () AS total_rows
FROM ${DELEGATION_EVENTS_TABLE}
WHERE ts >= ${START} AND ts < ${END} AND ${HARNESS_FILTER} AND ${bucketScope()}
    AND ${cleanSessionGuard("harness", "root_session_id")}
    AND (harness != 'claude-code' OR root_session_id IN (
        SELECT DISTINCT session_id FROM ${TASK_DIAGNOSTICS_TABLE}
        WHERE harness = 'claude-code' AND is_subagent = 0 AND session_id != ''
    ))
GROUP BY harness, project_bucket, bucket_class
ORDER BY delegation_calls DESC, child_sessions DESC
LIMIT 30`,
  probe_summary: `SELECT p.harness AS harness,
    if(p.model != '', p.model, p.response_model) AS model,
    count() AS runs,
    toUInt64(countIf(NOT ${probeExecError("p")})) AS completed_runs,
    toUInt64(countIf(${probeExecError("p")})) AS exec_errors,
    toUInt64(countIf(NOT ${probeExecError("p")} AND p.passed = 1)) AS passed,
    toUInt64(countIf(NOT ${probeExecError("p")} AND p.passed = 0)) AS failed,
    ${rateOf(`countIf(NOT ${probeExecError("p")} AND p.passed = 1)`, `countIf(NOT ${probeExecError("p")})`)} AS pass_rate,
    if(countIf(NOT ${probeExecError("p")}) > 0, round(avgIf(p.score, NOT ${probeExecError("p")}), 4), NULL) AS avg_score,
    ${rateOf(`countIf(NOT ${probeExecError("p")} AND p.proactive_passed = 1)`, `countIf(NOT ${probeExecError("p")})`)} AS proactive_pass_rate,
    toString(max(p.ts)) AS last_run_at
FROM ${PROBE_RUNS_TABLE} AS p FINAL
WHERE p.ts >= ${START} AND p.ts < ${END} AND ${harnessFilter("p.harness")}
GROUP BY p.harness, model
ORDER BY last_run_at DESC, harness, model
LIMIT 30`,
};
