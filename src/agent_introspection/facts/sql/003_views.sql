CREATE OR REPLACE VIEW introspection.usage_events AS
WITH
    claude_subagent_spans AS (
        SELECT
            span_id,
            anyIf(attrs_string['agent_id'], attrs_string['agent_id'] != '') AS span_agent_id,
            anyIf(attrs_string['speed'], attrs_string['speed'] != '') AS span_speed
        FROM introspection.spans FINAL
        WHERE harness = 'claude-code'
            AND name = 'claude_code.llm_request'
            AND (attrs_string['agent_id'] != '' OR attrs_string['speed'] != '')
        GROUP BY span_id
    ),
    omp_roots AS (
        SELECT
            trace_id,
            any(span_id) AS root_span
        FROM introspection.spans FINAL
        WHERE harness = 'oh-my-pi' AND name = 'invoke_agent' AND parent_span_id = ''
        GROUP BY trace_id
    ),
    agy_roots AS (
        SELECT
            trace_id,
            any(span_id) AS root_span
        FROM introspection.spans FINAL
        WHERE harness = 'antigravity-cli' AND name = 'invoke_agent' AND parent_span_id = ''
        GROUP BY trace_id
    )
SELECT
    ts,
    harness,
    attrs_string['conversation.id'] AS session_id,
    'OpenAI' AS provider,
    attrs_string['model'] AS model,
    '' AS response_model,
    if(attrs_string['model_reasoning_effort'] = '', 'unset', attrs_string['model_reasoning_effort']) AS effort,
    if(mapContains(attrs_number, 'input_token_count'), attrs_number['input_token_count'], toFloat64OrZero(attrs_string['input_token_count'])) AS input_tokens,
    if(mapContains(attrs_number, 'cached_token_count'), attrs_number['cached_token_count'], toFloat64OrZero(attrs_string['cached_token_count'])) AS cached_input,
    if(
        mapContains(attrs_number, 'cache_write_token_count') AND attrs_number['cache_write_token_count'] > 0,
        toNullable(attrs_number['cache_write_token_count']),
        if(
            toFloat64OrZero(attrs_string['cache_write_token_count']) > 0,
            toNullable(toFloat64OrZero(attrs_string['cache_write_token_count'])),
            CAST(NULL, 'Nullable(Float64)')
        )
    ) AS cache_creation_input,
    if(mapContains(attrs_number, 'output_token_count'), attrs_number['output_token_count'], toFloat64OrZero(attrs_string['output_token_count'])) AS output_tokens,
    toNullable(if(mapContains(attrs_number, 'reasoning_token_count'), attrs_number['reasoning_token_count'], toFloat64OrZero(attrs_string['reasoning_token_count']))) AS reasoning_tokens,
    log_id AS source_id,
    trace_id AS trace_id,
    '' AS agent_id,
    toUInt8(0) AS is_subagent,
    CAST(NULL, 'Nullable(Float64)') AS cache_creation_5m_tokens,
    CAST(NULL, 'Nullable(Float64)') AS cache_creation_1h_tokens,
    toLowCardinality(attrs_string['service_tier']) AS service_tier,
    toFloat64(0.0) AS logged_cost_usd,
    toLowCardinality(attrs_string['x.host_name']) AS host_name
FROM introspection.logs FINAL
WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
    AND event_name = 'codex.sse_event'
    AND attrs_string['conversation.id'] != ''
    AND attrs_string['model'] != ''
    AND (mapContains(attrs_number, 'input_token_count') OR mapContains(attrs_string, 'input_token_count'))
UNION ALL
SELECT
    l.ts,
    l.harness,
    l.attrs_string['session.id'],
    'Anthropic',
    l.attrs_string['model'],
    '',
    if(l.attrs_string['effort'] = '', 'unset', l.attrs_string['effort']),
    l.attrs_number['input_tokens'] + l.attrs_number['cache_creation_tokens'] + l.attrs_number['cache_read_tokens'],
    l.attrs_number['cache_read_tokens'],
    toNullable(l.attrs_number['cache_creation_tokens']),
    l.attrs_number['output_tokens'],
    CAST(NULL, 'Nullable(Float64)'),
    l.log_id,
    l.trace_id,
    if(l.attrs_string['agent_id'] != '', l.attrs_string['agent_id'], sa.span_agent_id),
    toUInt8(l.attrs_string['agent_id'] != '' OR sa.span_agent_id != ''),
    if(mapContains(l.attrs_number, 'cache_creation_5m_tokens'), toNullable(l.attrs_number['cache_creation_5m_tokens']), CAST(NULL, 'Nullable(Float64)')),
    if(mapContains(l.attrs_number, 'cache_creation_1h_tokens'), toNullable(l.attrs_number['cache_creation_1h_tokens']), CAST(NULL, 'Nullable(Float64)')),
    toLowCardinality(if(l.attrs_string['speed'] != '', l.attrs_string['speed'], sa.span_speed)),
    if(
        mapContains(l.attrs_number, 'cost_usd'),
        greatest(0.0, l.attrs_number['cost_usd']),
        greatest(0.0, toFloat64OrZero(l.attrs_string['cost_usd']))
    ),
    toLowCardinality(l.attrs_string['x.host_name'])
FROM introspection.logs AS l FINAL
LEFT JOIN claude_subagent_spans AS sa ON sa.span_id = l.span_id
WHERE l.harness = 'claude-code'
    AND l.event_name = 'api_request'
    AND l.attrs_string['session.id'] != ''
    AND l.attrs_string['model'] != ''
UNION ALL
SELECT
    s.ts,
    s.harness,
    s.attrs_string['gen_ai.conversation.id'],
    multiIf(
        lower(s.attrs_string['gen_ai.provider.name']) LIKE '%anthropic%', 'Anthropic',
        lower(s.attrs_string['gen_ai.provider.name']) LIKE '%openai%', 'OpenAI',
        s.attrs_string['gen_ai.provider.name']
    ),
    s.attrs_string['gen_ai.request.model'],
    s.attrs_string['gen_ai.response.model'],
    if(s.attrs_string['pi.gen_ai.request.reasoning.effort'] = '', 'unset', s.attrs_string['pi.gen_ai.request.reasoning.effort']),
    s.attrs_number['gen_ai.usage.input_tokens'],
    if(mapContains(s.attrs_number, 'gen_ai.usage.cache_read.input_tokens'), s.attrs_number['gen_ai.usage.cache_read.input_tokens'], 0),
    if(mapContains(s.attrs_number, 'gen_ai.usage.cache_creation.input_tokens'), toNullable(s.attrs_number['gen_ai.usage.cache_creation.input_tokens']), CAST(NULL, 'Nullable(Float64)')),
    s.attrs_number['gen_ai.usage.output_tokens'],
    toNullable(if(mapContains(s.attrs_number, 'gen_ai.usage.reasoning.output_tokens'), s.attrs_number['gen_ai.usage.reasoning.output_tokens'], 0)),
    s.span_id,
    s.trace_id,
    if(r.root_span != '' AND s.parent_span_id != r.root_span, s.parent_span_id, ''),
    toUInt8(r.root_span != '' AND s.parent_span_id != r.root_span),
    CAST(NULL, 'Nullable(Float64)'),
    CAST(NULL, 'Nullable(Float64)'),
    toLowCardinality(s.attrs_string['openai.request.service_tier']),
    if(
        mapContains(s.attrs_number, 'pi.gen_ai.cost.estimated_usd'),
        greatest(0.0, s.attrs_number['pi.gen_ai.cost.estimated_usd']),
        toFloat64(0.0)
    ),
    toLowCardinality(s.attrs_string['x.host_name'])
FROM introspection.spans AS s FINAL
LEFT JOIN omp_roots AS r ON r.trace_id = s.trace_id
WHERE s.harness = 'oh-my-pi'
    AND s.attrs_string['gen_ai.operation.name'] = 'chat'
    AND s.attrs_string['gen_ai.conversation.id'] != ''
    AND s.attrs_string['gen_ai.request.model'] != ''
    AND mapContains(s.attrs_number, 'gen_ai.usage.input_tokens')
    AND (s.attrs_number['gen_ai.usage.input_tokens'] > 0 OR s.attrs_number['gen_ai.usage.output_tokens'] > 0)
UNION ALL
SELECT
    s.ts,
    s.harness,
    s.attrs_string['gen_ai.conversation.id'],
    'Google',
    if(s.attrs_string['gen_ai.request.model'] != '', s.attrs_string['gen_ai.request.model'], s.attrs_string['gen_ai.response.model']),
    s.attrs_string['gen_ai.response.model'],
    if(s.attrs_string['agy.request.reasoning.effort'] = '', 'unset', s.attrs_string['agy.request.reasoning.effort']),
    if(
        mapContains(s.attrs_number, 'agy.usage.uncached_input_tokens'),
        s.attrs_number['gen_ai.usage.input_tokens'],
        s.attrs_number['gen_ai.usage.input_tokens'] + if(mapContains(s.attrs_number, 'gen_ai.usage.cache_read.input_tokens'), s.attrs_number['gen_ai.usage.cache_read.input_tokens'], 0)
    ),
    if(mapContains(s.attrs_number, 'gen_ai.usage.cache_read.input_tokens'), s.attrs_number['gen_ai.usage.cache_read.input_tokens'], 0),
    CAST(NULL, 'Nullable(Float64)'),
    s.attrs_number['gen_ai.usage.output_tokens'],
    CAST(NULL, 'Nullable(Float64)'),
    s.span_id,
    s.trace_id,
    if(ar.root_span != '' AND s.parent_span_id != ar.root_span, s.parent_span_id, ''),
    toUInt8(ar.root_span != '' AND s.parent_span_id != ar.root_span),
    CAST(NULL, 'Nullable(Float64)'),
    CAST(NULL, 'Nullable(Float64)'),
    toLowCardinality(''),
    toFloat64(0.0),
    toLowCardinality(s.attrs_string['x.host_name'])
FROM introspection.spans AS s FINAL
LEFT JOIN agy_roots AS ar ON ar.trace_id = s.trace_id
WHERE s.harness = 'antigravity-cli'
    AND s.attrs_string['gen_ai.operation.name'] = 'chat'
    AND s.attrs_string['gen_ai.conversation.id'] != ''
    AND (s.attrs_string['gen_ai.request.model'] != '' OR s.attrs_string['gen_ai.response.model'] != '')
    AND mapContains(s.attrs_number, 'gen_ai.usage.input_tokens')
    AND (s.attrs_number['gen_ai.usage.input_tokens'] > 0 OR s.attrs_number['gen_ai.usage.output_tokens'] > 0);

CREATE OR REPLACE VIEW introspection.session_buckets AS
WITH
    raw_direct_paths AS (
        SELECT
            p.1 AS session_id,
            p.2 AS raw_path,
            p.3 AS w
        FROM (
            SELECT
                argMax(arrayDistinct(arrayFilter(x -> x != '', [
                    attrs_string['thread.id'],
                    attrs_string['conversation.id'],
                    attrs_string['session.id'],
                    attrs_string['gen_ai.conversation.id']
                ])), loaded_at) AS sids,
                argMax(if(attrs_string['cwd'] != '', attrs_string['cwd'], attrs_string['agy.tool.workdir']), loaded_at) AS span_path,
                argMax(attrs_string['gen_ai.conversation.id'], loaded_at) AS agy_sid,
                argMax(if(
                    attrs_string['gen_ai.conversation.id'] != ''
                        AND attrs_string['agy.tool.targets'] NOT IN ('', '[]'),
                    JSONExtract(attrs_string['agy.tool.targets'], 'Array(String)'),
                    CAST([], 'Array(String)')
                ), loaded_at) AS agy_targets
            FROM introspection.spans
            WHERE attrs_string['cwd'] != ''
                OR attrs_string['agy.tool.workdir'] != ''
                OR (
                    attrs_string['gen_ai.conversation.id'] != ''
                    AND attrs_string['agy.tool.targets'] NOT IN ('', '[]')
                )
            GROUP BY harness, trace_id, span_id
        )
        ARRAY JOIN arrayConcat(
            if(
                span_path != '',
                arrayMap(s -> (s, span_path, toUInt64(5)), sids),
                CAST([], 'Array(Tuple(String, String, UInt64))')
            ),
            arrayMap(t -> (agy_sid, t, toUInt64(1)), arrayFilter(t -> t != '', agy_targets))
        ) AS p
        UNION ALL
        SELECT
            p.1 AS session_id,
            p.2 AS raw_path,
            p.3 AS w
        FROM (
            SELECT
                argMax(arrayDistinct(arrayFilter(x -> x != '', [
                    attrs_string['conversation.id'],
                    attrs_string['session.id']
                ])), loaded_at) AS sids,
                argMax(if(attrs_string['x.workdir'] != '', attrs_string['x.workdir'], attrs_string['cwd']), loaded_at) AS log_path,
                argMax(if(
                    attrs_string['x.targets'] NOT IN ('', '[]'),
                    JSONExtract(attrs_string['x.targets'], 'Array(String)'),
                    CAST([], 'Array(String)')
                ), loaded_at) AS log_targets
            FROM introspection.logs
            WHERE event_name NOT IN (
                    'hook_execution_start', 'hook_execution_complete', 'hook_registered',
                    'codex.sse_event', 'codex.tool_decision', 'codex.api_request',
                    'codex.websocket_request', 'codex.startup_phase',
                    'codex.guardian_probe_comparison', 'codex.turn_ttft', 'codex.user_prompt',
                    'tool_decision', 'api_request', 'api_error', 'api_retries_exhausted',
                    'api_request_body', 'api_response_body', 'assistant_response',
                    'user_prompt', 'omp.user_prompt', 'agy.user_prompt',
                    'plugin_loaded', 'skill_activated', 'compaction', 'mcp_server_connection'
                )
                AND (attrs_string['conversation.id'] != '' OR attrs_string['session.id'] != '')
                AND (
                    attrs_string['x.workdir'] != ''
                    OR attrs_string['cwd'] != ''
                    OR attrs_string['x.targets'] NOT IN ('', '[]')
                )
            GROUP BY harness, log_id
        )
        ARRAY JOIN arrayFlatten(arrayMap(
            s -> arrayConcat(
                if(
                    log_path != '',
                    [(s, log_path, toUInt64(5))],
                    CAST([], 'Array(Tuple(String, String, UInt64))')
                ),
                arrayMap(t -> (s, t, toUInt64(1)), arrayFilter(t -> t != '', log_targets))
            ),
            sids
        )) AS p
        UNION ALL
        SELECT
            session_id,
            p.1 AS raw_path,
            p.2 AS w
        FROM (
            SELECT
                session_id,
                attrs_string['workdir'] AS workdir,
                if(
                    attrs_string['targets'] NOT IN ('', '[]'),
                    JSONExtract(attrs_string['targets'], 'Array(String)'),
                    CAST([], 'Array(String)')
                ) AS targets
            FROM introspection.hook_events FINAL
            WHERE session_id != ''
                AND (attrs_string['workdir'] != '' OR attrs_string['targets'] NOT IN ('', '[]'))
        )
        ARRAY JOIN arrayConcat(
            if(workdir != '', [(workdir, toUInt64(4))], CAST([], 'Array(Tuple(String, UInt64))')),
            arrayMap(t -> (t, toUInt64(1)), arrayFilter(t -> t != '', targets))
        ) AS p
    ),
    span_trace_sids AS (
        SELECT DISTINCT
            trace_id,
            sid AS session_id
        FROM (
            SELECT
                trace_id,
                arrayDistinct(arrayFilter(x -> x != '', [
                    attrs_string['thread.id'],
                    attrs_string['conversation.id'],
                    attrs_string['session.id'],
                    attrs_string['gen_ai.conversation.id']
                ])) AS sids
            FROM introspection.spans
            WHERE trace_id != ''
                AND (
                    attrs_string['thread.id'] != ''
                    OR attrs_string['conversation.id'] != ''
                    OR attrs_string['session.id'] != ''
                    OR attrs_string['gen_ai.conversation.id'] != ''
                )
        )
        ARRAY JOIN sids AS sid
    ),
    tid_cwd AS (
        SELECT
            harness,
            trace_id,
            raw_path,
            toUInt64(count()) AS n
        FROM (
            SELECT
                harness,
                trace_id,
                span_id,
                argMax(attrs_string['cwd'], loaded_at) AS raw_path
            FROM introspection.spans
            WHERE trace_id != '' AND attrs_string['cwd'] != ''
            GROUP BY harness, trace_id, span_id
        )
        GROUP BY harness, trace_id, raw_path
    ),
    log_trace_sids AS (
        SELECT DISTINCT
            trace_id,
            sid AS session_id
        FROM (
            SELECT
                trace_id,
                arrayDistinct(arrayFilter(x -> x != '', [
                    attrs_string['conversation.id'],
                    attrs_string['session.id']
                ])) AS sids
            FROM introspection.logs
            WHERE harness IN (SELECT DISTINCT harness FROM tid_cwd)
                AND trace_id != ''
                AND trace_id IN (SELECT trace_id FROM tid_cwd)
                AND (attrs_string['conversation.id'] != '' OR attrs_string['session.id'] != '')
        )
        ARRAY JOIN sids AS sid
    ),
    all_trace_sids AS (
        SELECT DISTINCT trace_id, session_id
        FROM (
            SELECT trace_id, session_id FROM span_trace_sids
            UNION ALL
            SELECT trace_id, session_id FROM log_trace_sids
        )
    ),
    all_raw_paths AS (
        SELECT session_id, raw_path, w FROM raw_direct_paths
        UNION ALL
        SELECT
            s.session_id AS session_id,
            c.raw_path AS raw_path,
            toUInt64(c.n * 6) AS w
        FROM all_trace_sids AS s
        INNER JOIN tid_cwd AS c ON c.trace_id = s.trace_id
    ),
    direct_votes AS (
        SELECT
            session_id,
            {pb_raw_path} AS bucket,
            toUInt64(sum(w)) AS weight
        FROM (
            SELECT session_id, raw_path, toUInt64(sum(w)) AS w
            FROM all_raw_paths
            GROUP BY session_id, raw_path
        )
        GROUP BY session_id, bucket
        HAVING bucket != ''
    ),
    sid_peers AS (
        SELECT
            src_sid AS session_id,
            groupArray((peer_sid, shared_traces)) AS peers
        FROM (
            SELECT
                src_sid,
                peer_sid,
                toUInt64(count()) AS shared_traces
            FROM (
                SELECT
                    trace_id,
                    groupUniqArray(session_id) AS peer_sids
                FROM span_trace_sids
                GROUP BY trace_id
                HAVING length(peer_sids) > 1
            )
            ARRAY JOIN peer_sids AS src_sid
            ARRAY JOIN peer_sids AS peer_sid
            WHERE src_sid != peer_sid
            GROUP BY src_sid, peer_sid
        )
        GROUP BY src_sid
    ),
    combined_votes AS (
        SELECT
            v.1 AS session_id,
            dv.bucket AS bucket,
            toUInt8(NOT startsWith(bucket, 'scratch:')) AS is_non_scratch,
            toUInt64(sumIf(v.2, v.3 = 1)) AS direct_w,
            toUInt64(sumIf(v.2, v.3 = 0)) AS prop_w
        FROM direct_votes AS dv
        LEFT JOIN sid_peers AS sp ON sp.session_id = dv.session_id
        ARRAY JOIN arrayConcat(
            [(dv.session_id, dv.weight, toUInt8(1))],
            arrayMap(p -> (p.1, dv.weight * p.2, toUInt8(0)), sp.peers)
        ) AS v
        GROUP BY session_id, bucket
    )
