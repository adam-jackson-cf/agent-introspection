import {
  COMPACTION_ROLLUP_COLS,
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  TAIL_START,
  TASK_DIAGNOSTICS_TABLE,
  TOOL_CALLS_TABLE,
  bucketScope,
  cleanInteractiveScope,
  cleanSessionGuard,
  harnessFilter,
  inCleanRollupWindow,
  rateOf,
  type ViewQueries,
} from "./sql-base";

const INSTRUCTION_LOADS_CTE = `instruction_task_windows AS (
    SELECT
        td.harness AS harness,
        td.session_id AS session_id,
        td.task_id AS task_id,
        toDateTime64(td.start_ts, 9, 'UTC') AS start_at,
        toDateTime64(td.end_ts, 9, 'UTC') AS end_at,
        td.project_bucket AS project_bucket,
        td.bucket_class AS bucket_class
    FROM ${TASK_DIAGNOSTICS_TABLE} AS td
    WHERE td.start_ts >= ${TAIL_START} - INTERVAL 1 DAY
        AND td.start_ts < ${END} + INTERVAL 1 DAY
        AND ${harnessFilter("td.harness")}
        AND ${cleanInteractiveScope("td")}
        AND td.session_id != ''
        AND td.project_bucket != ''
),
instruction_trace_map AS (
    SELECT harness, trace_id, if(name = 'session_task.turn', turn_id, span_id) AS task_id
    FROM (
        SELECT raw_s.harness AS harness, raw_s.trace_id AS trace_id, raw_s.span_id AS span_id,
            argMax(raw_s.name, raw_s.loaded_at) AS name, argMax(raw_s.attrs_string['turn.id'], raw_s.loaded_at) AS turn_id
        FROM introspection.spans AS raw_s
        WHERE raw_s.ts >= ${TAIL_START} - INTERVAL 1 DAY AND raw_s.ts < ${END} + INTERVAL 1 DAY AND ${harnessFilter("raw_s.harness")}
            AND raw_s.trace_id != '' AND ((raw_s.name = 'session_task.turn' AND raw_s.attrs_string['turn.id'] != '') OR raw_s.name = 'claude_code.interaction' OR (raw_s.name = 'invoke_agent' AND raw_s.parent_span_id = ''))
        GROUP BY raw_s.harness, raw_s.trace_id, raw_s.span_id
    )
    GROUP BY harness, trace_id, task_id
),
instruction_task_by_trace AS (
    SELECT
        m.harness AS harness,
        m.trace_id AS trace_id,
        any(w.project_bucket) AS project_bucket,
        any(w.bucket_class) AS bucket_class
    FROM instruction_trace_map AS m
    INNER JOIN instruction_task_windows AS w
        ON w.harness = m.harness AND w.task_id = m.task_id
    WHERE m.task_id != ''
    GROUP BY m.harness, m.trace_id
    HAVING uniqExact(w.project_bucket) = 1 AND uniqExact(w.bucket_class) = 1
),
instruction_events AS (
    SELECT l.harness AS harness, l.session_id AS session_id, l.ts AS ts,
        toLowCardinality(multiIf(
            l.trace_id != '' AND tm.project_bucket != '', toString(tm.project_bucket),
            wp.project_bucket != '' AND l.at <= wp.end_at, toString(wp.project_bucket),
            wp.project_bucket != '' AND wn.project_bucket != ''
                AND dateDiff('millisecond', wp.end_at, l.at) <= dateDiff('millisecond', l.at, wn.start_at), toString(wp.project_bucket),
            wn.project_bucket != '' AND wp.project_bucket != '', toString(wn.project_bucket),
            wp.project_bucket != '', toString(wp.project_bucket),
            wn.project_bucket != '', toString(wn.project_bucket),
            'unattributed'
        )) AS project_bucket,
        toLowCardinality(multiIf(
            l.trace_id != '' AND tm.project_bucket != '', toString(tm.bucket_class),
            wp.project_bucket != '' AND l.at <= wp.end_at, toString(wp.bucket_class),
            wp.project_bucket != '' AND wn.project_bucket != ''
                AND dateDiff('millisecond', wp.end_at, l.at) <= dateDiff('millisecond', l.at, wn.start_at), toString(wp.bucket_class),
            wn.project_bucket != '' AND wp.project_bucket != '', toString(wn.bucket_class),
            wp.project_bucket != '', toString(wp.bucket_class),
            wn.project_bucket != '', toString(wn.bucket_class),
            'unattributed'
        )) AS bucket_class,
        l.load_kind AS load_kind, l.target_name AS target_name, l.context_chars AS context_chars
    FROM (
        SELECT harness, trace_id,
            coalesce(nullIf(attrs_string['session.id'], ''), nullIf(attrs_string['conversation.id'], ''), nullIf(attrs_string['gen_ai.conversation.id'], ''), attrs_string['thread.id']) AS session_id,
            ts, toDateTime64(ts, 9, 'UTC') AS at,
            toLowCardinality(multiIf(event_name IN ('skill_activated', 'codex.skill_invocation'), 'skill', event_name = 'plugin_loaded', 'plugin', 'hook_context')) AS load_kind,
            coalesce(nullIf(attrs_string['skill_name'], ''), nullIf(attrs_string['skill.name'], ''), nullIf(attrs_string['skill'], ''), nullIf(attrs_string['plugin_name'], ''), nullIf(attrs_string['plugin.name'], ''), nullIf(attrs_string['plugin'], ''), nullIf(attrs_string['hook_name'], ''), nullIf(attrs_string['hook.name'], ''), nullIf(attrs_string['hook_event'], ''), nullIf(attrs_string['name'], ''), toString(event_name)) AS target_name,
            toUInt64(greatest(0.0, if(mapContains(attrs_number, 'additional_context_chars'), attrs_number['additional_context_chars'], toFloat64OrZero(attrs_string['additional_context_chars'])) + if(mapContains(attrs_number, 'system_message_chars'), attrs_number['system_message_chars'], toFloat64OrZero(attrs_string['system_message_chars'])) + if(mapContains(attrs_number, 'context_chars'), attrs_number['context_chars'], toFloat64OrZero(attrs_string['context_chars'])))) AS context_chars
        FROM (
            SELECT raw_l.harness AS harness, argMax(raw_l.trace_id, raw_l.loaded_at) AS trace_id, argMax(raw_l.ts, raw_l.loaded_at) AS ts, argMax(raw_l.event_name, raw_l.loaded_at) AS event_name, argMax(raw_l.attrs_string, raw_l.loaded_at) AS attrs_string, argMax(raw_l.attrs_number, raw_l.loaded_at) AS attrs_number
            FROM introspection.logs AS raw_l
            WHERE raw_l.ts >= ${TAIL_START} AND raw_l.ts < ${END} AND ${harnessFilter("raw_l.harness")}
                AND (raw_l.event_name IN ('skill_activated', 'codex.skill_invocation', 'plugin_loaded') OR (raw_l.event_name = 'hook_execution_complete' AND (if(mapContains(raw_l.attrs_number, 'additional_context_chars'), raw_l.attrs_number['additional_context_chars'], toFloat64OrZero(raw_l.attrs_string['additional_context_chars'])) > 0 OR if(mapContains(raw_l.attrs_number, 'system_message_chars'), raw_l.attrs_number['system_message_chars'], toFloat64OrZero(raw_l.attrs_string['system_message_chars'])) > 0)))
            GROUP BY raw_l.harness, raw_l.log_id
        )
        UNION ALL
        SELECT harness, trace_id,
            coalesce(nullIf(attrs_string['gen_ai.conversation.id'], ''), nullIf(attrs_string['session.id'], ''), attrs_string['conversation.id']) AS session_id,
            ts, toDateTime64(ts, 9, 'UTC') AS at, toLowCardinality('skill') AS load_kind, attrs_string['skill'] AS target_name,
            toUInt64(greatest(0.0, if(mapContains(attrs_number, 'context_chars'), attrs_number['context_chars'], toFloat64OrZero(attrs_string['context_chars'])))) AS context_chars
        FROM (
            SELECT raw_s.harness AS harness, raw_s.trace_id AS trace_id, argMax(raw_s.ts, raw_s.loaded_at) AS ts, argMax(raw_s.attrs_string, raw_s.loaded_at) AS attrs_string, argMax(raw_s.attrs_number, raw_s.loaded_at) AS attrs_number
            FROM introspection.spans AS raw_s
            WHERE raw_s.ts >= ${TAIL_START} AND raw_s.ts < ${END} AND ${harnessFilter("raw_s.harness")}
                AND raw_s.harness = 'oh-my-pi' AND raw_s.attrs_string['skill'] != ''
            GROUP BY raw_s.harness, raw_s.trace_id, raw_s.span_id
        )
    ) AS l
    LEFT JOIN instruction_task_by_trace AS tm
        ON tm.harness = l.harness AND tm.trace_id = l.trace_id
    ASOF LEFT JOIN instruction_task_windows AS wp
        ON wp.harness = l.harness AND wp.session_id = l.session_id AND l.at >= wp.start_at
    ASOF LEFT JOIN instruction_task_windows AS wn
        ON wn.harness = l.harness AND wn.session_id = l.session_id AND l.at <= wn.start_at
    WHERE ${cleanSessionGuard("l.harness", "l.session_id")}
    UNION ALL
    SELECT tc.harness AS harness, tc.session_id AS session_id, tc.ts AS ts,
        tc.project_bucket AS project_bucket, tc.bucket_class AS bucket_class,
        toLowCardinality(multiIf(
            match(first_instr_target, '(?i)(^|/)SKILL\\\\.md$'), 'skill_doc',
            match(first_instr_target, '(?i)(^|/)AGENTS\\\\.md$'), 'agents_doc',
            match(first_instr_target, '(?i)(^|/)CLAUDE\\\\.md$'), 'claude_doc',
            'reference_doc'
        )) AS load_kind,
        first_instr_target AS target_name,
        toUInt64(greatest(0.0, coalesce(tc.output_length, 0.0))) AS context_chars
    FROM (
        SELECT tc.*,
            arrayFirst(
                t -> match(t, '(?i)(^|/)(SKILL|AGENTS|CLAUDE)\\\\.md$') OR match(t, '(?i)(^|/)references/.*\\\\.md$'),
                tc.targets
            ) AS first_instr_target
        FROM ${TOOL_CALLS_TABLE} AS tc
        WHERE tc.ts >= ${TAIL_START} AND tc.ts < ${END}
            AND ${harnessFilter("tc.harness")}
            AND ${bucketScope("tc")}
            AND ${cleanSessionGuard("tc.harness", "coalesce(nullIf(tc.root_session_id, ''), tc.session_id)")}
            AND tc.action_kind = 'explore_read'
    ) AS tc
    WHERE tc.first_instr_target != ''
)`;

