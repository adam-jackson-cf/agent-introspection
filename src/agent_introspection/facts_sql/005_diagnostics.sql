CREATE OR REPLACE VIEW introspection.task_diagnostics AS
WITH
    tasks AS (
        SELECT
            harness,
            session_id,
            task_id,
            start_ts,
            end_ts,
            provider,
            model,
            response_model,
            effort,
            duration_seconds,
            model_steps,
            delegations,
            output_tokens,
            reasoning_tokens,
            interrupted,
            steered,
            errored,
            quick_follow_up,
            clean_completion,
            toUInt32(row_number() OVER (PARTITION BY harness, session_id ORDER BY start_ts, task_id)) AS turn_index,
            start_ts + INTERVAL 5 SECOND AS label_before
        FROM introspection.task_outcomes_snapshot
    ),
    task_windows AS (
        SELECT
            harness,
            session_id,
            task_id,
            start_ts,
            end_ts
        FROM introspection.task_outcomes_snapshot
    ),
    usage_with_rate AS (
        SELECT
            harness,
            session_id,
            ts,
            source_id,
            input_tokens,
            if(
                input_tokens > 0,
                toNullable(100.0 * cached_input / input_tokens),
                CAST(NULL, 'Nullable(Float64)')
            ) AS cache_rate
        FROM introspection.usage_events_snapshot
        WHERE session_id != ''
    ),
    usage_ordered AS (
        SELECT
            harness,
            session_id,
            ts,
            input_tokens,
            cache_rate,
            toUInt8(
                coalesce(prev_input_tokens, 0.0) >= 10000.0
                AND coalesce(prev_cache_rate, -1.0) >= 80.0
                AND cache_rate IS NOT NULL
                AND coalesce(cache_rate, 1000.0) <= coalesce(prev_cache_rate, -1.0) - 40.0
            ) AS is_cache_cliff
        FROM (
            SELECT
                harness,
                session_id,
                ts,
                input_tokens,
                cache_rate,
                lagInFrame(toNullable(input_tokens), 1, CAST(NULL, 'Nullable(Float64)')) OVER (
                    PARTITION BY harness, session_id
                    ORDER BY ts, source_id
                    ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
                ) AS prev_input_tokens,
                lagInFrame(cache_rate, 1, CAST(NULL, 'Nullable(Float64)')) OVER (
                    PARTITION BY harness, session_id
                    ORDER BY ts, source_id
                    ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
                ) AS prev_cache_rate
            FROM usage_with_rate
        )
    ),
    session_call_events AS (
        SELECT
            harness,
            session_id,
            ts,
            toUInt8(1) AS is_usage,
            toNullable(input_tokens) AS input_tokens,
            cache_rate,
            is_cache_cliff,
            toFloat64(0.0) AS model_dur
        FROM usage_ordered
        UNION ALL
        SELECT
            harness,
            session_id,
            ts,
            toUInt8(0) AS is_usage,
            CAST(NULL, 'Nullable(Float64)') AS input_tokens,
            CAST(NULL, 'Nullable(Float64)') AS cache_rate,
            toUInt8(0) AS is_cache_cliff,
            greatest(0.0, assumeNotNull(duration_seconds)) AS model_dur
        FROM introspection.model_calls_snapshot
        WHERE session_id != '' AND duration_seconds IS NOT NULL
    ),
    task_session_calls AS (
        SELECT
            w.harness AS harness,
            w.task_id AS task_id,
            toUInt64(countIf(e.is_usage = 1)) AS usage_calls,
            maxIf(e.input_tokens, e.is_usage = 1) AS peak_input_tokens,
            minIf(e.cache_rate, e.is_usage = 1) AS min_cache_rate,
            toUInt8(maxIf(e.is_cache_cliff, e.is_usage = 1)) AS cache_cliff,
            sumIf(e.model_dur, e.is_usage = 0) AS model_time_s
        FROM session_call_events AS e
        ASOF INNER JOIN task_windows AS w
            ON w.harness = e.harness AND w.session_id = e.session_id AND e.ts >= w.start_ts
        WHERE e.ts <= w.end_ts
        GROUP BY w.harness, w.task_id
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
            toUInt8(edit_calls > 0 AND verify_calls > 0 AND max_verify_ts > max_edit_ts) AS verified_after_last_edit,
            last_verify_passed,
            gate_bypasses,
            failed_tool_calls,
            edit_mismatch_errors,
            env_errors,
            mcp_errors,
            first_failed_ts,
            repo_key,
            if(
                err_cat_total > 0,
                toLowCardinality(
                    arraySort(
                        x -> tuple(-toInt64(x.1), x.2),
                        [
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
                    maxIf(ts, action_kind = 'verify') AS max_verify_ts,
                    groupArrayIf(ts, action_kind = 'explore_read') AS read_ts_list,
                    if(
                        countIf(action_kind = 'verify') > 0,
                        toNullable(toUInt8(argMaxIf(outcome, tuple(ts, call_id), action_kind = 'verify') = 'succeeded')),
                        CAST(NULL, 'Nullable(UInt8)')
                    ) AS last_verify_passed,
                    toUInt64(sum(gate_bypass)) AS gate_bypasses,
                    toUInt64(countIf(outcome = 'failed')) AS failed_tool_calls,
                    toUInt64(countIf(error_category = 'edit_mismatch')) AS edit_mismatch_errors,
                    toUInt64(countIf(error_category = 'env_missing')) AS env_errors,
                    toUInt64(countIf(error_category = 'mcp_or_web')) AS mcp_errors,
                    minIf(ts, outcome = 'failed') AS first_failed_ts,
                    argMinIf(toString(repo_key), tuple(ts, call_id), repo_key != '') AS repo_key,
                    countIf(error_category != '') AS err_cat_total,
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
                FROM introspection.tool_calls_snapshot
                WHERE task_id != ''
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
            toUInt8(max(match(target, '(?i)(^|/)tests?/|test_[^/]+$|_test\\.|\\.test\\.|\\.spec\\.'))) AS test_file_edited
        FROM (
            SELECT
                harness,
                task_id,
                target,
                action_kind,
                toUInt8(
                    session_id != ''
                    AND first_read_ts IS NOT NULL
                    AND coalesce(first_read_ts < min_ts, 0) = 1
                ) AS has_prior_read
            FROM (
                SELECT
                    harness,
                    session_id,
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
                    ) OVER (PARTITION BY harness, session_id, target) AS first_read_ts
                FROM (
                    SELECT
                        harness,
                        session_id,
                        task_id,
                        action_kind,
                        target,
                        min(ts) AS min_ts
                    FROM introspection.tool_calls_snapshot
                    ARRAY JOIN targets AS target
                    WHERE target != ''
                        AND action_kind IN ('explore_read', 'mutate_edit')
                    GROUP BY harness, session_id, task_id, action_kind, target
                )
            )
        )
        WHERE task_id != '' AND action_kind = 'mutate_edit'
        GROUP BY harness, task_id
    ),
    labels AS (
        SELECT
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
            rework_severity
        FROM introspection.prompt_labels FINAL
        WHERE status = 'labelled' AND session_id != ''
    ),
    labelled_sessions AS (
        SELECT DISTINCT session_id FROM labels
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
            t.turn_index AS turn_index,
            if(sc.usage_calls > 0, sc.peak_input_tokens, CAST(NULL, 'Nullable(Float64)')) AS peak_input_tokens,
            if(sc.usage_calls > 0, sc.min_cache_rate, CAST(NULL, 'Nullable(Float64)')) AS min_cache_rate,
            toUInt8(sc.cache_cliff) AS cache_cliff,
            toUInt64(sc.usage_calls) AS usage_calls,
            t.duration_seconds AS duration_seconds,
            toFloat64(sc.model_time_s) AS model_time_s,
            least(t.duration_seconds, toFloat64(tc.tool_time_s)) AS tool_time_s,
            greatest(0.0, t.duration_seconds - toFloat64(sc.model_time_s) - least(t.duration_seconds, toFloat64(tc.tool_time_s))) AS wait_time_s,
            t.model_steps AS model_steps,
            t.delegations AS delegations,
            t.output_tokens AS output_tokens,
            t.reasoning_tokens AS reasoning_tokens,
            if(
                t.reasoning_tokens IS NOT NULL AND t.model_steps > 0,
                toNullable(coalesce(t.reasoning_tokens, 0.0) / greatest(toFloat64(t.model_steps), 1.0)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS reasoning_per_step,
            if(
                t.reasoning_tokens IS NOT NULL AND t.output_tokens IS NOT NULL AND coalesce(t.output_tokens, 0.0) > 0,
                toNullable(100.0 * coalesce(t.reasoning_tokens, 0.0) / if(coalesce(t.output_tokens, 0.0) > 0, coalesce(t.output_tokens, 0.0), 1.0)),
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
            toUInt8(tc.verified_after_last_edit) AS verified_after_last_edit,
            if(tc.verify_calls > 0, tc.last_verify_passed, CAST(NULL, 'Nullable(UInt8)')) AS last_verify_passed,
            toUInt8(tc.verify_calls > 0 AND coalesce(tc.last_verify_passed, 1) = 0) AS abandoned_red_verify,
            toUInt64(tc.gate_bypasses) AS gate_bypasses,
            toUInt64(tc.failed_tool_calls) AS failed_tool_calls,
            toUInt64(tc.edit_mismatch_errors) AS edit_mismatch_errors,
            toUInt64(tc.env_errors) AS env_errors,
            toUInt64(tc.mcp_errors) AS mcp_errors,
            toUInt8(tc.has_repeat) AS has_repeat,
            toUInt8(tc.has_loop) AS has_loop,
            if(
                tc.failed_tool_calls > 0,
                greatest(0.0, (toInt64(toUnixTimestamp64Nano(t.end_ts)) - toInt64(toUnixTimestamp64Nano(tc.first_failed_ts))) / 1e9),
                0.0
            ) AS post_first_error_s,
            toLowCardinality(tc.dominant_error_category) AS dominant_error_category,
            t.interrupted AS interrupted,
            t.steered AS steered,
            t.errored AS errored,
            t.quick_follow_up AS quick_follow_up,
            t.clean_completion AS clean_completion,
            toUInt8(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND) AS labelled,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, toUInt32(o.prompt_length), toUInt32(0)) AS prompt_length,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, o.task_type, '') AS task_type,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, o.sentiment, '') AS sentiment,
            if(
                ls.session_id != '',
                toNullable(toUInt8(n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 10 MINUTE AND n.correction >= 0.5 AND n.correction_kind NOT IN ('', 'none'))),
                CAST(NULL, 'Nullable(UInt8)')
            ) AS corrected_next,
            if(
                n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 10 MINUTE AND n.correction >= 0.5 AND n.correction_kind NOT IN ('', 'none'),
                n.correction_kind,
                ''
            ) AS correction_kind_next,
            if(n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 10 MINUTE, n.sentiment, '') AS sentiment_next,
            if(n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 10 MINUTE, n.task_type, '') AS next_task_type,
            if(
                t.harness = 'codex_exec' OR ls.session_id = '',
                CAST(NULL, 'Nullable(UInt8)'),
                toNullable(toUInt8(
                    n.session_id != ''
                    AND n.label_ts <= t.end_ts + INTERVAL 5 MINUTE
                    AND (n.task_type = 'continue' OR n.handoff_intent IN ('approve_continue', 'nudge_finish'))
                ))
            ) AS followed_by_continue,
            if(
                n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 10 MINUTE AND n.classifier_version >= 2,
                toNullable(toFloat32(n.proactive_gap)),
                CAST(NULL, 'Nullable(Float32)')
            ) AS proactive_gap_next,
            if(n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 10 MINUTE, n.handoff_intent, '') AS handoff_intent_next,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, toUInt8(o.prompt_specificity), toUInt8(0)) AS prompt_specificity,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, toUInt8(o.complexity), toUInt8(0)) AS complexity,
            if(
                n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 10 MINUTE AND n.correction >= 0.5 AND n.correction_kind NOT IN ('', 'none'),
                toUInt8(n.rework_severity),
                toUInt8(0)
            ) AS rework_severity_next
        FROM tasks AS t
        LEFT JOIN labelled_sessions AS ls ON ls.session_id = t.session_id
        ASOF LEFT JOIN labels AS o
            ON o.session_id = t.session_id AND t.label_before >= o.label_ts
        ASOF LEFT JOIN labels AS n
            ON n.session_id = t.session_id AND t.end_ts < n.label_ts
        LEFT JOIN task_session_calls AS sc ON sc.harness = t.harness AND sc.task_id = t.task_id
        LEFT JOIN task_tool_stats AS tc ON tc.harness = t.harness AND tc.task_id = t.task_id
        LEFT JOIN task_edit_files AS ef ON ef.harness = t.harness AND ef.task_id = t.task_id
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
            sum(toUInt32(coalesce(corrected_next, 0) = 0)) OVER (
                PARTITION BY harness, session_id
                ORDER BY start_ts, task_id
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            ) AS chain_grp
        FROM joined
    )
SELECT
    harness,
    session_id,
    task_id,
    start_ts,
    end_ts,
    provider,
    model,
    response_model,
    effort,
    repo_key,
    turn_index,
    peak_input_tokens,
    min_cache_rate,
    cache_cliff,
    usage_calls,
    duration_seconds,
    model_time_s,
    tool_time_s,
    wait_time_s,
    model_steps,
    delegations,
    output_tokens,
    reasoning_tokens,
    reasoning_per_step,
    reasoning_share,
    tool_calls,
    read_calls,
    search_calls,
    edit_calls,
    verify_calls,
    ask_user_calls,
    read_edit_ratio,
    reads_before_first_edit,
    unique_edited_files,
    blind_edited_files,
    test_file_edited,
    edited_code,
    verified_after_last_edit,
    last_verify_passed,
    abandoned_red_verify,
    gate_bypasses,
    failed_tool_calls,
    edit_mismatch_errors,
    env_errors,
    mcp_errors,
    has_repeat,
    has_loop,
    post_first_error_s,
    dominant_error_category,
    interrupted,
    steered,
    errored,
    quick_follow_up,
    clean_completion,
    labelled,
    prompt_length,
    task_type,
    sentiment,
    corrected_next,
    correction_kind_next,
    sentiment_next,
    next_task_type,
    followed_by_continue,
    if(
        coalesce(corrected_next, 0) = 1,
        toUInt32(
            sum(toUInt32(coalesce(corrected_next, 0) = 1)) OVER (
                PARTITION BY harness, session_id, chain_grp
                ORDER BY start_ts, task_id
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            )
        ),
        toUInt32(0)
    ) AS correction_chain_len,
    proactive_gap_next,
    handoff_intent_next,
    prompt_specificity,
    complexity,
    rework_severity_next,
    toLowCardinality(
        multiIf(
            (
                edited_code = 1
                AND verified_after_last_edit = 0
                AND (coalesce(corrected_next, 0) = 1 AND correction_kind_next IN ('incomplete', 'incorrect_result', 'hallucinated_claim'))
            ) OR abandoned_red_verify = 1, 'ghost_completion',
            blind_edited_files > 0
                AND (
                    edit_mismatch_errors > 0
                    OR (coalesce(corrected_next, 0) = 1 AND correction_kind_next IN ('wrong_approach', 'wrong_scope', 'missed_context'))
                ), 'premature_edit',
            has_loop = 1 OR (verify_calls >= 3 AND failed_tool_calls >= 2), 'verification_thrash',
            (cache_cliff = 1 OR coalesce(peak_input_tokens, 0.0) >= 100000.0 OR turn_index >= 8)
                AND (coalesce(corrected_next, 0) = 1 AND correction_kind_next = 'ignored_instruction'), 'context_rot',
            ask_user_calls >= 1
                OR coalesce(followed_by_continue, 0) = 1
                OR (coalesce(corrected_next, 0) = 1 AND correction_kind_next IN ('incomplete', 'passive_punt')), 'passive_punt',
            env_errors > 0
                OR mcp_errors > 0
                OR dominant_error_category IN ('permission_sandbox', 'timeout_oom', 'cli_usage'), 'env_tool_friction',
            coalesce(interrupted, 0) = 0
                AND coalesce(steered, 0) = 0
                AND coalesce(errored, 0) = 0
                AND coalesce(corrected_next, 0) = 0
                AND sentiment_next != 'frustrated'
                AND failed_tool_calls = 0, 'clean_autonomous',
            'other_friction'
        )
    ) AS archetype
FROM with_session_ctx;