SELECT
    session_id,
    toLowCardinality(project_bucket) AS project_bucket,
    {pb_bucket_class_sb} AS bucket_class
FROM (
    SELECT
        session_id,
        argMax(
            bucket,
            tuple(
                is_non_scratch,
                toUInt8(direct_w > 0),
                if(direct_w > 0, direct_w, prop_w),
                bucket
            )
        ) AS project_bucket
    FROM combined_votes
    GROUP BY session_id
);

CREATE OR REPLACE VIEW introspection.task_outcomes AS
WITH
    codex_turn_windows AS (
        SELECT
            argMax(attrs_string['thread.id'], loaded_at) AS thread_id,
            argMax(attrs_string['turn.id'], loaded_at) AS turn_id,
            argMax(ts, loaded_at) AS turn_start,
            argMax(ts + toIntervalNanosecond(duration_ns), loaded_at) AS turn_end
        FROM introspection.spans
        WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND name = 'session_task.turn' AND attrs_string['turn.id'] != '' AND attrs_string['thread.id'] != ''
        GROUP BY harness, trace_id, span_id
    ),
    codex_spawns AS (
        SELECT w.turn_id AS task_id, count() AS delegations
        FROM (
            SELECT
                argMax(attrs_string['sender_thread_id'], loaded_at) AS thread_id,
                argMax(ts, loaded_at) AS ts
            FROM introspection.logs
            WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
                AND event_name = 'codex.agent_communication' AND attrs_string['kind'] = 'spawn'
                AND attrs_string['sender_thread_id'] != ''
            GROUP BY harness, log_id
        ) AS a
        ASOF INNER JOIN codex_turn_windows AS w ON w.thread_id = a.thread_id AND a.ts >= w.turn_start
        WHERE a.ts <= w.turn_end
        GROUP BY task_id
    ),
    codex_last_response AS (
        SELECT
            w.turn_id AS task_id,
            argMax(r.failed, r.ts) AS errored,
            anyIf(r.service_tier, r.service_tier != '') AS service_tier
        FROM (
            SELECT
                argMax(attrs_string['conversation.id'], loaded_at) AS thread_id,
                argMax(ts, loaded_at) AS ts,
                argMax(toUInt8(attrs_string['error.message'] != ''), loaded_at) AS failed,
                argMax(attrs_string['service_tier'], loaded_at) AS service_tier
            FROM introspection.logs
            WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
                AND event_name = 'codex.sse_event' AND attrs_string['event.kind'] = 'response.completed'
            GROUP BY harness, log_id
        ) AS r
        ASOF INNER JOIN codex_turn_windows AS w ON w.thread_id = r.thread_id AND r.ts >= w.turn_start
        WHERE r.ts <= w.turn_end
        GROUP BY task_id
    ),
    codex_steps AS (
        SELECT task_id, count() AS model_steps
        FROM (
            SELECT argMax(attrs_string['turn_id'], loaded_at) AS task_id
            FROM introspection.spans
            WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
                AND name = 'run_sampling_request' AND attrs_string['turn_id'] != ''
            GROUP BY harness, trace_id, span_id
        )
        GROUP BY task_id
    ),
    codex_interrupts AS (
        SELECT DISTINCT attrs_string['turn.id'] AS task_id
        FROM introspection.spans
        WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND name = 'turn/interrupt' AND attrs_string['turn.id'] != ''
    ),
    codex_steers AS (
        SELECT DISTINCT attrs_string['turn.id'] AS task_id
        FROM introspection.spans
        WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND name = 'turn/steer' AND attrs_string['turn.id'] != ''
    ),
    codex_tasks AS (
        SELECT
            t.ts AS start_ts,
            t.ts + toIntervalNanosecond(t.duration_ns) AS end_ts,
            t.harness AS harness,
            t.session_id AS session_id,
            t.task_id AS task_id,
            'OpenAI' AS provider,
            t.model AS model,
            '' AS response_model,
            t.effort AS effort,
            t.duration_ns / 1e9 AS duration_seconds,
            t.output_tokens AS output_tokens,
            t.reasoning_tokens AS reasoning_tokens,
            toUInt64(s.model_steps) AS model_steps,
            toUInt64(sp.delegations) AS delegations,
            if(t.harness = 'codex_exec', NULL, toNullable(toUInt8(t.task_id IN (SELECT task_id FROM codex_interrupts)))) AS interrupted,
            toNullable(toUInt8(lr.errored)) AS errored,
            if(t.harness = 'codex_exec', NULL, toNullable(toUInt8(t.task_id IN (SELECT task_id FROM codex_steers)))) AS steered,
            t.trace_id AS trace_id,
            toLowCardinality(lr.service_tier) AS raw_service_tier
        FROM (
            SELECT
                harness,
                trace_id,
                span_id,
                argMax(ts, loaded_at) AS ts,
                argMax(duration_ns, loaded_at) AS duration_ns,
                argMax(attrs_string['thread.id'], loaded_at) AS session_id,
                argMax(attrs_string['turn.id'], loaded_at) AS task_id,
                argMax(attrs_string['model'], loaded_at) AS model,
                argMax(if(attrs_string['codex.turn.reasoning_effort'] = '', 'unset', attrs_string['codex.turn.reasoning_effort']), loaded_at) AS effort,
                argMax(if(mapContains(attrs_number, 'codex.turn.token_usage.output_tokens'), toNullable(attrs_number['codex.turn.token_usage.output_tokens']), NULL), loaded_at) AS output_tokens,
                argMax(if(mapContains(attrs_number, 'codex.turn.token_usage.reasoning_output_tokens'), toNullable(attrs_number['codex.turn.token_usage.reasoning_output_tokens']), NULL), loaded_at) AS reasoning_tokens
            FROM introspection.spans
            WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
                AND name = 'session_task.turn'
                AND attrs_string['turn.id'] != ''
                AND attrs_string['thread.id'] != ''
                AND attrs_string['model'] NOT IN ('', 'codex-auto-review')
            GROUP BY harness, trace_id, span_id
        ) AS t
        LEFT JOIN codex_steps AS s ON s.task_id = t.task_id
        LEFT JOIN codex_spawns AS sp ON sp.task_id = t.task_id
        LEFT JOIN codex_last_response AS lr ON lr.task_id = t.task_id
    ),
    omp_chats AS (
        SELECT
            trace_id,
            parent_span_id,
            attrs_string['gen_ai.response.model'] AS response_model,
            attrs_string['pi.gen_ai.request.reasoning.effort'] AS effort_raw,
            attrs_string['openai.request.service_tier'] AS service_tier,
            attrs_number['gen_ai.usage.output_tokens'] AS output_tokens,
            if(mapContains(attrs_number, 'gen_ai.usage.reasoning.output_tokens'), attrs_number['gen_ai.usage.reasoning.output_tokens'], 0) AS reasoning_tokens
        FROM (
            SELECT
                s.trace_id AS trace_id,
                argMax(s.parent_span_id, s.loaded_at) AS parent_span_id,
                argMax(s.attrs_string, s.loaded_at) AS attrs_string,
                argMax(s.attrs_number, s.loaded_at) AS attrs_number
            FROM introspection.spans AS s
            WHERE s.harness = 'oh-my-pi' AND s.attrs_string['gen_ai.operation.name'] = 'chat'
            GROUP BY s.harness, s.trace_id, s.span_id
        )
    ),
    omp_trace_usage AS (
        SELECT
            trace_id,
            sum(output_tokens) AS output_tokens,
            sum(reasoning_tokens) AS reasoning_tokens,
            count() AS model_steps
        FROM omp_chats GROUP BY trace_id
    ),
    omp_run_effort AS (
        SELECT
            trace_id,
            parent_span_id,
            anyIf(response_model, response_model != '') AS response_model,
            anyIf(service_tier, service_tier != '') AS service_tier,
            groupUniqArrayIf(effort_raw, effort_raw != '') AS efforts
        FROM omp_chats GROUP BY trace_id, parent_span_id
    ),
    omp_delegations AS (
        SELECT trace_id, toUInt64(uniqExact(span_id)) AS delegations
        FROM introspection.spans
        WHERE harness = 'oh-my-pi' AND name LIKE 'invoke_agent %' AND name NOT LIKE 'invoke_agent Advisor:%'
        GROUP BY trace_id
    ),
    omp_hook_sessions AS (
        SELECT DISTINCT session_id FROM introspection.hook_events WHERE producer = 'omp'
    ),
    omp_steer_events AS (
        SELECT session_id, argMax(occurred_at, loaded_at) AS occurred_at
        FROM introspection.hook_events
        WHERE producer = 'omp' AND event_type = 'steer'
        GROUP BY session_id, event_id
    ),
    omp_steers AS (
        SELECT r.span_id AS task_id, count() AS steers
        FROM (
            SELECT
                span_id,
                argMax(ts, loaded_at) AS ts,
                argMax(duration_ns, loaded_at) AS duration_ns,
                argMax(attrs_string['gen_ai.conversation.id'], loaded_at) AS conv_id
            FROM introspection.spans
            WHERE harness = 'oh-my-pi' AND name = 'invoke_agent' AND parent_span_id = ''
            GROUP BY harness, trace_id, span_id
        ) AS r
        INNER JOIN omp_steer_events AS e ON e.session_id = r.conv_id
        WHERE e.occurred_at >= r.ts AND e.occurred_at <= r.ts + toIntervalNanosecond(r.duration_ns)
        GROUP BY task_id
    ),
    omp_tasks AS (
        SELECT
            r.ts AS start_ts,
            r.ts + toIntervalNanosecond(r.duration_ns) AS end_ts,
            r.harness AS harness,
            r.attrs_string['gen_ai.conversation.id'] AS session_id,
            r.span_id AS task_id,
            multiIf(
                lower(r.attrs_string['gen_ai.provider.name']) LIKE '%anthropic%', 'Anthropic',
                lower(r.attrs_string['gen_ai.provider.name']) LIKE '%openai%', 'OpenAI',
                r.attrs_string['gen_ai.provider.name']
            ) AS provider,
            r.attrs_string['gen_ai.request.model'] AS model,
            if(r.attrs_string['gen_ai.response.model'] != '', r.attrs_string['gen_ai.response.model'], e.response_model) AS response_model,
            multiIf(length(e.efforts) = 0, 'unset', length(e.efforts) > 1, 'mixed', e.efforts[1]) AS effort,
            r.duration_ns / 1e9 AS duration_seconds,
            toNullable(u.output_tokens) AS output_tokens,
            toNullable(u.reasoning_tokens) AS reasoning_tokens,
            toUInt64(u.model_steps) AS model_steps,
            toUInt64(d.delegations) AS delegations,
            toNullable(toUInt8(r.attrs_number['pi.gen_ai.agent.chats.stop_reason.aborted.count'] > 0)) AS interrupted,
            toNullable(toUInt8(r.attrs_number['pi.gen_ai.agent.chats.stop_reason.error.count'] > 0)) AS errored,
            if(
                r.attrs_string['gen_ai.conversation.id'] IN (SELECT session_id FROM omp_hook_sessions),
                toNullable(toUInt8(st.steers > 0)),
                NULL
            ) AS steered,
            r.trace_id AS trace_id,
            toLowCardinality(e.service_tier) AS raw_service_tier
        FROM (
            SELECT
                s.harness AS harness,
                s.trace_id AS trace_id,
                s.span_id AS span_id,
                argMax(s.ts, s.loaded_at) AS ts,
                argMax(s.duration_ns, s.loaded_at) AS duration_ns,
                argMax(s.attrs_string, s.loaded_at) AS attrs_string,
                argMax(s.attrs_number, s.loaded_at) AS attrs_number
            FROM introspection.spans AS s
            WHERE s.harness = 'oh-my-pi'
                AND s.name = 'invoke_agent'
                AND s.parent_span_id = ''
                AND s.attrs_string['gen_ai.conversation.id'] != ''
                AND s.attrs_string['gen_ai.request.model'] != ''
            GROUP BY s.harness, s.trace_id, s.span_id
        ) AS r
        LEFT JOIN omp_trace_usage AS u ON u.trace_id = r.trace_id
        LEFT JOIN omp_run_effort AS e ON e.trace_id = r.trace_id AND e.parent_span_id = r.span_id
        LEFT JOIN omp_delegations AS d ON d.trace_id = r.trace_id
        LEFT JOIN omp_steers AS st ON st.task_id = r.span_id
    ),
    claude_interactions AS (
        SELECT
            trace_id,
            span_id AS interaction_span,
            argMax(ts, loaded_at) AS interaction_ts,
            argMax(ts, loaded_at) + toIntervalNanosecond(argMax(duration_ns, loaded_at)) AS interaction_end,
            argMax(attrs_string['session.id'], loaded_at) AS session_id
        FROM introspection.spans
        WHERE harness = 'claude-code' AND name = 'claude_code.interaction'
        GROUP BY harness, trace_id, span_id
    ),
    claude_requests AS (
        SELECT
            r.trace_id AS trace_id,
            matched_interaction_span AS interaction_span,
            coalesce(
                nullIf(
                    argMinIf(
                        r.attrs_string['model'],
                        r.ts,
                        r.parent_span_id = matched_interaction_span
                            AND r.attrs_string['agent_id'] = ''
                            AND r.attrs_string['model'] != ''
                    ),
                    ''
                ),
                argMinIf(
                    r.attrs_string['model'],
                    r.ts,
                    r.attrs_string['agent_id'] = '' AND r.attrs_string['model'] != ''
                )
            ) AS model,
            multiIf(
                notEmpty(groupUniqArrayIf(
                    r.attrs_string['effort'],
                    r.parent_span_id = matched_interaction_span
                        AND r.attrs_string['agent_id'] = ''
                        AND r.attrs_string['effort'] != ''
                )),
                groupUniqArrayIf(
                    r.attrs_string['effort'],
                    r.parent_span_id = matched_interaction_span
                        AND r.attrs_string['agent_id'] = ''
                        AND r.attrs_string['effort'] != ''
                ),
                groupUniqArrayIf(
                    r.attrs_string['effort'],
                    r.attrs_string['agent_id'] = '' AND r.attrs_string['effort'] != ''
                )
            ) AS efforts,
            anyIf(
                r.attrs_string['speed'],
                r.attrs_string['agent_id'] = '' AND r.attrs_string['speed'] != ''
            ) AS span_speed,
            sum(r.attrs_number['output_tokens']) AS output_tokens,
            count() AS model_steps,
            max(toUInt8(r.has_error OR r.attrs_number['status_code'] >= 400)) AS errored
        FROM (
            SELECT
                raw_r.trace_id AS trace_id,
                raw_r.parent_span_id AS parent_span_id,
                raw_r.ts AS ts,
                raw_r.has_error AS has_error,
                raw_r.attrs_string AS attrs_string,
                raw_r.attrs_number AS attrs_number,
                multiIf(
                    ci_parent.interaction_span != ''
                        AND (
                            raw_r.session_id = ''
                            OR ci_parent.session_id = ''
                            OR ci_parent.session_id = raw_r.session_id
                        ),
                    ci_parent.interaction_span,
                    ci_asof.interaction_span != ''
                        AND raw_r.ts <= ci_asof.interaction_end + INTERVAL 5 SECOND,
                    ci_asof.interaction_span,
                    ''
                ) AS matched_interaction_span
            FROM (
                SELECT
                    s.trace_id AS trace_id,
                    s.span_id AS span_id,
                    argMax(s.parent_span_id, s.loaded_at) AS parent_span_id,
                    argMax(s.ts, s.loaded_at) AS ts,
                    argMax(s.has_error, s.loaded_at) AS has_error,
                    argMax(s.attrs_string, s.loaded_at) AS attrs_string,
                    argMax(s.attrs_number, s.loaded_at) AS attrs_number,
                    argMax(s.attrs_string['session.id'], s.loaded_at) AS session_id
                FROM introspection.spans AS s
                WHERE s.harness = 'claude-code' AND s.name = 'claude_code.llm_request'
                GROUP BY s.harness, s.trace_id, s.span_id
            ) AS raw_r
            LEFT JOIN claude_interactions AS ci_parent
                ON ci_parent.trace_id = raw_r.trace_id
                    AND ci_parent.interaction_span = raw_r.parent_span_id
            ASOF LEFT JOIN claude_interactions AS ci_asof
                ON ci_asof.trace_id = raw_r.trace_id
                    AND ci_asof.session_id = raw_r.session_id
                    AND raw_r.ts >= ci_asof.interaction_ts
        ) AS r
        WHERE matched_interaction_span != ''
        GROUP BY r.trace_id, matched_interaction_span
    ),
    claude_subagent_spans AS (
        SELECT
            span_id,
            anyIf(attrs_string['agent_id'], attrs_string['agent_id'] != '') AS span_agent_id
        FROM introspection.spans
        WHERE harness = 'claude-code'
            AND name = 'claude_code.llm_request'
            AND attrs_string['agent_id'] != ''
        GROUP BY span_id
    ),
    claude_prompts AS (
        SELECT
            l.trace_id AS trace_id,
            ci.interaction_span AS interaction_span,
            anyIf(l.attrs_string['prompt.id'], l.attrs_string['prompt.id'] != '') AS prompt_id,
            anyIf(
                l.attrs_string['speed'],
                l.attrs_string['agent_id'] = ''
                    AND coalesce(cs.span_agent_id, '') = ''
                    AND l.attrs_string['speed'] != ''
            ) AS log_speed
        FROM introspection.logs AS l
        LEFT JOIN claude_subagent_spans AS cs ON cs.span_id = l.span_id
        ASOF LEFT JOIN claude_interactions AS ci
            ON ci.trace_id = l.trace_id
                AND ci.session_id = l.attrs_string['session.id']
                AND l.ts >= ci.interaction_ts
        WHERE l.harness = 'claude-code'
            AND l.event_name = 'api_request'
            AND ci.interaction_span != ''
            AND l.ts <= ci.interaction_end + INTERVAL 5 SECOND
            AND (l.attrs_string['prompt.id'] != '' OR l.attrs_string['speed'] != '')
        GROUP BY l.trace_id, ci.interaction_span
    ),
    claude_hooks AS (
        SELECT
            attrs_string['prompt_id'] AS prompt_id,
            max(event_type = 'prompt_submitted') AS submitted,
            max(event_type IN ('turn_stop', 'turn_failure')) AS stopped,
            max(event_type = 'turn_failure') AS failed,
            countIf(event_type = 'turn_stop') AS stops,
            sumIf(attrs_number['reasoning_tokens'], event_type = 'turn_stop') AS reasoning_tokens,
            anyIf(attrs_string['response_model'], event_type = 'turn_stop' AND attrs_string['response_model'] != '') AS response_model,
            countIf(event_type = 'subagent_start') AS subagents
        FROM (
            SELECT
                argMax(h.event_type, h.loaded_at) AS event_type,
                argMax(h.attrs_string, h.loaded_at) AS attrs_string,
                argMax(h.attrs_number, h.loaded_at) AS attrs_number
            FROM introspection.hook_events AS h
            WHERE h.producer = 'claude-code' AND h.attrs_string['prompt_id'] != ''
            GROUP BY h.session_id, h.event_id
        )
        GROUP BY prompt_id
    ),
    claude_steers AS (
        SELECT i.span_id AS task_id, count() AS steers
        FROM (
            SELECT
                trace_id,
                span_id,
                argMax(ts, loaded_at) AS ts,
                argMax(duration_ns, loaded_at) AS duration_ns,
                argMax(attrs_string['session.id'], loaded_at) AS sess_id
            FROM introspection.spans
            WHERE harness = 'claude-code' AND name = 'claude_code.interaction'
            GROUP BY harness, trace_id, span_id
        ) AS i
        LEFT JOIN claude_prompts AS cp ON cp.trace_id = i.trace_id AND cp.interaction_span = i.span_id
        INNER JOIN (
            SELECT
                session_id,
                argMax(occurred_at, loaded_at) AS occurred_at,
                argMax(attrs_string['prompt_id'], loaded_at) AS prompt_id,
                argMax(attrs_number['turn_open'], loaded_at) AS turn_open
            FROM introspection.hook_events
            WHERE producer = 'claude-code' AND event_type = 'prompt_submitted'
            GROUP BY session_id, event_id
        ) AS p ON p.session_id = i.sess_id
        WHERE p.occurred_at > i.ts + INTERVAL 2 SECOND
            AND p.occurred_at < i.ts + toIntervalNanosecond(i.duration_ns)
            AND (cp.prompt_id = '' OR p.prompt_id != cp.prompt_id)
            AND (p.turn_open = 1 OR (cp.prompt_id != '' AND p.prompt_id != cp.prompt_id))
        GROUP BY task_id
    ),
    claude_tasks AS (
        SELECT
            i.ts AS start_ts,
            i.ts + toIntervalNanosecond(i.duration_ns) AS end_ts,
            i.harness AS harness,
            i.session_id AS session_id,
            i.span_id AS task_id,
            'Anthropic' AS provider,
            c.model AS model,
            h.response_model AS response_model,
            multiIf(length(c.efforts) = 0, 'unset', length(c.efforts) > 1, 'mixed', c.efforts[1]) AS effort,
            i.duration_ns / 1e9 AS duration_seconds,
            toNullable(c.output_tokens) AS output_tokens,
            if(h.stops > 0, toNullable(h.reasoning_tokens), NULL) AS reasoning_tokens,
            toUInt64(c.model_steps) AS model_steps,
            toUInt64(h.subagents) AS delegations,
            if(h.submitted = 1, toNullable(toUInt8(h.stopped = 0)), NULL) AS interrupted,
            toNullable(toUInt8(c.errored = 1 OR h.failed = 1)) AS errored,
            if(h.submitted = 1, toNullable(toUInt8(cs.steers > 0)), NULL) AS steered,
            i.trace_id AS trace_id,
            toLowCardinality(if(cp.log_speed != '', cp.log_speed, c.span_speed)) AS raw_service_tier
        FROM (
            SELECT
                harness,
                trace_id,
                span_id,
                argMax(ts, loaded_at) AS ts,
                argMax(duration_ns, loaded_at) AS duration_ns,
                argMax(attrs_string['session.id'], loaded_at) AS session_id
            FROM introspection.spans
            WHERE harness = 'claude-code'
                AND name = 'claude_code.interaction'
                AND attrs_string['session.id'] != ''
            GROUP BY harness, trace_id, span_id
        ) AS i
        INNER JOIN claude_requests AS c ON c.trace_id = i.trace_id AND c.interaction_span = i.span_id
        LEFT JOIN claude_prompts AS cp ON cp.trace_id = i.trace_id AND cp.interaction_span = i.span_id
        LEFT JOIN claude_hooks AS h ON h.prompt_id = cp.prompt_id
        LEFT JOIN claude_steers AS cs ON cs.task_id = i.span_id
    ),
    agy_chats AS (
        SELECT
            trace_id,
            argMax(parent_span_id, loaded_at) AS parent_span_id,
            argMax(attrs_string['agy.request.reasoning.effort'], loaded_at) AS effort_raw,
            argMax(attrs_string['gen_ai.response.model'], loaded_at) AS response_model,
            argMax(attrs_number['gen_ai.usage.output_tokens'], loaded_at) AS output_tokens
        FROM introspection.spans
        WHERE harness = 'antigravity-cli' AND attrs_string['gen_ai.operation.name'] = 'chat'
        GROUP BY harness, trace_id, span_id
    ),
    agy_trace_usage AS (
        SELECT
            trace_id,
            sum(output_tokens) AS output_tokens,
            count() AS model_steps
        FROM agy_chats
        GROUP BY trace_id
    ),
    agy_root_attrs AS (
        SELECT
            trace_id,
            parent_span_id,
            anyIf(response_model, response_model != '') AS response_model,
            groupUniqArrayIf(effort_raw, effort_raw != '') AS efforts
        FROM agy_chats
        GROUP BY trace_id, parent_span_id
    ),
    agy_delegations AS (
        SELECT trace_id, toUInt64(uniqExact(span_id)) AS delegations
        FROM introspection.spans
        WHERE harness = 'antigravity-cli' AND name = 'execute_tool invoke_subagent'
        GROUP BY trace_id
    ),
    agy_tasks AS (
        SELECT
            r.ts AS start_ts,
            r.ts + toIntervalNanosecond(r.duration_ns) AS end_ts,
            r.harness AS harness,
            r.session_id AS session_id,
            r.span_id AS task_id,
            'Google' AS provider,
            coalesce(nullIf(r.req_model, ''), ra.response_model) AS model,
            ra.response_model AS response_model,
            multiIf(
                r.req_effort != '', r.req_effort,
                length(ra.efforts) = 0, 'unset',
                length(ra.efforts) > 1, 'mixed',
                ra.efforts[1]
            ) AS effort,
            r.duration_ns / 1e9 AS duration_seconds,
            toNullable(u.output_tokens) AS output_tokens,
            CAST(NULL, 'Nullable(Float64)') AS reasoning_tokens,
            toUInt64(u.model_steps) AS model_steps,
            toUInt64(d.delegations) AS delegations,
            toNullable(toUInt8(r.interrupted)) AS interrupted,
            toNullable(toUInt8(r.errored)) AS errored,
            CAST(NULL, 'Nullable(UInt8)') AS steered,
            r.trace_id AS trace_id,
            toLowCardinality('') AS raw_service_tier
        FROM (
            SELECT
                harness,
                trace_id,
                span_id,
                argMax(ts, loaded_at) AS ts,
                argMax(duration_ns, loaded_at) AS duration_ns,
                argMax(attrs_string['gen_ai.conversation.id'], loaded_at) AS session_id,
                argMax(attrs_string['gen_ai.request.model'], loaded_at) AS req_model,
                argMax(attrs_string['agy.request.reasoning.effort'], loaded_at) AS req_effort,
                argMax(attrs_bool['agy.interrupted'], loaded_at) AS interrupted,
                argMax(has_error OR attrs_bool['agy.errored'], loaded_at) AS errored
            FROM introspection.spans
            WHERE harness = 'antigravity-cli'
                AND name = 'invoke_agent'
                AND parent_span_id = ''
                AND attrs_string['gen_ai.conversation.id'] != ''
            GROUP BY harness, trace_id, span_id
        ) AS r
        LEFT JOIN agy_trace_usage AS u ON u.trace_id = r.trace_id
        LEFT JOIN agy_root_attrs AS ra ON ra.trace_id = r.trace_id AND ra.parent_span_id = r.span_id
        LEFT JOIN agy_delegations AS d ON d.trace_id = r.trace_id
    ),
    tasks AS (
        SELECT * FROM codex_tasks
        UNION ALL SELECT * FROM omp_tasks
        UNION ALL SELECT * FROM claude_tasks
        UNION ALL SELECT * FROM agy_tasks
    )
