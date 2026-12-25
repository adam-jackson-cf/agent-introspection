import { ERROR_CATEGORIES } from "../../src/contracts";
import {
  BUCKET_UNSET,
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  EXPLICIT,
  NOT_POLLING,
  START,
  TASK_DIAGNOSTICS_TABLE,
  TOOL_CALLS_TABLE,
  USER_SIGNALS_TABLE,
  bucketScope,
  cleanInteractiveScope,
  cleanSessionGuard,
  harnessFilter,
  inCleanBucketWindow,
  inCleanRollupWindow,
  orderRank,
  rateOf,
  shareOfTotal,
  type ViewQueries,
} from "./sql-base";
import { EXPLICIT_OUTCOME_DEN } from "./trend-specs";

export const TOOLS_QUERIES: ViewQueries = {
  kpi: `SELECT r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.tool_calls)) AS tool_calls,
    toUInt64(${EXPLICIT_OUTCOME_DEN}) AS explicit_outcome_calls,
    toUInt64(sum(r.failed_tool_calls)) AS failed_tool_calls,
    ${rateOf("sum(r.failed_tool_calls)", EXPLICIT_OUTCOME_DEN)} AS failure_rate,
    toUInt64(sum(r.error_burst_tasks)) AS error_burst_tasks,
    ${rateOf("sum(r.error_burst_tasks)", "sum(r.tasks)")} AS error_burst_rate,
    toUInt64(sum(r.edit_ping_pong_tasks)) AS edit_ping_pong_tasks,
    ${rateOf("sum(r.edit_ping_pong_tasks)", "sum(r.tasks)")} AS edit_ping_pong_rate,
    round(sum(r.failure_recovery_seconds), 1) AS failure_recovery_seconds,
    round(sum(r.failure_recovery_tokens), 1) AS failure_recovery_tokens,
    toUInt64(sum(r.env_failure_calls)) AS env_failure_calls,
    toUInt64(sum(r.env_failure_tasks)) AS env_failure_tasks,
    ${rateOf("sum(r.env_failure_calls)", EXPLICIT_OUTCOME_DEN)} AS env_failure_rate,
    ${rateOf("sum(r.env_failure_tasks)", "sum(r.tasks)")} AS env_failure_task_rate,
    toUInt64(sum(r.env_friction_next_tasks)) AS env_friction_next_tasks,
    toUInt64(sum(r.build_compile_errors)) AS build_compile_errors
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
  daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.tool_calls)) AS tool_calls,
    toUInt64(${EXPLICIT_OUTCOME_DEN}) AS explicit_outcome_calls,
    toUInt64(sum(r.failed_tool_calls)) AS failed_tool_calls,
    toUInt64(sum(r.error_burst_tasks)) AS error_burst_tasks,
    round(sum(r.failure_recovery_seconds), 1) AS failure_recovery_seconds,
    toUInt64(sum(r.env_failure_calls)) AS env_failure_calls,
    toUInt64(sum(r.build_compile_errors)) AS build_compile_errors,
    ${rateOf("sum(r.failed_tool_calls)", EXPLICIT_OUTCOME_DEN)} AS failure_rate,
    ${rateOf("sum(r.env_failure_calls)", EXPLICIT_OUTCOME_DEN)} AS env_failure_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tool_calls > 0 OR tasks > 0
ORDER BY r.date ASC`,
  error_categories: `SELECT error_category,
    count() AS failures,
    uniqExactIf(task_id, task_id != '') AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    arrayStringConcat(arraySort(groupUniqArray(harness)), ', ') AS harnesses,
    toString(max(ts)) AS last_seen
FROM ${TOOL_CALLS_TABLE}
WHERE ${inCleanBucketWindow("ts")} AND outcome = 'failed' AND error_category != ''
GROUP BY error_category
ORDER BY failures DESC, ${orderRank(ERROR_CATEGORIES, "error_category")}`,
  error_clusters: `WITH
    raw_sigs AS (
        SELECT
            error_category,
            if(
                failure_signature_hash != '',
                toString(failure_signature_hash),
                lower(substringUTF8(trimBoth(failure_signature), 1, 64))
            ) AS cluster_key,
            any(substringUTF8(trimBoth(failure_signature), 1, 140)) AS representative,
            topK(1)(if(command_head != '', toString(command_head), toString(tool)))[1] AS top_command,
            arrayStringConcat(arraySort(groupUniqArray(harness)), ', ') AS harnesses,
            count() AS calls,
            uniqExactIf(task_id, task_id != '') AS tasks,
            toString(max(ts)) AS last_seen
        FROM ${TOOL_CALLS_TABLE}
        WHERE ${inCleanBucketWindow("ts")} AND outcome = 'failed' AND failure_signature != ''
        GROUP BY error_category, cluster_key
    )
SELECT
    cluster_key,
    error_category,
    representative,
    top_command,
    harnesses,
    calls,
    tasks,
    ${shareOfTotal("calls")} AS share_rate,
    last_seen
FROM raw_sigs
WHERE calls >= 2
ORDER BY calls DESC, cluster_key ASC
LIMIT 15`,
  by_tool: `SELECT harness, tool, mcp_server_name,
    count() AS calls, countIf(${EXPLICIT}) AS explicit,
    countIf(outcome = 'failed') AS failed,
    ${rateOf("failed", "explicit")} AS failure_rate,
    uniqExactIf(task_id, task_id != '' AND outcome = 'failed') AS failed_tasks,
    quantileExactIf(0.95)(duration_ms, duration_ms IS NOT NULL) AS p95_duration_ms,
    count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE}
WHERE ${inCleanBucketWindow("ts")} AND NOT (mcp_server_name != '' OR startsWith(tool, 'mcp__') OR startsWith(tool, 'mcp:'))
GROUP BY harness, tool, mcp_server_name
ORDER BY failed DESC, calls DESC
LIMIT 30`,
  by_mcp_tool: `WITH
    mcp_raw AS (
        SELECT
            tc.harness AS harness,
            multiIf(
                tc.mcp_server_name != '', toString(tc.mcp_server_name),
                startsWith(tc.tool, 'mcp__'), arrayElement(splitByString('__', tc.tool), 2),
                startsWith(tc.tool, 'mcp:'), arrayElement(splitByChar(':', tc.tool), 2),
                tc.tool
            ) AS mcp_server_name,
            tc.tool AS tool,
            tc.outcome AS outcome,
            tc.task_id AS task_id,
            tc.duration_ms AS duration_ms
        FROM ${TOOL_CALLS_TABLE} AS tc
        WHERE tc.ts >= ${START} AND tc.ts < ${END} AND ${harnessFilter("tc.harness")} AND ${bucketScope("tc")}
            AND ${cleanSessionGuard("tc.harness", "coalesce(nullIf(tc.root_session_id, ''), tc.session_id)")}
            AND (tc.mcp_server_name != '' OR startsWith(tc.tool, 'mcp__') OR startsWith(tc.tool, 'mcp:'))
    ),
    per_tool AS (
        SELECT
            harness,
            mcp_server_name,
            tool,
            count() AS tool_calls,
            countIf(outcome = 'failed') AS tool_failed
        FROM mcp_raw
        GROUP BY harness, mcp_server_name, tool
    ),
    top_tools AS (
        SELECT
            harness,
            mcp_server_name,
            argMax(tool, (tool_failed, tool_calls, tool)) AS top_tool,
            uniqExact(tool) AS distinct_tools,
            arrayStringConcat(
                arraySlice(
                    arrayMap(
                        x -> concat(x.3, ' (', toString(x.1), '/', toString(x.2), ')'),
                        arrayReverseSort(groupArray((tool_failed, tool_calls, tool)))
                    ),
                    1,
                    5
                ),
                ', '
            ) AS tool_breakdown
        FROM per_tool
        GROUP BY harness, mcp_server_name
    )
SELECT
    r.harness AS harness,
    r.mcp_server_name AS mcp_server_name,
    coalesce(t.top_tool, '') AS tool,
    coalesce(t.distinct_tools, toUInt64(0)) AS distinct_tools,
    coalesce(t.tool_breakdown, '') AS tool_breakdown,
    count() AS calls,
    countIf(r.outcome IN ('succeeded', 'failed', 'aborted')) AS explicit,
    countIf(r.outcome = 'failed') AS failed,
    ${rateOf("failed", "explicit")} AS failure_rate,
    uniqExactIf(r.task_id, r.task_id != '' AND r.outcome = 'failed') AS failed_tasks,
    quantileExactIf(0.95)(r.duration_ms, r.duration_ms IS NOT NULL) AS p95_duration_ms,
    count() OVER () AS total_rows
FROM mcp_raw AS r
LEFT JOIN top_tools AS t ON t.harness = r.harness AND t.mcp_server_name = r.mcp_server_name
GROUP BY r.harness, r.mcp_server_name, t.top_tool, t.distinct_tools, t.tool_breakdown
ORDER BY failed DESC, calls DESC, r.mcp_server_name ASC
LIMIT 30`,
  signatures: `SELECT harness, tool, argMax(mcp_server_name, (ts, session_id)) AS mcp_server_name,
    topK(1)(error_category)[1] AS error_category,
    argMax(failure_signature, (ts, session_id)) AS signature,
    count() AS occurrences,
    uniqExactIf(task_id, task_id != '') AS tasks, uniqExact(session_id) AS sessions,
    toString(max(ts)) AS last_seen, argMax(session_id, (ts, session_id)) AS example_session,
    if(failure_signature_hash != '', failure_signature_hash, failure_signature) AS signature_key,
    count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE}
WHERE ${inCleanBucketWindow("ts")} AND outcome = 'failed' AND failure_signature != ''
GROUP BY harness, tool, signature_key
ORDER BY occurrences DESC
LIMIT 30`,
  repeated_calls: `WITH
    ordered AS (
        SELECT harness, session_id, task_id, ts, tool, command_head, command_sub, arguments_hash, outcome,
            if(arguments_hash != '', concat(tool, char(0), arguments_hash), '') AS call_key,
            lagInFrame(call_key, 1, '') OVER (
                PARTITION BY harness, task_id ORDER BY ts ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
            ) AS previous
        FROM ${TOOL_CALLS_TABLE} WHERE ${inCleanBucketWindow("ts")} AND task_id != '' AND ${NOT_POLLING}
    ),
    runs AS (
        SELECT *, sum(toUInt32(call_key = '' OR call_key != previous)) OVER (
            PARTITION BY harness, task_id ORDER BY ts ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS run
        FROM ordered
    ),
    sized AS (
        SELECT *, count() OVER (PARTITION BY harness, task_id, run) AS run_length
        FROM runs
        WHERE arguments_hash != ''
    )
SELECT g.harness AS harness, g.example_session AS example_session, g.tool AS tool,
    g.command AS command, g.attempts AS attempts, g.longest_run AS longest_run, g.failed AS failed,
    g.started AS started, g.total_rows AS total_rows
FROM (
    SELECT harness, tool, task_id, arguments_hash, count() AS attempts, max(run_length) AS longest_run,
        countIf(outcome = 'failed') AS failed,
        any(trimBoth(concat(command_head, ' ', command_sub))) AS command,
        argMax(session_id, ts) AS example_session, toString(min(ts)) AS started,
        count() OVER () AS total_rows
    FROM sized GROUP BY harness, task_id, tool, arguments_hash HAVING longest_run >= 2
    ORDER BY failed DESC, longest_run DESC, attempts DESC LIMIT 25
) AS g
ORDER BY failed DESC, longest_run DESC, attempts DESC`,
  env_by_host: `WITH
    tool_env AS (
        SELECT
            if(host_name = '', 'unknown', toString(host_name)) AS host_name,
            project_bucket,
            bucket_class,
            count() AS tool_calls, countIf(outcome IN ('succeeded', 'failed', 'aborted')) AS explicit_outcome_calls,
            countIf(outcome = 'failed' AND error_category IN ('env_missing', 'permission_sandbox', 'path_not_found', 'timeout_oom')) AS env_failures,
            countIf(outcome = 'failed' AND error_category = 'permission_sandbox') AS permission_sandbox,
            countIf(outcome = 'failed' AND error_category = 'env_missing') AS env_missing,
            countIf(outcome = 'failed' AND error_category = 'path_not_found') AS path_not_found,
            countIf(outcome = 'failed' AND error_category = 'timeout_oom') AS timeout_oom,
            countIf(outcome = 'failed' AND error_category = 'build_compile') AS build_compile
        FROM ${TOOL_CALLS_TABLE}
        WHERE ${inCleanBucketWindow("ts")}
        GROUP BY host_name, project_bucket, bucket_class
    ),
    sandbox_by_host AS (
        SELECT
            if(u.host_name = '', 'unknown', toString(u.host_name)) AS host_name,
            toLowCardinality(if(sb.pb != '', toString(sb.pb), 'unattributed')) AS project_bucket,
            toLowCardinality(if(sb.pb != '', toString(sb.bc), 'unattributed')) AS bucket_class,
            count() AS sandbox_outcomes,
            countIf(u.detail = 'denied') AS sandbox_denied
        FROM ${USER_SIGNALS_TABLE} AS u
        LEFT JOIN (
            SELECT td.harness AS harness, td.session_id AS session_id,
                argMax(td.project_bucket, td.start_ts) AS pb,
                argMax(td.bucket_class, td.start_ts) AS bc
            FROM ${TASK_DIAGNOSTICS_TABLE} AS td
            WHERE ${harnessFilter("td.harness")} AND ${cleanInteractiveScope("td")} AND td.session_id != '' AND td.start_ts < ${END}
            GROUP BY td.harness, td.session_id
        ) AS sb ON sb.harness = u.harness AND sb.session_id = u.session_id
        WHERE u.ts >= ${START} AND u.ts < ${END} AND ${harnessFilter("u.harness")} AND ${cleanSessionGuard("u.harness", "u.session_id")}
            AND u.signal = 'sandbox_outcome'
        GROUP BY host_name, project_bucket, bucket_class
        HAVING ${bucketScope()}
    )
SELECT
    t.host_name AS host_name,
    t.project_bucket AS project_bucket,
    t.bucket_class AS bucket_class,
    t.tool_calls AS tool_calls,
    t.env_failures AS env_failures,
    ${rateOf("t.env_failures", "t.explicit_outcome_calls")} AS env_failure_rate,
    t.permission_sandbox AS permission_sandbox,
    t.env_missing AS env_missing,
    t.path_not_found AS path_not_found,
    t.timeout_oom AS timeout_oom,
    t.build_compile AS build_compile,
    coalesce(s.sandbox_outcomes, 0) AS host_sandbox_outcomes,
    coalesce(s.sandbox_denied, 0) AS host_sandbox_denied,
    count() OVER () AS total_rows
FROM tool_env AS t
LEFT JOIN sandbox_by_host AS s
    ON s.host_name = t.host_name
    AND s.project_bucket = t.project_bucket
    AND s.bucket_class = t.bucket_class
WHERE t.env_failures > 0 OR t.build_compile > 0 OR coalesce(s.sandbox_denied, 0) > 0
ORDER BY t.env_failures DESC, t.build_compile DESC, t.tool_calls DESC
LIMIT 30`,
  mcp_connections: `WITH
    raw AS (
        SELECT harness,
            coalesce(nullIf(attrs_string['session.id'], ''), nullIf(attrs_string['conversation.id'], ''), nullIf(attrs_string['gen_ai.conversation.id'], ''), attrs_string['thread.id']) AS session_id,
            coalesce(nullIf(attrs_string['mcp_server.name'], ''), nullIf(attrs_string['server_name'], ''), nullIf(attrs_string['name'], ''), concat(coalesce(nullIf(attrs_string['transport_type'], ''), 'unknown'), ' / ', coalesce(nullIf(attrs_string['server_scope'], ''), 'default'))) AS server_name,
            coalesce(nullIf(attrs_string['transport_type'], ''), 'unknown') AS transport_type,
            coalesce(nullIf(attrs_string['server_scope'], ''), 'unknown') AS server_scope,
            coalesce(nullIf(attrs_string['status'], ''), 'unknown') AS status,
            attrs_string['error_code'] AS error_code,
            if(mapContains(attrs_number, 'duration_ms'), toNullable(greatest(0.0, attrs_number['duration_ms'])), toFloat64OrNull(attrs_string['duration_ms'])) AS duration_ms,
            ts
        FROM (
            SELECT raw_l.harness AS harness, argMax(raw_l.ts, raw_l.loaded_at) AS ts, argMax(raw_l.attrs_string, raw_l.loaded_at) AS attrs_string, argMax(raw_l.attrs_number, raw_l.loaded_at) AS attrs_number
            FROM introspection.logs AS raw_l
            WHERE raw_l.ts >= ${START} AND raw_l.ts < ${END} AND ${harnessFilter("raw_l.harness")} AND raw_l.event_name = 'mcp_server_connection'
            GROUP BY raw_l.harness, raw_l.log_id
        )
    )
SELECT r.harness AS harness, r.server_name AS server_name, r.transport_type AS transport_type, r.server_scope AS server_scope,
    count() AS events,
    countIf(lower(r.status) IN ('failed', 'error', 'disconnected', 'timeout') OR r.error_code != '') AS failed,
    ${rateOf("failed", "events")} AS failure_rate,
    quantileExactIf(0.5)(r.duration_ms, r.duration_ms IS NOT NULL) AS p50_duration_ms,
    quantileExactIf(0.95)(r.duration_ms, r.duration_ms IS NOT NULL) AS p95_duration_ms,
    argMaxIf(r.error_code, r.ts, r.error_code != '') AS last_error_code,
    toString(max(r.ts)) AS last_seen,
    count() OVER () AS total_rows
FROM raw AS r
WHERE ${cleanSessionGuard("r.harness", "r.session_id")} AND (${BUCKET_UNSET} OR r.session_id IN (SELECT session_id FROM introspection.session_buckets_cache WHERE NOT ${BUCKET_UNSET} AND ${bucketScope()}))
GROUP BY r.harness, r.server_name, r.transport_type, r.server_scope
ORDER BY failed DESC, events DESC, r.server_name ASC
LIMIT 30`,
};
