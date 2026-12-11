WITH
    base AS (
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
            if(
                scan_span_exposure,
                arrayFirst(
                    tok -> NOT match(tok, {exposure_exclude_prefixed_key}),
                    extractAll(raw_exposure_text, {exposure_pattern_prefixed_key})
                ),
                ''
            ) AS valid_prefixed_key_tok,
            if(scan_span_exposure, extract(raw_exposure_text, {exposure_pattern_pem_key}), '') AS valid_pem_key_tok,
            if(scan_span_exposure, extract(raw_exposure_text, {exposure_pattern_uri_password}), '') AS valid_uri_password_tok,
            if(scan_span_exposure, extract(raw_exposure_text, {exposure_pattern_auth_header}), '') AS valid_auth_header_tok,
            if(
                scan_span_exposure,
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
                            splitByRegexp('[;&|\\n]', raw_exposure_text)
                        )
                    )
                ),
                ''
            ) AS valid_cli_basic_auth_seg,
            if(scan_span_exposure, extract(raw_exposure_text, {exposure_pattern_jwt}), '') AS valid_jwt_tok,
            if(
                scan_span_exposure,
                arrayFirst(
                    tok -> NOT match(tok, {exposure_exclude_kv_secret}),
                    extractAll(raw_exposure_text, {exposure_pattern_kv_secret})
                ),
                ''
            ) AS valid_kv_secret_tok,
            if(scan_span_exposure, extract(raw_exposure_text, {exposure_pattern_email}), '') AS valid_email_tok
        SELECT
            serviceName,
            timestamp,
            traceID,
            spanID,
            parentSpanID,
            distributed_signoz_index_v3.name AS raw_name,
            duration_nano,
            has_error,
            status_code_string,
            attributes_string,
            attributes_number,
            attributes_bool,
            status_window,
            service_version,
            host_name,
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
    )
SELECT
    serviceName AS harness,
    timestamp AS ts,
    toString(traceID) AS trace_id,
    spanID AS span_id,
    parentSpanID AS parent_span_id,
    replaceRegexpAll(
        replaceRegexpAll(
            raw_name,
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
                    'x.exposure_kinds', if(notEmpty(exposure_meta.1), toJSONString(exposure_meta.1), ''),
                    'x.exposure_fixture_kinds', if(notEmpty(exposure_meta.1), toJSONString(exposure_meta.5), ''),
                    'x.exposure_surface', multiIf(
                        empty(exposure_meta.1), '',
                        trimBoth(raw_exposure_text) != '' AND exposure_meta.3 != '', 'error_output',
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
            ),
            'Map(LowCardinality(String), String)'
        )
    ) AS attrs_string,
    mapApply((k, v) -> (replaceRegexpOne(k, '^omp\\.gen_ai\\.', 'pi.gen_ai.'), v), attributes_number) AS attrs_number,
    mapApply((k, v) -> (replaceRegexpOne(k, '^omp\\.gen_ai\\.', 'pi.gen_ai.'), v), attributes_bool) AS attrs_bool,
    now64(3) AS loaded_at
FROM base