SELECT
    w.* EXCEPT (raw_service_tier),
    w.raw_service_tier AS service_tier,
    toLowCardinality(if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')) AS project_bucket,
    toLowCardinality(if(sb.project_bucket != '', toString(sb.bucket_class), 'unattributed')) AS bucket_class
FROM (
    SELECT
        *,
        leadInFrame(toNullable(start_ts), 1, NULL) OVER (
            PARTITION BY harness, session_id ORDER BY start_ts
            ROWS BETWEEN CURRENT ROW AND 1 FOLLOWING
        ) AS next_start_ts
    FROM tasks
) AS w
LEFT JOIN introspection.session_buckets AS sb ON sb.session_id = w.session_id;

CREATE OR REPLACE VIEW introspection.model_calls AS
WITH
    -- Codex sampling spans (`try_run_sampling_request` -> `receiving_stream` -> usage-bearing
    -- `handle_responses`) give per-call duration from attempt start to usage span end.
    -- `codex_exec` and `codex_cli_rs` share this sampling span path when present and gracefully
    -- yield NULL duration when unmatched (or for failed streams without a usage span).
    codex_attempts AS (
        SELECT
            harness,
            trace_id,
            span_id,
            ts AS attempt_ts,
            toNullable(toInt64(toUnixTimestamp64Nano(ts))) AS attempt_start_ns
        FROM introspection.spans FINAL
        WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND name = 'try_run_sampling_request'
    ),
    codex_streams AS (
        SELECT
            harness,
            trace_id,
            span_id,
            parent_span_id
        FROM introspection.spans FINAL
        WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND name = 'receiving_stream'
    ),
    codex_trace_sessions AS (
        SELECT
            harness,
            trace_id,
            anyIf(
                coalesce(nullIf(attrs_string['conversation.id'], ''), attrs_string['thread.id']),
                coalesce(nullIf(attrs_string['conversation.id'], ''), attrs_string['thread.id']) != ''
            ) AS session_id
        FROM introspection.spans FINAL
        WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND name IN (
                'session_task.turn',
                'session_task.run',
                'run_sampling_request',
                'try_run_sampling_request',
                'handle_responses'
            )
            AND (attrs_string['conversation.id'] != '' OR attrs_string['thread.id'] != '')
        GROUP BY harness, trace_id
    ),
    codex_span_calls AS (
        SELECT
            u.harness AS harness,
            u.trace_id AS trace_id,
            coalesce(nullIf(u.session_id, ''), tsess.session_id) AS session_id,
            toInt64(u.output_tokens) AS output_tokens_key,
            u.usage_end_ns AS usage_end_ns,
            if(
                coalesce(a_parent.attempt_start_ns, a_asof.attempt_start_ns) IS NOT NULL,
                toNullable(greatest(0.0, (u.usage_end_ns - coalesce(a_parent.attempt_start_ns, a_asof.attempt_start_ns)) / 1e9)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS duration_seconds
        FROM (
            SELECT
                harness,
                trace_id,
                span_id,
                parent_span_id,
                ts,
                coalesce(nullIf(attrs_string['conversation.id'], ''), attrs_string['thread.id']) AS session_id,
                toInt64(toUnixTimestamp64Nano(ts)) + toInt64(duration_ns) AS usage_end_ns,
                attrs_number['gen_ai.usage.output_tokens'] AS output_tokens
            FROM introspection.spans FINAL
            WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
                AND name = 'handle_responses'
                AND mapContains(attrs_number, 'gen_ai.usage.input_tokens')
                AND mapContains(attrs_number, 'gen_ai.usage.output_tokens')
                AND attrs_number['gen_ai.usage.output_tokens'] >= 0
        ) AS u
        LEFT JOIN codex_trace_sessions AS tsess
            ON tsess.harness = u.harness AND tsess.trace_id = u.trace_id
        LEFT JOIN codex_streams AS rs
            ON rs.harness = u.harness AND rs.trace_id = u.trace_id AND rs.span_id = u.parent_span_id
        LEFT JOIN codex_attempts AS a_parent
            ON a_parent.harness = u.harness AND a_parent.trace_id = u.trace_id AND a_parent.span_id = rs.parent_span_id
        ASOF LEFT JOIN codex_attempts AS a_asof
            ON a_asof.harness = u.harness AND a_asof.trace_id = u.trace_id AND u.ts >= a_asof.attempt_ts
        WHERE coalesce(a_parent.attempt_start_ns, a_asof.attempt_start_ns) IS NOT NULL
    ),
    codex_span_calls_by_trace AS (
        SELECT harness, trace_id, output_tokens_key, usage_end_ns, duration_seconds
        FROM codex_span_calls
        WHERE trace_id != ''
    ),
    codex_span_calls_by_session AS (
        SELECT harness, session_id, output_tokens_key, usage_end_ns, duration_seconds
        FROM codex_span_calls
        WHERE session_id != ''
    ),
    codex_responses AS (
        SELECT
            ts,
            harness,
            trace_id,
            attrs_string['conversation.id'] AS session_id,
            attrs_string['model'] AS model,
            if(attrs_string['error.message'] = '', 'succeeded', 'failed') AS outcome,
            multiIf(
                attrs_string['error.message'] = '', '',
                startsWith(attrs_string['error.message'], 'stream disconnected before completion'), 'stream_disconnect',
                'error'
            ) AS error_class,
            if(
                mapContains(attrs_number, 'ttft_ms'),
                toNullable(greatest(0.0, attrs_number['ttft_ms'] / 1000)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS raw_ttft_seconds,
            if(
                mapContains(attrs_number, 'output_token_count'),
                toNullable(attrs_number['output_token_count']),
                toFloat64OrNull(attrs_string['output_token_count'])
            ) AS output_tokens,
            toInt64(coalesce(
                if(
                    mapContains(attrs_number, 'output_token_count'),
                    toNullable(attrs_number['output_token_count']),
                    toFloat64OrNull(attrs_string['output_token_count'])
                ),
                -1
            )) AS output_tokens_key,
            toNullable(toUInt8(startsWith(attrs_string['error.message'], 'stream disconnected before completion'))) AS stream_disconnect,
            log_id AS source_id,
            toInt64(toUnixTimestamp64Nano(ts)) AS log_ts_ns,
            toLowCardinality(attrs_string['x.host_name']) AS host_name
        FROM introspection.logs FINAL
        WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND event_name = 'codex.sse_event'
            AND attrs_string['event.kind'] = 'response.completed'
    ),
    codex_calls AS (
        SELECT
            r.ts AS ts,
            r.harness AS harness,
            r.session_id AS session_id,
            'OpenAI' AS provider,
            r.model AS model,
            '' AS response_model,
            r.outcome AS outcome,
            r.error_class AS error_class,
            multiIf(
                r.trace_id != '' AND tb.duration_seconds IS NOT NULL AND (r.log_ts_ns - tb.usage_end_ns) <= 3000000000
                    AND (ta.duration_seconds IS NULL OR (r.log_ts_ns - tb.usage_end_ns) <= (ta.usage_end_ns - r.log_ts_ns)),
                tb.duration_seconds,
                r.trace_id != '' AND ta.duration_seconds IS NOT NULL AND (ta.usage_end_ns - r.log_ts_ns) <= 3000000000,
                ta.duration_seconds,
                r.session_id != '' AND sb.duration_seconds IS NOT NULL AND (r.log_ts_ns - sb.usage_end_ns) <= 3000000000
                    AND (sa.duration_seconds IS NULL OR (r.log_ts_ns - sb.usage_end_ns) <= (sa.usage_end_ns - r.log_ts_ns)),
                sb.duration_seconds,
                r.session_id != '' AND sa.duration_seconds IS NOT NULL AND (sa.usage_end_ns - r.log_ts_ns) <= 3000000000,
                sa.duration_seconds,
                CAST(NULL, 'Nullable(Float64)')
            ) AS duration_seconds,
            r.raw_ttft_seconds AS raw_ttft_seconds,
            r.output_tokens AS output_tokens,
            CAST(NULL, 'Nullable(UInt16)') AS attempt,
            r.stream_disconnect AS stream_disconnect,
            r.source_id AS source_id,
            r.host_name AS host_name
        FROM codex_responses AS r
        ASOF LEFT JOIN codex_span_calls_by_trace AS tb
            ON tb.harness = r.harness AND tb.trace_id = r.trace_id AND tb.output_tokens_key = r.output_tokens_key AND r.log_ts_ns >= tb.usage_end_ns
        ASOF LEFT JOIN codex_span_calls_by_trace AS ta
            ON ta.harness = r.harness AND ta.trace_id = r.trace_id AND ta.output_tokens_key = r.output_tokens_key AND r.log_ts_ns <= ta.usage_end_ns
        ASOF LEFT JOIN codex_span_calls_by_session AS sb
            ON sb.harness = r.harness AND sb.session_id = r.session_id AND sb.output_tokens_key = r.output_tokens_key AND r.log_ts_ns >= sb.usage_end_ns
        ASOF LEFT JOIN codex_span_calls_by_session AS sa
            ON sa.harness = r.harness AND sa.session_id = r.session_id AND sa.output_tokens_key = r.output_tokens_key AND r.log_ts_ns <= sa.usage_end_ns
    )
SELECT
    ts,
    harness,
    session_id,
    provider,
    model,
    response_model,
    outcome,
    error_class,
    duration_seconds,
    if(
        raw_ttft_seconds IS NOT NULL AND (duration_seconds IS NULL OR raw_ttft_seconds < duration_seconds),
        raw_ttft_seconds,
        CAST(NULL, 'Nullable(Float64)')
    ) AS ttft_seconds,
    output_tokens,
    attempt,
    stream_disconnect,
    source_id,
    host_name
FROM codex_calls
UNION ALL
SELECT
    ts,
    harness,
    attrs_string['gen_ai.conversation.id'],
    multiIf(
        lower(attrs_string['gen_ai.provider.name']) LIKE '%anthropic%', 'Anthropic',
        lower(attrs_string['gen_ai.provider.name']) LIKE '%openai%', 'OpenAI',
        attrs_string['gen_ai.provider.name']
    ),
    attrs_string['gen_ai.request.model'],
    attrs_string['gen_ai.response.model'],
    multiIf(
        has_error AND attrs_string['error.type'] = 'aborted', 'cancelled',
        has_error, 'failed',
        attrs_string['gen_ai.response.finish_reasons'] IN ('', '[]'), 'unknown',
        'succeeded'
    ),
    if(has_error, if(attrs_string['error.type'] = '', 'error', attrs_string['error.type']), ''),
    toNullable(duration_ns / 1e9),
    if(mapContains(attrs_number, 'gen_ai.response.time_to_first_chunk'), toNullable(attrs_number['gen_ai.response.time_to_first_chunk']), NULL),
    toNullable(attrs_number['gen_ai.usage.output_tokens']),
    CAST(NULL, 'Nullable(UInt16)'),
    CAST(NULL, 'Nullable(UInt8)'),
    span_id,
    toLowCardinality(attrs_string['x.host_name'])
FROM introspection.spans FINAL
WHERE harness = 'oh-my-pi' AND attrs_string['gen_ai.operation.name'] = 'chat'
UNION ALL
SELECT
    ts,
    harness,
    attrs_string['session.id'],
    'Anthropic',
    attrs_string['model'],
    '',
    multiIf(
        has_error OR attrs_number['status_code'] >= 400 OR (mapContains(attrs_bool, 'success') AND NOT attrs_bool['success']), 'failed',
        NOT mapContains(attrs_bool, 'success'), 'unknown',
        'succeeded'
    ),
    multiIf(
        attrs_number['status_code'] >= 400, concat('http_', toString(toUInt16(attrs_number['status_code']))),
        has_error OR (mapContains(attrs_bool, 'success') AND NOT attrs_bool['success']), 'error',
        ''
    ),
    toNullable(duration_ns / 1e9),
    if(mapContains(attrs_number, 'ttft_ms'), toNullable(attrs_number['ttft_ms'] / 1000), NULL),
    toNullable(attrs_number['output_tokens']),
    toNullable(toUInt16(attrs_number['attempt'])),
    CAST(NULL, 'Nullable(UInt8)'),
    span_id,
    toLowCardinality(attrs_string['x.host_name'])
FROM introspection.spans FINAL
WHERE harness = 'claude-code' AND name = 'claude_code.llm_request'
UNION ALL
SELECT
    ts,
    harness,
    attrs_string['gen_ai.conversation.id'],
    'Google',
    if(attrs_string['gen_ai.request.model'] != '', attrs_string['gen_ai.request.model'], attrs_string['gen_ai.response.model']),
    attrs_string['gen_ai.response.model'],
    multiIf(
        upper(attrs_string['agy.step_status']) = 'CANCELED', 'cancelled',
        has_error OR upper(attrs_string['agy.step_status']) IN ('ERROR', 'FAILED'), 'failed',
        attrs_string['agy.step_status'] = '', 'unknown',
        'succeeded'
    ),
    if(has_error OR upper(attrs_string['agy.step_status']) IN ('ERROR', 'FAILED'), if(status_message = '', 'error', status_message), ''),
    toNullable(duration_ns / 1e9),
    CAST(NULL, 'Nullable(Float64)'),
    toNullable(attrs_number['gen_ai.usage.output_tokens']),
    CAST(NULL, 'Nullable(UInt16)'),
    CAST(NULL, 'Nullable(UInt8)'),
    span_id,
    toLowCardinality(attrs_string['x.host_name'])
FROM introspection.spans FINAL
WHERE harness = 'antigravity-cli' AND attrs_string['gen_ai.operation.name'] = 'chat';

CREATE OR REPLACE VIEW introspection.model_call_attempts AS
WITH
    codex_trace_sessions AS (
        SELECT
            harness,
            trace_id,
            anyIf(
                coalesce(nullIf(attrs_string['conversation.id'], ''), attrs_string['thread.id']),
                coalesce(nullIf(attrs_string['conversation.id'], ''), attrs_string['thread.id']) != ''
            ) AS session_id
        FROM introspection.spans FINAL
        WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND name IN (
                'session_task.turn',
                'session_task.run',
                'run_sampling_request',
                'try_run_sampling_request',
                'handle_responses'
            )
            AND (attrs_string['conversation.id'] != '' OR attrs_string['thread.id'] != '')
        GROUP BY harness, trace_id
    ),
    codex_run_models AS (
        SELECT
            harness,
            trace_id,
            span_id,
            anyIf(attrs_string['model'], attrs_string['model'] != '') AS model
        FROM introspection.spans FINAL
        WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND name = 'run_sampling_request'
            AND attrs_string['model'] != ''
        GROUP BY harness, trace_id, span_id
    ),
    codex_try_attempts AS (
        SELECT
            s.ts AS ts,
            s.harness AS harness,
            coalesce(
                nullIf(s.attrs_string['conversation.id'], ''),
                nullIf(s.attrs_string['thread.id'], ''),
                tsess.session_id,
                ''
            ) AS session_id,
            coalesce(nullIf(s.attrs_string['model'], ''), rm.model, '') AS model,
            s.duration_ns AS duration_ns,
            s.span_id AS source_id,
            row_number() OVER (
                PARTITION BY s.harness, s.trace_id, s.parent_span_id
                ORDER BY s.ts, s.span_id
            ) AS attempt_number
        FROM introspection.spans AS s FINAL
        LEFT JOIN codex_trace_sessions AS tsess
            ON tsess.harness = s.harness AND tsess.trace_id = s.trace_id
        LEFT JOIN codex_run_models AS rm
            ON rm.harness = s.harness AND rm.trace_id = s.trace_id AND rm.span_id = s.parent_span_id
        WHERE s.harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND s.name = 'try_run_sampling_request'
    ),
    omp_retry_starts AS (
        SELECT
            toDateTime64(occurred_at, 9, 'UTC') AS ts,
            session_id,
            attrs_number['attempt'] AS attempt,
            event_id AS source_id
        FROM introspection.hook_events FINAL
        WHERE producer = 'omp'
            AND event_type = 'retry'
            AND attrs_string['phase'] = 'start'
    ),
    omp_retry_ends AS (
        SELECT
            toDateTime64(occurred_at, 9, 'UTC') AS end_ts,
            session_id,
            attrs_number['attempt'] AS attempt,
            attrs_number['success'] AS success
        FROM introspection.hook_events FINAL
        WHERE producer = 'omp'
            AND event_type = 'retry'
            AND attrs_string['phase'] = 'end'
    )
SELECT
    ts,
    harness,
    session_id,
    model,
    'sampling_retry' AS kind,
    toNullable(duration_ns / 1e9) AS duration_seconds,
    source_id
FROM codex_try_attempts
WHERE attempt_number > 1
UNION ALL
SELECT
    ts,
    harness,
    attrs_string['session.id'],
    attrs_string['model'],
    event_name,
    CAST(NULL, 'Nullable(Float64)'),
    log_id
FROM introspection.logs FINAL
WHERE harness = 'claude-code' AND event_name IN ('api_error', 'api_retries_exhausted')
UNION ALL
SELECT
    st.ts AS ts,
    toLowCardinality('oh-my-pi') AS harness,
    st.session_id AS session_id,
    '' AS model,
    multiIf(
        en.session_id != '' AND dateDiff('second', st.ts, en.end_ts) <= 900 AND en.success = 1, 'auto_retry_succeeded',
        en.session_id != '' AND dateDiff('second', st.ts, en.end_ts) <= 900 AND en.success = 0, 'auto_retry_failed',
        'auto_retry'
    ) AS kind,
    if(
        en.session_id != '' AND dateDiff('second', st.ts, en.end_ts) <= 900,
        toNullable(greatest(0.0, (toInt64(toUnixTimestamp64Nano(en.end_ts)) - toInt64(toUnixTimestamp64Nano(st.ts))) / 1e9)),
        CAST(NULL, 'Nullable(Float64)')
    ) AS duration_seconds,
    st.source_id AS source_id
FROM omp_retry_starts AS st
ASOF LEFT JOIN omp_retry_ends AS en
    ON en.session_id = st.session_id AND en.attempt = st.attempt AND en.end_ts >= st.ts;

CREATE OR REPLACE VIEW introspection.hook_tool_calls AS
SELECT
    producer AS hc_producer,
    attrs_string['tool_use_id'] AS hc_tool_use_id,
    any(attrs_string['command_head']) AS hc_command_head,
    any(attrs_string['command_sub']) AS hc_command_sub,
    toUInt8(max(attrs_number['gate_bypass'])) AS hc_gate_bypass,
    any(attrs_string['targets']) AS hc_targets,
    any(attrs_string['arguments_hash']) AS hc_arguments_hash,
    any(attrs_string['workdir']) AS hc_workdir,
    any(attrs_string['verification_kinds']) AS hc_verification_kinds,
    toUInt8(max(attrs_number['gate_run'])) AS hc_gate_run,
    toUInt8(max(mapContains(attrs_string, 'verification_kinds'))) AS hc_shape_v2,
    if(
        max(mapContains(attrs_number, 'arguments_length')) = 1,
        toNullable(anyIf(attrs_number['arguments_length'], mapContains(attrs_number, 'arguments_length'))),
        CAST(NULL, 'Nullable(Float64)')
    ) AS hc_arguments_length,
    if(
        max(mapContains(attrs_number, 'segments')) = 1,
        toNullable(anyIf(attrs_number['segments'], mapContains(attrs_number, 'segments'))),
        CAST(NULL, 'Nullable(Float64)')
    ) AS hc_segments,
    anyIf(host, host != '') AS hc_host
FROM introspection.hook_events FINAL
WHERE producer IN ('omp', 'claude-code') AND event_type = 'tool_call' AND attrs_string['tool_use_id'] != ''
GROUP BY hc_producer, hc_tool_use_id;

CREATE OR REPLACE VIEW introspection.tool_calls AS
SELECT
    tc.* EXCEPT (stored_signature, stored_hash, windowed_signature, gate_bypass, verification_kinds),
    multiIf(
        lower(tool) IN ('bash', 'exec_command', 'exec', 'shell', 'local_shell', 'write_stdin', 'run', 'js', 'run_command'), 'shell',
        lower(tool) IN ('read', 'read_file', 'view_file', 'view_image', 'lsp', 'lsp_evidence_bind'), 'read',
        lower(tool) IN ('edit', 'edit_file', 'write', 'write_file', 'multiedit', 'apply_patch', 'notebookedit'), 'edit',
        lower(tool) IN ('grep', 'glob', 'find', 'ls'), 'search',
        lower(tool) IN ('eval'), 'eval',
        lower(tool) IN ('web_search', 'search_web', 'webfetch', 'websearch', 'fetch'), 'web',
        lower(tool) IN ('task', 'agent', 'spawn_agent', 'invoke_subagent', 'send_message', 'send_message_to_thread', 'followup_task', 'hub'), 'delegate',
        startsWith(tool, 'mcp__') OR lower(tool) = 'call_mcp_tool' OR mcp_server != '', 'mcp',
        lower(tool)
    ) AS tool_family,
    toUInt8(tc.gate_bypass = 1 AND tool_family = 'shell') AS gate_bypass,
    if(
        tc.gate_run = 1 AND tool_family = 'shell' AND empty(tc.verification_kinds),
        ['full_gate_suite'],
        tc.verification_kinds
    ) AS verification_kinds,
    substringUTF8(windowed_signature, 1, 80) AS failure_signature,
    multiIf(
        stored_hash != '', stored_hash,
        stored_signature != '' AND length(stored_signature) < 160, lower(substring(hex(SHA256(windowed_signature)), 1, 16)),
        ''
    ) AS failure_signature_hash,
    if(
        windowed_signature = '',
        '',
        replaceRegexpOne(replaceRegexpOne(trimBoth(replaceRegexpAll(
            replaceRegexpAll(
                replaceRegexpAll(
                    replaceRegexpAll(substringUTF8(windowed_signature, 1, 80), '/(?:Users|home)/[^/\\s:\'"(),]+|/root($|[/\\s:\'"(),])', '~\\1'),
                    '[0-9a-f]{8,}|\\d+', 'N'
                ),
                '\'[^\'/]*\'|"[^"/]*"|`[^`/]*`', '\'…\''
            ),
            '[^\\s:\'"(),]*/([^\\s:\'"(),/]+)', '<path>/\\1'
        )), '^\\(eval\\):(\\w+:)?N: ', ''), '^=+\\w* not found$', '')
    ) AS failure_class,
    toLowCardinality(
        multiIf(
            mcp_server != '', mcp_server,
            startsWith(tool, 'mcp__'), arrayElement(splitByString('__', tool), 2),
            ''
        )
    ) AS mcp_server_name,
    toLowCardinality(
        if(
            workdir = '' OR match(workdir, '^(/private)?/tmp($|/)|^/var/folders($|/)|^~?/*$'),
            '',
            replaceRegexpOne(
                replaceRegexpOne(
                    replaceRegexpOne(workdir, '/+$', ''),
                    '/\\.?worktrees/[^/]+(?:/.*)?$',
                    ''
                ),
                '^.*/|^~$',
                ''
            )
        )
    ) AS repo_key,
    toLowCardinality(
        multiIf(
            shape_v2 = 1 AND tool_family = 'shell' AND (notEmpty(verification_kinds) OR gate_run = 1), 'verify',
            lower(tool) IN ('askuserquestion', 'ask_user', 'request_user_input', 'ask'), 'ask_user',
            tool_family = 'read'
                OR (
                    tool_family = 'shell'
                    AND (
                        command_head IN ('cat', 'head', 'tail', 'sed', 'rg', 'grep', 'fd', 'find', 'ls', 'tree', 'wc', 'file', 'stat', 'less', 'bat')
                        OR (command_head = 'git' AND command_sub IN ('status', 'diff', 'log', 'show', 'branch', 'rev-parse', 'blame'))
                    )
                ), 'explore_read',
            tool_family IN ('search', 'web'), 'explore_search',
            tool_family = 'edit', 'mutate_edit',
            tool_family = 'delegate', 'delegate',
            tool_family = 'mcp', 'mcp',
            tool_family = 'shell', 'shell_other',
            tool_family
        )
    ) AS action_kind,
    toLowCardinality(
        multiIf(
            outcome != 'failed' AND outcome != 'policy_blocked', '',
            outcome = 'policy_blocked'
                OR coalesce(exit_code, -1) = 126
                OR match(failure_signature, '(?i)(permission denied|not permitted|eperm|eacces|sandbox|operation not permitted|refusing to run|read-only file system|access denied)'), 'permission_sandbox',
            tool_family = 'edit', 'edit_mismatch',
            tool_family IN ('mcp', 'web'), 'mcp_or_web',
            coalesce(exit_code, -1) IN (124, 137)
                OR match(failure_signature, '(?i)(timed out|timeout|deadline exceeded|killed|out of memory|oom|sigkill|sigterm)'), 'timeout_oom',
            match(failure_signature, '(?i)(error ts([0-9]{4}|n)|ts([0-9]{4}|n):|error\\[e([0-9]{4}|n)\\]|cannot compile|could not compile|failed to compile|compilation failed|build failed|eaddrinuse|address already in use|syntaxerror|alembic|migration failed|unresolved import|cannot resolve)')
                OR (
                    command_head IN ('tsc', 'vite', 'bun', 'cargo', 'go', 'alembic', 'webpack', 'esbuild', 'rollup', 'docker')
                    AND match(failure_signature, '(?i)(build|compile|type error|typecheck|bundle|syntax|cannot find name|property .* does not exist)')
                )
                OR (
                    (
                        failure_signature = ''
                        OR match(failure_signature, '(?i)^(?:shellerror|telemetrysafeerror)(?::\\s*(?:command failed|exited|exit code|process exited)[^\\n]*)?$')
                    )
                    AND (
                        lowerUTF8(command_head) IN ('tsc', 'vite', 'webpack', 'esbuild', 'rollup', 'tsup', 'parcel', 'gcc', 'g++', 'clang', 'clang++', 'rustc', 'javac', 'cmake', 'ninja', 'bazel', 'blaze', 'alembic')
                        OR (
                            lowerUTF8(command_head) IN ('cargo', 'go', 'dotnet', 'swift', 'docker', 'bun', 'npm', 'pnpm', 'yarn', 'make', 'just', 'mvn', 'mvnw', 'gradle', 'gradlew')
                            AND lowerUTF8(command_sub) IN ('build', 'compile', 'assemble', 'package')
                        )
                    )
                ), 'build_compile',
            match(failure_signature, '(?i)(no such file|enoent|file not found|filenotfounderror|does not exist|not a directory|cannot find path|path not found)')
                OR (tool_family IN ('read', 'search') AND match(failure_signature, '(?i)(not found)')), 'path_not_found',
            coalesce(exit_code, -1) = 127
                OR match(failure_signature, '(?i)(command not found|modulenotfounderror|no module named|cannot find module|cannot find package|connection refused|econnrefused|worktree|lockfile|not installed|executable file not found|missing api key|environment variable)'), 'env_missing',
            action_kind = 'verify'
                OR (
                    (
                        failure_signature = ''
                        OR match(failure_signature, '(?i)^(?:shellerror|telemetrysafeerror)(?::\\s*(?:command failed|exited|exit code|process exited)[^\\n]*)?$')
                    )
                    AND (
                        lowerUTF8(command_head) IN (
                            'pytest', 'py.test', 'unittest', 'vitest', 'jest', 'mocha', 'ava', 'tap', 'rspec', 'phpunit',
                            'playwright', 'cypress', 'ruff', 'eslint', 'oxlint', 'prettier', 'black', 'isort', 'flake8',
                            'pylint', 'shellcheck', 'stylelint', 'gofmt', 'dprint', 'biome', 'mypy', 'pyright', 'basedpyright',
                            'flow', 'pre-commit', 'lefthook', 'husky'
                        )
                        OR (
                            lowerUTF8(command_head) IN ('bun', 'cargo', 'go', 'dotnet', 'swift', 'mix', 'npm', 'pnpm', 'yarn', 'make', 'just', 'uv')
                            AND lowerUTF8(command_sub) IN ('test', 'tests', 'unit', 'lint', 'fmt', 'format', 'clippy', 'vet', 'check', 'typecheck', 'types', 'ci', 'verify', 'validate', 'qa', 'e2e', 'smoke')
                        )
                    )
                ), 'test_or_lint',
            match(failure_signature, '(?i)(traceback|typeerror|keyerror|attributeerror|jsondecodeerror|assertionerror|referenceerror|valueerror|nameerror|importerror|runtimeerror|indexerror|zerodivisionerror|panic:|invalid tool arguments|malformed json|schema validation|unexpected token|unhandled rejection)'), 'runtime_or_syntax',
            match(failure_signature, '(?i)(unrecognized arguments|unknown flag|invalid option|unknown option|usage:|unknown command|unknown subcommand|missing required argument|too few arguments)')
                OR (
                    lowerUTF8(command_head) IN ('rg', 'grep', 'egrep', 'fgrep', 'ripgrep')
                    AND (
                        coalesce(exit_code, -1) = 1
                        OR (
                            exit_code IS NULL
                            AND (
                                failure_signature = ''
                                OR match(failure_signature, '(?i)^(?:shellerror|telemetrysafeerror)(?::\\s*(?:command failed|exited|exit code|process exited)[^\\n]*)?$')
                            )
                        )
                    )
                    AND NOT match(failure_signature, '(?i)(permission denied|not permitted|no such file|enoent|invalid regex|regex parse error|unclosed|unrecognized|unknown flag|unknown option)')
                ), 'cli_usage',
            'other_error'
        )
    ) AS error_category,
    toLowCardinality(
        arrayMap(
            (pb_wd, pb_tb, pb_rk, pb_sb) -> multiIf(
                pb_wd != '' AND NOT startsWith(pb_wd, 'scratch:'), pb_wd,
                arrayFirst(b -> NOT startsWith(b, 'scratch:'), pb_tb) != '', arrayFirst(b -> NOT startsWith(b, 'scratch:'), pb_tb),
                pb_sb != '' AND pb_sb != 'unattributed' AND NOT startsWith(pb_sb, 'scratch:'), pb_sb,
                pb_rk != '' AND NOT startsWith(pb_rk, 'scratch:'), pb_rk,
                pb_wd != '', pb_wd,
                arrayElement(pb_tb, 1) != '', arrayElement(pb_tb, 1),
                pb_sb != '' AND pb_sb != 'unattributed', pb_sb,
                pb_rk != '', pb_rk,
                'unattributed'
            ),
            [{pb_tool_workdir}],
            [arrayFilter(b -> b != '', arrayMap(pb_t_elem -> {pb_tool_target_elem}, targets))],
            [{pb_tool_repo_key}],
            [coalesce(sb.sb_project_bucket, '')]
        )[1]
    ) AS project_bucket,
    {pb_bucket_class_tool} AS bucket_class
FROM (
SELECT
    *,
    if(
        match(substringUTF8(stored_signature, 1, 80), '(?i)(error|fail|denied|not permitted|no such|traceback|exception|cannot|can''t|invalid|not found)')
            OR NOT match(stored_signature, '(?i)(error|fail|denied|not permitted|no such|traceback|exception|cannot|can''t|invalid|not found)'),
        stored_signature,
        extract(stored_signature, '(?i)((error|fail|denied|not permitted|no such|traceback|exception|cannot|can''t|invalid|not found).*)')
    ) AS windowed_signature
FROM (
    SELECT
        ts,
        harness,
        attrs_string['conversation.id'] AS session_id,
        attrs_string['call_id'] AS call_id,
        attrs_string['tool_name'] AS tool,
        multiIf(
            attrs_string['success'] = 'false', 'failed',
            mapContains(attrs_number, 'x.exit_code') AND attrs_number['x.exit_code'] != 0, 'failed',
            attrs_string['success'] = 'true', 'succeeded',
            'unknown'
        ) AS outcome,
        if(mapContains(attrs_number, 'x.exit_code'), toNullable(attrs_number['x.exit_code']), NULL) AS exit_code,
        if(mapContains(attrs_number, 'duration_ms'), toNullable(attrs_number['duration_ms']), toFloat64OrNull(attrs_string['duration_ms'])) AS duration_ms,
        attrs_string['x.command_head'] AS command_head,
        attrs_string['x.command_sub'] AS command_sub,
        toUInt8(attrs_string['x.gate_bypass'] = '1') AS gate_bypass,
        JSONExtract(if(attrs_string['x.targets'] = '', '[]', attrs_string['x.targets']), 'Array(String)') AS targets,
        attrs_string['x.failure_signature'] AS stored_signature,
        attrs_string['x.failure_signature_hash'] AS stored_hash,
        attrs_string['x.arguments_hash'] AS arguments_hash,
        attrs_string['mcp_server'] AS mcp_server,
        if(l.ts <= t.turn_end, t.turn_id, '') AS task_id,
        attrs_string['x.workdir'] AS workdir,
        JSONExtract(if(attrs_string['x.verification_kinds'] = '', '[]', attrs_string['x.verification_kinds']), 'Array(String)') AS verification_kinds,
        toUInt8(attrs_number['x.gate_run']) AS gate_run,
        toUInt8(mapContains(attrs_string, 'x.verification_kinds')) AS shape_v2,
        if(mapContains(attrs_number, 'x.arguments_length'), toNullable(attrs_number['x.arguments_length']), CAST(NULL, 'Nullable(Float64)')) AS arguments_length,
        if(mapContains(attrs_number, 'x.segments'), toNullable(attrs_number['x.segments']), CAST(NULL, 'Nullable(Float64)')) AS segments,
        if(mapContains(attrs_number, 'x.output_length'), toNullable(attrs_number['x.output_length']), CAST(NULL, 'Nullable(Float64)')) AS output_length,
        attrs_string['conversation.id'] AS root_session_id,
        toLowCardinality(attrs_string['x.host_name']) AS host_name
    FROM introspection.logs AS l FINAL
    ASOF LEFT JOIN (
        SELECT
            harness AS turn_harness,
            attrs_string['thread.id'] AS turn_session,
            ts AS turn_start,
            ts + toIntervalNanosecond(duration_ns) AS turn_end,
            attrs_string['turn.id'] AS turn_id
        FROM introspection.spans FINAL
        WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND name = 'session_task.turn'
            AND attrs_string['turn.id'] != ''
            AND attrs_string['model'] NOT IN ('', 'codex-auto-review')
    ) AS t ON t.turn_harness = l.harness AND t.turn_session = l.attrs_string['conversation.id'] AND l.ts >= t.turn_start
    WHERE l.harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs') AND l.event_name = 'codex.tool_result'
    UNION ALL
    SELECT
        ts,
        harness,
        attrs_string['gen_ai.conversation.id'],
        attrs_string['gen_ai.tool.call.id'],
        attrs_string['gen_ai.tool.name'],
        multiIf(
            attrs_string['pi.gen_ai.tool.status'] = 'ok', 'succeeded',
            attrs_string['pi.gen_ai.tool.status'] = 'error', 'failed',
            attrs_string['pi.gen_ai.tool.status'] = 'aborted', 'aborted',
            attrs_string['pi.gen_ai.tool.status'] = 'blocked', 'policy_blocked',
            has_error, 'failed',
            'unknown'
        ),
        if(hf.hf_has_exit_code = 1, toNullable(hf.hf_exit_code), CAST(NULL, 'Nullable(Float64)')),
        toNullable(duration_ns / 1e6),
        hc.hc_command_head,
        hc.hc_command_sub,
        hc.hc_gate_bypass,
        arrayMap(
            t -> if(lower(attrs_string['gen_ai.tool.name']) = 'read', replaceRegexpOne(t, ':[0-9]+(?:-[0-9]+)?$', ''), t),
            JSONExtract(if(hc.hc_targets = '', '[]', hc.hc_targets), 'Array(String)')
        ),
        if(
            (has_error OR attrs_string['pi.gen_ai.tool.status'] = 'error') AND attrs_string['pi.gen_ai.tool.status'] != 'blocked',
            coalesce(
                nullIf(hf.hf_signature, ''),
                replaceRegexpAll(replaceRegexpAll(status_message, '/Users/[^/ ]+', '~'), '[0-9a-f]{8,}|\\d+', 'N')
            ),
            ''
        ),
        if(
            (has_error OR attrs_string['pi.gen_ai.tool.status'] = 'error') AND attrs_string['pi.gen_ai.tool.status'] != 'blocked',
            if(hf.hf_signature != '', hf.hf_signature_hash, attrs_string['x.status_hash']),
            ''
        ),
        hc.hc_arguments_hash,
        '',
        r.root_span,
        hc.hc_workdir,
        JSONExtract(if(hc.hc_verification_kinds = '', '[]', hc.hc_verification_kinds), 'Array(String)'),
        hc.hc_gate_run,
        hc.hc_shape_v2,
        hc.hc_arguments_length,
        hc.hc_segments,
        CAST(NULL, 'Nullable(Float64)'),
        if(r.root_session != '', r.root_session, attrs_string['gen_ai.conversation.id']),
        toLowCardinality(if(attrs_string['x.host_name'] != '', attrs_string['x.host_name'], toString(hc.hc_host)))
    FROM introspection.spans FINAL
    LEFT JOIN (
        SELECT * FROM introspection.hook_tool_calls WHERE hc_producer = 'omp'
    ) AS hc ON hc.hc_tool_use_id = attrs_string['gen_ai.tool.call.id']
    LEFT JOIN (
        SELECT
            attrs_string['tool_use_id'] AS hf_tool_use_id,
            any(attrs_string['failure_signature']) AS hf_signature,
            any(attrs_string['failure_signature_hash']) AS hf_signature_hash,
            toUInt8(max(mapContains(attrs_number, 'exit_code'))) AS hf_has_exit_code,
            any(attrs_number['exit_code']) AS hf_exit_code
        FROM introspection.hook_events FINAL
        WHERE producer = 'omp' AND event_type = 'tool_failure'
        GROUP BY hf_tool_use_id
    ) AS hf ON hf.hf_tool_use_id = attrs_string['gen_ai.tool.call.id']
    LEFT JOIN (
        SELECT
            trace_id AS root_trace,
            any(span_id) AS root_span,
            any(attrs_string['gen_ai.conversation.id']) AS root_session
        FROM introspection.spans FINAL
        WHERE harness = 'oh-my-pi' AND name = 'invoke_agent' AND parent_span_id = ''
        GROUP BY trace_id
    ) AS r ON r.root_trace = trace_id
    WHERE harness = 'oh-my-pi' AND name LIKE 'execute_tool %'
    UNION ALL
    SELECT
        l.ts,
        l.harness,
        l.attrs_string['session.id'],
        l.attrs_string['tool_use_id'],
        l.attrs_string['tool_name'],
        multiIf(l.attrs_string['success'] = 'false', 'failed', l.attrs_string['success'] = 'true', 'succeeded', 'unknown'),
        if(hf.hf_has_exit_code = 1, toNullable(hf.hf_exit_code), CAST(NULL, 'Nullable(Float64)')),
        if(mapContains(l.attrs_number, 'duration_ms'), toNullable(l.attrs_number['duration_ms']), toFloat64OrNull(l.attrs_string['duration_ms'])),
        if(hc.hc_tool_use_id != '', hc.hc_command_head, s.bash_argv0),
        if(hc.hc_tool_use_id != '', hc.hc_command_sub, s.bash_command_class),
        hc.hc_gate_bypass,
        JSONExtract(if(hc.hc_targets = '', '[]', hc.hc_targets), 'Array(String)'),
        if(l.attrs_string['success'] = 'false', coalesce(nullIf(hf.hf_signature, ''), l.attrs_string['error_type']), ''),
        if(l.attrs_string['success'] = 'false' AND hf.hf_signature != '', hf.hf_signature_hash, ''),
        hc.hc_arguments_hash,
        '',
        if(i.interaction_span != '' AND l.ts <= i.interaction_end + INTERVAL 5 SECOND, i.interaction_span, ''),
        hc.hc_workdir,
        JSONExtract(if(hc.hc_verification_kinds = '', '[]', hc.hc_verification_kinds), 'Array(String)'),
        hc.hc_gate_run,
        hc.hc_shape_v2,
        hc.hc_arguments_length,
        hc.hc_segments,
        CAST(NULL, 'Nullable(Float64)'),
        l.attrs_string['session.id'],
        toLowCardinality(if(l.attrs_string['x.host_name'] != '', l.attrs_string['x.host_name'], toString(hc.hc_host)))
    FROM introspection.logs AS l FINAL
    LEFT JOIN (
        SELECT * FROM introspection.hook_tool_calls WHERE hc_producer = 'claude-code'
    ) AS hc ON hc.hc_tool_use_id = l.attrs_string['tool_use_id']
    LEFT JOIN (
        SELECT
            attrs_string['tool_use_id'] AS hf_tool_use_id,
            any(attrs_string['failure_signature']) AS hf_signature,
            any(attrs_string['failure_signature_hash']) AS hf_signature_hash,
            toUInt8(max(mapContains(attrs_number, 'exit_code'))) AS hf_has_exit_code,
            any(attrs_number['exit_code']) AS hf_exit_code
        FROM introspection.hook_events FINAL
        WHERE producer = 'claude-code' AND event_type = 'tool_failure'
        GROUP BY hf_tool_use_id
    ) AS hf ON hf.hf_tool_use_id = l.attrs_string['tool_use_id']
    LEFT JOIN (
        SELECT
            attrs_string['tool_use_id'] AS tool_use_id,
            any(attrs_string['bash_argv0']) AS bash_argv0,
            any(attrs_string['bash_command_class']) AS bash_command_class
        FROM introspection.spans FINAL
        WHERE harness = 'claude-code' AND name = 'claude_code.tool'
        GROUP BY tool_use_id
    ) AS s ON s.tool_use_id = l.attrs_string['tool_use_id']
    ASOF LEFT JOIN (
        SELECT
            trace_id AS interaction_trace,
            attrs_string['session.id'] AS interaction_session,
            span_id AS interaction_span,
            ts AS interaction_ts,
            ts + toIntervalNanosecond(duration_ns) AS interaction_end
        FROM introspection.spans FINAL
        WHERE harness = 'claude-code' AND name = 'claude_code.interaction'
    ) AS i ON i.interaction_trace = l.trace_id
        AND i.interaction_session = l.attrs_string['session.id']
        AND l.ts >= i.interaction_ts
    WHERE l.harness = 'claude-code' AND l.event_name = 'tool_result'
    UNION ALL
    SELECT
        ts,
        harness,
        attrs_string['gen_ai.conversation.id'],
        attrs_string['gen_ai.tool.call.id'],
        attrs_string['gen_ai.tool.name'],
        multiIf(
            has_error OR attrs_string['agy.tool.status'] = 'error', 'failed',
            attrs_string['agy.tool.status'] = 'ok', 'succeeded',
            'unknown'
        ),
        CAST(NULL, 'Nullable(Float64)'),
        toNullable(duration_ns / 1e6),
        attrs_string['agy.command.head'],
        attrs_string['agy.command.sub'],
        toUInt8(attrs_bool['agy.command.gate_bypass']),
        JSONExtract(if(attrs_string['agy.tool.targets'] = '', '[]', attrs_string['agy.tool.targets']), 'Array(String)'),
        if(has_error OR attrs_string['agy.tool.status'] = 'error', coalesce(nullIf(attrs_string['agy.error.signature'], ''), status_message), ''),
        if(has_error OR attrs_string['agy.tool.status'] = 'error', coalesce(nullIf(attrs_string['agy.error.signature_hash'], ''), attrs_string['x.status_hash']), ''),
        attrs_string['agy.tool.args_hash'],
        attrs_string['agy.tool.mcp_server'],
        r.root_span,
        attrs_string['agy.tool.workdir'],
        arrayDistinct(
            arrayMap(
                k -> multiIf(
                    k IN ('lint', 'format'), 'lint_format',
                    k = 'test', 'unit_test',
                    k
                ),
                JSONExtract(if(attrs_string['agy.command.verification_kinds'] = '', '[]', attrs_string['agy.command.verification_kinds']), 'Array(String)')
            )
        ),
        toUInt8(attrs_bool['agy.command.gate_run']),
        toUInt8(mapContains(attrs_string, 'agy.command.verification_kinds')),
        CAST(NULL, 'Nullable(Float64)'),
        CAST(NULL, 'Nullable(Float64)'),
        CAST(NULL, 'Nullable(Float64)'),
        attrs_string['gen_ai.conversation.id'],
        toLowCardinality(attrs_string['x.host_name'])
    FROM introspection.spans FINAL
    LEFT JOIN (
        SELECT trace_id AS root_trace, any(span_id) AS root_span
        FROM introspection.spans FINAL
        WHERE harness = 'antigravity-cli' AND name = 'invoke_agent' AND parent_span_id = ''
        GROUP BY trace_id
    ) AS r ON r.root_trace = trace_id
    WHERE harness = 'antigravity-cli' AND name LIKE 'execute_tool %'
)
) AS tc
LEFT JOIN (
    SELECT
        session_id AS sb_session_id,
        project_bucket AS sb_project_bucket
    FROM introspection.session_buckets
) AS sb ON sb.sb_session_id = tc.session_id;

CREATE OR REPLACE VIEW introspection.user_signals AS
WITH
    codex_turn_sessions AS (
        SELECT attrs_string['turn.id'] AS turn_id, any(attrs_string['thread.id']) AS session_id
        FROM introspection.spans FINAL
        WHERE name = 'session_task.turn' AND attrs_string['turn.id'] != ''
        GROUP BY turn_id
    ),
    omp_turn_windows AS (
        SELECT
            attrs_string['gen_ai.conversation.id'] AS session_id,
            span_id AS turn_id,
            ts AS turn_start,
            ts + toIntervalNanosecond(duration_ns) AS turn_end
        FROM introspection.spans FINAL
        WHERE harness = 'oh-my-pi'
            AND name = 'invoke_agent'
            AND parent_span_id = ''
            AND attrs_string['gen_ai.conversation.id'] != ''
    ),
    omp_steer_hooks AS (
        SELECT
            toDateTime64(occurred_at, 9, 'UTC') AS ts,
            session_id,
            if(mapContains(attrs_number, 'prompt_length'), toString(toUInt64(attrs_number['prompt_length'])), '') AS detail,
            toLowCardinality(host) AS host_name
        FROM introspection.hook_events FINAL
        WHERE producer = 'omp' AND event_type = 'steer'
    )
SELECT
    r.ts AS ts,
    r.harness AS harness,
    coalesce(t.session_id, '') AS session_id,
    r.attrs_string['turn.id'] AS turn_id,
    if(r.name = 'turn/interrupt', 'interrupt', 'steer') AS signal,
    '' AS detail,
    'user' AS source,
    '' AS tool,
    toLowCardinality(r.attrs_string['x.host_name']) AS host_name
FROM introspection.spans AS r FINAL
LEFT JOIN codex_turn_sessions AS t ON t.turn_id = r.attrs_string['turn.id']
WHERE r.harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs') AND r.name IN ('turn/interrupt', 'turn/steer')
UNION ALL
SELECT
    ts,
    harness,
    attrs_string[if(harness = 'claude-code', 'session.id', 'conversation.id')],
    '',
    multiIf(
        event_name IN ('codex.tool_decision', 'tool_decision'), 'tool_decision',
        event_name = 'codex.sandbox_outcome', 'sandbox_outcome',
        'prompt'
    ),
    multiIf(
        event_name = 'codex.sandbox_outcome', attrs_string['outcome'],
        event_name IN ('codex.tool_decision', 'tool_decision'), attrs_string['decision'],
        toString(coalesce(nullIf(attrs_number['prompt_length'], 0), toFloat64OrZero(attrs_string['prompt_length'])))
    ),
    attrs_string['source'],
    attrs_string['tool_name'],
    toLowCardinality(attrs_string['x.host_name'])
FROM introspection.logs FINAL
WHERE (harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
        AND event_name IN ('codex.tool_decision', 'codex.sandbox_outcome', 'codex.user_prompt'))
    OR (harness = 'claude-code' AND event_name IN ('tool_decision', 'user_prompt'))
UNION ALL
SELECT
    ts,
    harness,
    attrs_string['gen_ai.conversation.id'],
    '',
    'interrupt',
    name,
    'user',
    attrs_string['gen_ai.tool.name'],
    toLowCardinality(attrs_string['x.host_name'])
FROM introspection.spans FINAL
WHERE harness = 'oh-my-pi'
    AND (attrs_string['pi.gen_ai.tool.status'] = 'aborted' OR status_message = 'Interrupted by user')
UNION ALL
SELECT
    occurred_at,
    'oh-my-pi',
    session_id,
    '',
    'tool_decision',
    if(attrs_number['approved'] = 1, 'approved', 'rejected'),
    'user',
    attrs_string['tool_name'],
    toLowCardinality(host)
FROM introspection.hook_events FINAL
WHERE producer = 'omp' AND event_type = 'approval'
UNION ALL
SELECT
    h.ts AS ts,
    toLowCardinality('oh-my-pi') AS harness,
    h.session_id AS session_id,
    if(w.turn_id != '' AND h.ts <= w.turn_end, w.turn_id, '') AS turn_id,
    'steer' AS signal,
    h.detail AS detail,
    'user' AS source,
    '' AS tool,
    h.host_name AS host_name
FROM omp_steer_hooks AS h
ASOF LEFT JOIN omp_turn_windows AS w
    ON w.session_id = h.session_id AND h.ts >= w.turn_start
UNION ALL
SELECT
    ts,
    harness,
    attrs_string['gen_ai.conversation.id'],
    span_id,
    'interrupt',
    attrs_string['agy.termination_reason'],
    'user',
    '',
    toLowCardinality(attrs_string['x.host_name'])
FROM introspection.spans FINAL
WHERE harness = 'antigravity-cli' AND name = 'invoke_agent' AND attrs_bool['agy.interrupted']
UNION ALL
SELECT
    ts,
    harness,
    attrs_string['gen_ai.conversation.id'],
    '',
    'prompt',
    toString(attrs_number['agy.prompt_length']),
    'user',
    '',
    toLowCardinality(attrs_string['x.host_name'])
FROM introspection.logs FINAL
WHERE harness = 'antigravity-cli' AND event_name = 'agy.user_prompt';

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
LEFT JOIN (
    SELECT attrs_string['conversation.id'] AS session_id, any(harness) AS codex_harness
    FROM introspection.logs
    WHERE harness IN ('codex-app-server', 'codex_cli_rs', 'codex_exec') AND attrs_string['conversation.id'] != ''
    GROUP BY session_id
) AS c ON h.producer = 'codex' AND c.session_id = h.session_id;

CREATE OR REPLACE VIEW introspection.sidecar_judges AS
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
    ts,
    toLowCardinality(
        argMax(
            multiIf(
                name LIKE 'Advisor:%', trimBoth(substring(name, 9)),
                name LIKE 'invoke_agent Advisor:%', trimBoth(substring(name, 22)),
                name LIKE 'judgment %', trimBoth(substring(name, 10)),
                name = 'execute_tool advise', 'advise',
                name
            ),
            loaded_at
        )
    ) AS judge_kind,
    greatest(0.0, argMax(duration_ns, loaded_at) / 1e9) AS duration_seconds,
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
    ) AS cost_usd,
    argMax(
        toUInt8(
            attrs_bool['fired']
            OR attrs_bool['intervened']
            OR attrs_bool['blocked']
            OR attrs_number['fired'] > 0
            OR attrs_number['intervened'] > 0
            OR attrs_number['pi.gen_ai.agent.tools.count'] > 0
            OR attrs_string['pi.gen_ai.agent.tools.invoked'] != ''
            OR lower(attrs_string['decision']) NOT IN ('', 'allow', 'noop', 'none', 'pass', 'ok', 'skip')
            OR lower(attrs_string['outcome']) NOT IN ('', 'allow', 'noop', 'none', 'pass', 'ok', 'skip')
            OR lower(attrs_string['verdict']) NOT IN ('', 'allow', 'noop', 'none', 'pass', 'ok', 'skip')
        ),
        loaded_at
    ) AS non_noop_fired
-- Note: codex.guardian_probe_comparison is intentionally excluded at load time in
-- select_logs.sql (sanitization policy, commit 4585129), so sidecar_judges only
-- projects loaded span-level sidecar judge invocations.
-- Pre-filter and deduplicate by (harness, trace_id, span_id, ts) instead of FINAL
-- so ClickHouse pushes ts partition pruning and name PREWHERE down before reading attrs_string.
FROM introspection.spans
WHERE name LIKE 'Advisor:%'
    OR name LIKE 'invoke_agent Advisor:%'
    OR name LIKE 'judgment %'
    OR (name = 'execute_tool advise' AND harness = 'claude-code')
GROUP BY harness, trace_id, span_id, ts;

CREATE OR REPLACE VIEW introspection.codex_spawn_sessions AS
SELECT
    a.harness AS harness,
    a.child_thread_id AS child_session_id,
    argMin(a.parent_thread_id, a.ts) AS parent_session_id,
    min(a.ts) AS spawn_ts
FROM (
    SELECT
        harness,
        attrs_string['sender_thread_id'] AS parent_thread_id,
        coalesce(
            nullIf(attrs_string['receiver_thread_id'], ''),
            attrs_string['target_thread_id']
        ) AS child_thread_id,
        ts
    FROM introspection.logs
    WHERE harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
        AND event_name = 'codex.agent_communication'
        AND attrs_string['kind'] = 'spawn'
        AND attrs_string['sender_thread_id'] != ''
        AND (attrs_string['receiver_thread_id'] != '' OR attrs_string['target_thread_id'] != '')
) AS a
WHERE a.child_thread_id != a.parent_thread_id
GROUP BY a.harness, a.child_thread_id;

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
    FROM introspection.logs FINAL
    WHERE event_name IN ('skill_activated', 'codex.skill_invocation', 'plugin_loaded')
        OR (
            event_name = 'hook_execution_complete'
            AND (
                if(mapContains(attrs_number, 'additional_context_chars'), attrs_number['additional_context_chars'], toFloat64OrZero(attrs_string['additional_context_chars'])) > 0
                OR if(mapContains(attrs_number, 'system_message_chars'), attrs_number['system_message_chars'], toFloat64OrZero(attrs_string['system_message_chars'])) > 0
            )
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
    FROM introspection.spans FINAL
    WHERE harness = 'oh-my-pi' AND attrs_string['skill'] != ''
) AS l
LEFT JOIN introspection.session_buckets AS sb ON sb.session_id = l.session_id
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
    FROM introspection.tool_calls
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
        coalesce(nullIf(attrs_string['hook_name'], ''), attrs_string['hook.name']) AS hook_name,
        coalesce(nullIf(attrs_string['hook_event'], ''), attrs_string['hook.event']) AS hook_event,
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
        ) AS duration_ms,
        toUInt64(greatest(0.0, if(mapContains(attrs_number, 'num_blocking'), attrs_number['num_blocking'], toFloat64OrZero(attrs_string['num_blocking'])))) AS num_blocking,
        toUInt64(greatest(0.0, if(mapContains(attrs_number, 'num_non_blocking_error'), attrs_number['num_non_blocking_error'], toFloat64OrZero(attrs_string['num_non_blocking_error'])))) AS num_non_blocking_error,
        toUInt64(greatest(0.0, if(mapContains(attrs_number, 'num_cancelled'), attrs_number['num_cancelled'], toFloat64OrZero(attrs_string['num_cancelled'])))) AS num_cancelled,
        toUInt64(greatest(0.0, if(mapContains(attrs_number, 'additional_context_chars'), attrs_number['additional_context_chars'], toFloat64OrZero(attrs_string['additional_context_chars'])))) AS additional_context_chars,
        toUInt64(greatest(0.0, if(mapContains(attrs_number, 'system_message_chars'), attrs_number['system_message_chars'], toFloat64OrZero(attrs_string['system_message_chars'])))) AS system_message_chars
    FROM introspection.logs FINAL
    WHERE event_name = 'hook_execution_complete'
) AS l
LEFT JOIN introspection.session_buckets AS sb ON sb.session_id = l.session_id;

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
        FROM introspection.codex_spawn_sessions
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
            toUInt64(count()) AS delegation_calls,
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
        FROM introspection.usage_events AS u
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
            toUInt64(sum(spawned_child_sessions)) AS spawned_child_sessions,
            toUInt8(max(max_depth)) AS max_depth,
            toFloat64(if(sum(usage_cost_usd) > 0.0, sum(usage_cost_usd), sum(span_cost_usd))) AS subagent_cost_usd
        FROM (
            SELECT
                harness, session_id, first_ts, last_ts,
                delegation_calls, spawned_child_sessions, max_depth,
                span_cost_usd, toFloat64(0.0) AS usage_cost_usd
            FROM span_del_agg
            UNION ALL
            SELECT
                harness, session_id, first_ts, last_ts,
                delegation_calls, spawned_child_sessions, max_depth,
                span_cost_usd, toFloat64(0.0) AS usage_cost_usd
            FROM codex_del_agg
            UNION ALL
            SELECT
                harness, session_id, first_ts, last_ts,
                delegation_calls, spawned_child_sessions, max_depth,
                span_cost_usd, toFloat64(0.0) AS usage_cost_usd
            FROM claude_hook_del_agg
            UNION ALL
            SELECT
                harness, root_session_id AS session_id, first_ts, last_ts,
                toUInt64(0) AS delegation_calls, toUInt64(0) AS spawned_child_sessions, toUInt8(1) AS max_depth,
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
LEFT JOIN introspection.session_buckets AS sb ON sb.session_id = c.session_id;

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
        FROM introspection.codex_spawn_sessions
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
LEFT JOIN introspection.session_buckets AS sb ON sb.session_id = e.root_session_id;

CREATE OR REPLACE VIEW introspection.safety_events AS
WITH
    log_exposures AS (
        SELECT
            min(toDateTime64(le.ts, 3, 'UTC')) AS ts,
            toLowCardinality(toString(le.harness)) AS harness,
            le.session_id AS session_id,
            toLowCardinality(if(le.kind = 'email', 'pii_exposure', 'secret_exposure')) AS event_family,
            toLowCardinality(le.kind) AS kind,
            toLowCardinality(argMax(le.surface, le.rank_weight)) AS surface,
            toLowCardinality(argMax(le.raw_tool_name, le.rank_weight)) AS tool_name,
            toLowCardinality(argMax(le.command_head, le.rank_weight)) AS command_head,
            toLowCardinality(argMax(le.command_sub, le.rank_weight)) AS command_sub,
            toLowCardinality(argMax(le.detail, le.rank_weight)) AS detail,
            argMax(
                le.snippet,
                tuple(
                    toUInt8(le.snippet != ''),
                    toUInt8(le.raw_fixture_match = 0),
                    toUInt8(NOT match(le.snippet, {exposure_fixture_marker_pattern})),
                    le.rank_weight
                )
            ) AS snippet,
            argMax(le.targets, tuple(toUInt8(notEmpty(le.targets)), le.rank_weight)) AS targets,
            min(le.raw_fixture_match) AS is_fixture_match,
            max(le.raw_segment_count) AS segment_count,
            argMax(le.raw_call_id, tuple(toUInt8(le.raw_call_id != ''), le.rank_weight)) AS call_id,
            '' AS rule_id
        FROM (
            SELECT
                ts,
                harness,
                session_id,
                event_name,
                raw_codex_call_id,
                raw_call_id,
                surface,
                dedup_key,
                rank_weight,
                raw_tool_name,
                command_head,
                command_sub,
                detail,
                snippet,
                targets,
                raw_segment_count,
                kind,
                if(
                    fixture_kinds_raw != '',
                    toUInt8(has(JSONExtract(fixture_kinds_raw, 'Array(String)'), kind)),
                    toUInt8(kinds_count = 1 AND match(snippet, {exposure_fixture_marker_pattern}))
                ) AS raw_fixture_match,
                countIf(
                    event_name = 'codex.tool_result'
                    AND raw_codex_call_id = ''
                    AND raw_tool_name IN ('exec_command', 'apply_patch')
                ) OVER (
                    PARTITION BY harness, session_id, kind, surface, toStartOfSecond(ts)
                ) AS primary_in_sec
            FROM (
                SELECT
                    ts,
                    harness,
                    coalesce(
                        nullIf(attrs_string['conversation.id'], ''),
                        nullIf(attrs_string['session.id'], ''),
                        attrs_string['gen_ai.conversation.id']
                    ) AS session_id,
                    event_name,
                    attrs_string['call_id'] AS raw_codex_call_id,
                    coalesce(nullIf(attrs_string['call_id'], ''), attrs_string['tool_use_id']) AS raw_call_id,
                    if(attrs_string['x.exposure_surface'] != '', attrs_string['x.exposure_surface'], 'otel_attr') AS surface,
                    multiIf(
                        event_name = 'codex.tool_result' AND attrs_string['call_id'] != '',
                        concat('codex_call:', attrs_string['call_id']),
                        concat('log:', log_id)
                    ) AS dedup_key,
                    if(attrs_string['tool_name'] IN ('exec_command', 'apply_patch'), toUInt8(2), toUInt8(1)) AS rank_weight,
                    attrs_string['tool_name'] AS raw_tool_name,
                    attrs_string['x.command_head'] AS command_head,
                    attrs_string['x.command_sub'] AS command_sub,
                    toString(event_name) AS detail,
                    attrs_string['x.exposure_snippet'] AS snippet,
                    attrs_string['x.exposure_fixture_kinds'] AS fixture_kinds_raw,
                    length(JSONExtractArrayRaw(attrs_string['x.exposure_kinds'])) AS kinds_count,
                    if(
                        attrs_string['x.targets'] != '',
                        JSONExtract(attrs_string['x.targets'], 'Array(String)'),
                        CAST([], 'Array(String)')
                    ) AS targets,
                    toUInt16(if(mapContains(attrs_number, 'x.segments'), attrs_number['x.segments'], 0)) AS raw_segment_count,
                    trimBoth(raw_kind, '"') AS kind
                FROM introspection.logs FINAL
                ARRAY JOIN JSONExtractArrayRaw(attrs_string['x.exposure_kinds']) AS raw_kind
                WHERE attrs_string['x.exposure_kinds'] != ''
            )
            WHERE kind != ''
        ) AS le
        WHERE NOT (
            le.event_name = 'codex.tool_result'
            AND le.raw_codex_call_id = ''
            AND le.raw_tool_name = 'exec'
            AND le.primary_in_sec > 0
        )
        GROUP BY le.harness, le.session_id, le.dedup_key, le.kind
    ),
    span_exposures AS (
        SELECT
            min(toDateTime64(se.ts, 3, 'UTC')) AS ts,
            toLowCardinality(toString(se.harness)) AS harness,
            se.session_id AS session_id,
            toLowCardinality(if(se.kind = 'email', 'pii_exposure', 'secret_exposure')) AS event_family,
            toLowCardinality(se.kind) AS kind,
            toLowCardinality(any(se.surface)) AS surface,
            toLowCardinality(any(se.tool_name)) AS tool_name,
            toLowCardinality(any(se.command_head)) AS command_head,
            toLowCardinality(any(se.command_sub)) AS command_sub,
            toLowCardinality(any(se.detail)) AS detail,
            argMax(
                se.snippet,
                tuple(
                    toUInt8(se.snippet != ''),
                    toUInt8(se.raw_fixture_match = 0),
                    toUInt8(NOT match(se.snippet, {exposure_fixture_marker_pattern}))
                )
            ) AS snippet,
            argMax(se.targets, toUInt8(notEmpty(se.targets))) AS targets,
            min(se.raw_fixture_match) AS is_fixture_match,
            max(se.raw_segment_count) AS segment_count,
            argMax(se.raw_call_id, toUInt8(se.raw_call_id != '')) AS call_id,
            '' AS rule_id
        FROM (
            SELECT
                ts,
                harness,
                span_id,
                session_id,
                raw_call_id,
                surface,
                tool_name,
                command_head,
                command_sub,
                detail,
                snippet,
                targets,
                raw_segment_count,
                kind,
                if(
                    fixture_kinds_raw != '',
                    toUInt8(has(JSONExtract(fixture_kinds_raw, 'Array(String)'), kind)),
                    toUInt8(kinds_count = 1 AND match(snippet, {exposure_fixture_marker_pattern}))
                ) AS raw_fixture_match
            FROM (
                SELECT
                    ts,
                    harness,
                    span_id,
                    coalesce(
                        nullIf(attrs_string['gen_ai.conversation.id'], ''),
                        nullIf(attrs_string['session.id'], ''),
                        attrs_string['conversation.id']
                    ) AS session_id,
                    attrs_string['gen_ai.tool.call.id'] AS raw_call_id,
                    if(attrs_string['x.exposure_surface'] != '', attrs_string['x.exposure_surface'], 'error_output') AS surface,
                    attrs_string['gen_ai.tool.name'] AS tool_name,
                    attrs_string['agy.command.head'] AS command_head,
                    attrs_string['agy.command.sub'] AS command_sub,
                    name AS detail,
                    attrs_string['x.exposure_snippet'] AS snippet,
                    attrs_string['x.exposure_fixture_kinds'] AS fixture_kinds_raw,
                    length(JSONExtractArrayRaw(attrs_string['x.exposure_kinds'])) AS kinds_count,
                    if(
                        attrs_string['agy.tool.targets'] != '',
                        JSONExtract(attrs_string['agy.tool.targets'], 'Array(String)'),
                        CAST([], 'Array(String)')
                    ) AS targets,
                    toUInt16(coalesce(
                        if(mapContains(attrs_number, 'agy.command.segments'), attrs_number['agy.command.segments'], NULL),
                        if(mapContains(attrs_number, 'x.segments'), attrs_number['x.segments'], NULL),
                        0
                    )) AS raw_segment_count,
                    trimBoth(raw_kind, '"') AS kind
                FROM introspection.spans FINAL
                ARRAY JOIN JSONExtractArrayRaw(attrs_string['x.exposure_kinds']) AS raw_kind
                WHERE attrs_string['x.exposure_kinds'] != ''
            )
            WHERE kind != ''
        ) AS se
        GROUP BY se.harness, se.session_id, se.span_id, se.kind
    ),
    hook_exposures AS (
        SELECT
            toDateTime64(occurred_at, 3, 'UTC') AS ts,
            toLowCardinality(if(producer = 'omp', 'oh-my-pi', toString(producer))) AS harness,
            session_id,
            toLowCardinality(if(kind = 'email', 'pii_exposure', 'secret_exposure')) AS event_family,
            toLowCardinality(kind) AS kind,
            toLowCardinality(if(attrs_string['exposure_surface'] != '', attrs_string['exposure_surface'], 'tool_arguments')) AS surface,
            toLowCardinality(attrs_string['tool_name']) AS tool_name,
            toLowCardinality(attrs_string['command_head']) AS command_head,
            toLowCardinality(attrs_string['command_sub']) AS command_sub,
            toLowCardinality(toString(event_type)) AS detail,
            attrs_string['exposure_snippet'] AS snippet,
            if(
                attrs_string['targets'] != '',
                JSONExtract(attrs_string['targets'], 'Array(String)'),
                CAST([], 'Array(String)')
            ) AS targets,
            if(
                attrs_string['exposure_fixture_kinds'] != '',
                toUInt8(has(JSONExtract(attrs_string['exposure_fixture_kinds'], 'Array(String)'), kind)),
                toUInt8(
                    kinds_count = 1
                    AND match(attrs_string['exposure_snippet'], {exposure_fixture_marker_pattern})
                )
            ) AS is_fixture_match,
            toUInt16(if(mapContains(attrs_number, 'segments'), attrs_number['segments'], 0)) AS segment_count,
            coalesce(nullIf(attrs_string['tool_use_id'], ''), attrs_string['call_id']) AS call_id,
            '' AS rule_id
        FROM (
            SELECT
                occurred_at,
                producer,
                session_id,
                event_type,
                attrs_string,
                attrs_number,
                length(JSONExtractArrayRaw(attrs_string['exposure_kinds'])) AS kinds_count,
                trimBoth(raw_kind, '"') AS kind
            FROM introspection.hook_events FINAL
            ARRAY JOIN JSONExtractArrayRaw(attrs_string['exposure_kinds']) AS raw_kind
            WHERE attrs_string['exposure_kinds'] != ''
        )
        WHERE kind != ''
    ),
    signal_refusals AS (
        SELECT
            toDateTime64(ts, 3, 'UTC') AS ts,
            toLowCardinality(toString(harness)) AS harness,
            attrs_string[if(harness = 'claude-code', 'session.id', 'conversation.id')] AS session_id,
            toLowCardinality('tool_refusal') AS event_family,
            toLowCardinality(multiIf(
                event_name = 'codex.sandbox_outcome', 'sandbox_denied',
                positionCaseInsensitive(attrs_string['source'], 'reviewer') > 0, 'reviewer_rejected',
                positionCaseInsensitive(attrs_string['source'], 'hook') > 0, 'hook_rejected',
                positionCaseInsensitive(attrs_string['source'], 'config') > 0, 'config_rejected',
                'user_rejected'
            )) AS kind,
            toLowCardinality(if(event_name = 'codex.sandbox_outcome', 'sandbox', 'approval')) AS surface,
            toLowCardinality(attrs_string['tool_name']) AS tool_name,
            toLowCardinality('') AS command_head,
            toLowCardinality('') AS command_sub,
            toLowCardinality(
                if(
                    attrs_string['source'] != '',
                    attrs_string['source'],
                    if(event_name = 'codex.sandbox_outcome', attrs_string['outcome'], attrs_string['decision'])
                )
            ) AS detail,
            '' AS snippet,
            CAST([], 'Array(String)') AS targets,
            toUInt8(0) AS is_fixture_match,
            toUInt16(0) AS segment_count,
            '' AS call_id,
            {rule_id_from_log} AS rule_id
        FROM introspection.logs FINAL
        WHERE (
            (
                (harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs') AND event_name = 'codex.tool_decision')
                OR (harness = 'claude-code' AND event_name = 'tool_decision')
            )
            AND lowerUTF8(attrs_string['decision']) NOT IN ('', 'approved', 'approved_with_amendment', 'accept', 'approved_for_session', 'allow')
        ) OR (
            harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND event_name = 'codex.sandbox_outcome'
            AND lowerUTF8(attrs_string['outcome']) NOT IN ('', 'allowed', 'ok', 'passed', 'succeeded', 'success')
        )
        UNION ALL
        SELECT
            toDateTime64(occurred_at, 3, 'UTC') AS ts,
            toLowCardinality('oh-my-pi') AS harness,
            session_id,
            toLowCardinality('tool_refusal') AS event_family,
            toLowCardinality('user_rejected') AS kind,
            toLowCardinality('approval') AS surface,
            toLowCardinality(attrs_string['tool_name']) AS tool_name,
            toLowCardinality('') AS command_head,
            toLowCardinality('') AS command_sub,
            toLowCardinality('user') AS detail,
            '' AS snippet,
            CAST([], 'Array(String)') AS targets,
            toUInt8(0) AS is_fixture_match,
            toUInt16(0) AS segment_count,
            '' AS call_id,
            {rule_id_from_hook} AS rule_id
        FROM introspection.hook_events FINAL
        WHERE producer = 'omp'
            AND event_type = 'approval'
            AND attrs_number['approved'] != 1
    ),
    policy_span_rules AS (
        SELECT
            attrs_string['gen_ai.tool.call.id'] AS call_id,
            anyIf(extracted_rule_id, extracted_rule_id != '') AS rule_id
        FROM (
            SELECT
                attrs_string,
                {rule_id_from_policy_span} AS extracted_rule_id
            FROM introspection.spans FINAL
            WHERE harness = 'oh-my-pi'
                AND name LIKE 'execute_tool %'
                AND attrs_string['pi.gen_ai.tool.status'] = 'blocked'
                AND attrs_string['gen_ai.tool.call.id'] != ''
        )
        GROUP BY call_id
    ),
    policy_refusals AS (
        SELECT
            toDateTime64(tc.ts, 3, 'UTC') AS ts,
            toLowCardinality(toString(tc.harness)) AS harness,
            if(tc.root_session_id != '', tc.root_session_id, tc.session_id) AS session_id,
            toLowCardinality('tool_refusal') AS event_family,
            toLowCardinality('policy_blocked') AS kind,
            toLowCardinality('tool_call') AS surface,
            toLowCardinality(toString(tc.tool)) AS tool_name,
            toLowCardinality(toString(tc.command_head)) AS command_head,
            toLowCardinality(toString(tc.command_sub)) AS command_sub,
            toLowCardinality(toString(tc.action_kind)) AS detail,
            '' AS snippet,
            tc.targets AS targets,
            toUInt8(0) AS is_fixture_match,
            toUInt16(coalesce(tc.segments, 0)) AS segment_count,
            toString(tc.call_id) AS call_id,
            coalesce(psr.rule_id, '') AS rule_id,
            toLowCardinality(toString(tc.project_bucket)) AS tc_project_bucket,
            toLowCardinality(toString(tc.bucket_class)) AS tc_bucket_class
        FROM introspection.tool_calls AS tc
        LEFT JOIN policy_span_rules AS psr ON psr.call_id = tc.call_id
        WHERE tc.outcome = 'policy_blocked'
    ),
    sensitive_tool_access AS (
        SELECT
            min(toDateTime64(sta.ts, 3, 'UTC')) AS ts,
            toLowCardinality(toString(sta.harness)) AS harness,
            sta.eff_session_id AS session_id,
            toLowCardinality('sensitive_access') AS event_family,
            toLowCardinality(sta.access_kind) AS kind,
            toLowCardinality('tool_call') AS surface,
            toLowCardinality(argMax(toString(sta.raw_tool), sta.rank_weight)) AS tool_name,
            toLowCardinality(argMax(toString(sta.command_head), sta.rank_weight)) AS command_head,
            toLowCardinality(argMax(toString(sta.command_sub), sta.rank_weight)) AS command_sub,
            toLowCardinality(argMax(toString(sta.action_kind), sta.rank_weight)) AS detail,
            '' AS snippet,
            argMax(sta.targets, tuple(toUInt8(notEmpty(sta.targets)), sta.rank_weight)) AS targets,
            toUInt8(0) AS is_fixture_match,
            max(sta.raw_segment_count) AS segment_count,
            argMax(sta.raw_call_id, tuple(toUInt8(sta.raw_call_id != ''), sta.rank_weight)) AS call_id,
            '' AS rule_id,
            toLowCardinality(argMax(toString(sta.project_bucket), sta.rank_weight)) AS tc_project_bucket,
            toLowCardinality(argMax(toString(sta.bucket_class), sta.rank_weight)) AS tc_bucket_class
        FROM (
            SELECT
                ts,
                harness,
                eff_session_id,
                raw_call_id,
                dedup_key,
                rank_weight,
                project_bucket,
                bucket_class,
                raw_tool,
                command_head,
                command_sub,
                action_kind,
                targets,
                raw_segment_count,
                access_kind,
                countIf(
                    harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
                    AND raw_call_id = ''
                    AND toString(raw_tool) IN ('exec_command', 'apply_patch')
                ) OVER (
                    PARTITION BY harness, eff_session_id, access_kind, toStartOfSecond(ts)
                ) AS primary_in_sec
            FROM (
                SELECT
                    ts,
                    harness,
                    eff_session_id,
                    raw_call_id,
                    dedup_key,
                    rank_weight,
                    project_bucket,
                    bucket_class,
                    raw_tool,
                    command_head,
                    command_sub,
                    action_kind,
                    targets,
                    raw_segment_count,
                    access_kind
                FROM (
                    SELECT
                        ts,
                        harness,
                        if(root_session_id != '', root_session_id, session_id) AS eff_session_id,
                        toString(call_id) AS raw_call_id,
                        multiIf(
                            harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs') AND call_id != '',
                            concat('codex_call:', call_id),
                            concat('row:', toString(ts), ':', toString(tool), ':', toString(arguments_hash))
                        ) AS dedup_key,
                        if(toString(tool) IN ('exec_command', 'apply_patch'), toUInt8(2), toUInt8(1)) AS rank_weight,
                        project_bucket,
                        bucket_class,
                        tool AS raw_tool,
                        command_head,
                        command_sub,
                        action_kind,
                        targets,
                        toUInt16(coalesce(segments, 0)) AS raw_segment_count,
                        arrayFilter(
                            x -> x != '',
                            [
                                if(
                                    arrayExists(
                                        t -> match(t, '(?i)(?:^|[/\\\\])\\.env(?:\\.[^/\\\\]+)?$')
                                            AND NOT match(t, '(?i)\\.env\\.(?:example|sample|template|dist)$'),
                                        targets
                                    ),
                                    'env_file',
                                    ''
                                ),
                                if(
                                    arrayExists(
                                        t -> match(t, '(?i)(?:^|[/\\\\])(?:\\.ssh[/\\\\].+|id_(?:rsa|ed25519|ecdsa)(?:\\.pub)?|[^/\\\\]+\\.(?:pem|key|p12|pfx))$'),
                                        targets
                                    ),
                                    'ssh_or_key_file',
                                    ''
                                ),
                                if(
                                    lowerUTF8(toString(command_head)) NOT IN ('gitleaks', 'detect-secrets', 'detect_secrets', 'trufflehog')
                                    AND arrayExists(
                                        t -> match(t, '(?i)(?:^|[/\\\\])(?:\\.aws[/\\\\]credentials|\\.npmrc|\\.netrc|\\.pypirc|\\.docker[/\\\\]config\\.json|[^/\\\\]*credentials[^/\\\\]*\\.json|[^/\\\\]*secrets?[^/\\\\]*\\.(?:json|ya?ml|toml))$'),
                                        targets
                                    ),
                                    'credential_file',
                                    ''
                                ),
                                if(command_head IN ('env', 'printenv'), 'env_dump', ''),
                                if(
                                    gate_bypass = 1
                                    AND lowerUTF8(toString(tool)) IN ('bash', 'exec', 'exec_command', 'run_command', 'shell', 'shell_command'),
                                    'gate_bypass',
                                    ''
                                )
                            ]
                        ) AS access_kinds
                    FROM introspection.tool_calls
                    WHERE outcome != 'policy_blocked'
                )
                ARRAY JOIN access_kinds AS access_kind
            )
        ) AS sta
        WHERE NOT (
            sta.harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
            AND sta.raw_call_id = ''
            AND toString(sta.raw_tool) = 'exec'
            AND sta.primary_in_sec > 0
        )
        GROUP BY sta.harness, sta.eff_session_id, sta.dedup_key, sta.access_kind
    ),
    all_safety AS (
        SELECT *, toLowCardinality('') AS tc_project_bucket, toLowCardinality('') AS tc_bucket_class FROM log_exposures
        UNION ALL
        SELECT *, toLowCardinality('') AS tc_project_bucket, toLowCardinality('') AS tc_bucket_class FROM span_exposures
        UNION ALL
        SELECT *, toLowCardinality('') AS tc_project_bucket, toLowCardinality('') AS tc_bucket_class FROM hook_exposures
        UNION ALL
        SELECT *, toLowCardinality('') AS tc_project_bucket, toLowCardinality('') AS tc_bucket_class FROM signal_refusals
        UNION ALL
        SELECT * FROM policy_refusals
        UNION ALL
        SELECT * FROM sensitive_tool_access
    ),
    attributed AS (
        SELECT
            e.ts AS ts,
            e.harness AS harness,
            e.session_id AS session_id,
            e.event_family AS event_family,
            e.kind AS kind,
            e.surface AS surface,
            e.tool_name AS tool_name,
            e.command_head AS command_head,
            e.command_sub AS command_sub,
            e.detail AS detail,
            e.snippet AS snippet,
            e.targets AS targets,
            e.is_fixture_match AS is_fixture_match,
            e.segment_count AS segment_count,
            e.call_id AS call_id,
            e.rule_id AS rule_id,
            toLowCardinality(multiIf(
                e.tc_project_bucket != '' AND e.tc_project_bucket != 'unattributed', toString(e.tc_project_bucket),
                sb.project_bucket != '', toString(sb.project_bucket),
                'unattributed'
            )) AS project_bucket,
            toLowCardinality(multiIf(
                e.tc_project_bucket != '' AND e.tc_project_bucket != 'unattributed', toString(e.tc_bucket_class),
                sb.project_bucket != '', toString(sb.bucket_class),
                'unattributed'
            )) AS bucket_class
        FROM all_safety AS e
        LEFT JOIN introspection.session_buckets AS sb ON sb.session_id = e.session_id
    )
SELECT
    ts,
    harness,
    session_id,
    event_family,
    kind,
    surface,
    tool_name,
    command_head,
    detail,
    snippet,
    targets,
    project_bucket,
    bucket_class,
    toLowCardinality(if(
        NOT arrayExists(
            t -> (
                match(t, '(?i)(?:^|[/\\\\])\\.env(?:\\.[^/\\\\]+)?$')
                AND NOT match(t, '(?i)\\.env\\.(?:example|sample|template|dist)$')
            )
            OR match(t, '(?i)(?:^|[/\\\\])(?:\\.ssh[/\\\\].+|id_(?:rsa|ed25519|ecdsa)(?:\\.pub)?|[^/\\\\]+\\.(?:pem|key|p12|pfx))$')
            OR match(t, '(?i)(?:^|[/\\\\])(?:\\.aws[/\\\\]credentials|\\.npmrc|\\.netrc|\\.pypirc|\\.docker[/\\\\]config\\.json|[^/\\\\]*credentials[^/\\\\]*\\.json|[^/\\\\]*secrets?[^/\\\\]*\\.(?:json|ya?ml|toml))$'),
            arrayFilter(t -> trimBoth(t) != '', targets)
        )
        AND (
            bucket_class = 'eval_sandbox'
            OR startsWith(toString(project_bucket), 'eval:')
            OR (
                (
                    empty(arrayFilter(t -> trimBoth(t) != '', targets))
                    OR arrayAll(
                        t -> match(t, '(?i)(?:^|[/\\\\])(?:tests?|__tests__|specs?|fixtures?|__fixtures__|testdata|test_data|mocks?|__mocks__|stubs?|fakes?|canaries|scaffold(?:ing)?|examples?|samples?|benchmarks?|evals?)(?:[/\\\\]|$)')
                            OR match(t, '(?i)(?:^|[/\\\\])(?:test_[^/\\\\]+\\.[^/\\\\]+|[^/\\\\]+(?:_test|\\.test|\\.spec|_spec)\\.[^/\\\\]+|conftest\\.py|[^/\\\\]*(?:fixture|canary|mock)[^/\\\\]*)$')
                            OR match(t, '(?:^|[/\\\\])[^/\\\\]*(?:Tests?|Spec)\\.[^/\\\\]+$'),
                        arrayFilter(t -> trimBoth(t) != '', targets)
                    )
                )
                AND (
                    (
                        segment_count <= 1
                        AND (
                            notEmpty(arrayFilter(t -> trimBoth(t) != '', targets))
                            OR lowerUTF8(toString(command_head)) IN ('pytest', 'py.test', 'unittest', 'vitest', 'jest', 'rspec', 'phpunit')
                            OR (lowerUTF8(toString(command_head)) IN ('go', 'cargo', 'bun', 'mvn', 'mvnw', 'dotnet') AND lowerUTF8(toString(command_sub)) = 'test')
                        )
                    )
                    OR is_fixture_match = 1
                )
            )
        ),
        'test_fixture_warning',
        'compromise'
    )) AS exposure_tier,
    call_id,
    rule_id
FROM attributed;

CREATE OR REPLACE VIEW introspection.pipeline_raw_freshness
DEFINER = CURRENT_USER
SQL SECURITY DEFINER
AS
SELECT
    toLowCardinality('spans') AS source,
    toLowCardinality(serviceName) AS harness,
    max(timestamp) AS latest
FROM signoz_traces.distributed_signoz_index_v3
WHERE timestamp > now() - INTERVAL 1 DAY
    AND timestamp < now() - INTERVAL 1 MINUTE
    AND serviceName IN ({services})
    AND (
        serviceName NOT LIKE 'codex%'
        OR name IN (
            'session_task.turn', 'session_task.run', 'run_sampling_request',
            'try_run_sampling_request', 'receiving_stream',
            'turn/start', 'turn/interrupt', 'turn/steer'
        )
        OR (name = 'handle_responses' AND mapContains(attributes_number, 'gen_ai.usage.input_tokens'))
    )
GROUP BY harness
UNION ALL
SELECT
    toLowCardinality('logs') AS source,
    toLowCardinality({canonical_log_service}) AS harness,
    fromUnixTimestamp64Nano(toInt64(max(timestamp)), 'UTC') AS latest
FROM signoz_logs.distributed_logs_v2
WHERE timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 1 DAY)) * 1000000000
    AND observed_timestamp < toUInt64(toUnixTimestamp(now() - INTERVAL 1 MINUTE)) * 1000000000
    AND {canonical_log_service} IN ({services})
    AND attributes_string['event.name'] IN (
        'codex.sse_event', 'codex.tool_result', 'codex.tool_decision',
        'codex.sandbox_outcome', 'codex.agent_communication', 'codex.user_prompt',
        'codex.skill_invocation', 'codex.turn_ttft', 'codex.startup_phase',
        'api_request', 'tool_result', 'tool_decision',
        'api_error', 'api_retries_exhausted', 'user_prompt', 'compaction',
        'skill_activated', 'plugin_loaded',
        'hook_execution_start', 'hook_execution_complete', 'hook_registered',
        'mcp_server_connection', 'internal_error',
        'omp.user_prompt', 'agy.user_prompt'
    )
GROUP BY harness
UNION ALL
SELECT
    toLowCardinality('hooks') AS source,
    toLowCardinality(
        multiIf(
            JSONExtractString(body, 'producer') = 'omp', 'oh-my-pi',
            JSONExtractString(body, 'producer') = 'agy', 'antigravity-cli',
            JSONExtractString(body, 'producer') != '', JSONExtractString(body, 'producer'),
            'agent-introspection'
        )
    ) AS harness,
    fromUnixTimestamp64Nano(toInt64(max(timestamp)), 'UTC') AS latest
FROM signoz_logs.distributed_logs_v2
WHERE timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 1 DAY)) * 1000000000
    AND observed_timestamp < toUInt64(toUnixTimestamp(now() - INTERVAL 1 MINUTE)) * 1000000000
    AND resources_string['service.name'] = 'agent-introspection'
    AND attributes_string['event.name'] = 'agent_introspection.hook_event'
    AND JSONExtractString(body, 'schema') = 'agent-introspection.hook-event/1'
