CREATE OR REPLACE VIEW introspection.task_diagnostics AS
WITH
    tasks AS (
        SELECT
            harness,
            session_id,
            task_id,
            trace_id,
            start_ts,
            end_ts,
            provider,
            model,
            response_model,
            effort,
            service_tier,
            project_bucket,
            bucket_class,
            duration_seconds,
            model_steps,
            delegations,
            output_tokens,
            reasoning_tokens,
            interrupted,
            steered,
            errored,
            toUInt32(row_number() OVER (PARTITION BY harness, session_id ORDER BY start_ts, task_id)) AS turn_index,
            least(start_ts + INTERVAL 5 SECOND, end_ts) AS label_before
        FROM introspection.task_outcomes_snapshot
    ),
    task_windows AS (
        SELECT
            harness,
            session_id,
            task_id,
            trace_id,
            start_ts,
            end_ts,
            leadInFrame(
                toNullable(start_ts),
                1,
                CAST(NULL, 'Nullable(DateTime64(9, ''UTC''))')
            ) OVER (
                PARTITION BY harness, session_id
                ORDER BY start_ts, task_id
                ROWS BETWEEN CURRENT ROW AND 1 FOLLOWING
            ) AS next_start_ts
        FROM introspection.task_outcomes_snapshot
    ),
    session_first_task AS (
        SELECT
            harness,
            session_id,
            argMin(task_id, tuple(start_ts, task_id)) AS first_task_id,
            min(start_ts) AS first_start_ts
        FROM task_windows
        GROUP BY harness, session_id
    ),
    task_trace_map AS (
        SELECT
            harness,
            trace_id,
            any(task_id) AS task_id,
            any(session_id) AS root_session_id
        FROM task_windows
        WHERE trace_id != ''
        GROUP BY harness, trace_id
        HAVING count() = 1
    ),
    codex_spawn_edges AS (
        SELECT
            s.harness AS harness,
            s.child_session_id AS child_session_id,
            s.parent_session_id AS parent_session_id,
            s.spawn_ts AS spawn_ts
        FROM introspection.codex_spawn_sessions AS s
        -- Keep child threads that own their own task_outcomes row exclusive to that
        -- task so SUM(cost_usd) across task_diagnostics and daily_anchor_rollups
        -- never double-counts spend; untasked child chains roll into the ancestor.
        LEFT ANTI JOIN (
            SELECT DISTINCT harness, session_id FROM task_windows
        ) AS existing_child
            ON existing_child.harness = s.harness AND existing_child.session_id = s.child_session_id
    ),
    codex_child_to_parent_task AS (
        SELECT
            e.harness AS harness,
            e.child_session_id AS child_session_id,
            argMin(w.task_id, e.root_spawn_ts) AS parent_task_id
        FROM (
            SELECT
                e1.harness AS harness,
                e1.child_session_id AS child_session_id,
                coalesce(
                    nullIf(e4.parent_session_id, ''),
                    nullIf(e3.parent_session_id, ''),
                    nullIf(e2.parent_session_id, ''),
                    e1.parent_session_id
                ) AS ancestor_session_id,
                multiIf(
                    e4.parent_session_id != '', e4.spawn_ts,
                    e3.parent_session_id != '', e3.spawn_ts,
                    e2.parent_session_id != '', e2.spawn_ts,
                    e1.spawn_ts
                ) AS root_spawn_ts
            FROM codex_spawn_edges AS e1
            LEFT JOIN codex_spawn_edges AS e2
                ON e2.harness = e1.harness AND e2.child_session_id = e1.parent_session_id
            LEFT JOIN codex_spawn_edges AS e3
                ON e3.harness = e1.harness AND e3.child_session_id = e2.parent_session_id
            LEFT JOIN codex_spawn_edges AS e4
                ON e4.harness = e1.harness AND e4.child_session_id = e3.parent_session_id
        ) AS e
        ASOF INNER JOIN task_windows AS w
            ON w.harness = e.harness AND w.session_id = e.ancestor_session_id AND e.root_spawn_ts >= w.start_ts
        WHERE e.root_spawn_ts <= w.end_ts
        GROUP BY e.harness, e.child_session_id
    ),
    usage_with_rate AS (
        SELECT
            harness,
            session_id,
            trace_id,
            agent_id,
            is_subagent,
            ts,
            source_id,
            input_tokens,
            greatest(0.0, cached_input) AS cached_input,
            greatest(0.0, coalesce(ue.cache_creation_input, 0.0)) AS cache_creation_input,
            toUInt8(ue.cache_creation_input IS NOT NULL) AS cache_write_observed,
            greatest(0.0, input_tokens) + greatest(0.0, output_tokens) AS total_tokens,
            greatest(0.0, coalesce(output_tokens, 0.0)) AS usage_output_tokens,
            coalesce(cache_creation_5m_tokens, 0.0) AS cache_5m_tokens,
            coalesce(cache_creation_1h_tokens, 0.0) AS cache_1h_tokens,
            toString(service_tier) AS service_tier,
            if(
                input_tokens > 0,
                toNullable(100.0 * cached_input / input_tokens),
                CAST(NULL, 'Nullable(Float64)')
            ) AS cache_rate,
            if(
                logged_cost_usd > 0.0,
                logged_cost_usd,
                multiIf(
                    lower(model) = 'fixture'
                        OR positionCaseInsensitive(provider, 'smoke') > 0
                        OR positionCaseInsensitive(provider, 'watchdog') > 0
                        OR positionCaseInsensitive(model, 'jev') > 0,
                    0.0,
                    positionCaseInsensitive(model, 'opus') > 0,
                    (
                        greatest(0.0, input_tokens - cached_input - coalesce(cache_creation_input, 0.0)) * 15.0
                        + greatest(0.0, cached_input) * 1.50
                        + greatest(0.0, coalesce(cache_creation_input, 0.0)) * 18.75
                        + greatest(0.0, output_tokens) * 75.0
                    ) / 1000000.0,
                    positionCaseInsensitive(model, 'haiku') > 0,
                    (
                        greatest(0.0, input_tokens - cached_input - coalesce(cache_creation_input, 0.0)) * 0.80
                        + greatest(0.0, cached_input) * 0.08
                        + greatest(0.0, coalesce(cache_creation_input, 0.0)) * 1.00
                        + greatest(0.0, output_tokens) * 4.0
                    ) / 1000000.0,
                    positionCaseInsensitive(model, 'sonnet') > 0 OR positionCaseInsensitive(model, 'fable') > 0,
                    (
                        greatest(0.0, input_tokens - cached_input - coalesce(cache_creation_input, 0.0)) * 3.0
                        + greatest(0.0, cached_input) * 0.30
                        + greatest(0.0, coalesce(cache_creation_input, 0.0)) * 3.75
                        + greatest(0.0, output_tokens) * 15.0
                    ) / 1000000.0,
                    positionCaseInsensitive(model, 'gemini') > 0,
                    (
                        greatest(0.0, input_tokens - cached_input - coalesce(cache_creation_input, 0.0)) * 1.25
                        + greatest(0.0, cached_input) * 0.125
                        + greatest(0.0, coalesce(cache_creation_input, 0.0)) * 1.25
                        + greatest(0.0, output_tokens) * 10.0
                    ) / 1000000.0,
                    positionCaseInsensitive(model, 'mini') > 0
                        OR positionCaseInsensitive(model, 'luna') > 0
                        OR positionCaseInsensitive(model, 'terra') > 0,
                    (
                        greatest(0.0, input_tokens - cached_input - coalesce(cache_creation_input, 0.0)) * 0.40
                        + greatest(0.0, cached_input) * 0.04
                        + greatest(0.0, coalesce(cache_creation_input, 0.0)) * 0.40
                        + greatest(0.0, output_tokens) * 1.60
                    ) / 1000000.0,
                    provider = 'OpenAI'
                        OR positionCaseInsensitive(model, 'gpt') > 0
                        OR positionCaseInsensitive(model, 'codex') > 0,
                    (
                        greatest(0.0, input_tokens - cached_input - coalesce(cache_creation_input, 0.0)) * 2.50
                        + greatest(0.0, cached_input) * 0.25
                        + greatest(0.0, coalesce(cache_creation_input, 0.0)) * 2.50
                        + greatest(0.0, output_tokens) * 10.0
                    ) / 1000000.0,
                    (
                        greatest(0.0, input_tokens - cached_input - coalesce(cache_creation_input, 0.0)) * 3.0
                        + greatest(0.0, cached_input) * 0.30
                        + greatest(0.0, coalesce(cache_creation_input, 0.0)) * 3.75
                        + greatest(0.0, output_tokens) * 15.0
                    ) / 1000000.0
                )
            ) AS cost_usd
        FROM introspection.usage_events_snapshot AS ue
        WHERE session_id != '' OR trace_id != ''
    ),
    usage_ordered AS (
        SELECT
            harness,
            session_id,
            trace_id,
            is_subagent,
            ts,
            input_tokens,
            cached_input,
            cache_creation_input,
            cache_write_observed,
            total_tokens,
            usage_output_tokens,
            cache_5m_tokens,
            cache_1h_tokens,
            service_tier,
            cache_rate,
            cost_usd,
            toUInt8(
                is_subagent = 0
                AND coalesce(prev_input_tokens, 0.0) >= 10000.0
                AND coalesce(prev_cache_rate, -1.0) >= 80.0
                AND cache_rate IS NOT NULL
                AND coalesce(cache_rate, 1000.0) <= coalesce(prev_cache_rate, -1.0) - 40.0
            ) AS is_cache_cliff,
            toUInt8(
                harness != 'claude-code'
                AND is_subagent = 0
                AND coalesce(prev_input_tokens, 0.0) >= 40000.0
                AND input_tokens < coalesce(prev_input_tokens, 0.0) * 0.65
                AND (coalesce(prev_input_tokens, 0.0) - input_tokens) >= 25000.0
            ) AS is_inferred_compaction
        FROM (
            SELECT
                harness,
                session_id,
                trace_id,
                is_subagent,
                ts,
                input_tokens,
                cached_input,
                cache_creation_input,
                cache_write_observed,
                total_tokens,
                usage_output_tokens,
                cache_5m_tokens,
                cache_1h_tokens,
                service_tier,
                cache_rate,
                cost_usd,
                lagInFrame(toNullable(input_tokens), 1, CAST(NULL, 'Nullable(Float64)')) OVER (
                    PARTITION BY harness, session_id, is_subagent, agent_id
                    ORDER BY ts, source_id
                    ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
                ) AS prev_input_tokens,
                lagInFrame(cache_rate, 1, CAST(NULL, 'Nullable(Float64)')) OVER (
                    PARTITION BY harness, session_id, is_subagent, agent_id
                    ORDER BY ts, source_id
                    ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
                ) AS prev_cache_rate
            FROM usage_with_rate
        )
    ),
    task_failure_episodes AS (
        SELECT
            ep.harness AS harness,
            ep.task_id AS task_id,
            sum(
                greatest(
                    0.0,
                    (toInt64(toUnixTimestamp64Nano(coalesce(ep.next_success_ts, w.end_ts))) - toInt64(toUnixTimestamp64Nano(ep.episode_start_ts))) / 1e9
                )
            ) AS failure_recovery_seconds,
            groupArray(tuple(ep.episode_start_ts, coalesce(ep.next_success_ts, w.end_ts))) AS episodes
        FROM (
            SELECT
                harness,
                task_id,
                ts AS episode_start_ts,
                is_failed,
                last_fail_seq,
                last_success_seq,
                next_success_ts
            FROM (
                SELECT
                    harness,
                    task_id,
                    ts,
                    call_id,
                    is_failed,
                    max(if(is_failed = 1, row_seq, toUInt64(0))) OVER (
                        PARTITION BY harness, task_id
                        ORDER BY ts, call_id
                        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                    ) AS last_fail_seq,
                    max(if(is_succeeded = 1, row_seq, toUInt64(0))) OVER (
                        PARTITION BY harness, task_id
                        ORDER BY ts, call_id
                        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                    ) AS last_success_seq,
                    min(
                        if(
                            is_succeeded = 1,
                            toNullable(ts),
                            CAST(NULL, 'Nullable(DateTime64(9, ''UTC''))')
                        )
                    ) OVER (
                        PARTITION BY harness, task_id
                        ORDER BY ts, call_id
                        ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING
                    ) AS next_success_ts
                FROM (
                    SELECT
                        harness,
                        task_id,
                        ts,
                        call_id,
                        toUInt8(outcome IN ('failed', 'aborted', 'policy_blocked')) AS is_failed,
                        toUInt8(outcome = 'succeeded') AS is_succeeded,
                        row_number() OVER (
                            PARTITION BY harness, task_id
                            ORDER BY ts, call_id
                        ) AS row_seq
                    FROM introspection.tool_calls_snapshot
                    WHERE task_id != ''
                )
            )
            WHERE is_failed = 1 AND last_fail_seq <= last_success_seq
        ) AS ep
        INNER JOIN task_windows AS w
            ON w.harness = ep.harness AND w.task_id = ep.task_id
        GROUP BY ep.harness, ep.task_id
    ),
    task_usage_stats AS (
        SELECT
            a.harness AS harness,
            a.task_id AS task_id,
            toUInt64(count()) AS usage_calls,
            toUInt64(sum(greatest(0.0, a.input_tokens))) AS input_tokens,
            toUInt64(sum(a.cached_input)) AS cached_input,
            toUInt64(sum(a.cache_creation_input)) AS cache_creation_input,
            toUInt8(max(a.cache_write_observed)) AS cache_write_observed,
            max(toNullable(a.input_tokens)) AS peak_input_tokens,
            min(a.cache_rate) AS min_cache_rate,
            toUInt8(max(a.is_cache_cliff)) AS cache_cliff,
            sum(a.cost_usd) AS cost_usd,
            sumIf(a.cost_usd, a.is_subagent_call = 1) AS subagent_cost_usd,
            toUInt64(sumIf(a.total_tokens, a.is_subagent_call = 1)) AS subagent_tokens,
            toUInt64(sum(a.attributed_output_tokens)) AS attributed_output_tokens,
            sum(a.cache_5m_tokens) AS cache_creation_5m_tokens,
            sum(a.cache_1h_tokens) AS cache_creation_1h_tokens,
            toUInt32(sum(a.is_inferred_compaction)) AS inferred_compaction_count,
            anyIf(a.service_tier, a.is_subagent_call = 0 AND a.service_tier != '') AS root_service_tier,
            sumIf(
                a.total_tokens,
                arrayExists(ep -> a.ts >= ep.1 AND a.ts <= ep.2, fe.episodes)
            ) AS failure_recovery_tokens
        FROM (
            SELECT
                u.harness AS harness,
                multiIf(
                    tm.task_id != '', tm.task_id,
                    cp.parent_task_id != '', cp.parent_task_id,
                    w.task_id != '' AND u.ts <= w.end_ts, w.task_id,
                    w.task_id != ''
                        AND u.harness = 'claude-code'
                        AND u.trace_id = ''
                        AND u.ts > w.end_ts
                        AND (w.next_start_ts IS NULL OR coalesce(u.ts < w.next_start_ts, 0) = 1)
                        AND dateDiff('second', w.end_ts, u.ts) <= 7200, w.task_id,
                    w.task_id = ''
                        AND ft.first_task_id != ''
                        AND u.harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
                        AND u.ts < ft.first_start_ts
                        AND dateDiff('second', u.ts, ft.first_start_ts) <= 120, ft.first_task_id,
                    ''
                ) AS task_id,
                u.ts AS ts,
                toUInt8(
                    u.is_subagent = 1
                    OR (tm.task_id != '' AND u.session_id != '' AND u.session_id != tm.root_session_id)
                    OR (tm.task_id = '' AND cp.parent_task_id != '')
                ) AS is_subagent_call,
                u.input_tokens AS input_tokens,
                u.cached_input AS cached_input,
                u.cache_creation_input AS cache_creation_input,
                u.cache_write_observed AS cache_write_observed,
                u.total_tokens AS total_tokens,
                if(
                    (tm.task_id = '' AND cp.parent_task_id != '')
                    OR (
                        tm.task_id = ''
                        AND cp.parent_task_id = ''
                        AND w.task_id != ''
                        AND u.harness = 'claude-code'
                        AND u.trace_id = ''
                        AND u.ts > w.end_ts
                        AND (w.next_start_ts IS NULL OR coalesce(u.ts < w.next_start_ts, 0) = 1)
                        AND dateDiff('second', w.end_ts, u.ts) <= 7200
                    ),
                    u.usage_output_tokens,
                    0.0
                ) AS attributed_output_tokens,
                u.cache_5m_tokens AS cache_5m_tokens,
                u.cache_1h_tokens AS cache_1h_tokens,
                u.service_tier AS service_tier,
                u.cache_rate AS cache_rate,
                if(tm.task_id = '' AND cp.parent_task_id != '', toUInt8(0), u.is_cache_cliff) AS is_cache_cliff,
                if(tm.task_id = '' AND cp.parent_task_id != '', toUInt8(0), u.is_inferred_compaction) AS is_inferred_compaction,
                u.cost_usd AS cost_usd
            FROM usage_ordered AS u
            LEFT JOIN task_trace_map AS tm
                ON tm.harness = u.harness AND tm.trace_id = u.trace_id
            LEFT JOIN codex_child_to_parent_task AS cp
                ON cp.harness = u.harness AND cp.child_session_id = u.session_id
            ASOF LEFT JOIN task_windows AS w
                ON w.harness = u.harness AND w.session_id = u.session_id AND u.ts >= w.start_ts
            LEFT JOIN session_first_task AS ft
                ON ft.harness = u.harness AND ft.session_id = u.session_id
        ) AS a
        LEFT JOIN task_failure_episodes AS fe
            ON fe.harness = a.harness AND fe.task_id = a.task_id
        WHERE a.task_id != ''
        GROUP BY a.harness, a.task_id
    ),
    task_model_time AS (
        SELECT
            w.harness AS harness,
            w.task_id AS task_id,
            sum(greatest(0.0, assumeNotNull(mc.duration_seconds))) AS model_time_s
        FROM introspection.model_calls_snapshot AS mc
        ASOF INNER JOIN task_windows AS w
            ON w.harness = mc.harness AND w.session_id = mc.session_id AND mc.ts >= w.start_ts
        WHERE mc.session_id != '' AND mc.duration_seconds IS NOT NULL AND mc.ts <= w.end_ts
        GROUP BY w.harness, w.task_id
    ),
    task_session_calls AS (
        SELECT
            harness,
            task_id,
            toUInt64(sum(usage_calls)) AS usage_calls,
            toUInt64(sum(input_tokens)) AS input_tokens,
            toUInt64(sum(cached_input)) AS cached_input,
            toUInt64(sum(cache_creation_input)) AS cache_creation_input,
            toUInt8(max(cache_write_observed)) AS cache_write_observed,
            max(peak_input_tokens) AS peak_input_tokens,
            min(min_cache_rate) AS min_cache_rate,
            toUInt8(max(cache_cliff)) AS cache_cliff,
            sum(cost_usd) AS cost_usd,
            sum(subagent_cost_usd) AS subagent_cost_usd,
            toUInt64(sum(subagent_tokens)) AS subagent_tokens,
            toUInt64(sum(attributed_output_tokens)) AS attributed_output_tokens,
            sum(cache_creation_5m_tokens) AS cache_creation_5m_tokens,
            sum(cache_creation_1h_tokens) AS cache_creation_1h_tokens,
            toUInt32(sum(inferred_compaction_count)) AS inferred_compaction_count,
            anyIf(root_service_tier, root_service_tier != '') AS root_service_tier,
            sum(failure_recovery_tokens) AS failure_recovery_tokens,
            sum(model_time_s) AS model_time_s
        FROM (
            SELECT
                harness,
                task_id,
                usage_calls,
                input_tokens,
                cached_input,
                cache_creation_input,
                cache_write_observed,
                peak_input_tokens,
                min_cache_rate,
                cache_cliff,
                cost_usd,
                subagent_cost_usd,
                subagent_tokens,
                attributed_output_tokens,
                cache_creation_5m_tokens,
                cache_creation_1h_tokens,
                inferred_compaction_count,
                root_service_tier,
                failure_recovery_tokens,
                toFloat64(0.0) AS model_time_s
            FROM task_usage_stats
            UNION ALL
            SELECT
                harness,
                task_id,
                toUInt64(0) AS usage_calls,
                toUInt64(0) AS input_tokens,
                toUInt64(0) AS cached_input,
                toUInt64(0) AS cache_creation_input,
                toUInt8(0) AS cache_write_observed,
                CAST(NULL, 'Nullable(Float64)') AS peak_input_tokens,
                CAST(NULL, 'Nullable(Float64)') AS min_cache_rate,
                toUInt8(0) AS cache_cliff,
                toFloat64(0.0) AS cost_usd,
                toFloat64(0.0) AS subagent_cost_usd,
                toUInt64(0) AS subagent_tokens,
                toUInt64(0) AS attributed_output_tokens,
                toFloat64(0.0) AS cache_creation_5m_tokens,
                toFloat64(0.0) AS cache_creation_1h_tokens,
                toUInt32(0) AS inferred_compaction_count,
                '' AS root_service_tier,
                toFloat64(0.0) AS failure_recovery_tokens,
                model_time_s
            FROM task_model_time
        )
        GROUP BY harness, task_id
    ),
    task_tool_anchors AS (
        SELECT
            harness,
            task_id,
            sum(failure_recovery_seconds) AS failure_recovery_seconds,
            toUInt32(sum(zero_edit_verify_flakes)) AS zero_edit_verify_flakes,
            toUInt32(sum(duplicate_exact_rereads)) AS duplicate_exact_rereads,
            toUInt32(sum(error_burst_count)) AS error_burst_count,
            toUInt8(max(has_error_burst)) AS has_error_burst,
            toUInt32(sum(edit_ping_pong_count)) AS edit_ping_pong_count,
            toUInt8(max(has_edit_ping_pong)) AS has_edit_ping_pong
        FROM (
            SELECT
                harness,
                task_id,
                failure_recovery_seconds,
                toUInt32(0) AS zero_edit_verify_flakes,
                toUInt32(0) AS duplicate_exact_rereads,
                toUInt32(0) AS error_burst_count,
                toUInt8(0) AS has_error_burst,
                toUInt32(0) AS edit_ping_pong_count,
                toUInt8(0) AS has_edit_ping_pong
            FROM task_failure_episodes
            UNION ALL
            SELECT
                harness,
                task_id,
                toFloat64(0.0) AS failure_recovery_seconds,
                toUInt32(sum(
                    toUInt8(
                        outcome = 'succeeded'
                        AND prev_outcome = 'failed'
                        AND verify_key != ''
                        AND verify_key = prev_key
                        AND cum_edits = prev_cum_edits
                    )
                )) AS zero_edit_verify_flakes,
                toUInt32(0) AS duplicate_exact_rereads,
                toUInt32(0) AS error_burst_count,
                toUInt8(0) AS has_error_burst,
                toUInt32(0) AS edit_ping_pong_count,
                toUInt8(0) AS has_edit_ping_pong
            FROM (
                SELECT
                    harness,
                    task_id,
                    outcome,
                    verify_key,
                    cum_edits,
                    lagInFrame(outcome, 1, '') OVER (
                        PARTITION BY harness, session_id
                        ORDER BY ts, call_id
                        ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
                    ) AS prev_outcome,
                    lagInFrame(verify_key, 1, '') OVER (
                        PARTITION BY harness, session_id
                        ORDER BY ts, call_id
                        ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
                    ) AS prev_key,
                    lagInFrame(cum_edits, 1, toUInt64(0)) OVER (
                        PARTITION BY harness, session_id
                        ORDER BY ts, call_id
                        ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
                    ) AS prev_cum_edits
                FROM (
                    SELECT
                        harness,
                        session_id,
                        task_id,
                        ts,
                        call_id,
                        action_kind,
                        outcome,
                        if(
                            arguments_hash != '',
                            arguments_hash,
                            if(command_head != '', concat(command_head, ':', command_sub), '')
                        ) AS verify_key,
                        sum(toUInt64(action_kind = 'mutate_edit')) OVER (
                            PARTITION BY harness, session_id
                            ORDER BY ts, call_id
                            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                        ) AS cum_edits
                    FROM introspection.tool_calls_snapshot
                    WHERE session_id != '' AND action_kind IN ('mutate_edit', 'verify')
                )
                WHERE action_kind = 'verify'
            )
            WHERE task_id != ''
            GROUP BY harness, task_id
            UNION ALL
            SELECT
                harness,
                task_id,
                toFloat64(0.0) AS failure_recovery_seconds,
                toUInt32(0) AS zero_edit_verify_flakes,
                toUInt32(countIf(read_occ > 1)) AS duplicate_exact_rereads,
                toUInt32(0) AS error_burst_count,
                toUInt8(0) AS has_error_burst,
                toUInt32(0) AS edit_ping_pong_count,
                toUInt8(0) AS has_edit_ping_pong
            FROM (
                SELECT
                    harness,
                    task_id,
                    row_number() OVER (
                        PARTITION BY harness, session_id, tool, arguments_hash
                        ORDER BY ts, call_id
                    ) AS read_occ
                FROM introspection.tool_calls_snapshot
                WHERE session_id != '' AND action_kind = 'explore_read' AND arguments_hash != ''
            )
            WHERE task_id != ''
            GROUP BY harness, task_id
            UNION ALL
            SELECT
                harness,
                task_id,
                toFloat64(0.0) AS failure_recovery_seconds,
                toUInt32(0) AS zero_edit_verify_flakes,
                toUInt32(0) AS duplicate_exact_rereads,
                toUInt32(countIf(in_burst = 1 AND (prev_in_burst = 0 OR prev_task_id != task_id))) AS error_burst_count,
                toUInt8(max(in_burst)) AS has_error_burst,
                toUInt32(0) AS edit_ping_pong_count,
                toUInt8(0) AS has_edit_ping_pong
            FROM (
                SELECT
                    harness,
                    task_id,
                    in_burst,
                    lagInFrame(in_burst, 1, toUInt8(0)) OVER (
                        PARTITION BY harness, session_id
                        ORDER BY ts, call_id
                        ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
                    ) AS prev_in_burst,
                    lagInFrame(task_id, 1, '') OVER (
                        PARTITION BY harness, session_id
                        ORDER BY ts, call_id
                        ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
                    ) AS prev_task_id
                FROM (
                    SELECT
                        harness,
                        session_id,
                        task_id,
                        ts,
                        call_id,
                        toUInt8(
                            prev2_ts IS NOT NULL
                            AND (toInt64(toUnixTimestamp64Nano(ts)) - toInt64(toUnixTimestamp64Nano(assumeNotNull(prev2_ts)))) <= 60000000000
                        ) AS in_burst
                    FROM (
                        SELECT
                            harness,
                            session_id,
                            task_id,
                            ts,
                            call_id,
                            lagInFrame(
                                toNullable(ts),
                                2,
                                CAST(NULL, 'Nullable(DateTime64(9, ''UTC''))')
                            ) OVER (
                                PARTITION BY harness, session_id
                                ORDER BY ts, call_id
                                ROWS BETWEEN 2 PRECEDING AND CURRENT ROW
                            ) AS prev2_ts
                        FROM introspection.tool_calls_snapshot
                        WHERE session_id != '' AND outcome = 'failed'
                    )
                )
            )
            WHERE task_id != ''
            GROUP BY harness, task_id
            UNION ALL
            SELECT
                harness,
                task_id,
                toFloat64(0.0) AS failure_recovery_seconds,
                toUInt32(0) AS zero_edit_verify_flakes,
                toUInt32(0) AS duplicate_exact_rereads,
                toUInt32(0) AS error_burst_count,
                toUInt8(0) AS has_error_burst,
                toUInt32(sum(is_ping_pong)) AS edit_ping_pong_count,
                toUInt8(sum(is_ping_pong) > 0) AS has_edit_ping_pong
            FROM (
                SELECT
                    harness,
                    task_id,
                    toUInt8(
                        t0 != '' AND t1 != '' AND t0 != t1 AND t0 = t2 AND t1 = t3
                    ) AS is_ping_pong
                FROM (
                    SELECT
                        harness,
                        task_id,
                        targets[1] AS t0,
                        lagInFrame(targets[1], 1, '') OVER (
                            PARTITION BY harness, session_id
                            ORDER BY ts, call_id
                            ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
                        ) AS t1,
                        lagInFrame(targets[1], 2, '') OVER (
                            PARTITION BY harness, session_id
                            ORDER BY ts, call_id
                            ROWS BETWEEN 2 PRECEDING AND CURRENT ROW
                        ) AS t2,
                        lagInFrame(targets[1], 3, '') OVER (
                            PARTITION BY harness, session_id
                            ORDER BY ts, call_id
                            ROWS BETWEEN 3 PRECEDING AND CURRENT ROW
                        ) AS t3
                    FROM introspection.tool_calls_snapshot
                    WHERE session_id != ''
                        AND action_kind = 'mutate_edit'
                        AND length(targets) > 0
                        AND targets[1] != ''
                )
            )
            WHERE task_id != ''
            GROUP BY harness, task_id
        )
        GROUP BY harness, task_id
    ),
    task_aux_events AS (
        SELECT
            harness,
            task_id,
            toUInt32(if(sum(cc_log_cnt) > 0, sum(cc_log_cnt), sum(hook_compaction_cnt))) AS explicit_compaction_count,
            toUInt32(sum(sj_calls)) AS sidecar_judge_calls,
            toUInt64(sum(sj_fired)) AS sidecar_judge_fired,
            toFloat64(sum(sj_seconds)) AS sidecar_judge_seconds,
            toFloat64(sum(sj_cost)) AS sidecar_judge_cost_usd,
            toUInt64(sum(log_instr_loads)) AS log_instruction_loads
        FROM (
            SELECT
                l.harness AS harness,
                multiIf(
                    tm.task_id != '', tm.task_id,
                    w.task_id != '' AND l.ts <= w.end_ts, w.task_id,
                    w.task_id != ''
                        AND l.is_cc_compaction = 1
                        AND l.ts > w.end_ts
                        AND (w.next_start_ts IS NULL OR coalesce(l.ts < w.next_start_ts, 0) = 1)
                        AND dateDiff('second', w.end_ts, l.ts) <= 7200, w.task_id,
                    w.task_id = ''
                        AND (l.is_cc_compaction = 1 OR l.is_instr_load = 1)
                        AND ft.first_task_id != ''
                        AND l.ts < ft.first_start_ts
                        AND dateDiff('second', l.ts, ft.first_start_ts) <= 7200, ft.first_task_id,
                    ''
                ) AS task_id,
                toUInt64(l.is_cc_compaction) AS cc_log_cnt,
                toUInt64(0) AS hook_compaction_cnt,
                toUInt64(0) AS sj_calls,
                toUInt64(0) AS sj_fired,
                toFloat64(0.0) AS sj_seconds,
                toFloat64(0.0) AS sj_cost,
                toUInt64(l.is_instr_load) AS log_instr_loads
            FROM (
                SELECT
                    harness,
                    argMax(trace_id, loaded_at) AS trace_id,
                    argMax(
                        coalesce(
                            nullIf(attrs_string['session.id'], ''),
                            nullIf(attrs_string['conversation.id'], ''),
                            nullIf(attrs_string['gen_ai.conversation.id'], ''),
                            attrs_string['thread.id']
                        ),
                        loaded_at
                    ) AS session_id,
                    argMax(ts, loaded_at) AS ts,
                    argMax(toUInt8(harness = 'claude-code' AND event_name = 'compaction'), loaded_at) AS is_cc_compaction,
                    argMax(
                        toUInt8(
                            event_name IN ('skill_activated', 'codex.skill_invocation', 'plugin_loaded')
                            OR (
                                event_name = 'hook_execution_complete'
                                AND (
                                    if(mapContains(attrs_number, 'additional_context_chars'), attrs_number['additional_context_chars'], toFloat64OrZero(attrs_string['additional_context_chars'])) > 0
                                    OR if(mapContains(attrs_number, 'system_message_chars'), attrs_number['system_message_chars'], toFloat64OrZero(attrs_string['system_message_chars'])) > 0
                                )
                            )
                        ),
                        loaded_at
                    ) AS is_instr_load
                FROM introspection.logs
                WHERE (harness = 'claude-code' AND event_name = 'compaction')
                    OR event_name IN ('skill_activated', 'codex.skill_invocation', 'plugin_loaded')
                    OR (
                        event_name = 'hook_execution_complete'
                        AND (
                            if(mapContains(attrs_number, 'additional_context_chars'), attrs_number['additional_context_chars'], toFloat64OrZero(attrs_string['additional_context_chars'])) > 0
                            OR if(mapContains(attrs_number, 'system_message_chars'), attrs_number['system_message_chars'], toFloat64OrZero(attrs_string['system_message_chars'])) > 0
                        )
                    )
                GROUP BY harness, log_id
            ) AS l
            LEFT JOIN task_trace_map AS tm
                ON tm.harness = l.harness AND tm.trace_id = l.trace_id
            ASOF LEFT JOIN task_windows AS w
                ON w.harness = l.harness AND w.session_id = l.session_id AND l.ts >= w.start_ts
            LEFT JOIN session_first_task AS ft
                ON ft.harness = l.harness AND ft.session_id = l.session_id
            UNION ALL
            SELECT
                h.harness AS harness,
                multiIf(
                    w.task_id != '' AND h.ts <= w.end_ts, w.task_id,
                    w.task_id != ''
                        AND h.ts > w.end_ts
                        AND (w.next_start_ts IS NULL OR coalesce(h.ts < w.next_start_ts, 0) = 1)
                        AND dateDiff('second', w.end_ts, h.ts) <= 7200, w.task_id,
                    w.task_id = ''
                        AND ft.first_task_id != ''
                        AND h.ts < ft.first_start_ts
                        AND dateDiff('second', h.ts, ft.first_start_ts) <= 7200, ft.first_task_id,
                    ''
                ) AS task_id,
                toUInt64(0) AS cc_log_cnt,
                toUInt64(1) AS hook_compaction_cnt,
                toUInt64(0) AS sj_calls,
                toUInt64(0) AS sj_fired,
                toFloat64(0.0) AS sj_seconds,
                toFloat64(0.0) AS sj_cost,
                toUInt64(0) AS log_instr_loads
            FROM (
                SELECT
                    toLowCardinality(argMax(if(producer = 'omp', 'oh-my-pi', producer), loaded_at)) AS harness,
                    session_id,
                    toDateTime64(argMax(occurred_at, loaded_at), 9, 'UTC') AS ts
                FROM introspection.hook_events
                WHERE producer IN ('claude-code', 'omp')
                    AND event_type = 'compaction'
                    AND session_id != ''
                GROUP BY session_id, event_id
            ) AS h
            ASOF LEFT JOIN task_windows AS w
                ON w.harness = h.harness AND w.session_id = h.session_id AND h.ts >= w.start_ts
            LEFT JOIN session_first_task AS ft
                ON ft.harness = h.harness AND ft.session_id = h.session_id
            UNION ALL
            SELECT
                j.harness AS harness,
                multiIf(
                    tm.task_id != '', tm.task_id,
                    w.task_id != '' AND j.ts <= w.end_ts, w.task_id,
                    ''
                ) AS task_id,
                toUInt64(0) AS cc_log_cnt,
                toUInt64(0) AS hook_compaction_cnt,
                toUInt64(1) AS sj_calls,
                toUInt64(j.non_noop_fired) AS sj_fired,
                j.duration_seconds AS sj_seconds,
                j.cost_usd AS sj_cost,
                toUInt64(0) AS log_instr_loads
            FROM introspection.sidecar_judges AS j
            LEFT JOIN task_trace_map AS tm
                ON tm.harness = j.harness AND tm.trace_id = j.trace_id
            ASOF LEFT JOIN task_windows AS w
                ON w.harness = j.harness AND w.session_id = j.session_id AND j.ts >= w.start_ts
            UNION ALL
            SELECT
                s.harness AS harness,
                multiIf(
                    tm.task_id != '', tm.task_id,
                    w.task_id != '' AND s.ts <= w.end_ts, w.task_id,
                    ''
                ) AS task_id,
                toUInt64(0) AS cc_log_cnt,
                toUInt64(0) AS hook_compaction_cnt,
                toUInt64(0) AS sj_calls,
                toUInt64(0) AS sj_fired,
                toFloat64(0.0) AS sj_seconds,
                toFloat64(0.0) AS sj_cost,
                toUInt64(1) AS log_instr_loads
            FROM (
                SELECT
                    harness,
                    trace_id,
                    argMax(
                        coalesce(
                            nullIf(attrs_string['gen_ai.conversation.id'], ''),
                            nullIf(attrs_string['session.id'], ''),
                            attrs_string['conversation.id']
                        ),
                        loaded_at
                    ) AS session_id,
                    argMax(ts, loaded_at) AS ts
                FROM introspection.spans
                WHERE harness = 'oh-my-pi' AND attrs_string['skill'] != ''
                GROUP BY harness, trace_id, span_id
            ) AS s
            LEFT JOIN task_trace_map AS tm
                ON tm.harness = s.harness AND tm.trace_id = s.trace_id
            ASOF LEFT JOIN task_windows AS w
                ON w.harness = s.harness AND w.session_id = s.session_id AND s.ts >= w.start_ts
        )
        WHERE task_id != ''
        GROUP BY harness, task_id
    ),
    task_tool_stats AS (
        SELECT
            harness,
            task_id,
            tool_calls,
            read_calls,
            search_calls,
            edit_calls,
            verify_calls,
            ask_user_calls,
            tool_time_s,
            if(
                edit_calls > 0,
                toUInt64(arrayCount(x -> x < first_edit_ts, read_ts_list)),
                toUInt64(0)
            ) AS reads_before_first_edit,
            verify_depth,
            toUInt8(
                edit_calls > 0
                AND verify_depth IN ('V_GREEN_FULL_GATE', 'V_GREEN_UNIT', 'V_GREEN_TYPECHECK')
            ) AS verified_after_last_edit,
            last_verify_passed,
            gate_bypasses,
            failed_tool_calls,
            explicit_outcome_calls,
            edit_mismatch_errors,
            env_errors,
            mcp_errors,
            build_compile_errors,
            runtime_errors,
            policy_blocked_calls,
            doc_instruction_loads,
            first_failed_ts,
            repo_key,
            tc_workdir_bucket,
            tc_project_bucket,
            ended_on_failed_tool,
            toUInt8(edit_calls > 0 AND vcs_diff_calls > 0 AND max_vcs_diff_ts > max_edit_ts) AS post_edit_vcs_diff,
            if(
                err_cat_total > 0,
                toLowCardinality(
                    arraySort(
                        x -> tuple(-toInt64(x.1), x.2),
                        [
                            (err_build_compile, 'build_compile'),
                            (err_cli_usage, 'cli_usage'),
                            (err_edit_mismatch, 'edit_mismatch'),
                            (err_env_missing, 'env_missing'),
                            (err_mcp_or_web, 'mcp_or_web'),
                            (err_other_error, 'other_error'),
                            (err_path_not_found, 'path_not_found'),
                            (err_permission_sandbox, 'permission_sandbox'),
                            (err_runtime_or_syntax, 'runtime_or_syntax'),
                            (err_test_or_lint, 'test_or_lint'),
                            (err_timeout_oom, 'timeout_oom')
                        ]
                    )[1].2
                ),
                toLowCardinality('')
            ) AS dominant_error_category,
            toUInt8(length(sorted_keys) > length(arrayDistinct(sorted_keys))) AS has_repeat,
            toUInt8(
                length(sorted_keys) >= 3
                AND arrayExists(
                    (a, b, c) -> a = b AND b = c,
                    arraySlice(sorted_keys, 3),
                    arraySlice(sorted_keys, 2, greatest(toInt64(0), toInt64(length(sorted_keys)) - 2)),
                    arraySlice(sorted_keys, 1, greatest(toInt64(0), toInt64(length(sorted_keys)) - 2))
                )
            ) AS has_loop
        FROM (
            SELECT
                *,
                if(source_edit_calls > 0, max_source_edit_ts, max_edit_ts) AS freshness_edit_ts,
                toLowCardinality(
                    multiIf(
                        verify_calls = 0, 'V_NONE',
                        edit_calls > 0 AND max_verify_ts <= freshness_edit_ts, 'V_STALE',
                        last_verify_outcome = 'failed'
                            OR (
                                unit_verify_calls > 0
                                AND (edit_calls = 0 OR max_unit_verify_ts > freshness_edit_ts)
                                AND last_unit_outcome = 'failed'
                            )
                            OR (
                                substantive_verify_calls > 0
                                AND (edit_calls = 0 OR max_substantive_verify_ts > freshness_edit_ts)
                                AND last_substantive_outcome = 'failed'
                            ), 'V_RED',
                        green_full_gate_calls > 0
                            AND (edit_calls = 0 OR max_green_full_gate_ts > freshness_edit_ts)
                            AND last_verify_outcome = 'succeeded', 'V_GREEN_FULL_GATE',
                        green_unit_calls > 0
                            AND (edit_calls = 0 OR max_green_unit_ts > freshness_edit_ts)
                            AND last_verify_outcome = 'succeeded', 'V_GREEN_UNIT',
                        green_typecheck_calls > 0
                            AND (edit_calls = 0 OR max_green_typecheck_ts > freshness_edit_ts)
                            AND last_verify_outcome = 'succeeded', 'V_GREEN_TYPECHECK',
                        green_lint_calls > 0
                            AND (edit_calls = 0 OR max_green_lint_ts > freshness_edit_ts), 'V_LINT_ONLY',
                        ci_remote_calls > 0
                            AND (edit_calls = 0 OR max_ci_remote_ts > freshness_edit_ts), 'V_CI_REMOTE',
                        'V_NONE'
                    )
                ) AS verify_depth,
                arrayMap(x -> x.3, arraySort(x -> tuple(x.1, x.2), comparable_calls)) AS sorted_keys
            FROM (
                SELECT
                    harness,
                    task_id,
                    toUInt64(count()) AS tool_calls,
                    toUInt64(countIf(action_kind = 'explore_read')) AS read_calls,
                    toUInt64(countIf(action_kind = 'explore_search')) AS search_calls,
                    toUInt64(countIf(action_kind = 'mutate_edit')) AS edit_calls,
                    toUInt64(countIf(action_kind = 'verify')) AS verify_calls,
                    toUInt64(countIf(action_kind = 'ask_user')) AS ask_user_calls,
                    sumIf(
                        greatest(0.0, coalesce(duration_ms, 0.0)),
                        lower(tool) NOT IN (
                            'wait',
                            'write_stdin',
                            'wait_agent',
                            'wait_threads',
                            'collaborationwait_agent',
                            'sleep',
                            'get_goal',
                            'get_usage_limits',
                            'ask',
                            'askuserquestion',
                            'ask_user',
                            'request_user_input'
                        )
                    ) / 1000.0 AS tool_time_s,
                    minIf(ts, action_kind = 'mutate_edit') AS first_edit_ts,
                    maxIf(ts, action_kind = 'mutate_edit') AS max_edit_ts,
                    toUInt64(countIf(
                        command_head = 'git' AND command_sub IN ('diff', 'status')
                    )) AS vcs_diff_calls,
                    maxIf(
                        ts,
                        command_head = 'git' AND command_sub IN ('diff', 'status')
                    ) AS max_vcs_diff_ts,
                    toUInt8(
                        count() > 0
                        AND argMax(outcome, tuple(ts, call_id)) IN ('failed', 'aborted', 'policy_blocked')
                    ) AS ended_on_failed_tool,
                    toUInt64(countIf(
                        action_kind = 'mutate_edit'
                        AND arrayExists(
                            t -> match(t, '(?i)\\.(py|pyi|ts|tsx|js|jsx|mjs|cjs|rs|go|java|kt|kts|scala|c|cc|cpp|cxx|h|hh|hpp|cs|rb|php|swift|m|mm|ex|exs|erl|clj|cljs|hs|ml|mli|lua|r|jl|dart|zig|nim|v|sol|sql|sh|bash|zsh|ps1|vue|svelte|astro|css|scss|sass|less|html|htm|proto|graphql|gql|tf|hcl|nix|cmake|mk)$|(^|/)(Makefile|Dockerfile|Justfile|BUILD|BUILD\\.bazel|WORKSPACE)$'),
                            targets
                        )
                    )) AS source_edit_calls,
                    maxIf(
                        ts,
                        action_kind = 'mutate_edit'
                        AND arrayExists(
                            t -> match(t, '(?i)\\.(py|pyi|ts|tsx|js|jsx|mjs|cjs|rs|go|java|kt|kts|scala|c|cc|cpp|cxx|h|hh|hpp|cs|rb|php|swift|m|mm|ex|exs|erl|clj|cljs|hs|ml|mli|lua|r|jl|dart|zig|nim|v|sol|sql|sh|bash|zsh|ps1|vue|svelte|astro|css|scss|sass|less|html|htm|proto|graphql|gql|tf|hcl|nix|cmake|mk)$|(^|/)(Makefile|Dockerfile|Justfile|BUILD|BUILD\\.bazel|WORKSPACE)$'),
                            targets
                        )
                    ) AS max_source_edit_ts,
                    maxIf(ts, action_kind = 'verify') AS max_verify_ts,
                    toUInt64(countIf(
                        action_kind = 'verify'
                        AND (
                            gate_run = 1
                            OR hasAny(verification_kinds, ['unit_test', 'integration_test', 'e2e_test', 'integration_e2e', 'smoke', 'full_gate_suite', 'test'])
                        )
                    )) AS unit_verify_calls,
                    maxIf(
                        ts,
                        action_kind = 'verify'
                        AND (
                            gate_run = 1
                            OR hasAny(verification_kinds, ['unit_test', 'integration_test', 'e2e_test', 'integration_e2e', 'smoke', 'full_gate_suite', 'test'])
                        )
                    ) AS max_unit_verify_ts,
                    toUInt64(countIf(
                        action_kind = 'verify'
                        AND (
                            gate_run = 1
                            OR hasAny(verification_kinds, ['unit_test', 'integration_test', 'e2e_test', 'integration_e2e', 'smoke', 'full_gate_suite', 'typecheck', 'build', 'test'])
                        )
                    )) AS substantive_verify_calls,
                    maxIf(
                        ts,
                        action_kind = 'verify'
                        AND (
                            gate_run = 1
                            OR hasAny(verification_kinds, ['unit_test', 'integration_test', 'e2e_test', 'integration_e2e', 'smoke', 'full_gate_suite', 'typecheck', 'build', 'test'])
                        )
                    ) AS max_substantive_verify_ts,
                    toUInt64(countIf(
                        action_kind = 'verify'
                        AND (gate_run = 1 OR has(verification_kinds, 'full_gate_suite'))
                        AND outcome = 'succeeded'
                    )) AS green_full_gate_calls,
                    maxIf(
                        ts,
                        action_kind = 'verify'
                        AND (gate_run = 1 OR has(verification_kinds, 'full_gate_suite'))
                        AND outcome = 'succeeded'
                    ) AS max_green_full_gate_ts,
                    toUInt64(countIf(
                        action_kind = 'verify'
                        AND hasAny(verification_kinds, ['unit_test', 'integration_test', 'e2e_test', 'integration_e2e', 'smoke', 'test'])
                        AND outcome = 'succeeded'
                    )) AS green_unit_calls,
                    maxIf(
                        ts,
                        action_kind = 'verify'
                        AND hasAny(verification_kinds, ['unit_test', 'integration_test', 'e2e_test', 'integration_e2e', 'smoke', 'test'])
                        AND outcome = 'succeeded'
                    ) AS max_green_unit_ts,
                    toUInt64(countIf(
                        action_kind = 'verify'
                        AND hasAny(verification_kinds, ['typecheck', 'build'])
                        AND outcome = 'succeeded'
                    )) AS green_typecheck_calls,
                    maxIf(
                        ts,
                        action_kind = 'verify'
                        AND hasAny(verification_kinds, ['typecheck', 'build'])
                        AND outcome = 'succeeded'
                    ) AS max_green_typecheck_ts,
                    toUInt64(countIf(
                        action_kind = 'verify'
                        AND hasAny(verification_kinds, ['lint_format', 'lint', 'format'])
                        AND outcome = 'succeeded'
                    )) AS green_lint_calls,
                    maxIf(
                        ts,
                        action_kind = 'verify'
                        AND hasAny(verification_kinds, ['lint_format', 'lint', 'format'])
                        AND outcome = 'succeeded'
                    ) AS max_green_lint_ts,
                    toUInt64(countIf(
                        action_kind = 'verify' AND has(verification_kinds, 'ci_remote')
                    )) AS ci_remote_calls,
                    maxIf(
                        ts,
                        action_kind = 'verify' AND has(verification_kinds, 'ci_remote')
                    ) AS max_ci_remote_ts,
                    argMaxIf(outcome, tuple(ts, call_id), action_kind = 'verify') AS last_verify_outcome,
                    argMaxIf(
                        outcome,
                        tuple(ts, call_id),
                        action_kind = 'verify'
                        AND (
                            gate_run = 1
                            OR hasAny(verification_kinds, ['unit_test', 'integration_test', 'e2e_test', 'integration_e2e', 'smoke', 'full_gate_suite', 'test'])
                        )
                    ) AS last_unit_outcome,
                    argMaxIf(
                        outcome,
                        tuple(ts, call_id),
                        action_kind = 'verify'
                        AND (
                            gate_run = 1
                            OR hasAny(verification_kinds, ['unit_test', 'integration_test', 'e2e_test', 'integration_e2e', 'smoke', 'full_gate_suite', 'typecheck', 'build', 'test'])
                        )
                    ) AS last_substantive_outcome,
                    groupArrayIf(ts, action_kind = 'explore_read') AS read_ts_list,
                    if(
                        countIf(action_kind = 'verify') > 0,
                        toNullable(toUInt8(argMaxIf(outcome, tuple(ts, call_id), action_kind = 'verify') = 'succeeded')),
                        CAST(NULL, 'Nullable(UInt8)')
                    ) AS last_verify_passed,
                    toUInt64(sumIf(gate_bypass, tool_family = 'shell')) AS gate_bypasses,
                    toUInt64(countIf(outcome = 'failed')) AS failed_tool_calls,
                    toUInt64(countIf(outcome IN ('succeeded', 'failed', 'aborted'))) AS explicit_outcome_calls,
                    toUInt64(countIf(error_category = 'edit_mismatch')) AS edit_mismatch_errors,
                    toUInt64(countIf(error_category IN ({pb_env_failure_categories}))) AS env_errors,
                    toUInt64(countIf(error_category = 'mcp_or_web')) AS mcp_errors,
                    toUInt64(countIf(error_category = 'build_compile')) AS build_compile_errors,
                    toUInt64(countIf(error_category = 'runtime_or_syntax')) AS runtime_errors,
                    toUInt64(countIf(outcome = 'policy_blocked')) AS policy_blocked_calls,
                    toUInt64(countIf(
                        action_kind = 'explore_read'
                        AND arrayExists(
                            t -> match(t, '(?i)(^|/)(SKILL|AGENTS|CLAUDE)\\.md$')
                                OR match(t, '(?i)(^|/)references/.*\\.md$'),
                            targets
                        )
                    )) AS doc_instruction_loads,
                    minIf(ts, outcome = 'failed') AS first_failed_ts,
                    argMinIf(toString(repo_key), tuple(ts, call_id), repo_key != '') AS repo_key,
                    argMaxIf(
                        tc_wd,
                        tuple(toUInt8(NOT startsWith(tc_wd, 'scratch:')), ts, call_id),
                        tc_wd != ''
                    ) AS tc_workdir_bucket,
                    argMaxIf(
                        toString(project_bucket),
                        tuple(toUInt8(NOT startsWith(toString(project_bucket), 'scratch:')), toUInt8(workdir != ''), ts, call_id),
                        project_bucket != '' AND project_bucket != 'unattributed'
                    ) AS tc_project_bucket,
                    countIf(error_category != '') AS err_cat_total,
                    countIf(error_category = 'build_compile') AS err_build_compile,
                    countIf(error_category = 'cli_usage') AS err_cli_usage,
                    countIf(error_category = 'edit_mismatch') AS err_edit_mismatch,
                    countIf(error_category = 'env_missing') AS err_env_missing,
                    countIf(error_category = 'mcp_or_web') AS err_mcp_or_web,
                    countIf(error_category = 'other_error') AS err_other_error,
                    countIf(error_category = 'path_not_found') AS err_path_not_found,
                    countIf(error_category = 'permission_sandbox') AS err_permission_sandbox,
                    countIf(error_category = 'runtime_or_syntax') AS err_runtime_or_syntax,
                    countIf(error_category = 'test_or_lint') AS err_test_or_lint,
                    countIf(error_category = 'timeout_oom') AS err_timeout_oom,
                    groupArrayIf(
                        tuple(ts, cityHash64(call_id), cityHash64(tool, arguments_hash)),
                        arguments_hash != ''
                            AND tool NOT IN (
                                'wait',
                                'write_stdin',
                                'wait_agent',
                                'wait_threads',
                                'collaborationwait_agent',
                                'sleep',
                                'get_goal',
                                'get_usage_limits'
                            )
                    ) AS comparable_calls
                FROM (
                    SELECT
                        *,
                        {pb_tool_workdir} AS tc_wd
                    FROM introspection.tool_calls_snapshot
                    WHERE task_id != ''
                )
                GROUP BY harness, task_id
            )
        )
    ),
    task_edit_files AS (
        SELECT
            harness,
            task_id,
            toUInt64(uniqExact(target)) AS unique_edited_files,
            toUInt64(uniqExactIf(target, has_prior_read = 0)) AS blind_edited_files,
            toUInt8(max(match(target, '(?i)(^|/)tests?/|test_[^/]+$|_test\\.|\\.test\\.|\\.spec\\.'))) AS test_file_edited,
            toUInt8(max(match(target, '(?i)\\.(py|pyi|ts|tsx|js|jsx|mjs|cjs|rs|go|java|kt|kts|scala|c|cc|cpp|cxx|h|hh|hpp|cs|rb|php|swift|m|mm|ex|exs|erl|clj|cljs|hs|ml|mli|lua|r|jl|dart|zig|nim|v|sol|sql|sh|bash|zsh|ps1|vue|svelte|astro|css|scss|sass|less|html|htm|proto|graphql|gql|tf|hcl|nix|cmake|mk)$|(^|/)(Makefile|Dockerfile|Justfile|BUILD|BUILD\\.bazel|WORKSPACE)$'))) AS edited_source_code,
            toUInt8(max(match(target, '(?i)\\.(md|mdx|markdown|rst|txt|adoc|org|json|jsonl|jsonc|yaml|yml|toml|ini|cfg|conf|env|lock|csv|tsv|xml|plist|svg|gitignore|dockerignore|editorconfig|prettierrc|eslintrc)$|(^|/)(README|LICENSE|CHANGELOG|AGENTS|CLAUDE)(\\.[^/]+)?$'))) AS edited_docs_config
        FROM (
            SELECT
                harness,
                task_id,
                target,
                action_kind,
                toUInt8(
                    root_session_id != ''
                    AND first_read_ts IS NOT NULL
                    AND coalesce(first_read_ts < min_ts, 0) = 1
                ) AS has_prior_read
            FROM (
                SELECT
                    harness,
                    root_session_id,
                    task_id,
                    action_kind,
                    target,
                    min_ts,
                    min(
                        if(
                            action_kind = 'explore_read',
                            toNullable(min_ts),
                            CAST(NULL, 'Nullable(DateTime64(9, ''UTC''))')
                        )
                    ) OVER (PARTITION BY harness, root_session_id, target) AS first_read_ts
                FROM (
                    SELECT
                        harness,
                        coalesce(nullIf(root_session_id, ''), session_id) AS root_session_id,
                        task_id,
                        action_kind,
                        target,
                        min(ts) AS min_ts
                    FROM introspection.tool_calls_snapshot
                    ARRAY JOIN targets AS target
                    WHERE target != ''
                        AND action_kind IN ('explore_read', 'mutate_edit')
                    GROUP BY harness, root_session_id, task_id, action_kind, target
                )
            )
        )
        WHERE task_id != '' AND action_kind = 'mutate_edit'
        GROUP BY harness, task_id
    ),
    labels AS (
        SELECT
            {canonical_prompt_harness} AS harness,
            session_id,
            ts AS label_ts,
            prompt_length,
            task_type,
            correction,
            correction_kind,
            sentiment,
            classifier_version,
            proactive_gap,
            handoff_intent,
            prompt_specificity,
            complexity,
            rework_severity,
            friction_target
        FROM introspection.prompt_labels FINAL
        WHERE status = 'labelled' AND session_id != ''
    ),
    prompt_sequence AS (
        SELECT
            {canonical_prompt_harness} AS harness,
            session_id,
            ts AS prompt_ts
        FROM introspection.prompt_labels FINAL
        WHERE session_id != ''
            AND status != 'relabel_failed'
            AND position(prompt_key, '#attempt:') = 0
        UNION DISTINCT
        SELECT
            harness,
            coalesce(
                nullIf(attrs_string['session.id'], ''),
                nullIf(attrs_string['conversation.id'], ''),
                attrs_string['gen_ai.conversation.id']
            ) AS session_id,
            ts AS prompt_ts
        FROM introspection.logs
        WHERE event_name IN ('codex.user_prompt', 'user_prompt', 'omp.user_prompt', 'agy.user_prompt')
            AND (
                attrs_string['session.id'] != ''
                OR attrs_string['conversation.id'] != ''
                OR attrs_string['gen_ai.conversation.id'] != ''
            )
    ),
    prompt_sequence_labelled AS (
        SELECT
            p.harness AS harness,
            p.session_id AS session_id,
            p.prompt_ts AS label_ts,
            toUInt8(l.session_id != '') AS has_label,
            l.prompt_length AS prompt_length,
            l.task_type AS task_type,
            l.correction AS correction,
            l.correction_kind AS correction_kind,
            l.sentiment AS sentiment,
            l.classifier_version AS classifier_version,
            l.proactive_gap AS proactive_gap,
            l.handoff_intent AS handoff_intent,
            l.prompt_specificity AS prompt_specificity,
            l.complexity AS complexity,
            l.rework_severity AS rework_severity,
            l.friction_target AS friction_target
        FROM prompt_sequence AS p
        LEFT JOIN (
            SELECT
                harness,
                session_id,
                label_ts,
                any(prompt_length) AS prompt_length,
                any(task_type) AS task_type,
                any(correction) AS correction,
                any(correction_kind) AS correction_kind,
                any(sentiment) AS sentiment,
                any(classifier_version) AS classifier_version,
                any(proactive_gap) AS proactive_gap,
                any(handoff_intent) AS handoff_intent,
                any(prompt_specificity) AS prompt_specificity,
                any(complexity) AS complexity,
                any(rework_severity) AS rework_severity,
                any(friction_target) AS friction_target
            FROM labels
            GROUP BY harness, session_id, label_ts
        ) AS l
            ON l.harness = p.harness AND l.session_id = p.session_id AND l.label_ts = p.prompt_ts
    ),
    labelled_sessions AS (
        SELECT DISTINCT harness, session_id FROM labels
    ),
    omp_explicit_compaction_sessions AS (
        SELECT
            session_id,
            toDateTime64(min(occurred_at), 9, 'UTC') AS first_explicit_ts
        FROM introspection.hook_events
        WHERE producer = 'omp' AND event_type = 'compaction' AND session_id != ''
        GROUP BY session_id
    ),
    codex_subagent_sessions AS (
        SELECT DISTINCT harness, child_session_id
        FROM introspection.codex_spawn_sessions
        UNION DISTINCT
        SELECT DISTINCT
            harness,
            attrs_string['gen_ai.conversation.id'] AS child_session_id
        FROM introspection.spans
        WHERE harness = 'antigravity-cli'
            AND attrs_bool['agy.is_subagent']
            AND attrs_string['gen_ai.conversation.id'] != ''
    ),
    codex_spawn_parent_bucket AS (
        SELECT
            m.harness AS harness,
            m.child_session_id AS child_session_id,
            argMin(
                multiIf(
                    ptc.tc_workdir_bucket != '' AND NOT startsWith(ptc.tc_workdir_bucket, 'scratch:'), ptc.tc_workdir_bucket,
                    ptc.tc_project_bucket != '' AND ptc.tc_project_bucket != 'unattributed' AND NOT startsWith(ptc.tc_project_bucket, 'scratch:'), ptc.tc_project_bucket,
                    toString(psb.project_bucket) != '' AND toString(psb.project_bucket) != 'unattributed' AND NOT startsWith(toString(psb.project_bucket), 'scratch:'), toString(psb.project_bucket),
                    toString(rsb.project_bucket) != '' AND toString(rsb.project_bucket) != 'unattributed' AND NOT startsWith(toString(rsb.project_bucket), 'scratch:'), toString(rsb.project_bucket),
                    ptc.tc_workdir_bucket != '', ptc.tc_workdir_bucket,
                    ptc.tc_project_bucket != '' AND ptc.tc_project_bucket != 'unattributed', ptc.tc_project_bucket,
                    toString(psb.project_bucket) != '' AND toString(psb.project_bucket) != 'unattributed', toString(psb.project_bucket),
                    toString(rsb.project_bucket) != '' AND toString(rsb.project_bucket) != 'unattributed', toString(rsb.project_bucket),
                    ''
                ),
                m.spawn_ts
            ) AS parent_project_bucket
        FROM (
            SELECT
                e.harness AS harness,
                e.child_session_id AS child_session_id,
                e.direct_parent_session_id AS direct_parent_session_id,
                e.root_parent_session_id AS root_parent_session_id,
                e.spawn_ts AS spawn_ts,
                if(pw.task_id != '' AND e.spawn_ts <= pw.end_ts, pw.task_id, '') AS parent_task_id
            FROM (
                SELECT
                    s1.harness AS harness,
                    s1.child_session_id AS child_session_id,
                    s1.parent_session_id AS direct_parent_session_id,
                    coalesce(
                        nullIf(s4.parent_session_id, ''),
                        nullIf(s3.parent_session_id, ''),
                        nullIf(s2.parent_session_id, ''),
                        s1.parent_session_id
                    ) AS root_parent_session_id,
                    s1.spawn_ts AS spawn_ts
                FROM introspection.codex_spawn_sessions AS s1
                LEFT JOIN introspection.codex_spawn_sessions AS s2
                    ON s2.harness = s1.harness AND s2.child_session_id = s1.parent_session_id
                LEFT JOIN introspection.codex_spawn_sessions AS s3
                    ON s3.harness = s2.harness AND s3.child_session_id = s2.parent_session_id
                LEFT JOIN introspection.codex_spawn_sessions AS s4
                    ON s4.harness = s3.harness AND s4.child_session_id = s3.parent_session_id
            ) AS e
            ASOF LEFT JOIN task_windows AS pw
                ON pw.harness = e.harness AND pw.session_id = e.direct_parent_session_id AND e.spawn_ts >= pw.start_ts
        ) AS m
        LEFT JOIN task_tool_stats AS ptc
            ON ptc.harness = m.harness AND ptc.task_id = m.parent_task_id
        LEFT JOIN introspection.session_buckets_cache AS psb
            ON psb.session_id = m.direct_parent_session_id
        LEFT JOIN introspection.session_buckets_cache AS rsb
            ON rsb.session_id = m.root_parent_session_id
        GROUP BY m.harness, m.child_session_id
    ),
    joined AS (
        SELECT
            t.harness AS harness,
            t.session_id AS session_id,
            t.task_id AS task_id,
            t.start_ts AS start_ts,
            t.end_ts AS end_ts,
            t.provider AS provider,
            t.model AS model,
            t.response_model AS response_model,
            t.effort AS effort,
            tc.repo_key AS tc_repo_key,
            toString(t.project_bucket) AS to_project_bucket,
            tc.tc_workdir_bucket AS tc_workdir_bucket,
            tc.tc_project_bucket AS tc_project_bucket,
            csp.parent_project_bucket AS parent_project_bucket,
            toLowCardinality(if(toString(t.service_tier) != '', toString(t.service_tier), sc.root_service_tier)) AS service_tier,
            t.turn_index AS turn_index,
            if(sc.usage_calls > 0, sc.peak_input_tokens, CAST(NULL, 'Nullable(Float64)')) AS peak_input_tokens,
            if(sc.usage_calls > 0, sc.min_cache_rate, CAST(NULL, 'Nullable(Float64)')) AS min_cache_rate,
            toUInt8(sc.cache_cliff) AS cache_cliff,
            toUInt64(sc.usage_calls) AS usage_calls,
            toUInt64(sc.input_tokens) AS input_tokens,
            toUInt64(sc.cached_input) AS cached_input,
            toUInt64(sc.cache_creation_input) AS cache_creation_input,
            toUInt8(sc.cache_write_observed) AS cache_write_observed,
            toFloat64(sc.cost_usd) AS cost_usd,
            toFloat64(sc.subagent_cost_usd) AS subagent_cost_usd,
            toUInt64(sc.subagent_tokens) AS subagent_tokens,
            toFloat64(sc.cache_creation_5m_tokens) AS cache_creation_5m_tokens,
            toFloat64(sc.cache_creation_1h_tokens) AS cache_creation_1h_tokens,
            t.duration_seconds AS duration_seconds,
            least(t.duration_seconds, toFloat64(sc.model_time_s)) AS model_time_s,
            least(t.duration_seconds, toFloat64(tc.tool_time_s)) AS tool_time_s,
            greatest(0.0, t.duration_seconds - least(t.duration_seconds, toFloat64(sc.model_time_s)) - least(t.duration_seconds, toFloat64(tc.tool_time_s))) AS wait_time_s,
            t.model_steps AS model_steps,
            t.delegations AS delegations,
            if(
                sc.attributed_output_tokens > 0,
                toNullable(coalesce(t.output_tokens, 0.0) + toFloat64(sc.attributed_output_tokens)),
                t.output_tokens
            ) AS output_tokens,
            t.reasoning_tokens AS reasoning_tokens,
            if(
                t.reasoning_tokens IS NOT NULL AND t.model_steps > 0,
                toNullable(coalesce(t.reasoning_tokens, 0.0) / greatest(toFloat64(t.model_steps), 1.0)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS reasoning_per_step,
            if(
                t.reasoning_tokens IS NOT NULL AND t.output_tokens IS NOT NULL AND coalesce(t.output_tokens, 0.0) > 0,
                toNullable(least(100.0, 100.0 * coalesce(t.reasoning_tokens, 0.0) / if(coalesce(t.output_tokens, 0.0) > 0, coalesce(t.output_tokens, 0.0), 1.0))),
                CAST(NULL, 'Nullable(Float64)')
            ) AS reasoning_share,
            toUInt64(tc.tool_calls) AS tool_calls,
            toUInt64(tc.read_calls) AS read_calls,
            toUInt64(tc.search_calls) AS search_calls,
            toUInt64(tc.edit_calls) AS edit_calls,
            toUInt64(tc.verify_calls) AS verify_calls,
            toUInt64(tc.ask_user_calls) AS ask_user_calls,
            if(
                tc.edit_calls > 0,
                toNullable((tc.read_calls + tc.search_calls) / greatest(toFloat64(tc.edit_calls), 1.0)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS read_edit_ratio,
            toUInt64(tc.reads_before_first_edit) AS reads_before_first_edit,
            toUInt64(ef.unique_edited_files) AS unique_edited_files,
            toUInt64(ef.blind_edited_files) AS blind_edited_files,
            toUInt8(ef.test_file_edited) AS test_file_edited,
            toUInt8(tc.edit_calls > 0) AS edited_code,
            toUInt8(ef.edited_source_code) AS edited_source_code,
            toUInt8(ef.edited_docs_config) AS edited_docs_config,
            toUInt8(tc.edit_calls > 0 AND ef.unique_edited_files = 0) AS edited_untargeted,
            toLowCardinality(if(tc.verify_calls > 0, toString(tc.verify_depth), 'V_NONE')) AS verify_depth,
            toUInt8(tc.verified_after_last_edit) AS verified_after_last_edit,
            if(tc.verify_calls > 0, tc.last_verify_passed, CAST(NULL, 'Nullable(UInt8)')) AS last_verify_passed,
            toUInt8(tc.verify_calls > 0 AND toString(tc.verify_depth) = 'V_RED') AS abandoned_red_verify,
            toUInt64(tc.gate_bypasses) AS gate_bypasses,
            toUInt64(tc.failed_tool_calls) AS failed_tool_calls,
            toUInt64(tc.explicit_outcome_calls) AS explicit_outcome_calls,
            toUInt64(tc.edit_mismatch_errors) AS edit_mismatch_errors,
            toUInt64(tc.env_errors) AS env_errors,
            toUInt64(tc.mcp_errors) AS mcp_errors,
            toUInt64(tc.build_compile_errors) AS build_compile_errors,
            toUInt64(tc.runtime_errors) AS runtime_errors,
            toUInt64(tc.policy_blocked_calls) AS policy_blocked_calls,
            toUInt64(tc.doc_instruction_loads) + toUInt64(aux.log_instruction_loads) AS instruction_load_calls,
            toUInt8(tc.has_repeat) AS has_repeat,
            toUInt8(tc.has_loop) AS has_loop,
            if(
                tc.failed_tool_calls > 0,
                greatest(0.0, (toInt64(toUnixTimestamp64Nano(t.end_ts)) - toInt64(toUnixTimestamp64Nano(tc.first_failed_ts))) / 1e9),
                0.0
            ) AS post_first_error_s,
            toLowCardinality(tc.dominant_error_category) AS dominant_error_category,
            toUInt8(tc.ended_on_failed_tool) AS ended_on_failed_tool,
            toFloat64(ta.failure_recovery_seconds) AS failure_recovery_seconds,
            toFloat64(sc.failure_recovery_tokens) AS failure_recovery_tokens,
            toUInt32(ta.zero_edit_verify_flakes) AS zero_edit_verify_flakes,
            toUInt8(tc.post_edit_vcs_diff) AS post_edit_vcs_diff,
            toUInt32(ta.duplicate_exact_rereads) AS duplicate_exact_rereads,
            toUInt32(ta.error_burst_count) AS error_burst_count,
            toUInt8(ta.has_error_burst) AS has_error_burst,
            toUInt32(ta.edit_ping_pong_count) AS edit_ping_pong_count,
            toUInt8(ta.has_edit_ping_pong) AS has_edit_ping_pong,
            multiIf(
                t.harness = 'claude-code', toUInt32(aux.explicit_compaction_count),
                t.harness = 'oh-my-pi' AND (aux.explicit_compaction_count > 0 OR (ocs.session_id != '' AND t.start_ts >= ocs.first_explicit_ts)), toUInt32(aux.explicit_compaction_count),
                toUInt32(sc.inferred_compaction_count)
            ) AS compaction_count,
            multiIf(
                t.harness = 'claude-code', toUInt32(0),
                t.harness = 'oh-my-pi' AND (aux.explicit_compaction_count > 0 OR (ocs.session_id != '' AND t.start_ts >= ocs.first_explicit_ts)), toUInt32(0),
                toUInt32(sc.inferred_compaction_count)
            ) AS inferred_compaction_count,
            toUInt32(aux.sidecar_judge_calls) AS sidecar_judge_calls,
            toUInt64(aux.sidecar_judge_fired) AS sidecar_judge_fired,
            toFloat64(aux.sidecar_judge_seconds) AS sidecar_judge_seconds,
            toFloat64(aux.sidecar_judge_cost_usd) AS sidecar_judge_cost_usd,
            toUInt8(cs.child_session_id != '') AS is_subagent,
            t.interrupted AS interrupted,
            t.steered AS steered,
            t.errored AS errored,
            toUInt8(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND) AS labelled,
            toUInt8(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND AND o.classifier_version >= 2) AS v2_labelled,
            toUInt8(n.has_label = 1 AND n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.classifier_version >= 2) AS v2_followup_labelled,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, toUInt32(o.prompt_length), toUInt32(0)) AS prompt_length,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, o.task_type, '') AS task_type,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, o.sentiment, '') AS sentiment,
            if(
                ls.session_id != '' AND n.has_label = 1 AND n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE,
                toNullable(toUInt8(if(n.classifier_version >= 3, n.correction >= 0.6, n.correction >= 0.5))),
                CAST(NULL, 'Nullable(UInt8)')
            ) AS corrected_next,
            if(
                n.has_label = 1 AND n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND if(n.classifier_version >= 3, n.correction >= 0.6, n.correction >= 0.5),
                if(n.correction_kind IN ('', 'none'), 'unclassified_correction', n.correction_kind),
                ''
            ) AS correction_kind_next,
            toUInt8(
                ls.session_id != ''
                AND n.has_label = 1
                AND n.session_id != ''
                AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE
                AND if(n.classifier_version >= 3, n.correction >= 0.6, n.correction >= 0.5)
                AND n.correction_kind IN ('', 'none', 'unclassified_correction')
            ) AS unclassified_correction_next,
            if(n.has_label = 1 AND n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE, n.sentiment, '') AS sentiment_next,
            if(n.has_label = 1 AND n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE, n.task_type, '') AS next_task_type,
            if(
                n.session_id != '',
                toNullable(toFloat64(dateDiff('second', t.end_ts, n.label_ts))),
                CAST(NULL, 'Nullable(Float64)')
            ) AS next_seconds,
            if(
                t.harness = 'codex_exec'
                    OR ls.session_id = ''
                    OR NOT (n.has_label = 1 AND n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE),
                CAST(NULL, 'Nullable(UInt8)'),
                toNullable(toUInt8(n.task_type = 'continue' OR n.handoff_intent IN ('approve_continue', 'nudge_finish')))
            ) AS followed_by_continue,
            if(
                n.has_label = 1 AND n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.classifier_version >= 2,
                toNullable(toFloat32(n.proactive_gap)),
                CAST(NULL, 'Nullable(Float32)')
            ) AS proactive_gap_next,
            if(n.has_label = 1 AND n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE, n.handoff_intent, '') AS handoff_intent_next,
            if(
                o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND AND o.classifier_version >= 2,
                toNullable(toUInt8(o.prompt_specificity)),
                CAST(NULL, 'Nullable(UInt8)')
            ) AS prompt_specificity,
            if(
                o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND AND o.classifier_version >= 2,
                toNullable(toUInt8(o.complexity)),
                CAST(NULL, 'Nullable(UInt8)')
            ) AS complexity,
            if(
                n.has_label = 1 AND n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.classifier_version >= 2 AND if(n.classifier_version >= 3, n.correction >= 0.6, n.correction >= 0.5),
                toNullable(toUInt8(n.rework_severity)),
                CAST(NULL, 'Nullable(UInt8)')
            ) AS rework_severity_next,
            toLowCardinality(
                if(
                    o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND AND o.classifier_version >= 2,
                    toString(o.friction_target),
                    ''
                )
            ) AS friction_target,
            toLowCardinality(
                if(
                    n.has_label = 1 AND n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.classifier_version >= 2,
                    toString(n.friction_target),
                    ''
                )
            ) AS friction_target_next
        FROM tasks AS t
        LEFT JOIN labelled_sessions AS ls ON ls.harness = t.harness AND ls.session_id = t.session_id
        LEFT JOIN omp_explicit_compaction_sessions AS ocs ON t.harness = 'oh-my-pi' AND ocs.session_id = t.session_id
        LEFT JOIN codex_subagent_sessions AS cs ON cs.harness = t.harness AND cs.child_session_id = t.session_id
        LEFT JOIN codex_spawn_parent_bucket AS csp ON csp.harness = t.harness AND csp.child_session_id = t.session_id
        ASOF LEFT JOIN labels AS o
            ON o.harness = t.harness AND o.session_id = t.session_id AND t.label_before >= o.label_ts
        ASOF LEFT JOIN prompt_sequence_labelled AS n
            ON n.harness = t.harness AND n.session_id = t.session_id AND t.end_ts < n.label_ts
        LEFT JOIN task_session_calls AS sc ON sc.harness = t.harness AND sc.task_id = t.task_id
        LEFT JOIN task_tool_stats AS tc ON tc.harness = t.harness AND tc.task_id = t.task_id
        LEFT JOIN task_edit_files AS ef ON ef.harness = t.harness AND ef.task_id = t.task_id
        LEFT JOIN task_tool_anchors AS ta ON ta.harness = t.harness AND ta.task_id = t.task_id
        LEFT JOIN task_aux_events AS aux ON aux.harness = t.harness AND aux.task_id = t.task_id
    ),
    with_session_ctx AS (
        SELECT
            *,
            toLowCardinality(
                if(
                    tc_repo_key != '',
                    tc_repo_key,
                    coalesce(min(nullIf(tc_repo_key, '')) OVER (PARTITION BY harness, session_id), '')
                )
            ) AS repo_key,
            toLowCardinality(
                multiIf(
                    tc_workdir_bucket != '' AND NOT startsWith(tc_workdir_bucket, 'scratch:'), tc_workdir_bucket,
                    tc_project_bucket != '' AND tc_project_bucket != 'unattributed' AND NOT startsWith(tc_project_bucket, 'scratch:'), tc_project_bucket,
                    is_subagent = 1 AND parent_project_bucket != '' AND parent_project_bucket != 'unattributed' AND NOT startsWith(parent_project_bucket, 'scratch:'), parent_project_bucket,
                    to_project_bucket != '' AND to_project_bucket != 'unattributed' AND NOT startsWith(to_project_bucket, 'scratch:'), to_project_bucket,
                    tc_workdir_bucket != '', tc_workdir_bucket,
                    tc_project_bucket != '' AND tc_project_bucket != 'unattributed', tc_project_bucket,
                    is_subagent = 1 AND parent_project_bucket != '' AND parent_project_bucket != 'unattributed', parent_project_bucket,
                    to_project_bucket != '' AND to_project_bucket != 'unattributed', to_project_bucket,
                    {pb_diag_repo_key} != '', {pb_diag_repo_key},
                    'unattributed'
                )
            ) AS project_bucket,
            {pb_bucket_class_diag} AS bucket_class,
            sum(toUInt32(coalesce(corrected_next, 0) = 0)) OVER (
                PARTITION BY harness, session_id
                ORDER BY start_ts, task_id
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            ) AS chain_grp,
            toDate(start_ts) AS start_day,
            toHour(start_ts) AS start_hr,
            toMinute(start_ts) AS start_mn,
            toStartOfFiveMinutes(start_ts) AS start_bin5m,
            coalesce(output_tokens, 0.0) AS out_tok
        FROM joined
    ),
    hygiene_tools AS (
        SELECT
            harness,
            task_id,
            toUInt64(count()) AS tool_calls,
            toUInt8(countIf(action_kind = 'mutate_edit') > 0) AS edited_code,
            argMaxIf(
                toString(project_bucket),
                tuple(toUInt8(NOT startsWith(toString(project_bucket), 'scratch:')), ts, call_id),
                project_bucket != '' AND project_bucket != 'unattributed'
            ) AS tc_project_bucket
        FROM introspection.tool_calls_snapshot
        WHERE task_id != ''
        GROUP BY harness, task_id
    ),
    hygiene_base AS (
        SELECT
            t.harness AS harness,
            t.session_id AS session_id,
            t.start_ts AS start_ts,
            toDate(t.start_ts) AS start_day,
            t.model AS model,
            t.duration_seconds AS duration_seconds,
            t.model_steps AS model_steps,
            coalesce(t.output_tokens, 0.0) AS out_tok,
            toUInt64(ht.tool_calls) AS tool_calls,
            toUInt8(ht.edited_code) AS edited_code,
            multiIf(
                ht.tc_project_bucket != '' AND ht.tc_project_bucket != 'unattributed', ht.tc_project_bucket,
                toString(t.project_bucket) != '' AND toString(t.project_bucket) != 'unattributed', toString(t.project_bucket),
                'unattributed'
            ) AS project_bucket,
            toUInt8(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND) AS labelled,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, toUInt32(o.prompt_length), toUInt32(0)) AS prompt_length,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, o.task_type, '') AS task_type
        FROM tasks AS t
        ASOF LEFT JOIN labels AS o
            ON o.harness = t.harness AND o.session_id = t.session_id AND t.label_before >= o.label_ts
        LEFT JOIN hygiene_tools AS ht ON ht.harness = t.harness AND ht.task_id = t.task_id
    ),
    hygiene_sess_tt AS (
        SELECT harness, session_id, max(tt_cnt) AS max_tt_cnt
        FROM (
            SELECT harness, session_id, task_type, count() AS tt_cnt
            FROM hygiene_base
            GROUP BY harness, session_id, task_type
        )
        GROUP BY harness, session_id
    ),
    hygiene_sess_stats AS (
        SELECT
            b.harness AS harness,
            b.session_id AS session_id,
            min(b.start_day) AS sess_day,
            toHour(min(b.start_ts)) AS sess_hr,
            toMinute(min(b.start_ts)) AS sess_mn,
            toStartOfFiveMinutes(min(b.start_ts)) AS sess_bin5m,
            argMin(b.model, b.start_ts) AS sess_model,
            argMin(b.prompt_length, b.start_ts) AS sess_first_plen,
            count() AS sess_tasks,
            uniqExact(b.start_day) AS sess_active_days,
            quantile(0.5)(b.duration_seconds) AS sess_med_dur,
            sum(b.duration_seconds) AS sess_tot_dur,
            sum(b.tool_calls) AS sess_tot_tc,
            uniqExactIf(b.prompt_length, b.prompt_length > 0) AS sess_uniq_plen_nz,
            avg(b.labelled) AS sess_lbl_rate,
            avg(b.edited_code) AS sess_edit_rate,
            avg(b.project_bucket = 'unattributed') AS sess_repo_empty_rate,
            any(st.max_tt_cnt) / count() AS sess_top_tt_share
        FROM hygiene_base AS b
        INNER JOIN hygiene_sess_tt AS st ON b.harness = st.harness AND b.session_id = st.session_id
        GROUP BY b.harness, b.session_id
    ),
    hygiene_bin5m AS (
        SELECT
            harness,
            sess_bin5m,
            count() AS bin5m_all_sessions,
            countIf(sess_tasks = 1) AS bin5m_st_sessions
        FROM hygiene_sess_stats
        GROUP BY harness, sess_bin5m
    ),
    hygiene_hour AS (
        SELECT harness, sess_day, sess_hr, countIf(sess_tasks = 1) AS hr_st_sessions
        FROM hygiene_sess_stats
        GROUP BY harness, sess_day, sess_hr
    ),
    hygiene_global_day_lbl AS (
        SELECT start_day AS day, avg(labelled) AS global_lbl_rate
        FROM hygiene_base
        GROUP BY start_day
    ),
    hygiene_day_mn AS (
        SELECT harness, sess_day, sess_mn, countIf(sess_tasks = 1) AS day_mn_st_sessions
        FROM hygiene_sess_stats
        GROUP BY harness, sess_day, sess_mn
    ),
    hygiene_day_plen AS (
        SELECT
            harness,
            sess_day,
            sess_first_plen,
            countIf(sess_tasks = 1) AS day_plen_st_sessions,
            avgIf(sess_tot_tc, sess_tasks = 1) AS day_plen_avg_tc
        FROM hygiene_sess_stats
        WHERE sess_first_plen > 0
        GROUP BY harness, sess_day, sess_first_plen
    ),
    hygiene_day_model AS (
        SELECT
            harness,
            sess_day,
            sess_model,
            countIf(sess_tasks = 1) AS dm_st_sessions,
            avgIf(sess_lbl_rate, sess_tasks = 1) AS dm_st_lbl_rate,
            avgIf(sess_repo_empty_rate, sess_tasks = 1) AS dm_st_repo_empty_rate
        FROM hygiene_sess_stats
        GROUP BY harness, sess_day, sess_model
    ),
    hygiene_clones AS (
        SELECT harness, out_tok, model_steps, uniqExact(session_id) AS clone_sessions
        FROM hygiene_base
        WHERE out_tok >= 5000 AND model_steps >= 3
        GROUP BY harness, out_tok, model_steps
        HAVING (clone_sessions >= 3 AND model_steps >= 5)
            OR (clone_sessions >= 3 AND out_tok >= 50000)
            OR (clone_sessions >= 2 AND out_tok >= 50000 AND model_steps >= 20)
    )
