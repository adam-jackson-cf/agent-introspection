import {
  BUCKET_CLASSES,
  COST_TAIL_DURATION_SECONDS_THRESHOLD,
  COST_TAIL_TOKENS_THRESHOLD,
} from "../../src/contracts";
import {
  CODEX_SPAWN_SESSIONS_TABLE,
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  START,
  TAIL_START,
  TASK_DIAGNOSTICS_TABLE,
  bucketScope,
  cleanInteractiveScope,
  harnessFilter,
  inCleanRollupWindow,
  orderRank,
  rateOf,
  shareOfTotal,
  type ViewQueries,
} from "./sql-base";

const COST_SESSION_ROLLUP = `SELECT
    d.harness AS harness,
    if(d.is_subagent = 1 AND cs.parent_session_id != '', cs.parent_session_id, d.session_id) AS session_id,
    argMaxIf(d.project_bucket, d.start_ts, d.is_subagent = 0) AS root_project_bucket,
    argMax(d.project_bucket, d.start_ts) AS any_project_bucket,
    if(root_project_bucket != '', root_project_bucket, any_project_bucket) AS project_bucket,
    argMaxIf(d.bucket_class, d.start_ts, d.is_subagent = 0) AS root_bucket_class,
    argMax(d.bucket_class, d.start_ts) AS any_bucket_class,
    if(root_bucket_class != '', root_bucket_class, any_bucket_class) AS bucket_class,
    argMaxIf(d.model, d.start_ts, d.is_subagent = 0) AS root_model,
    argMax(d.model, d.start_ts) AS any_model,
    if(root_model != '', root_model, any_model) AS model,
    countIf(d.is_subagent = 0) AS tasks,
    sumIf(coalesce(d.duration_seconds, 0.0), d.is_subagent = 0) AS duration_seconds,
    toUInt64(sum(toFloat64(coalesce(d.input_tokens, 0)))) AS input_tokens,
    toUInt64(sum(toFloat64(coalesce(d.output_tokens, 0)))) AS output_tokens,
    toUInt64(sum(toFloat64(coalesce(d.input_tokens, 0)) + toFloat64(coalesce(d.output_tokens, 0)))) AS total_tokens,
    toUInt64(sum(coalesce(d.cached_input, 0.0))) AS cached_input,
    toString(min(d.start_ts)) AS started
FROM ${TASK_DIAGNOSTICS_TABLE} AS d
LEFT JOIN (
    SELECT harness, child_session_id, any(parent_session_id) AS parent_session_id
    FROM ${CODEX_SPAWN_SESSIONS_TABLE}
    GROUP BY harness, child_session_id
) AS cs ON d.is_subagent = 1 AND cs.harness = d.harness AND cs.child_session_id = d.session_id
WHERE d.start_ts >= ${TAIL_START}
    AND d.start_ts < ${END}
    AND ${harnessFilter("d.harness")}
    AND ${bucketScope("d")}
    AND ${cleanInteractiveScope("d")}
    AND d.session_id != ''
GROUP BY d.harness, session_id
HAVING tasks > 0`;