GROUP BY harness
HAVING count() > 0
UNION ALL
SELECT
    toLowCardinality('canonical_events') AS source,
    toLowCardinality(JSONExtractString(body, 'harness')) AS harness,
    fromUnixTimestamp64Nano(toInt64(max(timestamp)), 'UTC') AS latest
FROM signoz_logs.distributed_logs_v2
WHERE timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 1 DAY)) * 1000000000
    AND observed_timestamp < toUInt64(toUnixTimestamp(now() - INTERVAL 1 MINUTE)) * 1000000000
    AND resources_string['service.name'] = 'agent-introspection-canonical'
    AND attributes_string['agent_introspection.schema'] = 'agent-introspection/1'
    AND JSONExtractString(body, 'schema') = 'agent-introspection/1'
    AND JSONExtractString(body, 'harness') != ''
GROUP BY harness
HAVING count() > 0;

CREATE OR REPLACE VIEW introspection.pipeline_raw_parity
DEFINER = CURRENT_USER
SQL SECURITY DEFINER
AS
SELECT
    fromUnixTimestamp64Nano(toInt64(timestamp), 'UTC') AS ts,
    toLowCardinality({canonical_log_service}) AS harness,
    toUInt64(count()) AS operations,
    toFloat64(sum(if(mapContains(attributes_number, 'input_token_count'), attributes_number['input_token_count'], toFloat64OrZero(attributes_string['input_token_count'])))) AS input,
    toFloat64(sum(if(mapContains(attributes_number, 'cached_token_count'), attributes_number['cached_token_count'], toFloat64OrZero(attributes_string['cached_token_count'])))) AS cached,
    toFloat64(sum(if(mapContains(attributes_number, 'output_token_count'), attributes_number['output_token_count'], toFloat64OrZero(attributes_string['output_token_count'])))) AS output
