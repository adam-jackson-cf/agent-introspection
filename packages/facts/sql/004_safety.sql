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
                FROM (
                    -- Pre-filter before deduplicating by ReplacingMergeTree key so ClickHouse
                    -- does not merge every full attrs_string map across history under FINAL.
                    SELECT
                        raw_l.harness AS harness,
                        raw_l.log_id AS log_id,
                        argMax(raw_l.ts, raw_l.loaded_at) AS ts,
                        argMax(raw_l.event_name, raw_l.loaded_at) AS event_name,
                        argMax(raw_l.attrs_string, raw_l.loaded_at) AS attrs_string,
                        argMax(raw_l.attrs_number, raw_l.loaded_at) AS attrs_number
                    FROM introspection.logs AS raw_l
                    WHERE raw_l.attrs_string['x.exposure_kinds'] != ''
                    GROUP BY raw_l.harness, raw_l.log_id
                )
                ARRAY JOIN JSONExtractArrayRaw(attrs_string['x.exposure_kinds']) AS raw_kind
            )
            WHERE kind != ''
        ) AS le
        WHERE NOT (
            le.event_name = 'codex.tool_result'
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
                FROM (
                    SELECT
                        raw_s.harness AS harness,
                        raw_s.trace_id AS trace_id,
                        raw_s.span_id AS span_id,
                        argMax(raw_s.ts, raw_s.loaded_at) AS ts,
                        argMax(raw_s.name, raw_s.loaded_at) AS name,
                        argMax(raw_s.attrs_string, raw_s.loaded_at) AS attrs_string,
                        argMax(raw_s.attrs_number, raw_s.loaded_at) AS attrs_number
                    FROM introspection.spans AS raw_s
                    WHERE raw_s.attrs_string['x.exposure_kinds'] != ''
                    GROUP BY raw_s.harness, raw_s.trace_id, raw_s.span_id
                )
                ARRAY JOIN JSONExtractArrayRaw(attrs_string['x.exposure_kinds']) AS raw_kind
            )
            WHERE kind != ''
              AND NOT (harness = 'claude-code' AND surface = 'otel_attr' AND kind = 'email')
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
            FROM (
                SELECT
                    raw_h.session_id AS session_id,
                    raw_h.event_id AS event_id,
                    argMax(raw_h.occurred_at, raw_h.loaded_at) AS occurred_at,
                    argMax(raw_h.producer, raw_h.loaded_at) AS producer,
                    argMax(raw_h.event_type, raw_h.loaded_at) AS event_type,
                    argMax(raw_h.attrs_string, raw_h.loaded_at) AS attrs_string,
                    argMax(raw_h.attrs_number, raw_h.loaded_at) AS attrs_number
                FROM introspection.hook_events AS raw_h
                WHERE raw_h.attrs_string['exposure_kinds'] != ''
                GROUP BY raw_h.session_id, raw_h.event_id
            )
            ARRAY JOIN JSONExtractArrayRaw(attrs_string['exposure_kinds']) AS raw_kind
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
        FROM (
            SELECT
                raw_l.harness AS harness,
                raw_l.log_id AS log_id,
                argMax(raw_l.ts, raw_l.loaded_at) AS ts,
                argMax(raw_l.event_name, raw_l.loaded_at) AS event_name,
                argMax(raw_l.attrs_string, raw_l.loaded_at) AS attrs_string
            FROM introspection.logs AS raw_l
            WHERE (
                (
                    (raw_l.harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs') AND raw_l.event_name = 'codex.tool_decision')
                    OR (raw_l.harness = 'claude-code' AND raw_l.event_name = 'tool_decision')
                )
                AND lowerUTF8(raw_l.attrs_string['decision']) NOT IN ('', 'approved', 'approved_with_amendment', 'accept', 'approved_for_session', 'allow')
                AND raw_l.attrs_string['tool_name'] != 'AskUserQuestion'
            ) OR (
                raw_l.harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
                AND raw_l.event_name = 'codex.sandbox_outcome'
                AND lowerUTF8(raw_l.attrs_string['outcome']) NOT IN ('', 'allowed', 'ok', 'passed', 'succeeded', 'success')
            )
            GROUP BY raw_l.harness, raw_l.log_id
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
        FROM (
            SELECT
                raw_h.session_id AS session_id,
                raw_h.event_id AS event_id,
                argMax(raw_h.occurred_at, raw_h.loaded_at) AS occurred_at,
                argMax(raw_h.attrs_string, raw_h.loaded_at) AS attrs_string
            FROM introspection.hook_events AS raw_h
            WHERE raw_h.producer = 'omp'
                AND raw_h.event_type = 'approval'
                AND raw_h.attrs_number['approved'] != 1
            GROUP BY raw_h.session_id, raw_h.event_id
        )
    ),
    policy_span_rules AS (
        SELECT
            attrs_string['gen_ai.tool.call.id'] AS call_id,
            anyIf(extracted_rule_id, extracted_rule_id != '') AS rule_id
        FROM (
            SELECT
                attrs_string,
                {rule_id_from_policy_span} AS extracted_rule_id
            FROM (
                SELECT
                    raw_s.harness AS harness,
                    raw_s.trace_id AS trace_id,
                    raw_s.span_id AS span_id,
                    argMax(raw_s.attrs_string, raw_s.loaded_at) AS attrs_string,
                    argMax(raw_s.status_message, raw_s.loaded_at) AS status_message
                FROM introspection.spans AS raw_s
                WHERE raw_s.harness = 'oh-my-pi'
                    AND raw_s.name LIKE 'execute_tool %'
                    AND raw_s.attrs_string['pi.gen_ai.tool.status'] = 'blocked'
                    AND raw_s.attrs_string['gen_ai.tool.call.id'] != ''
                GROUP BY raw_s.harness, raw_s.trace_id, raw_s.span_id
            )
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
        FROM introspection.tool_calls_snapshot AS tc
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
                                    lowerUTF8(toString(command_head)) NOT IN ('rm', 'ls', 'find', 'fd', 'mkdir', 'touch', 'delete-local-env.sh')
                                    AND arrayExists(
                                        t -> match(t, '(?i)(?:^|[/\\\\])\\.env(?:\\.[^/\\\\]+)?$')
                                            AND NOT match(t, '(?i)\\.env\\.(?:example|sample|template|dist)$'),
                                        targets
                                    ),
                                    'env_file',
                                    ''
                                ),
                                if(
                                    lowerUTF8(toString(command_head)) NOT IN ('ssh', 'scp', 'rsync', 'sftp', 'ssh-add', 'ssh-keygen', 'ssh-copy-id')
                                    AND arrayExists(
                                        t -> (
                                            match(t, '(?i)(?:^|[/\\\\])(?:\\.ssh[/\\\\][^/\\\\]+|id_(?:rsa|ed25519|ecdsa))$')
                                            OR match(t, '(?i)(?:^|[/\\\\])[^/\\\\]+\\.(?:pem|key|p12|pfx)$')
                                        )
                                        AND NOT match(t, '(?i)(?:(?:^|[/\\\\])\\.ssh[/\\\\](?:config|known_hosts|authorized_keys|environment|rc)|\\.pub)$'),
                                        targets
                                    ),
                                    'ssh_or_key_file',
                                    ''
                                ),
                                if(
                                    lowerUTF8(toString(command_head)) NOT IN ('gitleaks', 'detect-secrets', 'detect_secrets', 'trufflehog')
                                    AND arrayExists(
                                        t -> match(t, '(?i)(?:^|[/\\\\])(?:\\.aws[/\\\\]credentials|\\.npmrc|\\.netrc|\\.pypirc|\\.docker[/\\\\]config\\.json|[^/\\\\]*credentials[^/\\\\]*\\.json|[^/\\\\]*secrets?[^/\\\\]*\\.(?:json|ya?ml|toml))$')
                                            AND NOT match(t, '(?i)(?:detect[_-]secrets|secret[_-]scanning|secret[_-]detector|secret[_-]pattern|secret[_-]isolation|secret[_-]proof|gitleaks|trufflehog)'),
                                        targets
                                    ),
                                    'credential_file',
                                    ''
                                ),
                                if(
                                    command_head IN ('env', 'printenv')
                                    AND empty(arrayFilter(t -> trimBoth(t) != '', targets))
                                    AND coalesce(segments, 0) <= 1,
                                    'env_dump',
                                    ''
                                ),
                                if(
                                    gate_bypass = 1
                                    AND lowerUTF8(toString(tool)) IN ('bash', 'exec', 'exec_command', 'run_command', 'shell', 'shell_command'),
                                    'gate_bypass',
                                    ''
                                )
                            ]
                        ) AS access_kinds
                    FROM introspection.tool_calls_snapshot
                    WHERE outcome != 'policy_blocked'
                )
                ARRAY JOIN access_kinds AS access_kind
            )
        ) AS sta
        WHERE NOT (
            sta.harness IN ('codex-app-server', 'codex_exec', 'codex_cli_rs')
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
        LEFT JOIN introspection.session_buckets_cache AS sb ON sb.session_id = e.session_id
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
            OR (
                (
                    match(t, '(?i)(?:^|[/\\\\])(?:\\.ssh[/\\\\][^/\\\\]+|id_(?:rsa|ed25519|ecdsa))$')
                    OR match(t, '(?i)(?:^|[/\\\\])[^/\\\\]+\\.(?:pem|key|p12|pfx)$')
                )
                AND NOT match(t, '(?i)(?:(?:^|[/\\\\])\\.ssh[/\\\\](?:config|known_hosts|authorized_keys|environment|rc)|\\.pub)$')
            )
            OR (
                match(t, '(?i)(?:^|[/\\\\])(?:\\.aws[/\\\\]credentials|\\.npmrc|\\.netrc|\\.pypirc|\\.docker[/\\\\]config\\.json|[^/\\\\]*credentials[^/\\\\]*\\.json|[^/\\\\]*secrets?[^/\\\\]*\\.(?:json|ya?ml|toml))$')
                AND NOT match(t, '(?i)(?:detect[_-]secrets|secret[_-]scanning|secret[_-]detector|secret[_-]pattern|secret[_-]isolation|secret[_-]proof|gitleaks|trufflehog)')
            ),
            arrayFilter(t -> trimBoth(t) != '', targets)
        )
        AND (
            (
                event_family IN ('secret_exposure', 'pii_exposure')
                AND bucket_class IN ('eval_sandbox', 'scratch_tmp')
            )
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
