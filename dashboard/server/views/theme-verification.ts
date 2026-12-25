import { VERIFY_DEPTHS } from "../../src/contracts";
import { VERIFICATION_KINDS } from "../../src/format";
import { SNAPSHOT_DAYS } from "../clickhouse";
import {
  APPROVALS,
  CLEAN_DEFAULT_SCOPE,
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  HARNESS_FILTER,
  HOOK_EXECUTIONS_TABLE,
  NEXT_PROMPT,
  START,
  TASK_DIAGNOSTICS_TABLE,
  TOOL_CALLS_TABLE,
  USER_SIGNALS_TABLE,
  VERIFIED,
  bucketClassFilter,
  bucketFilter,
  bucketScope,
  caught,
  cleanInteractiveScope,
  cleanRollupSessionGuard,
  cleanSessionGuard,
  harnessFilter,
  harnessRank,
  inBucketWindow,
  inCleanBucketWindow,
  inCleanRollupWindow,
  inSessionWindow,
  orderRank,
  rateOf,
  shareOfTotal,
  type ViewQueries,
} from "./sql-base";

export const VERIFICATION_QUERIES: ViewQueries = {
  kpi: `SELECT r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    round(sum(r.duration_seconds), 1) AS duration_seconds,
    toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verified_rate,
    toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify,
    ${rateOf("sum(r.abandoned_red_verify_tasks)", "sum(r.tasks)")} AS abandoned_red_rate,
    toUInt64(sum(r.post_edit_vcs_diff_tasks)) AS post_edit_vcs_diff,
    ${rateOf("sum(r.post_edit_vcs_diff_tasks)", "sum(r.edited_source_tasks)")} AS vcs_diff_rate,
    toUInt64(sum(r.verify_calls)) AS verify_calls,
    toUInt64(sum(r.gate_bypasses)) AS gate_bypasses,
    toUInt64(sum(r.gate_bypass_tasks)) AS gate_bypass_tasks,
    ${rateOf("sum(r.gate_bypass_tasks)", "sum(r.tasks)")} AS gate_bypass_rate,
    toUInt64(sum(r.zero_edit_verify_flakes)) AS zero_edit_verify_flakes,
    toUInt64(sum(r.policy_blocked_calls)) AS policy_blocked_calls
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
  daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify,
    toUInt64(sum(r.post_edit_vcs_diff_tasks)) AS post_edit_vcs_diff,
    toUInt64(sum(r.verify_calls)) AS verify_calls,
    toUInt64(sum(r.gate_bypasses)) AS gate_bypasses,
    toUInt64(sum(r.policy_blocked_calls)) AS policy_blocked_calls,
    ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verify_rate,
    ${rateOf("sum(r.post_edit_vcs_diff_tasks)", "sum(r.edited_source_tasks)")} AS vcs_diff_rate,
    ${rateOf("sum(r.abandoned_red_verify_tasks)", "sum(r.tasks)")} AS abandoned_red_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0
ORDER BY r.date ASC`,
  verify_depth: `SELECT verify_depth,
    count() AS tasks,
    countIf(edited_source_code = 1) AS edited_source_tasks,
    ${shareOfTotal("countIf(edited_source_code = 1)")} AS share_rate,
    countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next IS NOT NULL)`)} AS corrected_rate,
    countIf(abandoned_red_verify = 1) AS abandoned_red_verify
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND edited_source_code = 1
GROUP BY verify_depth
ORDER BY ${orderRank(VERIFY_DEPTHS, "verify_depth")}, verify_depth`,
  verification_kinds: `WITH ops AS (
    SELECT harness, task_id, kind, countIf(outcome = 'failed') AS failed,
        minIf(ts, outcome = 'failed') AS first_failure,
        groupArrayIf(ts, outcome = 'succeeded') AS successes
    FROM ${TOOL_CALLS_TABLE} ARRAY JOIN verification_kinds AS kind
    WHERE ${inCleanBucketWindow("ts")} AND ${VERIFIED} AND task_id != '' AND outcome IN ('failed', 'succeeded')
    GROUP BY harness, task_id, kind HAVING failed > 0
),
caught AS (SELECT harness, kind, countIf(${caught()}) AS caught FROM ops GROUP BY harness, kind)
SELECT r.harness AS harness, r.kind AS kind, r.runs AS runs, r.explicit AS explicit,
    r.failed AS failed, r.failed_rate AS failed_rate, r.p50_ms AS p50_ms, r.p95_ms AS p95_ms,
    r.total_duration_s AS total_duration_s,
    r.tasks AS tasks, coalesce(k.caught, 0) AS caught, r.last_seen AS last_seen