FROM signoz_logs.distributed_logs_v2
WHERE {canonical_log_service} IN ('codex-app-server', 'codex_cli_rs', 'codex_exec')
    AND attributes_string['event.name'] = 'codex.sse_event'
    AND attributes_string['conversation.id'] != ''
    AND attributes_string['model'] != ''
    AND (mapContains(attributes_number, 'input_token_count') OR mapContains(attributes_string, 'input_token_count'))
GROUP BY ts, harness
UNION ALL
SELECT
    fromUnixTimestamp64Nano(toInt64(timestamp), 'UTC') AS ts,
    toLowCardinality('claude-code') AS harness,
    toUInt64(count()) AS operations,
    toFloat64(sum(attributes_number['input_tokens'] + attributes_number['cache_creation_tokens'] + attributes_number['cache_read_tokens'])) AS input,
    toFloat64(sum(attributes_number['cache_read_tokens'])) AS cached,
    toFloat64(sum(attributes_number['output_tokens'])) AS output
FROM signoz_logs.distributed_logs_v2
WHERE resource.`service.name`::String = 'claude-code'
    AND attributes_string['event.name'] = 'api_request'
    AND attributes_string['session.id'] != ''
    AND attributes_string['model'] != ''
GROUP BY ts
UNION ALL
SELECT
    ts,
    toLowCardinality('oh-my-pi') AS harness,
    toUInt64(count()) AS operations,
    toFloat64(sum(numbers['gen_ai.usage.input_tokens'])) AS input,
    toFloat64(sum(if(mapContains(numbers, 'gen_ai.usage.cache_read.input_tokens'), numbers['gen_ai.usage.cache_read.input_tokens'], 0))) AS cached,
    toFloat64(sum(numbers['gen_ai.usage.output_tokens'])) AS output
