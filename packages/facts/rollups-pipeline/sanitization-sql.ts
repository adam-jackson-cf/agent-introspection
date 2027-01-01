export const HOME_PATH =
  "'/(Users|home)/[A-Za-z0-9._-]+|/root([/[:space:];:,\"]|$)'";
export const HOME_PATH_CUTOFF = "2026-10-13 00:00:00";
export const AFTER_CUTOFF = `loaded_at >= toDateTime64('${HOME_PATH_CUTOFF}', 3, 'UTC')`;

const CREDENTIAL_FORBIDDEN_KEYS =
  "'email', 'extensionPath', 'err', 'access', 'refresh', 'access_token', 'refresh_token', 'id_token', 'authorization', 'api_key', 'secret', 'password'";

export const FORBIDDEN_KEYS = `['prompt', 'user_prompt', 'arguments', 'output', 'content', 'user.email', 'user.account_id', 'user.account_uuid', 'user.id', 'organization.id', 'gen_ai.tool.description', 'pi.gen_ai.tool.call.intent', 'omp.gen_ai.tool.call.intent', 'body', 'prompt_text', 'response', 'sessionFile', 'rolloutPath', 'cwd', ${CREDENTIAL_FORBIDDEN_KEYS}]`;

export const SPAN_FORBIDDEN_KEYS = `['prompt', 'user_prompt', 'arguments', 'output', 'content', 'user.email', 'user.account_id', 'user.account_uuid', 'user.id', 'organization.id', 'gen_ai.tool.description', 'pi.gen_ai.tool.call.intent', 'omp.gen_ai.tool.call.intent', 'body', 'prompt_text', 'response', 'sessionFile', 'rolloutPath', 'server.address', 'dockerfile', 'context', 'exception.stacktrace', ${CREDENTIAL_FORBIDDEN_KEYS}]`;

export const HOOK_FORBIDDEN_KEYS = `['prompt', 'user_prompt', 'tool_input', 'tool_response', 'arguments', 'output', 'content', 'message', 'body', 'prompt_text', 'response', 'sessionFile', 'rolloutPath', 'cwd', ${CREDENTIAL_FORBIDDEN_KEYS}]`;

export const SPAN_FORBIDDEN_PRED = `hasAny(mapKeys(attrs_string), ${SPAN_FORBIDDEN_KEYS})`;
export const SPAN_LONG_STATUS_PRED =
  "lengthUTF8(status_message) > 160 OR arrayExists((k, v) -> k != 'x.targets' AND lengthUTF8(v) > 512, mapKeys(attrs_string), mapValues(attrs_string))";
export const SPAN_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(name, ${HOME_PATH}) OR match(status_message, ${HOME_PATH}) OR arrayExists((k, v) -> k != 'agent_name' AND match(v, ${HOME_PATH}), mapKeys(attrs_string), mapValues(attrs_string)))`;

export const LOG_FORBIDDEN_PRED = `hasAny(mapKeys(attrs_string), ${FORBIDDEN_KEYS})`;
export const LOG_LONG_STATUS_PRED =
  "lengthUTF8(attrs_string['x.failure_signature']) > 160 OR arrayExists((k, v) -> k != 'x.targets' AND lengthUTF8(v) > 512, mapKeys(attrs_string), mapValues(attrs_string))";
export const LOG_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(attrs_string['x.workdir'], ${HOME_PATH}) OR match(attrs_string['x.targets'], ${HOME_PATH}) OR match(attrs_string['x.failure_signature'], ${HOME_PATH}) OR arrayExists((k, v) -> k != 'agent_name' AND match(v, ${HOME_PATH}), mapKeys(attrs_string), mapValues(attrs_string)))`;

export const HOOK_FORBIDDEN_PRED = `hasAny(mapKeys(attrs_string), ${HOOK_FORBIDDEN_KEYS})`;
export const HOOK_LONG_STATUS_PRED =
  "lengthUTF8(attrs_string['failure_signature']) > 160 OR arrayExists((k, v) -> k != 'targets' AND lengthUTF8(v) > 512, mapKeys(attrs_string), mapValues(attrs_string))";
