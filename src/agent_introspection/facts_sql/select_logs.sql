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
                            trimBoth(p),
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
    concat(attributes_string['prompt'], ' ', attributes_string['prompt_text']) AS raw_prompt_text,
    concat(attributes_string['error'], ' ', attributes_string['errorMessage']) AS raw_error_text,
    concat(raw_prompt_text, ' ', args, ' ', out, ' ', raw_error_text) AS raw_exposure_text,
    hasAny(
        mapKeys(attributes_string),
        ['access', 'refresh', 'access_token', 'refresh_token', 'id_token', 'authorization', 'api_key', 'secret', 'password']
    ) AS has_cred_attr,
    arrayFilter(
        x -> x != '',
        [
            if(match(raw_exposure_text, '\\b(?:sk-|pk_|rk_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[a-z]-|AKIA|ASIA|AIza|glpat-|npm_)[A-Za-z0-9_.-]{8,}'), 'prefixed_key', ''),
            if(match(raw_exposure_text, '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----'), 'pem_key', ''),
            if(match(raw_exposure_text, '[a-zA-Z][a-zA-Z0-9+.-]*://[^\\s/@:]+:[^\\s/?#@]{4,}@'), 'uri_password', ''),
            if(match(raw_exposure_text, '(?i)\\b(?:bearer|basic)\\s+[A-Za-z0-9._~+/=-]{12,}'), 'auth_header', ''),
            if(match(raw_exposure_text, '(?i:(?:^|[\\s;|&("''])(?:curl|wget|aria2c|http)(?:\\s+|\\s[^;&|\\n]*?[\\s"''])(?:-[uU](?:[\\s=]+["'']?|["''])|--(?:proxy-)?user[\\s=]+["'']?))[^\\s:"''&;|]+:[^\\s"''&;|]{4,}'), 'cli_basic_auth', ''),
            if(match(raw_exposure_text, '\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{8,}\\b'), 'jwt', ''),
            if(match(raw_exposure_text, '(?i)(?:password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)["'']?\\s*[=:]\\s*["'']?[A-Za-z0-9._~+/=-]{8,}'), 'kv_secret', ''),
            if(match(raw_exposure_text, '\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b'), 'email', ''),
            if(has_cred_attr, 'cred_attr', '')
        ]
    ) AS exposure_kinds,
    multiIf(
        empty(exposure_kinds), '',
        trimBoth(raw_prompt_text) != '', 'prompt',
        is_codex_tool_result AND match(args, '\\b(?:sk-|pk_|rk_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[a-z]-|AKIA|ASIA|AIza|glpat-|npm_)[A-Za-z0-9_.-]{8,}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|[a-zA-Z][a-zA-Z0-9+.-]*://[^\\s/@:]+:[^\\s/?#@]{4,}@|(?i)\\b(?:bearer|basic)\\s+[A-Za-z0-9._~+/=-]{12,}|(?i:(?:^|[\\s;|&("''])(?:curl|wget|aria2c|http)(?:\\s+|\\s[^;&|\\n]*?[\\s"''])(?:-[uU](?:[\\s=]+["'']?|["''])|--(?:proxy-)?user[\\s=]+["'']?))[^\\s:"''&;|]+:[^\\s"''&;|]{4,}|\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{8,}\\b|(?i)(?:password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)["'']?\\s*[=:]\\s*["'']?[A-Za-z0-9._~+/=-]{8,}|\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b'), 'tool_arguments',
        is_codex_tool_result AND out != '', 'tool_output',
        trimBoth(raw_error_text) != '', 'error_output',
        'otel_attr'
    ) AS exposure_surface