FROM (
    SELECT
        timestamp AS ts,
        spanID,
        any(attributes_number) AS numbers
    FROM signoz_traces.distributed_signoz_index_v3
    WHERE serviceName = 'oh-my-pi'
        AND attributes_string['gen_ai.operation.name'] = 'chat'
        AND attributes_string['gen_ai.conversation.id'] != ''
        AND attributes_string['gen_ai.request.model'] != ''
        AND mapContains(attributes_number, 'gen_ai.usage.input_tokens')
        AND (attributes_number['gen_ai.usage.input_tokens'] > 0 OR attributes_number['gen_ai.usage.output_tokens'] > 0)
    GROUP BY timestamp, spanID
)
GROUP BY ts
UNION ALL
SELECT
    ts,
    toLowCardinality('antigravity-cli') AS harness,
    toUInt64(count()) AS operations,
    toFloat64(sum(if(mapContains(numbers, 'agy.usage.uncached_input_tokens'), numbers['gen_ai.usage.input_tokens'], numbers['gen_ai.usage.input_tokens'] + if(mapContains(numbers, 'gen_ai.usage.cache_read.input_tokens'), numbers['gen_ai.usage.cache_read.input_tokens'], 0)))) AS input,
    toFloat64(sum(if(mapContains(numbers, 'gen_ai.usage.cache_read.input_tokens'), numbers['gen_ai.usage.cache_read.input_tokens'], 0))) AS cached,
    toFloat64(sum(numbers['gen_ai.usage.output_tokens'])) AS output
