CREATE OR REPLACE VIEW introspection.hook_rows AS
SELECT
    multiIf(
        h.producer = 'omp', 'oh-my-pi',
        h.producer = 'claude-code', 'claude-code',
        coalesce(c.codex_harness, '')
    ) AS harness,
    h.occurred_at AS ts,
    h.producer AS producer,
    h.session_id AS session_id,
    h.event_type AS event_type,
    h.attrs_string AS attrs_string,
    h.attrs_number AS attrs_number
FROM introspection.hook_events AS h FINAL
LEFT JOIN introspection.codex_session_harnesses_cache AS c
    ON h.producer = 'codex' AND c.session_id = h.session_id;

CREATE OR REPLACE VIEW introspection.instruction_loads AS
SELECT
    l.harness AS harness,
    l.session_id AS session_id,
    l.trace_id AS trace_id,
    l.ts AS ts,
    toLowCardinality(if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')) AS project_bucket,
    toLowCardinality(if(sb.project_bucket != '', toString(sb.bucket_class), 'unattributed')) AS bucket_class,
    l.load_kind AS load_kind,
    l.target_name AS target_name,
    l.context_chars AS context_chars
FROM (
    SELECT
        harness,
        coalesce(
            nullIf(attrs_string['session.id'], ''),
            nullIf(attrs_string['conversation.id'], ''),
            nullIf(attrs_string['gen_ai.conversation.id'], ''),
            attrs_string['thread.id']
        ) AS session_id,
        trace_id,
        ts,
        toLowCardinality(
            multiIf(
                event_name IN ('skill_activated', 'codex.skill_invocation'), 'skill',
                event_name = 'plugin_loaded', 'plugin',
                'hook_context'
            )
        ) AS load_kind,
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
        toUInt64(
            greatest(
                0.0,
                if(mapContains(attrs_number, 'additional_context_chars'), attrs_number['additional_context_chars'], toFloat64OrZero(attrs_string['additional_context_chars']))
                + if(mapContains(attrs_number, 'system_message_chars'), attrs_number['system_message_chars'], toFloat64OrZero(attrs_string['system_message_chars']))
                + if(mapContains(attrs_number, 'context_chars'), attrs_number['context_chars'], toFloat64OrZero(attrs_string['context_chars']))
            )
        ) AS context_chars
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
        coalesce(
            nullIf(attrs_string['gen_ai.conversation.id'], ''),
            nullIf(attrs_string['session.id'], ''),
            attrs_string['conversation.id']
        ) AS session_id,
        trace_id,
        ts,
        toLowCardinality('skill') AS load_kind,
        attrs_string['skill'] AS target_name,
        toUInt64(
            greatest(
                0.0,
                if(mapContains(attrs_number, 'context_chars'), attrs_number['context_chars'], toFloat64OrZero(attrs_string['context_chars']))
            )
        ) AS context_chars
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
LEFT JOIN introspection.session_buckets_cache AS sb ON sb.session_id = l.session_id
UNION ALL
SELECT
    tc.harness AS harness,
    tc.session_id AS session_id,
    '' AS trace_id,
    tc.ts AS ts,
    tc.project_bucket AS project_bucket,
    tc.bucket_class AS bucket_class,
    toLowCardinality(
        multiIf(
            match(doc_target, '(?i)(^|/)SKILL\\.md$'), 'skill_doc',
            match(doc_target, '(?i)(^|/)AGENTS\\.md$'), 'agents_doc',
            match(doc_target, '(?i)(^|/)CLAUDE\\.md$'), 'claude_doc',
            'reference_doc'
        )
    ) AS load_kind,
    doc_target AS target_name,
    toUInt64(greatest(0.0, coalesce(tc.output_length, 0.0))) AS context_chars
FROM (
    SELECT
        harness,
        session_id,
        ts,
        project_bucket,
        bucket_class,
        output_length,
        arrayFirst(
            t -> match(t, '(?i)(^|/)(SKILL|AGENTS|CLAUDE)\\.md$')
                OR match(t, '(?i)(^|/)references/.*\\.md$'),
            targets
        ) AS doc_target
    FROM introspection.tool_calls_snapshot
    WHERE action_kind = 'explore_read'
        AND arrayExists(
            t -> match(t, '(?i)(^|/)(SKILL|AGENTS|CLAUDE)\\.md$')
                OR match(t, '(?i)(^|/)references/.*\\.md$'),
            targets
        )
) AS tc;

CREATE OR REPLACE VIEW introspection.hook_executions AS
SELECT
    l.harness AS harness,
    l.session_id AS session_id,
    l.trace_id AS trace_id,
    l.ts AS ts,
    toLowCardinality(if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')) AS project_bucket,
    toLowCardinality(if(sb.project_bucket != '', toString(sb.bucket_class), 'unattributed')) AS bucket_class,
    toLowCardinality(l.hook_name) AS hook_name,
    toLowCardinality(l.hook_event) AS hook_event,
    l.duration_ms AS duration_ms,
    l.num_blocking AS num_blocking,
    l.num_non_blocking_error AS num_non_blocking_error,
    l.num_cancelled AS num_cancelled,
    l.additional_context_chars AS additional_context_chars,
    l.system_message_chars AS system_message_chars
FROM (
    -- Extract scalar attributes inside argMax instead of aggregating full attrs_string/attrs_number
    -- maps across hundreds of thousands of hook_execution_complete rows.
    SELECT
        raw_l.harness AS harness,
        argMax(
            coalesce(
                nullIf(attrs_string['session.id'], ''),
                nullIf(attrs_string['conversation.id'], ''),
                nullIf(attrs_string['gen_ai.conversation.id'], ''),
                attrs_string['thread.id']
            ),
            raw_l.loaded_at
        ) AS session_id,
        argMax(raw_l.trace_id, raw_l.loaded_at) AS trace_id,
        argMax(raw_l.ts, raw_l.loaded_at) AS ts,
        argMax(
            coalesce(nullIf(attrs_string['hook_name'], ''), attrs_string['hook.name']),
            raw_l.loaded_at
        ) AS hook_name,
        argMax(
            coalesce(nullIf(attrs_string['hook_event'], ''), attrs_string['hook.event']),
            raw_l.loaded_at
        ) AS hook_event,
        argMax(
            multiIf(
                mapContains(attrs_number, 'total_duration_ms'),
                toNullable(greatest(0.0, attrs_number['total_duration_ms'])),
                mapContains(attrs_number, 'duration_ms'),
                toNullable(greatest(0.0, attrs_number['duration_ms'])),
                isNotNull(toFloat64OrNull(attrs_string['total_duration_ms'])),
                toNullable(greatest(0.0, coalesce(toFloat64OrNull(attrs_string['total_duration_ms']), 0.0))),
                isNotNull(toFloat64OrNull(attrs_string['duration_ms'])),
                toNullable(greatest(0.0, coalesce(toFloat64OrNull(attrs_string['duration_ms']), 0.0))),
                CAST(NULL, 'Nullable(Float64)')
            ),
            raw_l.loaded_at
        ) AS duration_ms,
        argMax(toUInt64(greatest(0.0, if(mapContains(attrs_number, 'num_blocking'), attrs_number['num_blocking'], toFloat64OrZero(attrs_string['num_blocking'])))), raw_l.loaded_at) AS num_blocking,
        argMax(toUInt64(greatest(0.0, if(mapContains(attrs_number, 'num_non_blocking_error'), attrs_number['num_non_blocking_error'], toFloat64OrZero(attrs_string['num_non_blocking_error'])))), raw_l.loaded_at) AS num_non_blocking_error,
        argMax(toUInt64(greatest(0.0, if(mapContains(attrs_number, 'num_cancelled'), attrs_number['num_cancelled'], toFloat64OrZero(attrs_string['num_cancelled'])))), raw_l.loaded_at) AS num_cancelled,
        argMax(toUInt64(greatest(0.0, if(mapContains(attrs_number, 'additional_context_chars'), attrs_number['additional_context_chars'], toFloat64OrZero(attrs_string['additional_context_chars'])))), raw_l.loaded_at) AS additional_context_chars,
        argMax(toUInt64(greatest(0.0, if(mapContains(attrs_number, 'system_message_chars'), attrs_number['system_message_chars'], toFloat64OrZero(attrs_string['system_message_chars'])))), raw_l.loaded_at) AS system_message_chars
    FROM introspection.logs AS raw_l
    WHERE raw_l.event_name = 'hook_execution_complete'
    GROUP BY raw_l.harness, raw_l.log_id
) AS l
LEFT JOIN introspection.session_buckets_cache AS sb ON sb.session_id = l.session_id;

CREATE OR REPLACE VIEW introspection.delegation_topology AS
WITH
    span_del_raw AS (
        SELECT
            harness,
            argMax(
                coalesce(
                    nullIf(attrs_string['gen_ai.conversation.id'], ''),
                    nullIf(attrs_string['session.id'], ''),
                    attrs_string['conversation.id']
                ),
                loaded_at
            ) AS session_id,
            trace_id,
            span_id,
            argMax(parent_span_id, loaded_at) AS parent_span_id,
            ts,
            argMax(
                coalesce(
                    nullIf(attrs_string['child_session_id'], ''),
                    nullIf(attrs_string['subagent_session_id'], ''),
                    nullIf(attrs_string['agent_id'], ''),
                    span_id
                ),
                loaded_at
            ) AS child_ref,
            argMax(
                if(
                    mapContains(attrs_number, 'pi.gen_ai.cost.estimated_usd'),
                    greatest(0.0, attrs_number['pi.gen_ai.cost.estimated_usd']),
                    if(
                        mapContains(attrs_number, 'cost_usd'),
                        greatest(0.0, attrs_number['cost_usd']),
                        toFloat64(0.0)
                    )
                ),
                loaded_at
            ) AS span_cost_usd
        FROM introspection.spans
        WHERE (
            (name LIKE 'invoke_agent %' AND name NOT LIKE 'invoke_agent Advisor:%')
            OR name LIKE 'handoff %'
            OR name = 'execute_tool invoke_subagent'
        )
        GROUP BY harness, trace_id, span_id, ts
        HAVING session_id != ''
    ),
    span_del_edges AS (
        SELECT DISTINCT
            harness,
            trace_id,
            span_id,
            parent_span_id
        FROM introspection.spans
        WHERE (
            (name LIKE 'invoke_agent %' AND name NOT LIKE 'invoke_agent Advisor:%')
            OR name LIKE 'handoff %'
            OR name = 'execute_tool invoke_subagent'
        )
    ),
    span_del_agg AS (
        SELECT
            s1.harness AS harness,
            s1.session_id AS session_id,
            min(s1.ts) AS first_ts,
            max(s1.ts) AS last_ts,
            toUInt64(count()) AS delegation_calls,
            toUInt64(uniqExactIf(s1.child_ref, s1.child_ref != '' AND s1.child_ref != s1.session_id)) AS spawned_child_sessions,
            toUInt8(
                max(
                    multiIf(
                        s4.span_id != '', toUInt8(4),
                        s3.span_id != '', toUInt8(3),
                        s2.span_id != '', toUInt8(2),
                        toUInt8(1)
                    )
                )
            ) AS max_depth,
            toFloat64(sum(s1.span_cost_usd)) AS span_cost_usd
        FROM span_del_raw AS s1
        LEFT JOIN span_del_edges AS s2
            ON s2.harness = s1.harness AND s2.trace_id = s1.trace_id AND s2.span_id = s1.parent_span_id
        LEFT JOIN span_del_edges AS s3
            ON s3.harness = s2.harness AND s3.trace_id = s2.trace_id AND s3.span_id = s2.parent_span_id
        LEFT JOIN span_del_edges AS s4
            ON s4.harness = s3.harness AND s4.trace_id = s3.trace_id AND s4.span_id = s3.parent_span_id
        GROUP BY s1.harness, s1.session_id
    ),
    codex_edges AS (
        SELECT
            harness,
            child_session_id,
            parent_session_id,
            spawn_ts
        FROM introspection.codex_spawn_sessions_cache
    ),
    codex_chains AS (
        SELECT
            e1.harness AS harness,
            coalesce(
                nullIf(e4.parent_session_id, ''),
                nullIf(e3.parent_session_id, ''),
                nullIf(e2.parent_session_id, ''),
                e1.parent_session_id
            ) AS root_session_id,
            e1.child_session_id AS child_session_id,
            e1.spawn_ts AS spawn_ts,
            multiIf(
                e4.parent_session_id != '', toUInt8(4),
                e3.parent_session_id != '', toUInt8(3),
                e2.parent_session_id != '', toUInt8(2),
                toUInt8(1)
            ) AS depth
        FROM codex_edges AS e1
        LEFT JOIN codex_edges AS e2
            ON e2.harness = e1.harness AND e2.child_session_id = e1.parent_session_id
        LEFT JOIN codex_edges AS e3
            ON e3.harness = e2.harness AND e3.child_session_id = e2.parent_session_id
        LEFT JOIN codex_edges AS e4
            ON e4.harness = e3.harness AND e4.child_session_id = e3.parent_session_id
    ),
    codex_del_agg AS (
        SELECT
            harness,
            root_session_id AS session_id,
            min(spawn_ts) AS first_ts,
            max(spawn_ts) AS last_ts,
            toUInt64(if(harness = 'antigravity-cli', 0, count())) AS delegation_calls,
            toUInt64(uniqExact(child_session_id)) AS spawned_child_sessions,
            toUInt8(max(depth)) AS max_depth,
            toFloat64(0.0) AS span_cost_usd
        FROM codex_chains
        GROUP BY harness, root_session_id
    ),
    subagent_usage AS (
        SELECT
            u.harness AS harness,
            if(c.root_session_id != '', c.root_session_id, u.session_id) AS root_session_id,
            min(u.ts) AS first_ts,
            max(u.ts) AS last_ts,
            toFloat64(
                sum(
                    if(
                        u.logged_cost_usd > 0.0,
                        u.logged_cost_usd,
                        multiIf(
                            positionCaseInsensitive(u.model, 'opus') > 0,
                            (
                                greatest(0.0, u.input_tokens - u.cached_input - coalesce(u.cache_creation_input, 0.0)) * 15.0
                                + greatest(0.0, u.cached_input) * 1.50
                                + greatest(0.0, coalesce(u.cache_creation_input, 0.0)) * 18.75
                                + greatest(0.0, u.output_tokens) * 75.0
                            ) / 1000000.0,
                            positionCaseInsensitive(u.model, 'haiku') > 0,
                            (
                                greatest(0.0, u.input_tokens - u.cached_input - coalesce(u.cache_creation_input, 0.0)) * 0.80
                                + greatest(0.0, u.cached_input) * 0.08
                                + greatest(0.0, coalesce(u.cache_creation_input, 0.0)) * 1.00
                                + greatest(0.0, u.output_tokens) * 4.0
                            ) / 1000000.0,
                            positionCaseInsensitive(u.model, 'sonnet') > 0 OR positionCaseInsensitive(u.model, 'fable') > 0,
                            (
                                greatest(0.0, u.input_tokens - u.cached_input - coalesce(u.cache_creation_input, 0.0)) * 3.0
                                + greatest(0.0, u.cached_input) * 0.30
                                + greatest(0.0, coalesce(u.cache_creation_input, 0.0)) * 3.75
                                + greatest(0.0, u.output_tokens) * 15.0
                            ) / 1000000.0,
                            positionCaseInsensitive(u.model, 'gemini') > 0,
                            (
                                greatest(0.0, u.input_tokens - u.cached_input - coalesce(u.cache_creation_input, 0.0)) * 1.25
                                + greatest(0.0, u.cached_input) * 0.125
                                + greatest(0.0, coalesce(u.cache_creation_input, 0.0)) * 1.25
                                + greatest(0.0, u.output_tokens) * 10.0
                            ) / 1000000.0,
                            positionCaseInsensitive(u.model, 'mini') > 0
                                OR positionCaseInsensitive(u.model, 'luna') > 0
                                OR positionCaseInsensitive(u.model, 'terra') > 0,
                            (
                                greatest(0.0, u.input_tokens - u.cached_input - coalesce(u.cache_creation_input, 0.0)) * 0.40
                                + greatest(0.0, u.cached_input) * 0.04
                                + greatest(0.0, coalesce(u.cache_creation_input, 0.0)) * 0.40
                                + greatest(0.0, u.output_tokens) * 1.60
                            ) / 1000000.0,
                            (
                                greatest(0.0, u.input_tokens - u.cached_input - coalesce(u.cache_creation_input, 0.0)) * 2.50
                                + greatest(0.0, u.cached_input) * 0.25
                                + greatest(0.0, coalesce(u.cache_creation_input, 0.0)) * 2.50
                                + greatest(0.0, u.output_tokens) * 10.0
                            ) / 1000000.0
                        )
                    )
                )
            ) AS usage_cost_usd
        FROM introspection.usage_events_snapshot AS u
        LEFT JOIN codex_chains AS c
            ON c.harness = u.harness AND c.child_session_id = u.session_id
        WHERE u.is_subagent = 1 OR c.root_session_id != ''
        GROUP BY u.harness, root_session_id
    ),
    claude_hook_del_agg AS (
        SELECT
            toLowCardinality('claude-code') AS harness,
            session_id,
            min(ts) AS first_ts,
            max(ts) AS last_ts,
            toUInt64(count()) AS delegation_calls,
            toUInt64(uniqExact(child_id)) AS spawned_child_sessions,
            toUInt8(1) AS max_depth,
            toFloat64(0.0) AS span_cost_usd
        FROM (
            SELECT
                session_id,
                argMax(if(attrs_string['agent_id'] != '', attrs_string['agent_id'], event_id), loaded_at) AS child_id,
                toDateTime64(occurred_at, 9, 'UTC') AS ts
            FROM introspection.hook_events
            WHERE producer = 'claude-code'
                AND event_type = 'subagent_start'
                AND session_id != ''
            GROUP BY session_id, event_id, occurred_at
        )
        GROUP BY session_id
    ),
    combined AS (
        SELECT
            harness,
            session_id,
            min(first_ts) AS first_ts,
            max(last_ts) AS last_ts,
            toUInt64(sum(delegation_calls)) AS delegation_calls,
            toUInt64(if(
                harness = 'antigravity-cli',
                if(sum(linked_child_sessions) > 0, sum(linked_child_sessions), sum(span_child_sessions)),
                sum(span_child_sessions) + sum(linked_child_sessions)
            )) AS spawned_child_sessions,
            toUInt8(max(max_depth)) AS max_depth,
            toFloat64(if(sum(usage_cost_usd) > 0.0, sum(usage_cost_usd), sum(span_cost_usd))) AS subagent_cost_usd
        FROM (
            SELECT
                harness, session_id, first_ts, last_ts,
                delegation_calls,
                spawned_child_sessions AS span_child_sessions,
                toUInt64(0) AS linked_child_sessions,
                max_depth,
                span_cost_usd, toFloat64(0.0) AS usage_cost_usd
            FROM span_del_agg
            UNION ALL
            SELECT
                harness, session_id, first_ts, last_ts,
                delegation_calls,
                toUInt64(0) AS span_child_sessions,
                spawned_child_sessions AS linked_child_sessions,
                max_depth,
                span_cost_usd, toFloat64(0.0) AS usage_cost_usd
            FROM codex_del_agg
            UNION ALL
            SELECT
                harness, session_id, first_ts, last_ts,
                delegation_calls,
                spawned_child_sessions AS span_child_sessions,
                toUInt64(0) AS linked_child_sessions,
                max_depth,
                span_cost_usd, toFloat64(0.0) AS usage_cost_usd
            FROM claude_hook_del_agg
            UNION ALL
            SELECT
                harness, root_session_id AS session_id, first_ts, last_ts,
                toUInt64(0) AS delegation_calls,
                toUInt64(0) AS span_child_sessions,
                toUInt64(0) AS linked_child_sessions,
                toUInt8(1) AS max_depth,
                toFloat64(0.0) AS span_cost_usd, usage_cost_usd
            FROM subagent_usage
        )
        GROUP BY harness, session_id
    )
SELECT
    c.harness AS harness,
    c.session_id AS session_id,
    toLowCardinality(if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')) AS project_bucket,
    toLowCardinality(if(sb.project_bucket != '', toString(sb.bucket_class), 'unattributed')) AS bucket_class,
    c.first_ts AS first_ts,
    c.last_ts AS last_ts,
    c.delegation_calls AS delegation_calls,
    c.spawned_child_sessions AS spawned_child_sessions,
    c.max_depth AS max_depth,
    c.subagent_cost_usd AS subagent_cost_usd
FROM combined AS c
LEFT JOIN introspection.session_buckets_cache AS sb ON sb.session_id = c.session_id;

CREATE OR REPLACE VIEW introspection.delegation_events AS
WITH
    span_del_raw AS (
        SELECT
            harness,
            argMax(
                coalesce(
                    nullIf(attrs_string['gen_ai.conversation.id'], ''),
                    nullIf(attrs_string['session.id'], ''),
                    attrs_string['conversation.id']
                ),
                loaded_at
            ) AS root_session_id,
            trace_id,
            span_id,
            argMax(parent_span_id, loaded_at) AS parent_span_id,
            ts,
            argMax(
                coalesce(
                    nullIf(attrs_string['child_session_id'], ''),
                    nullIf(attrs_string['subagent_session_id'], ''),
                    nullIf(attrs_string['agent_id'], ''),
                    span_id
                ),
                loaded_at
            ) AS child_id
        FROM introspection.spans
        WHERE (
            (name LIKE 'invoke_agent %' AND name NOT LIKE 'invoke_agent Advisor:%')
            OR name LIKE 'handoff %'
            OR name = 'execute_tool invoke_subagent'
        )
        GROUP BY harness, trace_id, span_id, ts
        HAVING root_session_id != ''
    ),
    span_del_edges AS (
        SELECT DISTINCT
            harness,
            trace_id,
            span_id,
            parent_span_id
        FROM introspection.spans
        WHERE (
            (name LIKE 'invoke_agent %' AND name NOT LIKE 'invoke_agent Advisor:%')
            OR name LIKE 'handoff %'
            OR name = 'execute_tool invoke_subagent'
        )
    ),
    span_del_events AS (
        SELECT
            s1.harness AS harness,
            s1.root_session_id AS root_session_id,
            s1.child_id AS child_id,
            s1.ts AS ts,
            multiIf(
                s4.span_id != '', toUInt8(4),
                s3.span_id != '', toUInt8(3),
                s2.span_id != '', toUInt8(2),
                toUInt8(1)
            ) AS depth
        FROM span_del_raw AS s1
        LEFT JOIN span_del_edges AS s2
            ON s2.harness = s1.harness AND s2.trace_id = s1.trace_id AND s2.span_id = s1.parent_span_id
        LEFT JOIN span_del_edges AS s3
            ON s3.harness = s2.harness AND s3.trace_id = s2.trace_id AND s3.span_id = s2.parent_span_id
        LEFT JOIN span_del_edges AS s4
            ON s4.harness = s3.harness AND s4.trace_id = s3.trace_id AND s4.span_id = s3.parent_span_id
    ),
    codex_edges AS (
        SELECT
            harness,
            child_session_id,
            parent_session_id,
            spawn_ts
        FROM introspection.codex_spawn_sessions_cache
        WHERE harness != 'antigravity-cli'
    ),
    codex_del_events AS (
        SELECT
            e1.harness AS harness,
            coalesce(
                nullIf(e4.parent_session_id, ''),
                nullIf(e3.parent_session_id, ''),
                nullIf(e2.parent_session_id, ''),
                e1.parent_session_id
            ) AS root_session_id,
            e1.child_session_id AS child_id,
            e1.spawn_ts AS ts,
            multiIf(
                e4.parent_session_id != '', toUInt8(4),
                e3.parent_session_id != '', toUInt8(3),
                e2.parent_session_id != '', toUInt8(2),
                toUInt8(1)
            ) AS depth
        FROM codex_edges AS e1
        LEFT JOIN codex_edges AS e2
            ON e2.harness = e1.harness AND e2.child_session_id = e1.parent_session_id
        LEFT JOIN codex_edges AS e3
            ON e3.harness = e2.harness AND e3.child_session_id = e2.parent_session_id
        LEFT JOIN codex_edges AS e4
            ON e4.harness = e3.harness AND e4.child_session_id = e3.parent_session_id
    ),
    claude_hook_del_events AS (
        SELECT
            toLowCardinality('claude-code') AS harness,
            session_id AS root_session_id,
            argMax(if(attrs_string['agent_id'] != '', attrs_string['agent_id'], event_id), loaded_at) AS child_id,
            toDateTime64(occurred_at, 9, 'UTC') AS ts,
            toUInt8(1) AS depth
        FROM introspection.hook_events
        WHERE producer = 'claude-code'
            AND event_type = 'subagent_start'
            AND session_id != ''
        GROUP BY session_id, event_id, occurred_at
    ),
    all_events AS (
        SELECT harness, root_session_id, child_id, ts, depth FROM span_del_events
        UNION ALL
        SELECT harness, root_session_id, child_id, ts, depth FROM codex_del_events
        UNION ALL
        SELECT harness, root_session_id, child_id, ts, depth FROM claude_hook_del_events
    )
SELECT
    e.harness AS harness,
    e.root_session_id AS root_session_id,
    e.child_id AS child_id,
    e.ts AS ts,
    e.depth AS depth,
    toLowCardinality(if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')) AS project_bucket,
    toLowCardinality(if(sb.project_bucket != '', toString(sb.bucket_class), 'unattributed')) AS bucket_class
FROM all_events AS e
LEFT JOIN introspection.session_buckets_cache AS sb ON sb.session_id = e.root_session_id;