export const HOOK_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(attrs_string['workdir'], ${HOME_PATH}) OR match(attrs_string['targets'], ${HOME_PATH}) OR match(attrs_string['failure_signature'], ${HOME_PATH}) OR arrayExists((k, v) -> k != 'agent_name' AND match(v, ${HOME_PATH}), mapKeys(attrs_string), mapValues(attrs_string)))`;

export const CANONICAL_FORBIDDEN_PRED = `hasAny(arrayConcat(JSONExtractKeys(payload_json), JSONExtractKeys(payload_json, 'payload'), JSONExtractKeys(payload_json, 'attrs')), ${HOOK_FORBIDDEN_KEYS})`;
export const CANONICAL_LONG_STATUS_PRED =
  "lengthUTF8(JSONExtractString(payload_json, 'failure_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'error_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'status_message')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'payload', 'failure_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'payload', 'error_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'payload', 'status_message')) > 160 OR arrayExists(k -> k NOT IN ('targets', 'prompt_text') AND lengthUTF8(JSONExtractString(payload_json, 'attrs', k)) > 512, JSONExtractKeys(payload_json, 'attrs'))";
export const CANONICAL_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(workdir, ${HOME_PATH}) OR match(payload_json, ${HOME_PATH}))`;

export const RAW_SIGNOZ_FORBIDDEN_PRED = `hasAny(
    arrayConcat(JSONExtractKeys(body), JSONExtractKeys(body, 'attrs')),
    [
        'prompt', 'user_prompt', 'tool_input', 'tool_response', 'arguments', 'output',
        'content', 'message', 'body', 'response', 'sessionFile',
        'rolloutPath', 'cwd', ${CREDENTIAL_FORBIDDEN_KEYS}
    ]
)
OR has(JSONExtractKeys(body, 'attrs'), 'prompt_text')
OR (
    has(JSONExtractKeys(body), 'prompt_text')
    AND NOT (
        resources_string['service.name'] = 'agent-introspection-canonical'
        AND JSONExtractString(body, 'event_type') = 'turn'
        AND JSONExtractString(body, 'phase') = 'start'
    )
)`;

export const RAW_SIGNOZ_LONG_STATUS_PRED = `lengthUTF8(JSONExtractString(body, 'failure_signature')) > 160
OR lengthUTF8(JSONExtractString(body, 'error_signature')) > 160
OR lengthUTF8(JSONExtractString(body, 'status_message')) > 160
OR lengthUTF8(JSONExtractString(body, 'payload', 'failure_signature')) > 160
OR lengthUTF8(JSONExtractString(body, 'payload', 'error_signature')) > 160
OR lengthUTF8(JSONExtractString(body, 'payload', 'status_message')) > 160
OR arrayExists(
    k -> k NOT IN ('targets', 'prompt_text')
        AND lengthUTF8(JSONExtractString(body, 'attrs', k)) > 512,
    JSONExtractKeys(body, 'attrs')
)`;

export const RAW_SIGNOZ_HOME_PATH_PRED = `timestamp >= toUInt64(toUnixTimestamp(toDateTime('${HOME_PATH_CUTOFF}', 'UTC'))) * 1000000000
AND match(body, ${HOME_PATH})`;

export const RAW_SIGNOZ_SCOPE_WHERE = `(
    resources_string['service.name'] = 'agent-introspection'
    AND attributes_string['event.name'] = 'agent_introspection.hook_event'
    AND JSONExtractString(body, 'schema') = 'agent-introspection.hook-event/1'
) OR (
    resources_string['service.name'] = 'agent-introspection'
    AND attributes_string['event.name'] = 'agent_introspection.spool_status'
    AND JSONExtractString(body, 'schema') = 'agent-introspection.spool-status/1'
) OR (
    resources_string['service.name'] = 'agent-introspection-canonical'
    AND attributes_string['agent_introspection.schema'] = 'agent-introspection/1'
    AND JSONExtractString(body, 'schema') = 'agent-introspection/1'
)`;

export const HOOK_HARNESS_EXPR = `multiIf(
    h.producer = 'omp', 'oh-my-pi',
    h.producer = 'agy', 'antigravity-cli',
    h.producer = 'claude-code', 'claude-code',
    h.producer = 'antigravity-cli', 'antigravity-cli',
    h.producer = 'codex' AND coalesce(c.codex_harness, '') != '', coalesce(c.codex_harness, ''),
    h.producer = 'codex', 'unresolved',
    if(h.producer != '', h.producer, 'unresolved')
)`;

