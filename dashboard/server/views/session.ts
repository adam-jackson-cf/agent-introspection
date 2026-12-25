import { SNAPSHOT_DAYS } from "../clickhouse";
import {
  CODEX_SPAWN_SESSIONS_TABLE,
  MODEL_CALLS_TABLE,
  SAFETY_EVENTS_TABLE,
  TASK_DIAGNOSTICS_TABLE,
  TOOL_CALLS_TABLE,
  USAGE_EVENTS_TABLE,
  USER_SIGNALS_TABLE,
  type ViewQueries,
} from "./sql-base";

export const SESSION_PREDATES_SNAPSHOT_QUERY = `SELECT toUInt8(
    exists(
        SELECT 1 FROM introspection.spans
        WHERE harness = {harness:String}
            AND ts < now64(9) - INTERVAL ${SNAPSHOT_DAYS} DAY
            AND (
                attrs_string['gen_ai.conversation.id'] = {session:String}
                OR attrs_string['session.id'] = {session:String}
                OR attrs_string['conversation.id'] = {session:String}
                OR attrs_string['thread.id'] = {session:String}
            )
        LIMIT 1
    )
    OR exists(
        SELECT 1 FROM introspection.logs
        WHERE harness = {harness:String}
            AND ts < now64(9) - INTERVAL ${SNAPSHOT_DAYS} DAY
            AND (
                attrs_string['session.id'] = {session:String}
                OR attrs_string['conversation.id'] = {session:String}
                OR attrs_string['gen_ai.conversation.id'] = {session:String}
                OR attrs_string['thread.id'] = {session:String}
            )
        LIMIT 1
    )
    OR exists(
        SELECT 1 FROM introspection.hook_rows
        WHERE harness = {harness:String}
            AND ts < now64(6) - INTERVAL ${SNAPSHOT_DAYS} DAY
            AND session_id = {session:String}
        LIMIT 1
    )
) AS predates`;

export const SESSION_BOUNDS_QUERY = `SELECT
    toUInt8(count() > 0) AS found,
    if(count() > 0, toString(min(min_ts) - INTERVAL 1 HOUR), '') AS min_ts,
    if(count() > 0, toString(max(max_ts) + INTERVAL 1 HOUR), '') AS max_ts
FROM (
    SELECT min(ts) AS min_ts, max(ts) AS max_ts
    FROM introspection.spans
    WHERE harness = {harness:String}
        AND (
            attrs_string['gen_ai.conversation.id'] = {session:String}
            OR attrs_string['session.id'] = {session:String}
            OR attrs_string['conversation.id'] = {session:String}
            OR attrs_string['thread.id'] = {session:String}
        )
    HAVING count() > 0
    UNION ALL
    SELECT min(ts) AS min_ts, max(ts) AS max_ts
    FROM introspection.logs
    WHERE harness = {harness:String}
        AND (
            attrs_string['session.id'] = {session:String}
            OR attrs_string['conversation.id'] = {session:String}
            OR attrs_string['gen_ai.conversation.id'] = {session:String}
            OR attrs_string['thread.id'] = {session:String}
        )
    HAVING count() > 0
    UNION ALL
    SELECT toDateTime64(min(ts), 9, 'UTC') AS min_ts, toDateTime64(max(ts), 9, 'UTC') AS max_ts
    FROM introspection.hook_rows
    WHERE harness = {harness:String}
        AND session_id = {session:String}
    HAVING count() > 0
)`;

export const SESSION_PAGE_SIZE = 100;

const SESSION_CALLS_SELECT = `SELECT toString(ts) AS at, task_id, tool, action_kind, outcome, error_category, exit_code, duration_ms, command_head, command_sub,
    if(trimBoth(concat(command_head, ' ', command_sub)) = '', '—', trimBoth(concat(command_head, ' ', command_sub))) AS command,
    failure_signature, arrayStringConcat(targets, ', ') AS targets
FROM ${TOOL_CALLS_TABLE}`;

const SESSION_SIGNALS_SELECT = `SELECT toString(ts) AS at, turn_id, signal, if(signal = 'prompt', '', detail) AS detail, source, tool
FROM ${USER_SIGNALS_TABLE}`;

const SESSION_TOOL_MATCH = `(session_id = {session:String} OR root_session_id = {session:String})`;