SELECT
    b.harness AS harness,
    b.session_id AS session_id,
    b.task_id AS task_id,
    b.start_ts AS start_ts,
    b.end_ts AS end_ts,
    b.provider AS provider,
    b.model AS model,
    b.response_model AS response_model,
    b.effort AS effort,
    b.repo_key AS repo_key,
    b.turn_index AS turn_index,
    b.peak_input_tokens AS peak_input_tokens,
    b.min_cache_rate AS min_cache_rate,
    b.cache_cliff AS cache_cliff,
    b.usage_calls AS usage_calls,
    b.cost_usd AS cost_usd,
    b.duration_seconds AS duration_seconds,
    b.model_time_s AS model_time_s,
    b.tool_time_s AS tool_time_s,
    b.wait_time_s AS wait_time_s,
    b.model_steps AS model_steps,
    b.delegations AS delegations,
    b.output_tokens AS output_tokens,
    b.reasoning_tokens AS reasoning_tokens,
    b.reasoning_per_step AS reasoning_per_step,
    b.reasoning_share AS reasoning_share,
    b.tool_calls AS tool_calls,
    b.read_calls AS read_calls,
    b.search_calls AS search_calls,
    b.edit_calls AS edit_calls,
    b.verify_calls AS verify_calls,
    b.ask_user_calls AS ask_user_calls,
    b.read_edit_ratio AS read_edit_ratio,
    b.reads_before_first_edit AS reads_before_first_edit,
    b.unique_edited_files AS unique_edited_files,
    b.blind_edited_files AS blind_edited_files,
    b.test_file_edited AS test_file_edited,
    b.edited_code AS edited_code,
    b.edited_source_code AS edited_source_code,
    b.edited_docs_config AS edited_docs_config,
    b.edited_untargeted AS edited_untargeted,
    b.verify_depth AS verify_depth,
    b.verified_after_last_edit AS verified_after_last_edit,
    b.last_verify_passed AS last_verify_passed,
    b.abandoned_red_verify AS abandoned_red_verify,
    b.gate_bypasses AS gate_bypasses,
    b.failed_tool_calls AS failed_tool_calls,
    b.edit_mismatch_errors AS edit_mismatch_errors,
    b.env_errors AS env_errors,
    b.mcp_errors AS mcp_errors,
    b.has_repeat AS has_repeat,
    b.has_loop AS has_loop,
    b.post_first_error_s AS post_first_error_s,
    b.dominant_error_category AS dominant_error_category,
    b.interrupted AS interrupted,
    b.steered AS steered,
    b.errored AS errored,
    b.labelled AS labelled,
    b.prompt_length AS prompt_length,
    b.task_type AS task_type,
    b.sentiment AS sentiment,
    b.corrected_next AS corrected_next,
    b.correction_kind_next AS correction_kind_next,
    b.sentiment_next AS sentiment_next,
    b.next_task_type AS next_task_type,
    b.followed_by_continue AS followed_by_continue,
    if(
        coalesce(b.corrected_next, 0) = 1,
        toUInt32(
            sum(toUInt32(coalesce(b.corrected_next, 0) = 1)) OVER (
                PARTITION BY b.harness, b.session_id, b.chain_grp
                ORDER BY b.start_ts, b.task_id
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            )
        ),
        toUInt32(0)
    ) AS correction_chain_len,
    b.proactive_gap_next AS proactive_gap_next,
    b.handoff_intent_next AS handoff_intent_next,
    b.prompt_specificity AS prompt_specificity,
    b.complexity AS complexity,
    b.rework_severity_next AS rework_severity_next,
    -- Outcome-free structural hygiene filter using only provenance/volume/timing/input structure
    toUInt8(
        b.harness != 'codex_exec'
        AND lower(b.model) != 'fixture'
        AND positionCaseInsensitive(b.provider, 'smoke') = 0
        AND positionCaseInsensitive(b.provider, 'watchdog') = 0
        AND coalesce(ck.clone_sessions, 0) = 0
        AND NOT (
            (s.sess_tasks >= 15 AND s.sess_med_dur < 15.0 AND s.sess_edit_rate < 0.10
                AND s.sess_uniq_plen_nz <= 35 AND (s.sess_top_tt_share >= 0.85 OR s.sess_lbl_rate < 0.05))
            OR (s.sess_tasks >= 50 AND s.sess_med_dur < 20.0 AND s.sess_edit_rate = 0.0)
        )
        AND NOT (
            (s.sess_active_days >= 12 AND (s.sess_tasks / s.sess_active_days) <= 4.0 AND s.sess_uniq_plen_nz <= 10)
            OR (s.sess_tasks = 1 AND s.sess_mn = 0 AND dm.day_mn_st_sessions >= 5)
        )
        AND NOT (
            (s.sess_tasks = 1 AND (b5.bin5m_st_sessions >= 9 OR hs.hr_st_sessions >= 12))
            OR (b5.bin5m_all_sessions >= 18 AND s.sess_tasks <= 5 AND s.sess_lbl_rate < 0.30)
            OR (s.sess_tasks = 1 AND coalesce(dp.day_plen_st_sessions, 0) >= 5
                AND (s.sess_first_plen >= 200 OR coalesce(dp.day_plen_avg_tc, 99) < 1.0))
            OR (s.sess_tasks = 1 AND dms.dm_st_sessions >= 10 AND dms.dm_st_lbl_rate = 0
                AND dms.dm_st_repo_empty_rate >= 0.95 AND gdl.global_lbl_rate >= 0.50)
        )
        AND NOT (
            (s.sess_lbl_rate = 0 AND s.sess_repo_empty_rate = 1 AND gdl.global_lbl_rate >= 0.15 AND (
                (s.sess_tasks >= 8 AND s.sess_med_dur BETWEEN 22.0 AND 28.0)
                OR (s.sess_tasks <= 3 AND abs(s.sess_tot_dur - 1500.0) <= 30.0)
            ))
            OR (b.model_steps = 0 AND b.duration_seconds < 5.0)
            OR (b.out_tok = 0 AND b.duration_seconds < 1.0 AND b.tool_calls = 0 AND s.sess_tasks = 1)
        )
    ) AS is_structural_clean,
    -- Outcome-free interactive hygiene filter: structural clean + interactive bucket class
    toUInt8(
        is_structural_clean = 1
        AND b.bucket_class NOT IN ({pb_non_interactive_bucket_classes})
    ) AS is_clean_interactive,
    toLowCardinality(
        multiIf(
            b.abandoned_red_verify = 1, 'abandoned_red_verify',
            b.has_loop = 1 OR (b.verify_calls >= 3 AND b.failed_tool_calls >= 2), 'verification_thrash',
            b.edited_source_code = 1 AND b.verified_after_last_edit = 0 AND b.blind_edited_files > 0, 'blind_unverified_edit',
            b.edited_source_code = 1 AND b.verified_after_last_edit = 0, 'unverified_edit',
            b.blind_edited_files > 0, 'blind_edit',
            b.env_errors > 0
                OR b.mcp_errors > 0
                OR b.dominant_error_category IN ('permission_sandbox', 'timeout_oom', 'cli_usage'), 'env_tool_friction',
            b.ask_user_calls >= 1, 'clarification_turn',
            b.cache_cliff = 1 OR coalesce(b.peak_input_tokens, 0.0) >= 100000.0, 'high_context_or_cliff',
            b.edited_source_code = 1 AND b.verified_after_last_edit = 1 AND b.failed_tool_calls = 0, 'verified_clean_edit',
            b.failed_tool_calls = 0, 'clean_execution',
            'recovered_error'
        )
    ) AS behavioral_regime,
    toLowCardinality(
        multiIf(
            coalesce(b.corrected_next, 0) = 1 AND b.sentiment_next = 'frustrated', 'corrected_frustrated',
            coalesce(b.corrected_next, 0) = 1, 'corrected',
            coalesce(b.interrupted, 0) = 1, 'interrupted',
            coalesce(b.errored, 0) = 1, 'errored',
            b.abandoned_red_verify = 1, 'abandoned_red_verify',
            b.ended_on_failed_tool = 1, 'ended_on_failed_tool',
            coalesce(b.steered, 0) = 1, 'steered',
            b.friction_target_next IN ('assistant', 'environment_or_tooling') OR b.sentiment_next = 'frustrated', 'frustrated',
            coalesce(b.followed_by_continue, 0) = 1, 'continued',
            b.corrected_next IS NULL AND b.interrupted IS NULL AND b.errored IS NULL AND b.steered IS NULL, 'censored',
            coalesce(b.corrected_next, 0) = 0 AND b.failed_tool_calls = 0, 'clean_accepted',
            'accepted'
        )
    ) AS outcome_state,
    b.project_bucket AS project_bucket,
    b.bucket_class AS bucket_class,
    b.service_tier AS service_tier,
    b.subagent_cost_usd AS subagent_cost_usd,
    b.cache_creation_5m_tokens AS cache_creation_5m_tokens,
    b.cache_creation_1h_tokens AS cache_creation_1h_tokens,
    b.ended_on_failed_tool AS ended_on_failed_tool,
    b.failure_recovery_seconds AS failure_recovery_seconds,
    b.failure_recovery_tokens AS failure_recovery_tokens,
    b.zero_edit_verify_flakes AS zero_edit_verify_flakes,
    b.post_edit_vcs_diff AS post_edit_vcs_diff,
    b.duplicate_exact_rereads AS duplicate_exact_rereads,
    b.error_burst_count AS error_burst_count,
    b.has_error_burst AS has_error_burst,
    b.edit_ping_pong_count AS edit_ping_pong_count,
    b.has_edit_ping_pong AS has_edit_ping_pong,
    b.compaction_count AS compaction_count,
    b.inferred_compaction_count AS inferred_compaction_count,
    b.sidecar_judge_calls AS sidecar_judge_calls,
    b.sidecar_judge_seconds AS sidecar_judge_seconds,
    b.sidecar_judge_cost_usd AS sidecar_judge_cost_usd,
    b.friction_target AS friction_target,
    b.friction_target_next AS friction_target_next,
    b.build_compile_errors AS build_compile_errors,
    b.runtime_errors AS runtime_errors,
    b.policy_blocked_calls AS policy_blocked_calls,
    b.instruction_load_calls AS instruction_load_calls,
    b.sidecar_judge_fired AS sidecar_judge_fired,
    b.is_subagent AS is_subagent,
    b.next_seconds AS next_seconds,
    b.v2_labelled AS v2_labelled,
    b.unclassified_correction_next AS unclassified_correction_next,
    b.input_tokens AS input_tokens,
    b.cached_input AS cached_input,
    b.cache_creation_input AS cache_creation_input,
    b.subagent_tokens AS subagent_tokens,
    b.explicit_outcome_calls AS explicit_outcome_calls,
    b.cache_write_observed AS cache_write_observed,
    b.v2_followup_labelled AS v2_followup_labelled
FROM with_session_ctx AS b
INNER JOIN hygiene_sess_stats AS s ON b.harness = s.harness AND b.session_id = s.session_id
INNER JOIN hygiene_bin5m AS b5 ON b.harness = b5.harness AND s.sess_bin5m = b5.sess_bin5m
INNER JOIN hygiene_hour AS hs ON b.harness = hs.harness AND s.sess_day = hs.sess_day AND s.sess_hr = hs.sess_hr
INNER JOIN hygiene_global_day_lbl AS gdl ON s.sess_day = gdl.day
INNER JOIN hygiene_day_mn AS dm ON b.harness = dm.harness AND s.sess_day = dm.sess_day AND s.sess_mn = dm.sess_mn
INNER JOIN hygiene_day_model AS dms ON b.harness = dms.harness AND s.sess_day = dms.sess_day AND s.sess_model = dms.sess_model
LEFT JOIN hygiene_day_plen AS dp ON b.harness = dp.harness AND s.sess_day = dp.sess_day AND s.sess_first_plen = dp.sess_first_plen
LEFT JOIN hygiene_clones AS ck ON b.harness = ck.harness AND b.out_tok = ck.out_tok AND b.model_steps = ck.model_steps;