FROM (
    SELECT harness, kind, count() AS runs,
        countIf(outcome IN ('succeeded', 'failed')) AS explicit, countIf(outcome = 'failed') AS failed,
        ${rateOf("failed", "explicit")} AS failed_rate,
        quantileExactIf(0.5)(duration_ms, duration_ms IS NOT NULL) AS p50_ms,
        quantileExactIf(0.95)(duration_ms, duration_ms IS NOT NULL) AS p95_ms,
        round(sum(greatest(0.0, coalesce(duration_ms, 0.0))) / 1000.0, 1) AS total_duration_s,
        uniqExactIf(task_id, task_id != '') AS tasks, toString(max(ts)) AS last_seen
    FROM ${TOOL_CALLS_TABLE} ARRAY JOIN verification_kinds AS kind
    WHERE ${inCleanBucketWindow("ts")} AND ${VERIFIED}
    GROUP BY harness, kind
) AS r
LEFT JOIN caught AS k ON k.harness = r.harness AND k.kind = r.kind
ORDER BY ${orderRank(VERIFICATION_KINDS, "r.kind")}, ${harnessRank("r.harness")}`,
  vcs_diff: `SELECT post_edit_vcs_diff,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(${NEXT_PROMPT} AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL)`)} AS corrected_rate,
    countIf(abandoned_red_verify = 1) AS abandoned_red_verify
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND edited_source_code = 1
GROUP BY post_edit_vcs_diff
ORDER BY post_edit_vcs_diff DESC`,
  abandoned_tasks: `SELECT harness, session_id, task_id, project_bucket, bucket_class,
    toString(start_ts) AS started, verify_depth, edit_calls, verify_calls,
    failed_tool_calls, count() OVER () AS total_rows
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND abandoned_red_verify = 1
ORDER BY start_ts DESC
LIMIT 30`,
  bypass_calls: `SELECT substring(toString(ts), 1, 16) AS at, harness, session_id, task_id,
    project_bucket, command_head, command_sub,
    trimBoth(concat(command_head, ' ', command_sub)) AS command, outcome,
    count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE}
WHERE ${inCleanBucketWindow("ts")} AND gate_bypass = 1
    AND tool_family = 'shell'
    AND trimBoth(concat(command_head, ' ', command_sub)) != ''
ORDER BY ts DESC
LIMIT 25`,
  policy_denials: `SELECT
    tc.harness AS harness,
    tc.tool AS tool,
    if(td.task_id != '' AND td.project_bucket != '', td.project_bucket, tc.project_bucket) AS project_bucket,
    if(td.task_id != '' AND td.bucket_class != '', td.bucket_class, tc.bucket_class) AS bucket_class,
    count() AS denied,
    uniqExactIf(tc.task_id, tc.task_id != '') AS tasks,
    toString(max(tc.ts)) AS last_seen,
    count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE} AS tc
LEFT JOIN (
    SELECT harness, task_id, any(project_bucket) AS project_bucket, any(bucket_class) AS bucket_class, max(is_clean_interactive) AS is_clean_interactive
    FROM ${TASK_DIAGNOSTICS_TABLE}
    WHERE ${HARNESS_FILTER} AND task_id != ''
    GROUP BY harness, task_id
) AS td ON td.harness = tc.harness AND td.task_id = tc.task_id AND tc.task_id != ''
WHERE tc.ts >= ${START} AND tc.ts < ${END} AND ${harnessFilter("tc.harness")}
    AND tc.outcome = 'policy_blocked'
    AND ${bucketFilter("if(td.task_id != '' AND td.project_bucket != '', td.project_bucket, tc.project_bucket)")}
    AND ${bucketClassFilter("if(td.task_id != '' AND td.bucket_class != '', td.bucket_class, tc.bucket_class)")}
    AND (NOT ${CLEAN_DEFAULT_SCOPE} OR if(td.task_id != '', td.is_clean_interactive = 1, ${cleanSessionGuard("tc.harness", "tc.session_id")}))
GROUP BY harness, tool, project_bucket, bucket_class
ORDER BY denied DESC, tool ASC
LIMIT 30`,
  hook_executions: `SELECT harness, hook_name, hook_event,
    count() AS calls,
    quantileExactIf(0.5)(duration_ms, duration_ms IS NOT NULL) AS p50_duration_ms,
    quantileExactIf(0.95)(duration_ms, duration_ms IS NOT NULL) AS p95_duration_ms,
    toUInt64(sum(num_blocking)) AS blocks,
    toUInt64(sum(num_non_blocking_error)) AS errors,
    toUInt64(sum(num_cancelled)) AS cancels,
    toUInt64(sum(additional_context_chars + system_message_chars)) AS context_chars,
    count() OVER () AS total_rows
FROM ${HOOK_EXECUTIONS_TABLE}
WHERE ${inBucketWindow("ts")} AND ${cleanRollupSessionGuard("harness", "session_id")}
GROUP BY harness, hook_name, hook_event
ORDER BY (blocks + errors + cancels) DESC, context_chars DESC, calls DESC, hook_name ASC
LIMIT 50`,
  decisions: `SELECT harness, detail AS decision,
    if(source = '', 'unknown', source) AS source,
    count() AS n,
    toUInt8(detail NOT IN ${APPROVALS}) AS rejected
FROM ${USER_SIGNALS_TABLE}
WHERE ${inSessionWindow(USER_SIGNALS_TABLE)} AND signal = 'tool_decision' AND detail != ''
GROUP BY harness, decision, source
ORDER BY n DESC
LIMIT 40`,
  by_project: `WITH
    rollup_proj AS (
        SELECT
            r.project_bucket AS project_bucket,
            r.bucket_class AS bucket_class,
            toUInt64(sum(r.tasks)) AS tasks,
            toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
            toUInt64(sum(r.verified_tasks)) AS verified_tasks,
            ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verify_rate,
            toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify,
            toUInt64(sum(r.gate_bypasses)) AS gate_bypasses,
            toUInt64(sum(r.gate_bypass_tasks)) AS gate_bypass_tasks,
            toUInt64(sum(r.policy_blocked_calls)) AS policy_blocked_calls,
            toUInt64(sum(r.verify_calls)) AS verify_calls,
            round(sum(r.duration_seconds), 1) AS duration_seconds
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE ${inCleanRollupWindow("r")}
            AND r.project_bucket != ''
        GROUP BY r.project_bucket, r.bucket_class
        HAVING tasks > 0 OR verify_calls > 0 OR gate_bypasses > 0 OR policy_blocked_calls > 0
    ),
    eligible_tasks AS (
        SELECT
            d.harness AS harness,
            d.task_id AS task_id,
            d.project_bucket AS project_bucket,
            d.bucket_class AS bucket_class
        FROM ${TASK_DIAGNOSTICS_TABLE} AS d FINAL
        WHERE d.start_ts >= greatest(${START}, now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY)
            AND d.start_ts < ${END}
            AND d.is_subagent = 0
            AND d.task_id != ''
            AND d.project_bucket != ''
            AND ${cleanInteractiveScope("d")}
            AND ${harnessFilter("d.harness")}
            AND ${bucketScope("d")}
    ),
    verify_dur AS (
        SELECT
            t.project_bucket AS project_bucket,
            t.bucket_class AS bucket_class,
            round(sum(greatest(0.0, coalesce(tc.duration_ms, 0.0))) / 1000.0, 1) AS verify_duration_s
        FROM ${TOOL_CALLS_TABLE} AS tc
        INNER JOIN eligible_tasks AS t
            ON t.harness = tc.harness AND t.task_id = tc.task_id
        WHERE tc.ts >= greatest(${START}, now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY)
            AND tc.ts < ${END} + INTERVAL 1 DAY
            AND tc.action_kind = 'verify'
            AND ${harnessFilter("tc.harness")}
        GROUP BY t.project_bucket, t.bucket_class
    )
SELECT
    p.project_bucket AS project_bucket,
    p.bucket_class AS bucket_class,
    p.tasks AS tasks,
    p.edited_source_tasks AS edited_source_tasks,
    p.verified_tasks AS verified_tasks,
    p.verify_rate AS verify_rate,
    p.abandoned_red_verify AS abandoned_red_verify,
    p.gate_bypasses AS gate_bypasses,
    p.gate_bypass_tasks AS gate_bypass_tasks,
    p.policy_blocked_calls AS policy_blocked_calls,
    p.verify_calls AS verify_calls,
    coalesce(v.verify_duration_s, 0.0) AS verify_duration_s,
    p.duration_seconds AS duration_seconds,
    count() OVER () AS total_rows
FROM rollup_proj AS p
LEFT JOIN verify_dur AS v
    ON v.project_bucket = p.project_bucket AND v.bucket_class = p.bucket_class
ORDER BY (p.gate_bypasses + p.abandoned_red_verify + p.policy_blocked_calls) DESC, p.edited_source_tasks DESC, p.tasks DESC
LIMIT 40`,
};
