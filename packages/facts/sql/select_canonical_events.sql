SELECT
    src.event_id,
    src.schema,
    src.event_type,
    src.ts,
    src.harness,
    src.harness_version,
    src.host_id,
    src.session_id,
    src.root_session_id,
    src.turn_id,
    src.workdir,
    src.source_mode,
    src.payload_json,
    src.loaded_at
FROM (
SELECT
    coalesce(
        nullIf(attributes_string['agent_introspection.event_id'], ''),
        nullIf(JSONExtractString(body, 'event_id'), ''),
        id
    ) AS event_id,
    JSONExtractString(body, 'schema') AS schema,
    JSONExtractString(body, 'event_type') AS event_type,
    parseDateTime64BestEffort(JSONExtractString(body, 'ts'), 6, 'UTC') AS ts,
    JSONExtractString(body, 'harness') AS harness,
    JSONExtractString(body, 'harness_version') AS harness_version,
    JSONExtractString(body, 'host_id') AS host_id,
    JSONExtractString(body, 'session_id') AS raw_body_session_id,
    coalesce(
        nullIf(JSONExtractString(body, 'session_id'), ''),
        nullIf(attributes_string['session.id'], ''),
        nullIf(attributes_string['conversation.id'], ''),
        attributes_string['gen_ai.conversation.id']
    ) AS session_id,
    coalesce(
        nullIf(JSONExtractString(body, 'root_session_id'), ''),
        nullIf(JSONExtractString(body, 'session_id'), ''),
        nullIf(attributes_string['session.id'], ''),
        attributes_string['conversation.id']
    ) AS root_session_id,
    JSONExtractString(body, 'turn_id') AS turn_id,
    replaceRegexpAll(
        replaceRegexpAll(
            coalesce(
                nullIf(JSONExtractString(body, 'workdir'), ''),
                nullIf(attributes_string['x.workdir'], ''),
                attributes_string['agy.tool.workdir']
            ),
            '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
            '~'
        ),
        '(?:/private)?/(?:Users|home)/[^/\\s;:,"'']+|/root($|[/\\s;:,"''])',
        '~\\1'
    ) AS workdir,
    JSONExtractString(body, 'source_mode') AS source_mode,
    concat(
        '{',
        arrayStringConcat(
            arrayMap(
                kv -> concat(
                    toJSONString(kv.1),
                    ':',
                    if(
                        kv.1 IN ('payload', 'attrs') AND JSONType(kv.2) = 'Object',
                        concat(
                            '{',
                            arrayStringConcat(
                                arrayMap(
                                    pk -> concat(
                                        toJSONString(pk.1),
                                        ':',
                                        multiIf(
                                            JSONType(pk.2) = 'String',
                                            toJSONString(
                                                substringUTF8(
                                                    replaceRegexpAll(
                                                        replaceRegexpAll(
                                                            JSONExtractString(pk.2),
                                                            '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                                            '~'
                                                        ),
                                                        '(?:/private)?/(?:Users|home)/[A-Za-z0-9._-]+|/root($|[/\\s;:,"])',
                                                        '~\\1'
                                                    ),
                                                    1,
                                                    512
                                                )
                                            ),
                                            JSONType(pk.2) = 'Array',
                                            concat(
                                                '[',
                                                arrayStringConcat(
                                                    arrayMap(
                                                        el -> multiIf(
                                                            JSONType(el) = 'String',
                                                            toJSONString(
                                                                substringUTF8(
                                                                    replaceRegexpAll(
                                                                        replaceRegexpAll(
                                                                            JSONExtractString(el),
                                                                            '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                                                            '~'
                                                                        ),
                                                                        '(?:/private)?/(?:Users|home)/[A-Za-z0-9._-]+|/root($|[/\\s;:,"])',
                                                                        '~\\1'
                                                                    ),
                                                                    1,
                                                                    300
                                                                )
                                                            ),
                                                            JSONType(el) IN ('Int64', 'UInt64', 'Double', 'Bool', 'Null'),
                                                            el,
                                                            toJSONString(
                                                                substringUTF8(
                                                                    replaceRegexpAll(
                                                                        replaceRegexpAll(
                                                                            el,
                                                                            '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                                                            '~'
                                                                        ),
                                                                        '(?:/private)?/(?:Users|home)/[A-Za-z0-9._-]+|/root($|[/\\s;:,"])',
                                                                        '~\\1'
                                                                    ),
                                                                    1,
                                                                    300
                                                                )
                                                            )
                                                        ),
                                                        arraySlice(JSONExtractArrayRaw(pk.2), 1, 20)
                                                    ),
                                                    ','
                                                ),
                                                ']'
                                            ),
                                            JSONType(pk.2) IN ('Int64', 'UInt64', 'Double', 'Bool', 'Null'),
                                            pk.2,
                                            toJSONString(
                                                substringUTF8(
                                                    replaceRegexpAll(
                                                        replaceRegexpAll(
                                                            pk.2,
                                                            '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                                            '~'
                                                        ),
                                                        '(?:/private)?/(?:Users|home)/[A-Za-z0-9._-]+|/root($|[/\\s;:,"])',
                                                        '~\\1'
                                                    ),
                                                    1,
                                                    512
                                                )
                                            )
                                        )
                                    ),
                                    arrayFilter(
                                        pk -> pk.1 NOT IN (
                                            'prompt', 'user_prompt', 'prompt_text', 'tool_input', 'tool_response',
                                            'arguments', 'output', 'content', 'message', 'body', 'response',
                                            'sessionFile', 'rolloutPath', 'cwd', 'email', 'extensionPath', 'err',
                                            'access', 'refresh', 'access_token', 'refresh_token',
                                            'id_token', 'authorization', 'api_key', 'secret', 'password',
                                            'command_preview', 'x.command_preview'
                                        ),
                                        JSONExtractKeysAndValuesRaw(kv.2)
                                    )
                                ),
                                ','
                            ),
                            '}'
                        ),
                        multiIf(
                            JSONType(kv.2) = 'String',
                            toJSONString(
                                substringUTF8(
                                    replaceRegexpAll(
                                        replaceRegexpAll(
                                            JSONExtractString(kv.2),
                                            '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                            '~'
                                        ),
                                        '(?:/private)?/(?:Users|home)/[A-Za-z0-9._-]+|/root($|[/\\s;:,"])',
                                        '~\\1'
                                    ),
                                    1,
                                    512
                                )
                            ),
                            JSONType(kv.2) = 'Array',
                            concat(
                                '[',
                                arrayStringConcat(
                                    arrayMap(
                                        el -> multiIf(
                                            JSONType(el) = 'String',
                                            toJSONString(
                                                substringUTF8(
                                                    replaceRegexpAll(
                                                        replaceRegexpAll(
                                                            JSONExtractString(el),
                                                            '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                                            '~'
                                                        ),
                                                        '(?:/private)?/(?:Users|home)/[A-Za-z0-9._-]+|/root($|[/\\s;:,"])',
                                                        '~\\1'
                                                    ),
                                                    1,
                                                    300
                                                )
                                            ),
                                            JSONType(el) IN ('Int64', 'UInt64', 'Double', 'Bool', 'Null'),
                                            el,
                                            toJSONString(
                                                substringUTF8(
                                                    replaceRegexpAll(
                                                        replaceRegexpAll(
                                                            el,
                                                            '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                                            '~'
                                                        ),
                                                        '(?:/private)?/(?:Users|home)/[A-Za-z0-9._-]+|/root($|[/\\s;:,"])',
                                                        '~\\1'
                                                    ),
                                                    1,
                                                    300
                                                )
                                            )
                                        ),
                                        arraySlice(JSONExtractArrayRaw(kv.2), 1, 20)
                                    ),
                                    ','
                                ),
                                ']'
                            ),
                            JSONType(kv.2) IN ('Int64', 'UInt64', 'Double', 'Bool', 'Null'),
                            kv.2,
                            toJSONString(
                                substringUTF8(
                                    replaceRegexpAll(
                                        replaceRegexpAll(
                                            kv.2,
                                            '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                            '~'
                                        ),
                                        '(?:/private)?/(?:Users|home)/[A-Za-z0-9._-]+|/root($|[/\\s;:,"])',
                                        '~\\1'
                                    ),
                                    1,
                                    512
                                )
                            )
                        )
                    )
                ),
                arrayFilter(
                    kv -> kv.1 NOT IN (
                        'prompt', 'user_prompt', 'prompt_text', 'tool_input', 'tool_response',
                        'arguments', 'output', 'content', 'message', 'body', 'response',
                        'sessionFile', 'rolloutPath', 'cwd', 'email', 'extensionPath', 'err',
                        'access', 'refresh', 'access_token', 'refresh_token',
                        'id_token', 'authorization', 'api_key', 'secret', 'password',
                        'command_preview', 'x.command_preview'
                    ),
                    JSONExtractKeysAndValuesRaw(body)
                )
            ),
            ','
        ),
        '}'
    ) AS payload_json,
    now64(3) AS loaded_at
FROM signoz_logs.distributed_logs_v2
WHERE resources_string['service.name'] = 'agent-introspection-canonical'
    AND attributes_string['agent_introspection.schema'] = 'agent-introspection/1'
    AND ({window})
) AS src
WHERE src.schema = 'agent-introspection/1'
    AND src.raw_body_session_id NOT LIKE 'e2e-rollout-%'
