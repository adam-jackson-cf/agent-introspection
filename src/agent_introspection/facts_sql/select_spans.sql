WITH
    arrayFilter(l -> l != '', splitByChar('\n', distributed_signoz_index_v3.status_message)) AS status_lines,
    arrayLast(
        l -> match(l, '^[A-Za-z_][A-Za-z0-9_.]*(Error|Exception|Exit|Interrupt)(\\s*\\[[A-Z_]+\\])?(:|$)'),
        status_lines
    ) AS exception_line,
    arrayFirst(
        l -> match(l, '(?i)(error|fail|denied|not permitted|no such|traceback|exception|cannot|can''t|invalid|not found)')
            AND NOT match(l, '^\\s*(Traceback \\(most recent call last\\):|triggerUncaughtException\\(|at |File "|node:internal|throw |raise |Script (failed|error:?)\\s*$|error: script "[^"]*" exited|={3,}|- Status: failed)'),
        status_lines
    ) AS specific_line,
    multiIf(
        exception_line != '', exception_line,
        specific_line != '', specific_line,
        arrayFirst(
            l -> match(l, '(?i)(error|fail|denied|not permitted|no such|traceback|exception|cannot|can''t|invalid|not found)'),
            status_lines
        )
    ) AS status_line,
    if(
        match(substringUTF8(status_line, 1, 80), '(?i)(error|fail|denied|not permitted|no such|traceback|exception|cannot|can''t|invalid|not found)'),
        status_line,
        extract(status_line, '(?i)((error|fail|denied|not permitted|no such|traceback|exception|cannot|can''t|invalid|not found).*)')
    ) AS status_window,
    substringUTF8(coalesce(CAST(resource.`service.version`, 'Nullable(String)'), ''), 1, 64) AS service_version,
    substringUTF8(coalesce(CAST(resource.`host.name`, 'Nullable(String)'), ''), 1, 128) AS host_name,
    serviceName IN ('oh-my-pi', 'antigravity-cli') AS scan_span_exposure,
    if(
        scan_span_exposure,
        concat(
            distributed_signoz_index_v3.status_message,
            ' ',
            attributes_string['error'],
            ' ',
            attributes_string['error.message'],
            ' ',
            attributes_string['errorMessage'],
            ' ',
            attributes_string['agy.error.signature'],
            ' ',
            attributes_string['exception.message']
        ),
        ''
    ) AS raw_exposure_text,
    hasAny(
        mapKeys(attributes_string),
        ['access', 'refresh', 'access_token', 'refresh_token', 'id_token', 'authorization', 'api_key', 'secret', 'password']
    ) AS has_cred_attr,
    arrayFilter(
        x -> x != '',
        [
            if(
                scan_span_exposure AND arrayExists(
                    tok -> NOT match(tok, {exposure_exclude_prefixed_key}),
                    extractAll(raw_exposure_text, {exposure_pattern_prefixed_key})
                ),
                'prefixed_key',
                ''
            ),
            if(scan_span_exposure AND match(raw_exposure_text, {exposure_pattern_pem_key}), 'pem_key', ''),
            if(scan_span_exposure AND match(raw_exposure_text, {exposure_pattern_uri_password}), 'uri_password', ''),
            if(scan_span_exposure AND match(raw_exposure_text, {exposure_pattern_auth_header}), 'auth_header', ''),
            if(
                scan_span_exposure AND arrayExists(
                    seg -> match(trimBoth(seg), {exposure_pattern_cli_basic_auth})
                        AND NOT (
                            NOT match(seg, {exposure_cli_proxy_user_pattern})
                            AND notEmpty(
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
                            )
                            AND arrayAll(
                                tok -> match(trimBoth(tok, '"'''), {exposure_cli_loopback_dest_pattern}),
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
                            )
                        ),
                    splitByRegexp('[;&|\\n]', raw_exposure_text)
                ),
                'cli_basic_auth',
                ''
            ),
            if(scan_span_exposure AND match(raw_exposure_text, {exposure_pattern_jwt}), 'jwt', ''),
            if(
                scan_span_exposure AND arrayExists(
                    tok -> NOT match(tok, {exposure_exclude_kv_secret}),
                    extractAll(raw_exposure_text, {exposure_pattern_kv_secret})
                ),
                'kv_secret',
                ''
            ),
            if(scan_span_exposure AND match(raw_exposure_text, {exposure_pattern_email}), 'email', ''),
            if(has_cred_attr, 'cred_attr', '')
        ]
    ) AS exposure_kinds,
    multiIf(
        empty(exposure_kinds), '',
        trimBoth(raw_exposure_text) != '' AND match(raw_exposure_text, {exposure_combined_pattern}), 'error_output',
        'otel_attr'
    ) AS exposure_surface,
    if(
        notEmpty(exposure_kinds) AND trimBoth(raw_exposure_text) != '',
        trimBoth(
            replaceRegexpAll(
                extract(raw_exposure_text, {exposure_snippet_window_pattern}),
                '[\\x00-\\x1f\\x7f\\s]+',
                ' '
            )
        ),
        ''
    ) AS exposure_window,
    if(
        exposure_window != '',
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
        ),
        ''
    ) AS exposure_snippet_redacted,
    multiIf(
        empty(exposure_kinds) OR exposure_window = '', '',
        exposure_snippet_redacted = '' OR match(exposure_snippet_redacted, {exposure_combined_pattern}), '[REDACTED_CONTEXT]',
        exposure_snippet_redacted
    ) AS exposure_snippet
