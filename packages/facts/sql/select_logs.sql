WITH
    prep AS (
        WITH
            attributes_string['event.name'] AS event,
            event = 'codex.tool_result' AS is_codex_tool_result,
            if(is_codex_tool_result, attributes_string['arguments'], '') AS args,
            if(is_codex_tool_result, attributes_string['output'], '') AS out,
            JSONExtractString(args, 'cmd') AS json_cmd,
            if(json_cmd != '', json_cmd, extract(args, '["'']?cmd["'']?\\s*:\\s*["''`]([^"''`]+)')) AS cmd,
            coalesce(
                nullIf(extract(out, 'Process exited with code (-?\\d+)'), ''),
                nullIf(extract(out, '^Exit code: (-?\\d+)'), '')
            ) AS exit_code,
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
            concat(raw_prompt_text, '\n', cmd, '\n', JSONExtractString(args, 'command'), '\n', args, '\n', out, '\n', raw_error_text) AS raw_exposure_text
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
            arrayFilter(
                t -> t != '' AND NOT match(t, '^[A-Za-z_][A-Za-z0-9_]*='),
                splitByRegexp('\\s+', cmd)
            ) AS cmd_tokens,
            exit_code,
            arrayFilter(
                l -> l != '' AND NOT match(
                    l,
                    '^(Chunk ID|Wall time|Process exited|Exit code|Original token count|Output:|Script completed|Script running)'
                ),
                splitByChar('\n', out)
            ) AS output_lines,
            is_codex_tool_result AND (
                attributes_string['success'] = 'false' OR (exit_code IS NOT NULL AND exit_code != '0')
            ) AS failed,
            substringUTF8(resources_string['service.version'], 1, 64) AS service_version,
            substringUTF8(resources_string['host.name'], 1, 128) AS host_name,
            raw_prompt_text,
            raw_error_text,
            raw_exposure_text,
            if(
                is_codex_tool_result AND (cmd != '' OR JSONExtractString(args, 'command') != ''),
                concat(raw_prompt_text, '\n', cmd, '\n', JSONExtractString(args, 'command'), '\n', out, '\n', raw_error_text),
                raw_exposure_text
            ) AS cli_exposure_text,
            hasAny(
                mapKeys(attributes_string),
                ['access', 'refresh', 'access_token', 'refresh_token', 'id_token', 'authorization', 'api_key', 'secret', 'password']
            ) AS has_cred_attr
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
    ),
    base AS (
        WITH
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
            {exposure_scan_prefixed_key} AS scan_prefixed_key,
            {exposure_scan_pem_key} AS scan_pem_key,
            {exposure_scan_uri_password} AS scan_uri_password,
            {exposure_scan_auth_header} AS scan_auth_header,
            {exposure_scan_cli_basic_auth_logs} AS scan_cli_basic_auth,
            {exposure_scan_jwt} AS scan_jwt,
            {exposure_scan_kv_secret} AS scan_kv_secret,
            {exposure_scan_email} AS scan_email
        SELECT
            harness,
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
                t -> tuple(
                    arrayFilter(
                        x -> x != '',
                        [
                            if(tupleElement(t.1, 1) = 1, 'prefixed_key', ''),
                            if(tupleElement(t.2, 1) = 1, 'pem_key', ''),
                            if(tupleElement(t.3, 1) = 1, 'uri_password', ''),
                            if(tupleElement(t.4, 1) = 1, 'auth_header', ''),
                            if(tupleElement(t.5, 1) = 1, 'cli_basic_auth', ''),
                            if(tupleElement(t.6, 1) = 1, 'jwt', ''),
                            if(tupleElement(t.7, 1) = 1, 'kv_secret', ''),
                            if(tupleElement(t.8, 1) = 1, 'email', ''),
                            if(t.9, 'cred_attr', '')
                        ]
                    ),
                    arrayFilter(
                        x -> x != '',
                        [
                            if(tupleElement(t.1, 2) = 1, 'prefixed_key', ''),
                            if(tupleElement(t.2, 2) = 1, 'pem_key', ''),
                            if(tupleElement(t.3, 2) = 1, 'uri_password', ''),
                            if(tupleElement(t.4, 2) = 1, 'auth_header', ''),
                            if(tupleElement(t.5, 2) = 1, 'cli_basic_auth', ''),
                            if(tupleElement(t.6, 2) = 1, 'jwt', ''),
                            if(tupleElement(t.7, 2) = 1, 'kv_secret', ''),
                            if(tupleElement(t.8, 2) = 1, 'email', '')
                        ]
                    ),
                    multiIf(
                        tupleElement(t.1, 3) != '', tupleElement(t.1, 3),
                        tupleElement(t.2, 3) != '', tupleElement(t.2, 3),
                        tupleElement(t.3, 3) != '', tupleElement(t.3, 3),
                        tupleElement(t.4, 3) != '', tupleElement(t.4, 3),
                        tupleElement(t.5, 3) != '', tupleElement(t.5, 3),
                        tupleElement(t.6, 3) != '', tupleElement(t.6, 3),
                        tupleElement(t.7, 3) != '', tupleElement(t.7, 3),
                        tupleElement(t.8, 3) != '', tupleElement(t.8, 3),
                        tupleElement(t.1, 5) != '', tupleElement(t.1, 5),
                        tupleElement(t.2, 5) != '', tupleElement(t.2, 5),
                        tupleElement(t.3, 5) != '', tupleElement(t.3, 5),
                        tupleElement(t.4, 5) != '', tupleElement(t.4, 5),
                        tupleElement(t.5, 5) != '', tupleElement(t.5, 5),
                        tupleElement(t.6, 5) != '', tupleElement(t.6, 5),
                        tupleElement(t.7, 5) != '', tupleElement(t.7, 5),
                        tupleElement(t.8, 5) != '', tupleElement(t.8, 5),
                        ''
                    ),
                    multiIf(
                        tupleElement(t.1, 4) != '', tupleElement(t.1, 4),
                        tupleElement(t.2, 4) != '', tupleElement(t.2, 4),
                        tupleElement(t.3, 4) != '', tupleElement(t.3, 4),
                        tupleElement(t.4, 4) != '', tupleElement(t.4, 4),
                        tupleElement(t.5, 4) != '', tupleElement(t.5, 4),
                        tupleElement(t.6, 4) != '', tupleElement(t.6, 4),
                        tupleElement(t.7, 4) != '', tupleElement(t.7, 4),
                        tupleElement(t.8, 4) != '', tupleElement(t.8, 4),
                        tupleElement(t.1, 6) != '', tupleElement(t.1, 6),
                        tupleElement(t.2, 6) != '', tupleElement(t.2, 6),
                        tupleElement(t.3, 6) != '', tupleElement(t.3, 6),
                        tupleElement(t.4, 6) != '', tupleElement(t.4, 6),
                        tupleElement(t.5, 6) != '', tupleElement(t.5, 6),
                        tupleElement(t.6, 6) != '', tupleElement(t.6, 6),
                        tupleElement(t.7, 6) != '', tupleElement(t.7, 6),
                        tupleElement(t.8, 6) != '', tupleElement(t.8, 6),
                        ''
                    )
                ),
                [
                    tuple(
                        scan_prefixed_key,
                        scan_pem_key,
                        scan_uri_password,
                        scan_auth_header,
                        scan_cli_basic_auth,
                        scan_jwt,
                        scan_kv_secret,
                        scan_email,
                        has_cred_attr
                    )
                ]
            )[1] AS exposure_meta
        FROM prep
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
                                'id_token', 'authorization', 'api_key', 'secret', 'password',
                                'x.command_preview', 'command_preview', 'agy.command.preview'
                            ),
                            attributes_string
                        )
                    ),
                    'Map(String, String)'
                ),
                -- A lazy if around the whole map holds the expanded command-shape
                -- expression during parallel evaluation. Filter its finished entries instead.
                -- Preserve pre-computed x.* fields when raw arguments/output were scrubbed
                -- upstream by relay.mjs proxy or telemetry gateway.
                mapFilter(
                    (k, v) -> is_codex_tool_result AND (
                        args != '' OR out != '' OR NOT mapContains(attributes_string, k)
                    ),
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
                (k, v) -> v != '' AND (
                    k NOT IN ('x.exposure_kinds', 'x.exposure_surface', 'x.exposure_snippet')
                    OR NOT mapContains(attributes_string, k)
                    OR attributes_string[k] = ''
                ),
                map(
                    'x.service_version', service_version,
                    'x.host_name', host_name,
                    'x.exposure_kinds', if(notEmpty(exposure_meta.1), toJSONString(exposure_meta.1), ''),
                    'x.exposure_fixture_kinds', if(notEmpty(exposure_meta.1), toJSONString(exposure_meta.2), ''),
                    'x.exposure_surface', multiIf(
                        empty(exposure_meta.1), '',
                        trimBoth(raw_prompt_text) != '', 'prompt',
                        is_codex_tool_result
                            AND exposure_meta.3 != ''
                            AND positionUTF8(
                                concat(cmd, '\n', JSONExtractString(args, 'command'), '\n', args),
                                exposure_meta.3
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
                        [exposure_meta.4]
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
                is_codex_tool_result AND (args != '' OR out != ''),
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
