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
            end_ts
        FROM introspection.task_outcomes_snapshot
    ),
    task_trace_map AS (
        SELECT
            harness,
            trace_id,
            any(task_id) AS task_id
        FROM task_windows
        WHERE harness IN ('claude-code', 'oh-my-pi') AND trace_id != ''
        GROUP BY harness, trace_id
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
            if(
                input_tokens > 0,
                toNullable(100.0 * cached_input / input_tokens),
                CAST(NULL, 'Nullable(Float64)')
            ) AS cache_rate,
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
            ) AS cost_usd
        FROM introspection.usage_events_snapshot
        WHERE session_id != '' OR trace_id != ''
    ),
    usage_ordered AS (
        SELECT
            harness,
            session_id,
            trace_id,
            ts,
            input_tokens,
            cache_rate,
            cost_usd,
            toUInt8(
                is_subagent = 0
                AND coalesce(prev_input_tokens, 0.0) >= 10000.0
                AND coalesce(prev_cache_rate, -1.0) >= 80.0
                AND cache_rate IS NOT NULL
                AND coalesce(cache_rate, 1000.0) <= coalesce(prev_cache_rate, -1.0) - 40.0
            ) AS is_cache_cliff
        FROM (
            SELECT
                harness,
                session_id,
                trace_id,
                is_subagent,
                ts,
                input_tokens,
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
    trace_usage_events AS (
        SELECT
            tm.harness AS harness,
            tm.task_id AS task_id,
            toUInt8(1) AS is_usage,
            toNullable(u.input_tokens) AS input_tokens,
            u.cache_rate AS cache_rate,
            u.is_cache_cliff AS is_cache_cliff,
            u.cost_usd AS cost_usd,
            toFloat64(0.0) AS model_dur
        FROM usage_ordered AS u
        INNER JOIN task_trace_map AS tm
            ON tm.harness = u.harness AND tm.trace_id = u.trace_id
        WHERE u.harness IN ('claude-code', 'oh-my-pi') AND u.trace_id != ''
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
            cost_usd,
            toFloat64(0.0) AS model_dur
        FROM usage_ordered
        WHERE session_id != ''
            AND NOT (
                harness IN ('claude-code', 'oh-my-pi')
                AND trace_id != ''
                AND (harness, trace_id) IN (SELECT harness, trace_id FROM task_trace_map)
            )
        UNION ALL
        SELECT
            harness,
            session_id,
            ts,
            toUInt8(0) AS is_usage,
            CAST(NULL, 'Nullable(Float64)') AS input_tokens,
            CAST(NULL, 'Nullable(Float64)') AS cache_rate,
            toUInt8(0) AS is_cache_cliff,
            toFloat64(0.0) AS cost_usd,
            greatest(0.0, assumeNotNull(duration_seconds)) AS model_dur
        FROM introspection.model_calls_snapshot
        WHERE session_id != '' AND duration_seconds IS NOT NULL
    ),
    task_session_calls AS (
        SELECT
            harness,
            task_id,
            toUInt64(countIf(is_usage = 1)) AS usage_calls,
            maxIf(input_tokens, is_usage = 1) AS peak_input_tokens,
            minIf(cache_rate, is_usage = 1) AS min_cache_rate,
            toUInt8(maxIf(is_cache_cliff, is_usage = 1)) AS cache_cliff,
            sumIf(cost_usd, is_usage = 1) AS cost_usd,
            sumIf(model_dur, is_usage = 0) AS model_time_s
        FROM (
            SELECT
                harness,
                task_id,
                is_usage,
                input_tokens,
                cache_rate,
                is_cache_cliff,
                cost_usd,
                model_dur
            FROM trace_usage_events
            UNION ALL
            SELECT
                w.harness AS harness,
                w.task_id AS task_id,
                e.is_usage AS is_usage,
                e.input_tokens AS input_tokens,
                e.cache_rate AS cache_rate,
                e.is_cache_cliff AS is_cache_cliff,
                e.cost_usd AS cost_usd,
                e.model_dur AS model_dur
            FROM session_call_events AS e
            ASOF INNER JOIN task_windows AS w
                ON w.harness = e.harness AND w.session_id = e.session_id AND e.ts >= w.start_ts
            WHERE e.ts <= w.end_ts
        )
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
                        AND hasAny(verification_kinds, ['lint_format', 'lint'])
                        AND outcome = 'succeeded'
                    )) AS green_lint_calls,
                    maxIf(
                        ts,
                        action_kind = 'verify'
                        AND hasAny(verification_kinds, ['lint_format', 'lint'])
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
            toFloat64(sc.cost_usd) AS cost_usd,
            t.duration_seconds AS duration_seconds,
            least(t.duration_seconds, toFloat64(sc.model_time_s)) AS model_time_s,
            least(t.duration_seconds, toFloat64(tc.tool_time_s)) AS tool_time_s,
            greatest(0.0, t.duration_seconds - least(t.duration_seconds, toFloat64(sc.model_time_s)) - least(t.duration_seconds, toFloat64(tc.tool_time_s))) AS wait_time_s,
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
                ls.session_id != '' AND n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE,
                toNullable(toUInt8(n.correction >= 0.5)),
                CAST(NULL, 'Nullable(UInt8)')
            ) AS corrected_next,
            if(
                n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.correction >= 0.5,
                if(n.correction_kind IN ('', 'none'), 'unclassified_correction', n.correction_kind),
                ''
            ) AS correction_kind_next,
            if(n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE, n.sentiment, '') AS sentiment_next,
            if(n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE, n.task_type, '') AS next_task_type,
            if(
                t.harness = 'codex_exec'
                    OR ls.session_id = ''
                    OR NOT (n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE),
                CAST(NULL, 'Nullable(UInt8)'),
                toNullable(toUInt8(n.task_type = 'continue' OR n.handoff_intent IN ('approve_continue', 'nudge_finish')))
            ) AS followed_by_continue,
            if(
                n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.classifier_version >= 2,
                toNullable(toFloat32(n.proactive_gap)),
                CAST(NULL, 'Nullable(Float32)')
            ) AS proactive_gap_next,
            if(n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE, n.handoff_intent, '') AS handoff_intent_next,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, toUInt8(o.prompt_specificity), toUInt8(0)) AS prompt_specificity,
            if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, toUInt8(o.complexity), toUInt8(0)) AS complexity,
            if(
                n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.correction >= 0.5,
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
            ) AS chain_grp,
            toDate(start_ts) AS start_day,
            toHour(start_ts) AS start_hr,
            toMinute(start_ts) AS start_mn,
            toStartOfFiveMinutes(start_ts) AS start_bin5m,
            coalesce(output_tokens, 0.0) AS out_tok
        FROM joined
    ),
    hygiene_sess_tt AS (
        SELECT harness, session_id, max(tt_cnt) AS max_tt_cnt
        FROM (
            SELECT harness, session_id, task_type, count() AS tt_cnt
            FROM with_session_ctx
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
            avg(b.repo_key = '') AS sess_repo_empty_rate,
            avg(coalesce(b.clean_completion, 0)) AS sess_clean_rate,
            avg(coalesce(b.corrected_next, 0)) AS sess_corr_rate,
            avg(coalesce(b.interrupted, 0)) AS sess_intr_rate,
            any(st.max_tt_cnt) / count() AS sess_top_tt_share
        FROM with_session_ctx AS b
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
    hygiene_day AS (
        SELECT
            harness,
            sess_day,
            countIf(sess_tasks = 1) AS day_st_sessions,
            avgIf(sess_clean_rate, sess_tasks = 1) AS day_st_clean_rate,
            avgIf(sess_corr_rate, sess_tasks = 1) AS day_st_corr_rate,
            countIf(sess_lbl_rate = 0 AND sess_repo_empty_rate = 1 AND sess_intr_rate > 0) AS day_unlbl_intr_sessions
        FROM hygiene_sess_stats
        GROUP BY harness, sess_day
    ),
    hygiene_global_day_lbl AS (
        SELECT start_day AS day, avg(labelled) AS global_lbl_rate
        FROM with_session_ctx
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
            avgIf(sess_clean_rate, sess_tasks = 1) AS dm_st_clean_rate,
            avgIf(sess_repo_empty_rate, sess_tasks = 1) AS dm_st_repo_empty_rate
        FROM hygiene_sess_stats
        GROUP BY harness, sess_day, sess_model
    ),
    hygiene_clones AS (
        SELECT harness, out_tok, model_steps, uniqExact(session_id) AS clone_sessions
        FROM with_session_ctx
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
    b.quick_follow_up AS quick_follow_up,
    b.clean_completion AS clean_completion,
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
    -- Retrospective research filter adding outcome-conditioned cohort heuristics
    toUInt8(
        b.harness != 'codex_exec'
        AND lower(b.model) != 'fixture'
        AND positionCaseInsensitive(b.provider, 'smoke') = 0
        AND positionCaseInsensitive(b.provider, 'watchdog') = 0
        AND coalesce(ck.clone_sessions, 0) = 0
        AND NOT (
            (s.sess_tasks >= 15 AND s.sess_med_dur < 15.0 AND s.sess_edit_rate < 0.10
                AND s.sess_uniq_plen_nz <= 35 AND (s.sess_top_tt_share >= 0.85 OR s.sess_lbl_rate < 0.05))
            OR (s.sess_tasks >= 50 AND s.sess_med_dur < 20.0 AND s.sess_edit_rate = 0.0 AND s.sess_clean_rate < 0.10)
        )
        AND NOT (
            (s.sess_active_days >= 12 AND (s.sess_tasks / s.sess_active_days) <= 4.0 AND s.sess_uniq_plen_nz <= 10)
            OR (s.sess_tasks = 1 AND s.sess_mn = 0 AND dm.day_mn_st_sessions >= 5)
        )
        AND NOT (
            (s.sess_tasks = 1 AND (b5.bin5m_st_sessions >= 9 OR hs.hr_st_sessions >= 12))
            OR (b5.bin5m_all_sessions >= 18 AND s.sess_tasks <= 5 AND s.sess_lbl_rate < 0.30)
            OR (s.sess_tasks = 1 AND ds.day_st_sessions >= 60 AND ds.day_st_clean_rate >= 0.92 AND ds.day_st_corr_rate = 0)
            OR (s.sess_tasks = 1 AND coalesce(dp.day_plen_st_sessions, 0) >= 5
                AND (s.sess_first_plen >= 200 OR coalesce(dp.day_plen_avg_tc, 99) < 1.0))
            OR (s.sess_tasks = 1 AND dms.dm_st_sessions >= 10 AND dms.dm_st_lbl_rate = 0
                AND dms.dm_st_clean_rate >= 0.95 AND dms.dm_st_repo_empty_rate >= 0.95 AND gdl.global_lbl_rate >= 0.50)
        )
        AND NOT (
            (s.sess_lbl_rate = 0 AND s.sess_repo_empty_rate = 1 AND gdl.global_lbl_rate >= 0.15 AND (
                (s.sess_intr_rate > 0 AND (ds.day_unlbl_intr_sessions >= 6 OR (s.sess_tasks >= 8 AND s.sess_med_dur BETWEEN 22.0 AND 28.0)))
                OR (s.sess_tasks <= 3 AND abs(s.sess_tot_dur - 1500.0) <= 30.0)
            ))
            OR (b.model_steps = 0 AND b.duration_seconds < 5.0)
            OR (b.out_tok = 0 AND b.duration_seconds < 1.0 AND b.tool_calls = 0 AND s.sess_tasks = 1)
        )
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
            b.sentiment_next = 'frustrated', 'frustrated',
            coalesce(b.followed_by_continue, 0) = 1, 'continued',
            b.corrected_next IS NULL AND b.clean_completion IS NULL, 'censored',
            coalesce(b.clean_completion, 0) = 1, 'clean_accepted',
            'accepted'
        )
    ) AS outcome_state,
    toLowCardinality(
        multiIf(
            (
                b.edited_code = 1
                AND b.verified_after_last_edit = 0
                AND (coalesce(b.corrected_next, 0) = 1 AND b.correction_kind_next IN ('incomplete', 'incorrect_result', 'hallucinated_claim'))
            ) OR b.abandoned_red_verify = 1, 'ghost_completion',
            b.blind_edited_files > 0
                AND (
                    b.edit_mismatch_errors > 0
                    OR (coalesce(b.corrected_next, 0) = 1 AND b.correction_kind_next IN ('wrong_approach', 'wrong_scope', 'missed_context'))
                ), 'premature_edit',
            b.has_loop = 1 OR (b.verify_calls >= 3 AND b.failed_tool_calls >= 2), 'verification_thrash',
            (b.cache_cliff = 1 OR coalesce(b.peak_input_tokens, 0.0) >= 100000.0 OR b.turn_index >= 8)
                AND (coalesce(b.corrected_next, 0) = 1 AND b.correction_kind_next = 'ignored_instruction'), 'context_rot',
            b.ask_user_calls >= 1
                OR coalesce(b.followed_by_continue, 0) = 1
                OR (coalesce(b.corrected_next, 0) = 1 AND b.correction_kind_next IN ('incomplete', 'passive_punt')), 'passive_punt',
            b.env_errors > 0
                OR b.mcp_errors > 0
                OR b.dominant_error_category IN ('permission_sandbox', 'timeout_oom', 'cli_usage'), 'env_tool_friction',
            coalesce(b.interrupted, 0) = 0
                AND coalesce(b.errored, 0) = 0
                AND coalesce(b.corrected_next, 0) = 0
                AND b.sentiment_next != 'frustrated'
                AND b.failed_tool_calls = 0, 'clean_autonomous',
            'other_friction'
        )
    ) AS archetype
FROM with_session_ctx AS b
INNER JOIN hygiene_sess_stats AS s ON b.harness = s.harness AND b.session_id = s.session_id
INNER JOIN hygiene_bin5m AS b5 ON b.harness = b5.harness AND s.sess_bin5m = b5.sess_bin5m
INNER JOIN hygiene_hour AS hs ON b.harness = hs.harness AND s.sess_day = hs.sess_day AND s.sess_hr = hs.sess_hr
INNER JOIN hygiene_day AS ds ON b.harness = ds.harness AND s.sess_day = ds.sess_day
INNER JOIN hygiene_global_day_lbl AS gdl ON s.sess_day = gdl.day
INNER JOIN hygiene_day_mn AS dm ON b.harness = dm.harness AND s.sess_day = dm.sess_day AND s.sess_mn = dm.sess_mn
INNER JOIN hygiene_day_model AS dms ON b.harness = dms.harness AND s.sess_day = dms.sess_day AND s.sess_model = dms.sess_model
LEFT JOIN hygiene_day_plen AS dp ON b.harness = dp.harness AND s.sess_day = dp.sess_day AND s.sess_first_plen = dp.sess_first_plen
LEFT JOIN hygiene_clones AS ck ON b.harness = ck.harness AND b.out_tok = ck.out_tok AND b.model_steps = ck.model_steps;