SELECT
    serviceName AS harness,
    timestamp AS ts,
    toString(traceID) AS trace_id,
    spanID AS span_id,
    parentSpanID AS parent_span_id,
    replaceRegexpAll(
        replaceRegexpAll(
            distributed_signoz_index_v3.name,
            '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
            '~'
        ),
        '(?:/private)?/(?:Users|home)/[^/ ]+|/root($|[/ ])',
        '~\\1'
    ) AS name,
    duration_nano AS duration_ns,
    has_error,
    status_code_string AS status_code,
    substringUTF8(
        replaceRegexpAll(
            {status_diagnostic_redact},
            '[0-9a-f]{8,}|\\d+',
            'N'
        ) AS status_normalised,
        1,
        80
    ) AS status_message,
    mapUpdate(
        mapUpdate(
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
                        'gen_ai.tool.description', 'user_prompt', 'prompt', 'user.email',
                        'user.account_id', 'user.account_uuid', 'user.id', 'organization.id',
                        'server.address', 'dockerfile', 'context', 'exception.stacktrace',
                        'email', 'extensionPath', 'err',
                        'gen_ai.tool.call.arguments', 'gen_ai.tool.call.result',
                        'url.full', 'http.request.header.authorization', 'db.connection_string',
                        'access', 'refresh', 'access_token', 'refresh_token',
                        'id_token', 'authorization', 'api_key', 'secret', 'password'
                    ) AND NOT endsWith(k, '.tool.call.intent'),
                    mapApply((k, v) -> (replaceRegexpOne(k, '^omp\\.gen_ai\\.', 'pi.gen_ai.'), v), attributes_string)
                )
            ),
            if(
                status_normalised = '',
                CAST(map(), 'Map(LowCardinality(String), String)'),
                CAST(map('x.status_hash', lower(substring(hex(SHA256(status_normalised)), 1, 16))), 'Map(LowCardinality(String), String)')
            )
        ),
        CAST(
            mapFilter(
                (k, v) -> v != '',
                map(
                    'x.service_version', service_version,
                    'x.host_name', host_name,
                    'x.exposure_kinds', if(notEmpty(exposure_kinds), toJSONString(exposure_kinds), ''),
                    'x.exposure_surface', exposure_surface,
                    'x.exposure_snippet', exposure_snippet
                )
            ),
            'Map(LowCardinality(String), String)'
        )
    ) AS attrs_string,
    mapApply((k, v) -> (replaceRegexpOne(k, '^omp\\.gen_ai\\.', 'pi.gen_ai.'), v), attributes_number) AS attrs_number,
    mapApply((k, v) -> (replaceRegexpOne(k, '^omp\\.gen_ai\\.', 'pi.gen_ai.'), v), attributes_bool) AS attrs_bool,
    now64(3) AS loaded_at
FROM signoz_traces.distributed_signoz_index_v3
WHERE serviceName IN ({services})
    AND (
        serviceName NOT LIKE 'codex%'
        OR distributed_signoz_index_v3.name IN (
            'session_task.turn', 'session_task.run', 'run_sampling_request', 'try_run_sampling_request',
            'receiving_stream',
            'turn/start', 'turn/interrupt', 'turn/steer'
        )
        OR (distributed_signoz_index_v3.name = 'handle_responses' AND mapContains(attributes_number, 'gen_ai.usage.input_tokens'))
    )
    AND NOT mapContains(attributes_string, 'dockerfile')
    AND NOT mapContains(attributes_string, 'buildkit.vertex')
    AND NOT startsWith(lowerUTF8(distributed_signoz_index_v3.name), 'buildkit')
    AND NOT (
        mapContains(attributes_string, 'server.address')
        AND mapContains(attributes_string, 'context')
    )
    AND ({window})