export const COST_QUERIES: ViewQueries = {
  kpi: `SELECT toUInt64(sum(r.tasks)) AS tasks,
    uniqExactIf(r.date, r.tasks > 0) AS active_days,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.output_tokens)) AS output_tokens,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    toUInt64(sum(r.subagent_tokens)) AS subagent_tokens,
    toUInt64(greatest(0, toInt64(sum(r.input_tokens + r.output_tokens)) - toInt64(sum(r.subagent_tokens)))) AS root_tokens,
    ${rateOf("sum(r.subagent_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS subagent_token_share,
    toUInt64(sum(r.errored_tokens)) AS errored_tokens,
    ${rateOf("sum(r.errored_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS errored_token_share,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    toUInt64(sum(r.structural_clean_tokens)) AS structural_clean_tokens,
    if(sum(r.structural_clean_tasks) > 0, toFloat64(sum(r.structural_clean_tokens)) / toFloat64(sum(r.structural_clean_tasks)), NULL) AS tokens_per_clean_task,
    toUInt64(sumIf(r.tasks, r.is_clean_interactive = 1)) AS clean_interactive_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    toUInt64(sum(r.verified_edit_tokens)) AS verified_edit_tokens,
    if(sum(r.verified_tasks) > 0, toFloat64(sum(r.verified_edit_tokens)) / toFloat64(sum(r.verified_tasks)), NULL) AS tokens_per_verified_edit,
    toUInt64(sum(r.sidecar_judge_calls)) AS sidecar_judge_calls
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}`,
  daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.output_tokens)) AS output_tokens,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    toUInt64(sum(r.subagent_tokens)) AS subagent_tokens,
    toUInt64(greatest(0, toInt64(sum(r.input_tokens + r.output_tokens)) - toInt64(sum(r.subagent_tokens)))) AS root_tokens,
    toUInt64(sum(r.errored_tokens)) AS errored_tokens,
    ${rateOf("sum(r.subagent_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS subagent_token_share,
    ${rateOf("sum(r.errored_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS errored_token_share,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0 OR total_tokens > 0
ORDER BY r.date ASC`,
  by_bucket: `SELECT r.project_bucket AS project_bucket, r.bucket_class AS bucket_class,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    toUInt64(sumIf(r.tasks, r.is_clean_interactive = 1)) AS clean_interactive_tasks,
    uniqExactIf(r.date, r.tasks > 0) AS active_days,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    toUInt64(sum(r.subagent_tokens)) AS subagent_tokens,
    toUInt64(sum(r.errored_tokens)) AS errored_tokens,
    ${rateOf("sum(r.subagent_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS subagent_token_share,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task,
    if(sum(r.structural_clean_tasks) > 0, toFloat64(sum(r.structural_clean_tokens)) / toFloat64(sum(r.structural_clean_tasks)), NULL) AS tokens_per_clean_task,
    ${shareOfTotal("sum(r.input_tokens + r.output_tokens)")} AS share_of_total_rate,
    count() OVER () AS total_rows
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.project_bucket, r.bucket_class
HAVING total_tokens > 0 OR tasks > 0
ORDER BY total_tokens DESC, tasks DESC
LIMIT 30`,
  by_class: `SELECT r.bucket_class AS bucket_class,
    uniqExact(r.project_bucket) AS buckets,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    toUInt64(sum(r.subagent_tokens)) AS subagent_tokens,
    toUInt64(sum(r.errored_tokens)) AS errored_tokens,
    ${rateOf("sum(r.subagent_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS subagent_token_share,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task,
    ${shareOfTotal("sum(r.input_tokens + r.output_tokens)")} AS share_of_total_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.bucket_class
HAVING total_tokens > 0 OR tasks > 0
ORDER BY total_tokens DESC, ${orderRank(BUCKET_CLASSES, "bucket_class")}`,
  by_tier_ttl: `SELECT multiIf(r.service_tier = '', 'unreported', r.service_tier IN ('normal', 'default'), 'standard', toString(r.service_tier)) AS service_tier,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    ${shareOfTotal("sum(r.input_tokens + r.output_tokens)")} AS share_of_total_rate,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.output_tokens)) AS output_tokens,
    toUInt64(sum(r.cached_input)) AS cached_input,
    round(sum(r.cache_creation_5m_tokens), 1) AS cache_creation_5m_tokens,
    round(sum(r.cache_creation_1h_tokens), 1) AS cache_creation_1h_tokens,
    ${rateOf("sum(r.cached_input)", "sum(r.input_tokens)")} AS cache_hit_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY service_tier
HAVING total_tokens > 0 OR tasks > 0
ORDER BY total_tokens DESC, service_tier ASC`,
  tail_summary: `SELECT count() AS sessions,
    toUInt64(sum(cs.total_tokens)) AS total_tokens,
    countIf(cs.total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD} OR cs.duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0) AS tail_sessions,
    toUInt64(sumIf(cs.total_tokens, cs.total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD} OR cs.duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0)) AS tail_tokens,
    ${rateOf(`sumIf(cs.total_tokens, cs.total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD} OR cs.duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0)`, "sum(cs.total_tokens)")} AS tail_token_share_rate,
    countIf(cs.total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD}) AS tokens_ge_threshold_sessions,
    countIf(cs.duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0) AS duration_ge_threshold_sessions,
    toUInt64(${COST_TAIL_TOKENS_THRESHOLD}) AS token_threshold,
    toUInt64(${COST_TAIL_DURATION_SECONDS_THRESHOLD}) AS duration_threshold_seconds,
    toString(${TAIL_START}) AS covered_start,
    toUInt8(${TAIL_START} >= ${END}) AS tail_unavailable,
    toUInt8(NOT tail_unavailable AND ${TAIL_START} > ${START}) AS tail_partial
FROM (${COST_SESSION_ROLLUP}) AS cs`,
  tail_sessions: `SELECT harness, session_id, project_bucket, bucket_class, model, tasks,
    round(duration_seconds, 1) AS duration_seconds,
    total_tokens,
    input_tokens,
    output_tokens,
    ${rateOf("cached_input", "input_tokens")} AS cache_hit_rate,
    toUInt8(total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD}) AS is_token_tail,
    toUInt8(duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0) AS is_duration_tail,
    started,
    count() OVER () AS total_rows
FROM (${COST_SESSION_ROLLUP})
WHERE total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD} OR duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0
ORDER BY total_tokens DESC, duration_seconds DESC
LIMIT 30`,
};