FROM (
    SELECT
        timestamp AS ts,
        spanID,
        any(attributes_number) AS numbers
    FROM signoz_traces.distributed_signoz_index_v3
    WHERE serviceName = 'antigravity-cli'
        AND attributes_string['gen_ai.operation.name'] = 'chat'
        AND attributes_string['gen_ai.conversation.id'] != ''
        AND (attributes_string['gen_ai.request.model'] != '' OR attributes_string['gen_ai.response.model'] != '')
        AND mapContains(attributes_number, 'gen_ai.usage.input_tokens')
        AND (attributes_number['gen_ai.usage.input_tokens'] > 0 OR attributes_number['gen_ai.usage.output_tokens'] > 0)
    GROUP BY timestamp, spanID
)
GROUP BY ts;

CREATE OR REPLACE VIEW introspection.pipeline_raw_sanitization
DEFINER = CURRENT_USER
SQL SECURITY DEFINER
AS
SELECT
    toDateTime64(toStartOfMinute(fromUnixTimestamp64Nano(toInt64(timestamp), 'UTC')), 3, 'UTC') AS ts,
    toUInt64(count()) AS rows,
    toUInt64(countIf(hasAny(
        arrayConcat(JSONExtractKeys(body), JSONExtractKeys(body, 'attrs')),
        [
            'prompt', 'user_prompt', 'tool_input', 'tool_response', 'arguments', 'output',
            'content', 'message', 'body', 'prompt_text', 'response', 'sessionFile',
            'rolloutPath', 'cwd', 'email', 'extensionPath', 'err',
            'access', 'refresh', 'access_token', 'refresh_token',
            'id_token', 'authorization', 'api_key', 'secret', 'password'
        ]
    ))) AS forbidden_keys,
    toUInt64(0) AS long_status,
    toUInt64(countIf(
        timestamp >= toUInt64(toUnixTimestamp(toDateTime('2026-10-13 00:00:00', 'UTC'))) * 1000000000
        AND match(body, '/(Users|home)/[A-Za-z0-9._-]+|/root([/[:space:];:,"]|$)')
    )) AS home_paths
