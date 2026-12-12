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
    JSONExtractString(body, 'session_id') AS session_id,
    JSONExtractString(body, 'root_session_id') AS root_session_id,
    JSONExtractString(body, 'turn_id') AS turn_id,
    JSONExtractString(body, 'workdir') AS workdir,
    JSONExtractString(body, 'source_mode') AS source_mode,
    body AS payload_json,
    now64(3) AS loaded_at
FROM signoz_logs.distributed_logs_v2
WHERE resources_string['service.name'] = 'agent-introspection-canonical'
    AND attributes_string['agent_introspection.schema'] = 'agent-introspection/1'
    AND JSONExtractString(body, 'schema') = 'agent-introspection/1'
    AND ({window})
