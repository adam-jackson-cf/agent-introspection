CREATE OR REPLACE VIEW introspection.instruction_events AS
WITH
    instruction_task_windows AS (
        SELECT
            td.harness AS harness,
            td.session_id AS session_id,
            td.task_id AS task_id,
            toDateTime64(td.start_ts, 9, 'UTC') AS start_at,
            toDateTime64(td.end_ts, 9, 'UTC') AS end_at,
            td.project_bucket AS project_bucket,
            td.bucket_class AS bucket_class
        FROM introspection.task_diagnostics_snapshot AS td
        WHERE td.session_id != ''
            AND td.project_bucket != ''
    ),
    instruction_trace_map AS (
        SELECT
            harness,
            trace_id,
            if(name = 'session_task.turn', turn_id, span_id) AS task_id
        FROM (
            SELECT
                raw_s.harness AS harness,
                raw_s.trace_id AS trace_id,
                raw_s.span_id AS span_id,
                argMax(raw_s.name, raw_s.loaded_at) AS name,
                argMax(raw_s.attrs_string['turn.id'], raw_s.loaded_at) AS turn_id
            FROM introspection.spans AS raw_s
            WHERE raw_s.trace_id != ''
                AND (
                    (raw_s.name = 'session_task.turn' AND raw_s.attrs_string['turn.id'] != '')
                    OR raw_s.name = 'claude_code.interaction'
                    OR (raw_s.name = 'invoke_agent' AND raw_s.parent_span_id = '')
                )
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
    )
SELECT
    l.harness AS harness,
    l.session_id AS session_id,
    l.session_id AS root_session_id,
    l.ts AS ts,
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
            AND dateDiff('millisecond', wp.end_at, l.at) <= dateDiff('millisecond', l.at, wn.start_at), toString(wn.bucket_class),
        wn.project_bucket != '' AND wp.project_bucket != '', toString(wn.bucket_class),
        wp.project_bucket != '', toString(wp.bucket_class),
        wn.project_bucket != '', toString(wn.bucket_class),
        'unattributed'
    )) AS bucket_class,
    l.load_kind AS load_kind,
    l.target_name AS target_name,
    l.context_chars AS context_chars