const SESSION_USAGE_MATCH = `(
    session_id = {session:String}
    OR session_id IN (SELECT DISTINCT session_id FROM ${TOOL_CALLS_TABLE} WHERE harness = {harness:String} AND root_session_id = {session:String} AND session_id != '')
    OR session_id IN (SELECT DISTINCT child_session_id FROM ${CODEX_SPAWN_SESSIONS_TABLE} WHERE harness = {harness:String} AND parent_session_id = {session:String} AND child_session_id != '')
    OR (session_id = '' AND trace_id != '' AND trace_id IN (SELECT DISTINCT trace_id FROM ${USAGE_EVENTS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String} AND trace_id != ''))
)`;

const SESSION_CALLS_FILTER = `harness = {harness:String} AND ${SESSION_TOOL_MATCH}
    AND (
        {task_id:String} = ''
        OR task_id = {task_id:String}
        OR (
            task_id = ''
            AND {after_ts:String} != ''
            AND substring(toString(ts), 1, 19) >= {after_ts:String}
            AND ({before_ts:String} = '' OR substring(toString(ts), 1, 19) < {before_ts:String})
        )
    )
    AND ({outcome:String} = '' OR outcome = {outcome:String})`;

const SESSION_SIGNALS_FILTER = `harness = {harness:String} AND session_id = {session:String} AND signal != 'prompt'
    AND (
        {turn_id:String} = ''
        OR turn_id = {turn_id:String}
        OR (
            turn_id = ''
            AND {after_ts:String} != ''
            AND substring(toString(ts), 1, 19) >= {after_ts:String}
            AND ({before_ts:String} = '' OR substring(toString(ts), 1, 19) < {before_ts:String})
        )
    )
    AND ({signal_type:String} = '' OR signal = {signal_type:String})`;

const SESSION_SAFETY_SELECT = `SELECT toString(ts) AS at, event_family, kind, surface,
    toString(tool_name) AS tool_name,
    if(command_head != '' AND NOT startsWith(toString(command_head), '-') AND toString(command_head) != '_' AND NOT endsWith(toString(command_head), ')'), toString(command_head), '') AS command_head,
    detail,
    toString(snippet) AS snippet,
    targets,
    if(toString(exposure_tier) != '', toString(exposure_tier), 'compromise') AS exposure_tier,
    toString(rule_id) AS rule_id
FROM ${SAFETY_EVENTS_TABLE}`;

const SESSION_SAFETY_FILTER = `harness = {harness:String} AND session_id = {session:String}
    AND ({after_ts:String} = '' OR substring(toString(ts), 1, 19) >= {after_ts:String})
    AND ({before_ts:String} = '' OR substring(toString(ts), 1, 19) < {before_ts:String})
    AND ({event_family:String} = '' OR event_family = {event_family:String})
    AND ({exposure_tier:String} IN ('', 'all') OR if(toString(exposure_tier) != '', toString(exposure_tier), 'compromise') = {exposure_tier:String})`;

export const SESSION_CALLS_PAGE_QUERIES = {
  rows: `${SESSION_CALLS_SELECT} WHERE ${SESSION_CALLS_FILTER} ORDER BY ts LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
  total: `SELECT count() AS total FROM ${TOOL_CALLS_TABLE} WHERE ${SESSION_CALLS_FILTER}`,
} satisfies ViewQueries;

export const SESSION_SIGNALS_PAGE_QUERIES = {
  rows: `${SESSION_SIGNALS_SELECT} WHERE ${SESSION_SIGNALS_FILTER} ORDER BY ts LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
  total: `SELECT count() AS total FROM ${USER_SIGNALS_TABLE} WHERE ${SESSION_SIGNALS_FILTER}`,
} satisfies ViewQueries;