export const INSTRUCTION_QUERIES: ViewQueries = {
  kpi: `SELECT r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.instruction_load_calls)) AS instruction_load_calls,
    toUInt64(sum(r.ignored_instruction_tasks)) AS ignored_instruction_tasks,
    toUInt64(sum(r.missed_context_tasks)) AS missed_context_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    ${rateOf("sum(r.missed_context_tasks)", "sum(r.corrected_next_den)")} AS missed_context_rate,
    ${COMPACTION_ROLLUP_COLS}
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
  daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.instruction_load_calls)) AS instruction_load_calls,
    toUInt64(sum(r.ignored_instruction_tasks)) AS ignored_instruction_tasks,
    toUInt64(sum(r.missed_context_tasks)) AS missed_context_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    ${rateOf("sum(r.missed_context_tasks)", "sum(r.corrected_next_den)")} AS missed_context_rate,
    ${COMPACTION_ROLLUP_COLS}
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0 OR instruction_load_calls > 0
ORDER BY r.date ASC`,
  loads_by_kind: `WITH ${INSTRUCTION_LOADS_CTE}
SELECT il.harness AS harness, il.load_kind AS load_kind,
    count() AS loads,
    uniqExactIf(il.session_id, il.session_id != '') AS sessions,
    uniqExactIf(il.target_name, il.target_name != '') AS unique_targets,
    toUInt64(sum(il.context_chars)) AS context_chars
FROM instruction_events AS il
WHERE ${bucketScope("il")}
GROUP BY il.harness, il.load_kind
ORDER BY loads DESC, harness, load_kind`,
  top_targets: `WITH ${INSTRUCTION_LOADS_CTE}
SELECT il.load_kind AS load_kind, il.target_name AS target_name,
    count() AS loads,
    uniqExactIf(il.session_id, il.session_id != '') AS sessions,
    arrayStringConcat(arraySort(groupUniqArray(il.harness)), ', ') AS harnesses,
    toUInt64(sum(il.context_chars)) AS context_chars, toUInt64(countIf(il.context_chars > 0)) AS chars_emitted_loads,
    if(countIf(il.context_chars > 0) > 0, round(avgIf(il.context_chars, il.context_chars > 0), 1), NULL) AS avg_context_chars,
    toString(max(il.ts)) AS last_seen,
    count() OVER () AS total_rows
FROM instruction_events AS il
WHERE ${bucketScope("il")} AND il.target_name != ''
GROUP BY il.load_kind, il.target_name
ORDER BY loads DESC, context_chars DESC, target_name ASC
LIMIT 30`,
  by_bucket: `SELECT r.project_bucket AS project_bucket, r.bucket_class AS bucket_class,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.instruction_load_calls)) AS instruction_load_calls,
    if(sum(r.tasks) > 0, sum(r.instruction_load_calls) / sum(r.tasks), NULL) AS loads_per_task,
    toUInt64(sum(r.ignored_instruction_tasks)) AS ignored_instruction_tasks,
    toUInt64(sum(r.missed_context_tasks)) AS missed_context_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    ${rateOf("sum(r.missed_context_tasks)", "sum(r.corrected_next_den)")} AS missed_context_rate,
    toUInt64(sum(r.compaction_count)) AS compaction_count,
    count() OVER () AS total_rows
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.project_bucket, r.bucket_class
HAVING tasks > 0 OR instruction_load_calls > 0
ORDER BY ignored_instruction_tasks DESC, instruction_load_calls DESC, tasks DESC
LIMIT 30`,
};