SELECT
    {canonical_log_service} AS harness,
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
                                replaceRegexpAll(
                                    replaceRegexpAll(
                                        v,
                                        '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                        '~'
                                    ),
                                    '(?:/private)?/(?:Users|home)/[^/\\s;:,"'']+|/root($|[/\\s;:,"''])',
                                    '~\\1'
                                )
                            )
                        ),
                        mapFilter(
                            (k, v) -> k NOT IN (
                                'prompt', 'arguments', 'output', 'content', 'user.email',
                                'user.account_id', 'user.account_uuid', 'user.id', 'organization.id',
                                'body', 'prompt_text', 'response', 'sessionFile', 'rolloutPath',
                                'path', 'cwd', 'error', 'errorMessage', 'text',
                                'email', 'extensionPath', 'err',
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
                                command_head IN ('grep', 'rg', 'egrep', 'fgrep', 'cat', 'sed', 'awk', 'head', 'tail', 'less', 'more', 'wc', 'bun', 'pytest', 'uv', 'python', 'python3', 'node', 'npm', 'pnpm', 'yarn', 'echo', 'printf', 'jq', 'ls', 'find', 'fd'),
                                0,
                                match(if(cmd != '', cmd, if(startsWith(args, '['), args, '')), '(\\bgit\\b[^;&|\\n]*(--no-verify|--no-gpg-sign)|(^|[\\s"\\x27&;|])HUSKY=0|(^|[\\s"\\x27&;|])SKIP=)')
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
                                    replaceRegexpAll(
                                        replaceRegexpAll(
                                            replaceRegexpAll(
                                                replaceRegexpAll(
                                                    replaceRegexpAll(
                                                        replaceRegexpAll(
                                                            replaceRegexpAll(
                                                                replaceRegexpAll(
                                                                    replaceRegexpAll(
                                                                        replaceRegexpAll(
                                                                            replaceRegexpAll(
                                                                                replaceRegexpAll(
                                                                                    replaceRegexpAll(
                                                                                        replaceRegexpAll(
                                                                                            error_window,
                                                                                            '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*',
                                                                                            '[REDACTED]'
                                                                                        ),
                                                                                        '([a-zA-Z][a-zA-Z0-9+.-]*://[^\\s/@:]*:)[^\\s/?#@]+(@)',
                                                                                        '\\1[REDACTED]\\2'
                                                                                    ),
                                                                                    '((?:^|[\\s"''&;|])(?:-[uU](?:[\\s=]+["'']?|["''])|(?i:--(?:proxy-)?user)[\\s=]+["'']?)[^\\s:"''&;|]*:)[^\\s"''&;|]+',
                                                                                    '\\1[REDACTED]'
                                                                                ),
                                                                                '(?i)((?:token|password|passwd|secret|credential|auth|private[_-]?key|api[_-]?key|authorization)\\w*["'']?\\s*[=:]\\s*)(?:(?:Bearer|Basic)\\s+)?(?:"[^"]*"|''[^'']*''|[^\\s,;"'']+)',
                                                                                '\\1[REDACTED]'
                                                                            ),
                                                                            '(?i)(\\b(?:bearer|basic)\\s+)[A-Za-z0-9._~+/=-]{8,}',
                                                                            '\\1[REDACTED]'
                                                                        ),
                                                                        '(?i)(\\b(?:api key|access token|private key|secret|password|credential)\\s+)(?:[A-Za-z0-9._~+/=-]{16,}|[A-Za-z._~+/=-]*[0-9][A-Za-z0-9._~+/=-]*)',
                                                                        '\\1[REDACTED]'
                                                                    ),
                                                                    '\\b(?:sk-|pk_|rk_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[a-z]-|AKIA|ASIA|AIza|glpat-|npm_)[A-Za-z0-9_.-]{4,}',
                                                                    '[REDACTED]'
                                                                ),
                                                                '\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b',
                                                                '[REDACTED]'
                                                            ),
                                                            '\\b([A-Za-z0-9_-]{20,})\\b',
                                                            '⟦\\1⟧'
                                                        ),
                                                        '⟦([A-Za-z_-]*)⟧',
                                                        '\\1'
                                                    ),
                                                    '⟦([0-9_-]*)⟧',
                                                    '\\1'
                                                ),
                                                '⟦[^⟧]*⟧',
                                                '[REDACTED]'
                                            ),
                                            '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                            '~'
                                        ),
                                        '(?:/private)?/(?:Users|home)/[^/ ]+|/root($|[/ ])',
                                        '~\\1'
                                    ),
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
                    'x.exposure_kinds', if(notEmpty(exposure_kinds), toJSONString(exposure_kinds), ''),
                    'x.exposure_surface', exposure_surface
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