export const SESSION_SAFETY_PAGE_QUERIES = {
  rows: `${SESSION_SAFETY_SELECT} WHERE ${SESSION_SAFETY_FILTER} ORDER BY ts ASC LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
  total: `SELECT count() AS total FROM ${SAFETY_EVENTS_TABLE} WHERE ${SESSION_SAFETY_FILTER}`,
} satisfies ViewQueries;

export const SESSION_QUERIES: ViewQueries = {
  tasks: `SELECT task_id, toString(start_ts) AS started, duration_seconds,
    project_bucket, bucket_class, model, effort, service_tier,
    model_steps,
    toUInt64(toFloat64(coalesce(input_tokens, 0))) AS input_tokens,
    toUInt64(toFloat64(coalesce(output_tokens, 0))) AS output_tokens,
    toUInt64(toFloat64(coalesce(input_tokens, 0)) + toFloat64(coalesce(output_tokens, 0))) AS total_tokens,
    reasoning_tokens,
    tool_calls, failed_tool_calls, edit_calls, edited_source_code, verify_calls,
    verify_depth, verified_after_last_edit, abandoned_red_verify,
    behavioral_regime, outcome_state, is_structural_clean, is_clean_interactive,
    interrupted, steered, errored, ended_on_failed_tool,
    task_type, corrected_next, correction_kind_next AS correction_kind,
    friction_target_next, proactive_gap_next, handoff_intent_next, rework_severity_next,
    sentiment_next, cost_usd, subagent_cost_usd, blind_edited_files, read_edit_ratio
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE harness = {harness:String} AND session_id = {session:String}
ORDER BY start_ts`,
  usage: `SELECT model, effort, count() AS operations, sum(input_tokens) AS input, sum(cached_input) AS cached, toUInt64(sum(greatest(0.0, coalesce(cache_creation_input, 0.0)))) AS cache_creation_input,
    sum(output_tokens) AS output, sum(reasoning_tokens) AS reasoning,
    toUInt64(sumIf(input_tokens + output_tokens, session_id != {session:String} AND session_id != '')) AS subagent_tokens,
    uniqExactIf(session_id, session_id != {session:String} AND session_id != '') AS subagent_sessions
FROM ${USAGE_EVENTS_TABLE} WHERE harness = {harness:String} AND ${SESSION_USAGE_MATCH}
GROUP BY model, effort ORDER BY input DESC`,
  calls: `${SESSION_CALLS_SELECT} WHERE harness = {harness:String} AND ${SESSION_TOOL_MATCH} ORDER BY ts LIMIT ${SESSION_PAGE_SIZE}`,
  model_calls: `SELECT outcome, error_class, count() AS n,
    if(countIf(ttft_seconds IS NOT NULL AND ttft_seconds > 0) > 0, quantileExactIf(0.5)(ttft_seconds, ttft_seconds IS NOT NULL AND ttft_seconds > 0), NULL) AS ttft_p50,
    if(countIf(duration_seconds IS NOT NULL AND duration_seconds >= 0.1) > 0, quantileExactIf(0.5)(duration_seconds, duration_seconds IS NOT NULL AND duration_seconds >= 0.1), NULL) AS p50
FROM ${MODEL_CALLS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}
GROUP BY outcome, error_class ORDER BY n DESC`,
  call_outcomes: `SELECT outcome, count() AS n
FROM ${TOOL_CALLS_TABLE} WHERE harness = {harness:String} AND ${SESSION_TOOL_MATCH} AND outcome != ''
GROUP BY outcome ORDER BY outcome`,
  signal_types: `SELECT signal, count() AS n
FROM ${USER_SIGNALS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String} AND signal != 'prompt' AND signal != ''
GROUP BY signal ORDER BY n DESC, signal`,
  signals: `${SESSION_SIGNALS_SELECT} WHERE harness = {harness:String} AND session_id = {session:String} AND signal != 'prompt'
ORDER BY ts LIMIT ${SESSION_PAGE_SIZE}`,
  safety: `${SESSION_SAFETY_SELECT}
WHERE harness = {harness:String} AND session_id = {session:String}
ORDER BY ts ASC
LIMIT ${SESSION_PAGE_SIZE}`,
  safety_summary: `SELECT
    event_family,
    if(toString(exposure_tier) != '', toString(exposure_tier), 'compromise') AS exposure_tier,
    count() AS n
FROM ${SAFETY_EVENTS_TABLE}
WHERE harness = {harness:String} AND session_id = {session:String}
GROUP BY event_family, exposure_tier`,
  head_counts: `SELECT
    (SELECT count() FROM ${TASK_DIAGNOSTICS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}) AS tasks,
    tc.calls AS calls, tc.failed AS failed, us.signals AS signals,
    (SELECT count() FROM ${SAFETY_EVENTS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}) AS safety_events,
    coalesce(
        nullIf(tc.host_name, ''),
        nullIf((SELECT anyIf(toString(host_name), host_name != '') FROM ${USAGE_EVENTS_TABLE} WHERE harness = {harness:String} AND ${SESSION_USAGE_MATCH}), ''),
        nullIf((SELECT anyIf(toString(host_name), host_name != '') FROM ${MODEL_CALLS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}), ''),
        nullIf(us.host_name, ''), ''
    ) AS host_name
FROM (SELECT count() AS calls, countIf(outcome = 'failed') AS failed, anyIf(toString(host_name), host_name != '') AS host_name FROM ${TOOL_CALLS_TABLE} WHERE harness = {harness:String} AND ${SESSION_TOOL_MATCH}) AS tc
CROSS JOIN (SELECT countIf(signal != 'prompt') AS signals, anyIf(toString(host_name), host_name != '') AS host_name FROM ${USER_SIGNALS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}) AS us`,
};