FROM (
    SELECT
        harness,
        trace_id,
        coalesce(
            nullIf(attrs_string['session.id'], ''),
            nullIf(attrs_string['conversation.id'], ''),
            nullIf(attrs_string['gen_ai.conversation.id'], ''),
            attrs_string['thread.id']
        ) AS session_id,
        ts,
        toDateTime64(ts, 9, 'UTC') AS at,
        toLowCardinality(multiIf(
            event_name IN ('skill_activated', 'codex.skill_invocation'), 'skill',
            event_name = 'plugin_loaded', 'plugin',
            'hook_context'
        )) AS load_kind,
        coalesce(
            nullIf(attrs_string['skill_name'], ''),
            nullIf(attrs_string['skill.name'], ''),
            nullIf(attrs_string['skill'], ''),
            nullIf(attrs_string['plugin_name'], ''),
            nullIf(attrs_string['plugin.name'], ''),
            nullIf(attrs_string['plugin'], ''),
            nullIf(attrs_string['hook_name'], ''),
            nullIf(attrs_string['hook.name'], ''),
            nullIf(attrs_string['hook_event'], ''),
            nullIf(attrs_string['name'], ''),
            toString(event_name)
        ) AS target_name,
        toUInt64(greatest(
            0.0,
            if(mapContains(attrs_number, 'additional_context_chars'), attrs_number['additional_context_chars'], toFloat64OrZero(attrs_string['additional_context_chars']))
            + if(mapContains(attrs_number, 'system_message_chars'), attrs_number['system_message_chars'], toFloat64OrZero(attrs_string['system_message_chars']))
            + if(mapContains(attrs_number, 'context_chars'), attrs_number['context_chars'], toFloat64OrZero(attrs_string['context_chars']))
        )) AS context_chars
    FROM (
        SELECT
            raw_l.harness AS harness,
            argMax(raw_l.trace_id, raw_l.loaded_at) AS trace_id,
            argMax(raw_l.ts, raw_l.loaded_at) AS ts,
            argMax(raw_l.event_name, raw_l.loaded_at) AS event_name,
            argMax(raw_l.attrs_string, raw_l.loaded_at) AS attrs_string,
            argMax(raw_l.attrs_number, raw_l.loaded_at) AS attrs_number
        FROM introspection.logs AS raw_l
        WHERE raw_l.event_name IN ('skill_activated', 'codex.skill_invocation', 'plugin_loaded')
            OR (
                raw_l.event_name = 'hook_execution_complete'
                AND (
                    if(mapContains(raw_l.attrs_number, 'additional_context_chars'), raw_l.attrs_number['additional_context_chars'], toFloat64OrZero(raw_l.attrs_string['additional_context_chars'])) > 0
                    OR if(mapContains(raw_l.attrs_number, 'system_message_chars'), raw_l.attrs_number['system_message_chars'], toFloat64OrZero(raw_l.attrs_string['system_message_chars'])) > 0
                )
            )
        GROUP BY raw_l.harness, raw_l.log_id
    )
    UNION ALL
    SELECT
        harness,
        trace_id,
        coalesce(
            nullIf(attrs_string['gen_ai.conversation.id'], ''),
            nullIf(attrs_string['session.id'], ''),
            attrs_string['conversation.id']
        ) AS session_id,
        ts,
        toDateTime64(ts, 9, 'UTC') AS at,
        toLowCardinality('skill') AS load_kind,
        attrs_string['skill'] AS target_name,
        toUInt64(greatest(
            0.0,
            if(mapContains(attrs_number, 'context_chars'), attrs_number['context_chars'], toFloat64OrZero(attrs_string['context_chars']))
        )) AS context_chars
    FROM (
        SELECT
            raw_s.harness AS harness,
            raw_s.trace_id AS trace_id,
            argMax(raw_s.ts, raw_s.loaded_at) AS ts,
            argMax(raw_s.attrs_string, raw_s.loaded_at) AS attrs_string,
            argMax(raw_s.attrs_number, raw_s.loaded_at) AS attrs_number
        FROM introspection.spans AS raw_s
        WHERE raw_s.harness = 'oh-my-pi' AND raw_s.attrs_string['skill'] != ''
        GROUP BY raw_s.harness, raw_s.trace_id, raw_s.span_id
    )
) AS l
LEFT JOIN instruction_task_by_trace AS tm
    ON tm.harness = l.harness AND tm.trace_id = l.trace_id
ASOF LEFT JOIN instruction_task_windows AS wp
    ON wp.harness = l.harness AND wp.session_id = l.session_id AND l.at >= wp.start_at
ASOF LEFT JOIN instruction_task_windows AS wn
    ON wn.harness = l.harness AND wn.session_id = l.session_id AND l.at <= wn.start_at
UNION ALL
SELECT
    tc.harness AS harness,
    tc.session_id AS session_id,
    coalesce(nullIf(tc.root_session_id, ''), tc.session_id) AS root_session_id,
    tc.ts AS ts,
    tc.project_bucket AS project_bucket,
    tc.bucket_class AS bucket_class,
    toLowCardinality(multiIf(
        match(tc.first_instr_target, '(?i)(^|/)SKILL\\.md$'), 'skill_doc',
        match(tc.first_instr_target, '(?i)(^|/)AGENTS\\.md$'), 'agents_doc',
        match(tc.first_instr_target, '(?i)(^|/)CLAUDE\\.md$'), 'claude_doc',
        'reference_doc'
    )) AS load_kind,
    tc.first_instr_target AS target_name,
    toUInt64(greatest(0.0, coalesce(tc.output_length, 0.0))) AS context_chars
FROM (
    SELECT
        harness,
        session_id,
        root_session_id,
        ts,
        project_bucket,
        bucket_class,
        output_length,
        arrayFirst(
            t -> match(t, '(?i)(^|/)(SKILL|AGENTS|CLAUDE)\\.md$')
                OR match(t, '(?i)(^|/)references/.*\\.md$'),
            targets
        ) AS first_instr_target
    FROM introspection.tool_calls_snapshot
    WHERE action_kind = 'explore_read'
) AS tc
WHERE tc.first_instr_target != '';