export function pipelineSanitizationRollupSelect(
  database: string,
  cutoff: string,
): string {
  const cutoffNs = `toUInt64(toUnixTimestamp(${cutoff})) * 1000000000`;
  return `SELECT
    toDate(ts, 'UTC') AS date, toLowCardinality('spans') AS source, toLowCardinality(harness) AS harness,
    toUInt64(count()) AS rows,
    toUInt64(countIf(NOT ((${SPAN_FORBIDDEN_PRED}) OR (${SPAN_LONG_STATUS_PRED}) OR (${SPAN_HOME_PATH_PRED})))) AS clean_rows,
    toUInt64(countIf(${SPAN_FORBIDDEN_PRED})) AS forbidden_keys,
    toUInt64(countIf(${SPAN_LONG_STATUS_PRED})) AS long_status,
    toUInt64(countIf(${SPAN_HOME_PATH_PRED})) AS home_paths, now64(3) AS refreshed_at
FROM ${database}.spans FINAL WHERE ts >= ${cutoff} GROUP BY date, harness
UNION ALL
SELECT
    toDate(ts, 'UTC') AS date, toLowCardinality('logs') AS source, toLowCardinality(harness) AS harness,
    toUInt64(count()) AS rows,
    toUInt64(countIf(NOT ((${LOG_FORBIDDEN_PRED}) OR (${LOG_LONG_STATUS_PRED}) OR (${LOG_HOME_PATH_PRED})))) AS clean_rows,
    toUInt64(countIf(${LOG_FORBIDDEN_PRED})) AS forbidden_keys,
    toUInt64(countIf(${LOG_LONG_STATUS_PRED})) AS long_status,
    toUInt64(countIf(${LOG_HOME_PATH_PRED})) AS home_paths, now64(3) AS refreshed_at
FROM ${database}.logs FINAL WHERE ts >= ${cutoff} GROUP BY date, harness
UNION ALL
SELECT
    toDate(h.occurred_at, 'UTC') AS date, toLowCardinality('hook_events') AS source,
    toLowCardinality(${HOOK_HARNESS_EXPR}) AS harness,
    toUInt64(count()) AS rows,
    toUInt64(countIf(NOT ((${HOOK_FORBIDDEN_PRED}) OR (${HOOK_LONG_STATUS_PRED}) OR (${HOOK_HOME_PATH_PRED})))) AS clean_rows,
    toUInt64(countIf(${HOOK_FORBIDDEN_PRED})) AS forbidden_keys,
    toUInt64(countIf(${HOOK_LONG_STATUS_PRED})) AS long_status,
    toUInt64(countIf(${HOOK_HOME_PATH_PRED})) AS home_paths, now64(3) AS refreshed_at
FROM ${database}.hook_events AS h FINAL
LEFT JOIN ${database}.codex_session_harnesses_cache AS c ON h.producer = 'codex' AND c.session_id = h.session_id
WHERE h.occurred_at >= ${cutoff} GROUP BY date, harness
UNION ALL
SELECT
    toDate(ts, 'UTC') AS date, toLowCardinality('canonical_events') AS source,
    toLowCardinality(if(harness != '', harness, 'unresolved')) AS harness,
    toUInt64(count()) AS rows,
    toUInt64(countIf(NOT ((${CANONICAL_FORBIDDEN_PRED}) OR (${CANONICAL_LONG_STATUS_PRED}) OR (${CANONICAL_HOME_PATH_PRED})))) AS clean_rows,
    toUInt64(countIf(${CANONICAL_FORBIDDEN_PRED})) AS forbidden_keys,
    toUInt64(countIf(${CANONICAL_LONG_STATUS_PRED})) AS long_status,
    toUInt64(countIf(${CANONICAL_HOME_PATH_PRED})) AS home_paths, now64(3) AS refreshed_at
FROM ${database}.canonical_events FINAL WHERE ts >= ${cutoff} GROUP BY date, harness
UNION ALL
SELECT
    toDate(fromUnixTimestamp64Nano(toInt64(timestamp), 'UTC'), 'UTC') AS date,
    toLowCardinality('signoz_hook_logs') AS source, toLowCardinality('') AS harness,
    toUInt64(count()) AS rows,
    toUInt64(countIf(NOT ((${RAW_SIGNOZ_FORBIDDEN_PRED}) OR (${RAW_SIGNOZ_LONG_STATUS_PRED}) OR (${RAW_SIGNOZ_HOME_PATH_PRED})))) AS clean_rows,
    toUInt64(countIf(${RAW_SIGNOZ_FORBIDDEN_PRED})) AS forbidden_keys,
    toUInt64(countIf(${RAW_SIGNOZ_LONG_STATUS_PRED})) AS long_status,
    toUInt64(countIf(${RAW_SIGNOZ_HOME_PATH_PRED})) AS home_paths, now64(3) AS refreshed_at
FROM signoz_logs.distributed_logs_v2
WHERE timestamp >= ${cutoffNs} AND (${RAW_SIGNOZ_SCOPE_WHERE})
GROUP BY date`;
}
