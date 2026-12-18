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
            {canonical_span_service} AS canonical_service,
            substringUTF8(coalesce(CAST(resource.`service.version`, 'Nullable(String)'), ''), 1, 64) AS service_version,
            substringUTF8(coalesce(CAST(resource.`host.name`, 'Nullable(String)'), ''), 1, 128) AS host_name,
            canonical_service IN ('oh-my-pi', 'antigravity-cli') AS scan_span_exposure,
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
            {exposure_scan_prefixed_key} AS scan_prefixed_key,
            {exposure_scan_pem_key} AS scan_pem_key,
            {exposure_scan_uri_password} AS scan_uri_password,
            {exposure_scan_auth_header} AS scan_auth_header,
            {exposure_scan_cli_basic_auth_spans} AS scan_cli_basic_auth,
            {exposure_scan_jwt} AS scan_jwt,
            {exposure_scan_kv_secret} AS scan_kv_secret,
            {exposure_scan_email} AS scan_email
        SELECT
            canonical_service AS serviceName,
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
        FROM signoz_traces.distributed_signoz_index_v3
        WHERE canonical_service IN ({services})
            AND (
                canonical_service NOT LIKE 'codex%'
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
                            if(k = 'error.message', 120, 512)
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
                        'id_token', 'authorization', 'api_key', 'secret', 'password',
                        'x.command_preview', 'command_preview', 'agy.command.preview'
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
                    'x.exposure_fixture_kinds', if(notEmpty(exposure_meta.1), toJSONString(exposure_meta.2), ''),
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
                        [exposure_meta.4]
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
