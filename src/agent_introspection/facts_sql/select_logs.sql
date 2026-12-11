WITH
    base AS (
        WITH
            attributes_string['event.name'] AS event,
            event = 'codex.tool_result' AS is_codex_tool_result,
            if(is_codex_tool_result, attributes_string['arguments'], '') AS args,
            if(is_codex_tool_result, attributes_string['output'], '') AS out,
            JSONExtractString(args, 'cmd') AS json_cmd,
            if(json_cmd != '', json_cmd, extract(args, '["'']?cmd["'']?\\s*:\\s*["''`]([^"''`]+)')) AS cmd,
            arrayFilter(
                t -> t != '' AND NOT match(t, '^[A-Za-z_][A-Za-z0-9_]*='),
                splitByRegexp('\\s+', cmd)
            ) AS cmd_tokens,
{command_shape}
            arrayFilter(
                t -> NOT startsWith(t, '-')
                    AND match(t, '^[~.]{0,2}/?[A-Za-z0-9_.@+-]+(/[A-Za-z0-9_.@+-]+)*/?$')
                    AND (
                        position(t, '/') > 0
                        OR match(t, '\\.(md|py|ts|tsx|js|mjs|json|jsonl|toml|ya?ml|sh|sql|txt|lock|css|html|rs|go|sqlite3?|cfg|ini|csv|xml|plist|log)$')
                        OR match(t, '(?i)^(?:\\.env(?:\\.[A-Za-z0-9_.-]+)?|\\.npmrc|\\.netrc|\\.pypirc|id_(?:rsa|ed25519|ecdsa)(?:\\.pub)?|[A-Za-z0-9_.@+-]+\\.(?:pem|key|p12|pfx))$')
                    )
                    AND NOT match(t, '^[0-9.]+$'),
                arrayMap(t -> replaceRegexpAll(t, '^["'']+|["'';,)]+$', ''), arraySlice(cmd_tokens, 2))
            ) AS command_paths,
            arraySlice(
                arrayDistinct(
                    arrayMap(
                        p -> substring(
                            replaceRegexpAll(
                                replaceRegexpAll(
                                    replaceRegexpAll(
                                        replaceRegexpAll(
                                            trimBoth(p),
                                            '([a-zA-Z][a-zA-Z0-9+.-]*://[^\\s/@:]*:)[^\\s/?#@]+(@)',
                                            '\\1[REDACTED]\\2'
                                        ),
                                        '([a-zA-Z][a-zA-Z0-9+.-]*://[^\\s?#]+)\\?[^\\s]*',
                                        '\\1'
                                    ),
                                    '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                    '~'
                                ),
                                '(?:/private)?/(?:Users|home)/[^/\\s;:,]+|/root($|[/\\s;:,])',
                                '~\\1'
                            ),
                            1,
                            300
                        ),
                        arrayConcat(
                            extractAll(args, '\\*\\*\\* (?:Update|Add|Delete) File: ([^\\n\\\\]+)'),
                            if(JSONExtractString(args, 'path') != '', [JSONExtractString(args, 'path')], []),
                            command_paths
                        )
                    )
                ),
                1,
                20
            ) AS targets,
            coalesce(
                nullIf(extract(out, 'Process exited with code (-?\\d+)'), ''),
                nullIf(extract(out, '^Exit code: (-?\\d+)'), '')
            ) AS exit_code,
            arrayFilter(
                l -> l != '' AND NOT match(
                    l,
                    '^(Chunk ID|Wall time|Process exited|Exit code|Original token count|Output:|Script completed|Script running)'
                ),
                splitByChar('\n', out)
            ) AS output_lines,
            arrayLast(
                l -> match(l, '^[A-Za-z_][A-Za-z0-9_.]*(Error|Exception|Exit|Interrupt)(\\s*\\[[A-Z_]+\\])?(:|$)'),
                output_lines
            ) AS exception_line,
            arrayFirst(
                l -> match(l, '(?i)(error|fail|denied|not permitted|no such|traceback|exception|cannot|can''t|invalid|not found)')
                    AND NOT match(l, '^\\s*(Traceback \\(most recent call last\\):|triggerUncaughtException\\(|at |File "|node:internal|throw |raise |Script (failed|error:?)\\s*$|error: script "[^"]*" exited|={3,}|- Status: failed)'),
                output_lines
            ) AS specific_line,
            multiIf(
                exception_line != '', exception_line,
                specific_line != '', specific_line,
                arrayFirst(
                    l -> match(l, '(?i)(error|fail|denied|not permitted|no such|traceback|exception|cannot|can''t|invalid|not found)'),
                    output_lines
                )
            ) AS error_line,
            if(
                match(substringUTF8(error_line, 1, 80), '(?i)(error|fail|denied|not permitted|no such|traceback|exception|cannot|can''t|invalid|not found)'),
                error_line,
                extract(error_line, '(?i)((error|fail|denied|not permitted|no such|traceback|exception|cannot|can''t|invalid|not found).*)')
            ) AS error_window,
            is_codex_tool_result AND (
                attributes_string['success'] = 'false' OR (exit_code IS NOT NULL AND exit_code != '0')
            ) AS failed,
            substringUTF8(resources_string['service.version'], 1, 64) AS service_version,
            substringUTF8(resources_string['host.name'], 1, 128) AS host_name,
            concat(
                attributes_string['prompt'],
                ' ',
                attributes_string['prompt_text'],
                ' ',
                attributes_string['user_prompt'],
                ' ',
                if(event = 'agy.user_prompt', concat(attributes_string['agy.prompt'], ' ', body), '')
            ) AS raw_prompt_text,
            concat(attributes_string['error'], ' ', attributes_string['errorMessage'], ' ', attributes_string['error.message']) AS raw_error_text,
            concat(raw_prompt_text, '\n', cmd, '\n', JSONExtractString(args, 'command'), '\n', args, '\n', out, '\n', raw_error_text) AS raw_exposure_text,
            if(
                is_codex_tool_result AND (cmd != '' OR JSONExtractString(args, 'command') != ''),
                concat(raw_prompt_text, '\n', cmd, '\n', JSONExtractString(args, 'command'), '\n', out, '\n', raw_error_text),
                raw_exposure_text
            ) AS cli_exposure_text,
            hasAny(
                mapKeys(attributes_string),
                ['access', 'refresh', 'access_token', 'refresh_token', 'id_token', 'authorization', 'api_key', 'secret', 'password']
            ) AS has_cred_attr,
            arrayFirst(
                tok -> NOT match(tok, {exposure_exclude_prefixed_key}),
                extractAll(raw_exposure_text, {exposure_pattern_prefixed_key})
            ) AS valid_prefixed_key_tok,
            extract(raw_exposure_text, {exposure_pattern_pem_key}) AS valid_pem_key_tok,
            extract(raw_exposure_text, {exposure_pattern_uri_password}) AS valid_uri_password_tok,
            extract(raw_exposure_text, {exposure_pattern_auth_header}) AS valid_auth_header_tok,
            arrayFirst(
                seg -> seg != '',
                arrayMap(
                    pair -> if(
                        match(trimBoth(pair.1), {exposure_pattern_cli_basic_auth})
                        AND NOT (
                            NOT match(pair.1, {exposure_cli_proxy_user_pattern})
                            AND notEmpty(pair.2)
                            AND arrayAll(
                                tok -> match(trimBoth(tok, '"'''), {exposure_cli_loopback_dest_pattern}),
                                pair.2
                            )
                        ),
                        pair.1,
                        ''
                    ),
                    arrayMap(
                        seg -> tuple(
                            seg,
                            arrayFilter(
                                tok -> tok != '' AND NOT match(tok, {exposure_cli_bool_flag_pattern}),
                                splitByRegexp(
                                    '\\s+',
                                    trimBoth(
                                        replaceRegexpAll(
                                            replaceRegexpOne(trimBoth(seg), {exposure_cli_strip_prefix_pattern}, ' '),
                                            {exposure_cli_strip_non_dest_pattern},
                                            ' '
                                        )
                                    )
                                )
                            )
                        ),
                        splitByRegexp('[;&|\\n]', cli_exposure_text)
                    )
                )
            ) AS valid_cli_basic_auth_seg,
            extract(raw_exposure_text, {exposure_pattern_jwt}) AS valid_jwt_tok,
            arrayFirst(
                tok -> NOT match(tok, {exposure_exclude_kv_secret}),
                extractAll(raw_exposure_text, {exposure_pattern_kv_secret})
            ) AS valid_kv_secret_tok,
            extract(raw_exposure_text, {exposure_pattern_email}) AS valid_email_tok
        SELECT
            {canonical_log_service} AS harness,
            timestamp,
            id,
            trace_id,
            span_id,
            event,
            severity_text,
            attributes_string,
            attributes_number,
            attributes_bool,
            is_codex_tool_result,
            args,
            out,
            cmd,
            command_head,
            command_sub,
            verification_kinds,
            targets,
            gate_run,
            segments,
            exit_code,
            error_window,
            failed,
            service_version,
            host_name,
            raw_prompt_text,
            raw_error_text,
            raw_exposure_text,
            arrayMap(
                t -> arrayMap(
                    cli_tok -> tuple(
                        arrayFilter(
                            x -> x != '',
                            [
                                if(t.1 != '', 'prefixed_key', ''),
                                if(t.2 != '', 'pem_key', ''),
                                if(t.3 != '', 'uri_password', ''),
                                if(t.4 != '', 'auth_header', ''),
                                if(t.5 != '', 'cli_basic_auth', ''),
                                if(t.6 != '', 'jwt', ''),
                                if(t.7 != '', 'kv_secret', ''),
                                if(t.8 != '', 'email', ''),
                                if(t.9, 'cred_attr', '')
                            ]
                        ),
                        t.1 = '' AND t.2 = '' AND t.3 = '' AND t.4 = '' AND t.5 != '',
                        multiIf(
                            t.1 != '', t.1,
                            t.2 != '', t.2,
                            t.3 != '', t.3,
                            t.4 != '', t.4,
                            t.5 != '', cli_tok,
                            t.6 != '', t.6,
                            t.7 != '', t.7,
                            t.8 != '', t.8,
                            ''
                        ),
                        t.5,
                        arrayFilter(
                            k -> k != '',
                            arrayMap(
                                item -> if(
                                    item.2 != '' AND match(
                                        arrayMap(
                                            h -> arrayMap(
                                                p -> if(
                                                    p > 0,
                                                    substringUTF8(
                                                        h,
                                                        greatest(toInt64(1), toInt64(p) - 24),
                                                        least(toInt64(p) - 1, toInt64(24))
                                                            + toInt64(lengthUTF8(item.2))
                                                            + 24
                                                    ),
                                                    ''
                                                ),
                                                [positionUTF8(h, item.2)]
                                            )[1],
                                            [if(item.1 = 'cli_basic_auth', trimBoth(t.5), t.10)]
                                        )[1],
                                        {exposure_fixture_marker_pattern}
                                    ),
                                    item.1,
                                    ''
                                ),
                                [
                                    tuple('prefixed_key', t.1),
                                    tuple('pem_key', t.2),
                                    tuple('uri_password', t.3),
                                    tuple('auth_header', t.4),
                                    tuple('cli_basic_auth', cli_tok),
                                    tuple('jwt', t.6),
                                    tuple('kv_secret', t.7),
                                    tuple('email', t.8)
                                ]
                            )
                        )
                    ),
                    [if(t.5 != '', extract(trimBoth(t.5), {exposure_pattern_cli_basic_auth}), '')]
                )[1],
                [
                    tuple(
                        valid_prefixed_key_tok,
                        valid_pem_key_tok,
                        valid_uri_password_tok,
                        valid_auth_header_tok,
                        valid_cli_basic_auth_seg,
                        valid_jwt_tok,
                        valid_kv_secret_tok,
                        valid_email_tok,
                        has_cred_attr,
                        raw_exposure_text
                    )
                ]
            )[1] AS exposure_meta
        FROM signoz_logs.distributed_logs_v2
        WHERE harness IN ({services})
            AND event IN (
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
            AND ({window})
    )
SELECT
    harness,
    fromUnixTimestamp64Nano(toInt64(timestamp), 'UTC') AS ts,
    id AS log_id,
    trace_id,
    span_id,
    event AS event_name,
    severity_text AS severity,
    CAST(
        mapUpdate(
            mapUpdate(
                CAST(
                    mapApply(
                        (k, v) -> (
                            k,
                            if(
                                k = 'agent_name',
                                v,
                                substringUTF8(
                                    {attr_secret_redact_v},
                                    1,
                                    if(k = 'error.message', 120, lengthUTF8(v) + 128)
                                )
                            )
                        ),
                        mapFilter(
                            (k, v) -> k NOT IN (
                                'prompt', 'user_prompt', 'agy.prompt', 'arguments', 'output', 'content', 'user.email',
                                'user.account_id', 'user.account_uuid', 'user.id', 'organization.id',
                                'body', 'prompt_text', 'response', 'sessionFile', 'rolloutPath',
                                'path', 'cwd', 'error', 'errorMessage', 'text',
                                'email', 'extensionPath', 'err',
                                'gen_ai.tool.call.arguments', 'gen_ai.tool.call.result',
                                'url.full', 'http.request.header.authorization', 'db.connection_string',
                                'access', 'refresh', 'access_token', 'refresh_token',
                                'id_token', 'authorization', 'api_key', 'secret', 'password'
                            ),
                            attributes_string
                        )
                    ),
                    'Map(String, String)'
                ),
                -- A lazy if around the whole map holds the expanded command-shape
                -- expression during parallel evaluation. Filter its finished entries instead.
                mapFilter(
                    (k, v) -> is_codex_tool_result,
                    map(
                        'x.command_head', command_head,
                        'x.command_sub', command_sub,
                        'x.verification_kinds', toJSONString(verification_kinds),
                        'x.gate_bypass', toString(
                            if(
                                cmd != '',
                                toUInt8(arrayExists(
                                    seg -> match(trimBoth(seg), '^(?:(?:env\\s+|[A-Za-z_][A-Za-z0-9_]*=[^\\s;&|\\n]*\\s+)*)(?:HUSKY=0(?:\\s|$)|SKIP=)')
                                        OR (
                                            lowerUTF8(arrayElement(splitByChar('/', arrayFirst(t -> t != '' AND t != 'exec' AND NOT match(t, '^[A-Za-z_][A-Za-z0-9_]*='), splitByRegexp('\\s+', trimBoth(seg)))), -1)) NOT IN ('grep', 'rg', 'egrep', 'fgrep', 'cat', 'sed', 'awk', 'head', 'tail', 'less', 'more', 'wc', 'bun', 'pytest', 'uv', 'python', 'python3', 'node', 'npm', 'pnpm', 'yarn', 'echo', 'printf', 'jq', 'ls', 'find', 'fd', 'pwd', 'mkdir', 'py_compile')
                                            AND match(seg, '(\\bgit\\b[^;&|\\n]*(--no-verify|--no-gpg-sign)|(^|[\\s"\\x27&;|])HUSKY=0|(^|[\\s"\\x27&;|])SKIP=)')
                                        ),
                                    splitByRegexp('\\s*(?:&&|\\|\\||;|\\||\\n)\\s*', cmd)
                                )),
                                if(
                                    startsWith(args, '[') AND (
                                        match(args, '((^|[\\s"\\x27&;|])HUSKY=0|(^|[\\s"\\x27&;|])SKIP=)')
                                        OR command_head NOT IN ('grep', 'rg', 'egrep', 'fgrep', 'cat', 'sed', 'awk', 'head', 'tail', 'less', 'more', 'wc', 'bun', 'pytest', 'uv', 'python', 'python3', 'node', 'npm', 'pnpm', 'yarn', 'echo', 'printf', 'jq', 'ls', 'find', 'fd', 'pwd', 'mkdir', 'py_compile')
                                    ),
                                    match(args, '(\\bgit\\b[^;&|\\n]*(--no-verify|--no-gpg-sign)|(^|[\\s"\\x27&;|])HUSKY=0|(^|[\\s"\\x27&;|])SKIP=)'),
                                    0
                                )
                            )
                        ),
                        'x.workdir', replaceRegexpAll(
                            replaceRegexpAll(
                                JSONExtractString(args, 'workdir'),
                                '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                '~'
                            ),
                            '(?:/private)?/(?:Users|home)/[^/\\s;:,]+|/root($|[/\\s;:,])',
                            '~\\1'
                        ),
                        'x.targets', toJSONString(targets),
                        'x.arguments_hash', toString(cityHash64(args)),
                        'x.failure_signature', if(
                            failed,
                            substringUTF8(
                                replaceRegexpAll(
                                    {error_diagnostic_redact},
                                    '[0-9a-f]{8,}|\\d+',
                                    'N'
                                ) AS error_normalised,
                                1,
                                80
                            ),
                            ''
                        ),
                        'x.failure_signature_hash', if(
                            failed AND error_normalised != '',
                            lower(substring(hex(SHA256(error_normalised)), 1, 16)),
                            ''
                        )
                    )
                )
            ),
            mapFilter(
                (k, v) -> v != '',
                map(
                    'x.service_version', service_version,
                    'x.host_name', host_name,
                    'x.exposure_kinds', if(notEmpty(exposure_meta.1), toJSONString(exposure_meta.1), ''),
                    'x.exposure_fixture_kinds', if(notEmpty(exposure_meta.1), toJSONString(exposure_meta.5), ''),
                    'x.exposure_surface', multiIf(
                        empty(exposure_meta.1), '',
                        trimBoth(raw_prompt_text) != '', 'prompt',
                        is_codex_tool_result
                            AND exposure_meta.3 != ''
                            AND positionUTF8(
                                concat(cmd, '\n', JSONExtractString(args, 'command'), '\n', args),
                                if(exposure_meta.2, trimBoth(exposure_meta.4), exposure_meta.3)
                            ) > 0, 'tool_arguments',
                        is_codex_tool_result AND out != '', 'tool_output',
                        trimBoth(raw_error_text) != '', 'error_output',
                        'otel_attr'
                    ),
                    'x.exposure_snippet', arrayMap(
                        exposure_window -> if(
                            empty(exposure_meta.1) OR exposure_window = '',
                            '',
                            arrayMap(
                                s -> if(
                                    s = '' OR match(s, {exposure_combined_pattern}),
                                    '[REDACTED_CONTEXT]',
                                    s
                                ),
                                [
                                    substringUTF8(
                                        trimBoth(
                                            replaceRegexpAll(
                                                {snippet_diagnostic_redact},
                                                '[\\x00-\\x1f\\x7f\\s]+',
                                                ' '
                                            )
                                        ),
                                        1,
                                        96
                                    )
                                ]
                            )[1]
                        ),
                        [
                            arrayMap(
                                h -> arrayMap(
                                    p -> if(
                                        p > 0,
                                        trimBoth(
                                            replaceRegexpAll(
                                                substringUTF8(
                                                    h,
                                                    greatest(toInt64(1), toInt64(p) - 40),
                                                    least(toInt64(p) - 1, toInt64(40))
                                                        + toInt64(lengthUTF8(exposure_meta.3))
                                                        + 32
                                                ),
                                                '[\\x00-\\x1f\\x7f\\s]+',
                                                ' '
                                            )
                                        ),
                                        ''
                                    ),
                                    [if(exposure_meta.3 != '', positionUTF8(h, exposure_meta.3), 0)]
                                )[1],
                                [if(exposure_meta.2, trimBoth(exposure_meta.4), raw_exposure_text)]
                            )[1]
                        ]
                    )[1]
                )
            )
        ),
        'Map(LowCardinality(String), String)'
    ) AS attrs_string,
    CAST(
        mapUpdate(
            CAST(attributes_number, 'Map(String, Float64)'),
            if(
                is_codex_tool_result,
                mapUpdate(
                    map('x.arguments_length', toFloat64(length(args)), 'x.output_length', toFloat64(length(out)), 'x.output_truncated', toFloat64(length(out) >= 2086), 'x.gate_run', toFloat64(gate_run), 'x.segments', toFloat64(segments)),
                    if(exit_code IS NULL, CAST(map(), 'Map(String, Float64)'), map('x.exit_code', toFloat64(toInt64(assumeNotNull(exit_code)))))
                ),
                CAST(map(), 'Map(String, Float64)')
            )
        ),
        'Map(LowCardinality(String), Float64)'
    ) AS attrs_number,
    attributes_bool AS attrs_bool,
    now64(3) AS loaded_at
FROM base
