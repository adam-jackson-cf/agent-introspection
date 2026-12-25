SELECT
    src.event_id,
    src.producer,
    src.session_id,
    src.event_type,
    src.occurred_at,
    src.attrs_string,
    src.attrs_number,
    src.loaded_at,
    src.host
FROM (
    SELECT
        JSONExtractString(body, 'schema') AS schema,
        JSONExtractString(body, 'event_id') AS event_id,
        JSONExtractString(body, 'producer') AS producer,
        JSONExtractString(body, 'session_id') AS session_id,
        JSONExtractString(body, 'event_type') AS event_type,
        parseDateTime64BestEffort(JSONExtractString(body, 'occurred_at'), 6, 'UTC') AS occurred_at,
        CAST(
            arrayMap(
                k -> (
                    k,
                    substringUTF8(
                        replaceRegexpAll(
                            replaceRegexpAll(
                                if(JSONType(body, 'attrs', k) = 'String', JSONExtractString(body, 'attrs', k), JSONExtractRaw(body, 'attrs', k)),
                                '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"'']+',
                                '~'
                            ),
                            '(?:/private)?/(?:Users|home)/[A-Za-z0-9._-]+|/root($|[/\\s;:,"''])',
                            '~\\1'
                        ),
                        1,
                        512
                    )
                ),
                arrayFilter(
                    k -> JSONType(body, 'attrs', k) NOT IN ('Int64', 'UInt64', 'Double', 'Bool')
                        AND k NOT IN (
                            'prompt', 'user_prompt', 'prompt_text', 'tool_input', 'tool_response',
                            'arguments', 'output', 'content', 'message', 'body', 'response',
                            'sessionFile', 'rolloutPath', 'cwd', 'email', 'extensionPath', 'err',
                            'access', 'refresh', 'access_token', 'refresh_token',
                            'id_token', 'authorization', 'api_key', 'secret', 'password'
                        ),
                    JSONExtractKeys(body, 'attrs')
                )
            ),
            'Map(LowCardinality(String), String)'
        ) AS attrs_string,
        CAST(
            arrayMap(
                k -> (k, if(JSONType(body, 'attrs', k) = 'Bool', toFloat64(JSONExtractBool(body, 'attrs', k)), JSONExtractFloat(body, 'attrs', k))),
                arrayFilter(
                    k -> JSONType(body, 'attrs', k) IN ('Int64', 'UInt64', 'Double', 'Bool'),
                    JSONExtractKeys(body, 'attrs')
                )
            ),
            'Map(LowCardinality(String), Float64)'
        ) AS attrs_number,
        now64(3) AS loaded_at,
        resources_string['host.name'] AS host
    FROM signoz_logs.distributed_logs_v2
    WHERE resources_string['service.name'] = 'agent-introspection'
        AND attributes_string['event.name'] = 'agent_introspection.hook_event'
        AND ({window})
) AS src
WHERE src.schema = 'agent-introspection.hook-event/1'
    AND src.session_id NOT LIKE 'e2e-rollout-%'