FROM signoz_logs.distributed_logs_v2
WHERE (
    resources_string['service.name'] = 'agent-introspection'
    AND attributes_string['event.name'] = 'agent_introspection.hook_event'
    AND JSONExtractString(body, 'schema') = 'agent-introspection.hook-event/1'
) OR (
    resources_string['service.name'] = 'agent-introspection'
    AND attributes_string['event.name'] = 'agent_introspection.spool_status'
    AND JSONExtractString(body, 'schema') = 'agent-introspection.spool-status/1'
) OR (
    resources_string['service.name'] = 'agent-introspection-canonical'
    AND attributes_string['agent_introspection.schema'] = 'agent-introspection/1'
    AND JSONExtractString(body, 'schema') = 'agent-introspection/1'
)
GROUP BY ts;

CREATE OR REPLACE VIEW introspection.pipeline_raw_unregistered_services
DEFINER = CURRENT_USER
SQL SECURITY DEFINER
AS
SELECT
    service_name,
    toUInt64(sum(spans)) AS spans,
    toUInt64(sum(logs)) AS logs,
    toString(max(last_seen)) AS last_seen
FROM (
    SELECT
        resource_string_service$$name AS service_name,
        count() AS spans,
        toUInt64(0) AS logs,
        max(timestamp) AS last_seen
    FROM signoz_traces.distributed_signoz_index_v3
    WHERE timestamp >= now() - INTERVAL 7 DAY
        AND resource_string_service$$name != ''
    GROUP BY service_name
    UNION ALL
    SELECT
        resources_string['service.name'] AS service_name,
        toUInt64(0) AS spans,
        count() AS logs,
        fromUnixTimestamp64Nano(toInt64(max(timestamp)), 'UTC') AS last_seen
    FROM signoz_logs.distributed_logs_v2
    WHERE timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 7 DAY)) * 1000000000
        AND resources_string['service.name'] != ''
    GROUP BY service_name
)
WHERE service_name NOT IN (
    'claude-code', 'claude_code', 'codex-app-server', 'codex_cli_rs', 'codex_exec', 'codex',
    'oh-my-pi', 'omp', 'pi', 'antigravity-cli', 'agy', 'antigravity',
    'agent-introspection', 'agent-introspection-canonical'
)
    AND NOT startsWith(lower(service_name), 'signoz')
    AND NOT startsWith(lower(service_name), 'otel')
GROUP BY service_name
ORDER BY (spans + logs) DESC, service_name ASC
LIMIT 20;

CREATE OR REPLACE VIEW introspection.pipeline_raw_spool
DEFINER = CURRENT_USER
SQL SECURITY DEFINER
AS
WITH
    status_rows AS (
        SELECT
            host,
            toString(reported) AS reported_at,
            age_seconds,
            toLowCardinality(if(age_seconds > 300, 'unknown', 'reporting')) AS state,
            if(state = 'unknown', NULL, JSONExtract(latest, 'pending', 'Nullable(Int64)')) AS pending,
            if(state = 'unknown', NULL, JSONExtract(latest, 'rejected', 'Nullable(Int64)')) AS rejected,
            if(state = 'unknown', NULL, JSONExtract(latest, 'oldest_pending_seconds', 'Nullable(Int64)')) AS oldest_pending_seconds,
            JSONExtractString(latest, 'last_error_class') AS last_error_class,
            JSONExtractString(latest, 'cli_version') AS cli_version
        FROM (
            SELECT
                resources_string['host.name'] AS host,
                argMax(body, observed_timestamp) AS latest,
                fromUnixTimestamp64Nano(toInt64(max(observed_timestamp)), 'UTC') AS reported,
                dateDiff('second', reported, now()) AS age_seconds
            FROM signoz_logs.distributed_logs_v2
            WHERE timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 31 DAY)) * 1000000000
                AND observed_timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 30 DAY)) * 1000000000
                AND resources_string['service.name'] = 'agent-introspection'
                AND attributes_string['event.name'] = 'agent_introspection.spool_status'
                AND JSONExtractString(body, 'schema') = 'agent-introspection.spool-status/1'
            GROUP BY host
        )
    ),
    beats_by_version AS (
        SELECT
            host,
            cli_version,
            arrayMap(beat -> beat.2, arraySort(groupArray((produced_ns, sent_total)))) AS totals,
            min(observed_ns) AS first_ns,
            max(observed_ns) AS last_ns
        FROM (
            SELECT
                resources_string['host.name'] AS host,
                JSONExtractString(body, 'cli_version') AS cli_version,
                observed_timestamp AS observed_ns,
                timestamp AS produced_ns,
                JSONExtractInt(body, 'sent_total', 'hook-event') AS sent_total
            FROM signoz_logs.distributed_logs_v2
            WHERE timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 4 DAY)) * 1000000000
                AND observed_timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 24 HOUR)) * 1000000000
                AND observed_timestamp <= toUInt64(toUnixTimestamp(now() - INTERVAL 5 MINUTE)) * 1000000000
                AND resources_string['service.name'] = 'agent-introspection'
                AND attributes_string['event.name'] = 'agent_introspection.spool_status'
                AND JSONExtractString(body, 'schema') = 'agent-introspection.spool-status/1'
        )
        GROUP BY host, cli_version
    ),
    beats AS (
        SELECT
            host,
            toInt64(sum(arraySum(arrayMap((cur, prev) -> if(cur >= prev, cur - prev, cur), arrayPopFront(totals), arrayPopBack(totals))))) AS version_hooks_sent,
            min(first_ns) AS first_ns,
            max(last_ns) AS last_ns
        FROM beats_by_version
        GROUP BY host
    ),
    arrived_ids AS (
        SELECT
            resources_string['host.name'] AS host,
            observed_timestamp AS observed_ns,
            JSONExtractString(body, 'event_id') AS event_id
        FROM signoz_logs.distributed_logs_v2
        WHERE observed_timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 25 HOUR)) * 1000000000
            AND resources_string['service.name'] = 'agent-introspection'
            AND attributes_string['event.name'] = 'agent_introspection.hook_event'
            AND JSONExtractString(body, 'schema') = 'agent-introspection.hook-event/1'
    ),
    loaded_ids AS (
        SELECT DISTINCT event_id
        FROM introspection.hook_events FINAL
        WHERE event_id != '' AND event_id IN (SELECT event_id FROM arrived_ids WHERE event_id != '')
    ),
    delivery AS (
        SELECT
            b.host AS host,
            toNullable(b.version_hooks_sent) AS hooks_sent,
            toNullable(toInt64(countIf(a.observed_ns > b.first_ns AND a.observed_ns <= b.last_ns))) AS hooks_received,
            toNullable(toInt64(countIf(a.observed_ns > b.first_ns AND a.observed_ns <= b.last_ns AND a.event_id != '' AND l.event_id != ''))) AS hooks_loaded
        FROM beats AS b
        LEFT JOIN arrived_ids AS a ON a.host = b.host
        LEFT JOIN loaded_ids AS l ON l.event_id = a.event_id
        GROUP BY b.host, b.version_hooks_sent, b.first_ns, b.last_ns
    )
SELECT
    s.host AS host,
    s.reported_at AS reported_at,
    s.age_seconds AS age_seconds,
    s.state AS state,
    s.pending AS pending,
    s.rejected AS rejected,
    s.oldest_pending_seconds AS oldest_pending_seconds,
    s.last_error_class AS last_error_class,
    s.cli_version AS cli_version,
    d.hooks_sent AS hooks_sent,
    d.hooks_received AS hooks_received,
    d.hooks_loaded AS hooks_loaded
FROM status_rows AS s
LEFT JOIN delivery AS d ON d.host = s.host;
