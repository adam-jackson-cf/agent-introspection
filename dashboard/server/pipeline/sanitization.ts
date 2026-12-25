import { type Row } from "../../src/contracts";
import { type Query } from "../clickhouse";
import { AFTER_CUTOFF, HOME_PATH } from "../record-route";
import { START, type Params } from "./coverage";

export {
  FRESHNESS,
  FRESHNESS_SUMMARY,
  LOADER_SUMMARY,
  LOADERS,
  PARITY,
  PARITY_SUMMARY,
  recombinationQueries,
  recombine,
} from "./loaders-and-parity";

const CREDENTIAL_FORBIDDEN_KEYS =
  "'email', 'extensionPath', 'err', 'access', 'refresh', 'access_token', 'refresh_token', 'id_token', 'authorization', 'api_key', 'secret', 'password'";
const FORBIDDEN_KEYS = `['prompt', 'user_prompt', 'arguments', 'output', 'content', 'user.email', 'user.account_id', 'user.account_uuid', 'user.id', 'organization.id', 'gen_ai.tool.description', 'pi.gen_ai.tool.call.intent', 'omp.gen_ai.tool.call.intent', 'body', 'prompt_text', 'response', 'sessionFile', 'rolloutPath', 'cwd', ${CREDENTIAL_FORBIDDEN_KEYS}]`;
const SPAN_FORBIDDEN_KEYS = `['prompt', 'user_prompt', 'arguments', 'output', 'content', 'user.email', 'user.account_id', 'user.account_uuid', 'user.id', 'organization.id', 'gen_ai.tool.description', 'pi.gen_ai.tool.call.intent', 'omp.gen_ai.tool.call.intent', 'body', 'prompt_text', 'response', 'sessionFile', 'rolloutPath', 'server.address', 'dockerfile', 'context', 'exception.stacktrace', ${CREDENTIAL_FORBIDDEN_KEYS}]`;
const HOOK_FORBIDDEN_KEYS = `['prompt', 'user_prompt', 'tool_input', 'tool_response', 'arguments', 'output', 'content', 'message', 'body', 'prompt_text', 'response', 'sessionFile', 'rolloutPath', 'cwd', ${CREDENTIAL_FORBIDDEN_KEYS}]`;

const END_PARAM = "{end:DateTime64(3, 'UTC')}";

const SPAN_FORBIDDEN_PRED = `hasAny(mapKeys(attrs_string), ${SPAN_FORBIDDEN_KEYS})`;
const SPAN_LONG_STATUS_PRED =
  "lengthUTF8(status_message) > 160 OR arrayExists((k, v) -> k != 'x.targets' AND lengthUTF8(v) > 512, mapKeys(attrs_string), mapValues(attrs_string))";
const SPAN_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(name, ${HOME_PATH}) OR match(status_message, ${HOME_PATH}) OR arrayExists((k, v) -> k != 'agent_name' AND match(v, ${HOME_PATH}), mapKeys(attrs_string), mapValues(attrs_string)))`;

const LOG_FORBIDDEN_PRED = `hasAny(mapKeys(attrs_string), ${FORBIDDEN_KEYS})`;
const LOG_LONG_STATUS_PRED =
  "lengthUTF8(attrs_string['x.failure_signature']) > 160 OR arrayExists((k, v) -> k != 'x.targets' AND lengthUTF8(v) > 512, mapKeys(attrs_string), mapValues(attrs_string))";
const LOG_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(attrs_string['x.workdir'], ${HOME_PATH}) OR match(attrs_string['x.targets'], ${HOME_PATH}) OR match(attrs_string['x.failure_signature'], ${HOME_PATH}) OR arrayExists((k, v) -> k != 'agent_name' AND match(v, ${HOME_PATH}), mapKeys(attrs_string), mapValues(attrs_string)))`;

const HOOK_FORBIDDEN_PRED = `hasAny(mapKeys(attrs_string), ${HOOK_FORBIDDEN_KEYS})`;
const HOOK_LONG_STATUS_PRED =
  "lengthUTF8(attrs_string['failure_signature']) > 160 OR arrayExists((k, v) -> k != 'targets' AND lengthUTF8(v) > 512, mapKeys(attrs_string), mapValues(attrs_string))";
const HOOK_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(attrs_string['workdir'], ${HOME_PATH}) OR match(attrs_string['targets'], ${HOME_PATH}) OR match(attrs_string['failure_signature'], ${HOME_PATH}) OR arrayExists((k, v) -> k != 'agent_name' AND match(v, ${HOME_PATH}), mapKeys(attrs_string), mapValues(attrs_string)))`;

const CANONICAL_FORBIDDEN_PRED = `hasAny(arrayConcat(JSONExtractKeys(payload_json), JSONExtractKeys(payload_json, 'payload'), JSONExtractKeys(payload_json, 'attrs')), ${HOOK_FORBIDDEN_KEYS})`;
const CANONICAL_LONG_STATUS_PRED =
  "lengthUTF8(JSONExtractString(payload_json, 'failure_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'error_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'status_message')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'payload', 'failure_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'payload', 'error_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'payload', 'status_message')) > 160 OR arrayExists(k -> k NOT IN ('targets', 'prompt_text') AND lengthUTF8(JSONExtractString(payload_json, 'attrs', k)) > 512, JSONExtractKeys(payload_json, 'attrs'))";
const CANONICAL_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(workdir, ${HOME_PATH}) OR match(payload_json, ${HOME_PATH}))`;

const sanitizationTables = (windowed: boolean): string => {
  const harnessPred = `({harness:String} = '' OR harness = {harness:String})`;
  const hookHarnessPred = `({harness:String} = '' OR multiIf(producer = 'omp', 'oh-my-pi', producer = 'agy', 'antigravity-cli', producer) = {harness:String})`;
  const spansWhere = windowed
    ? `WHERE ts >= ${START} AND ts < ${END_PARAM} AND ${harnessPred}`
    : `WHERE ${harnessPred}`;
  const logsWhere = spansWhere;
  const hooksWhere = windowed
    ? `WHERE occurred_at >= ${START} AND occurred_at < ${END_PARAM} AND ${hookHarnessPred}`
    : `WHERE ${hookHarnessPred}`;
  const canonicalWhere = spansWhere;
  const rawSanitizationWhere = windowed
    ? `WHERE ts >= ${START} AND ts < ${END_PARAM} AND {harness:String} = ''`
    : `WHERE {harness:String} = ''`;
  return `SELECT 'spans' AS source, count() AS rows,
    countIf(${SPAN_FORBIDDEN_PRED}) AS forbidden_keys,
    countIf(${SPAN_LONG_STATUS_PRED}) AS long_status,
    countIf(${SPAN_HOME_PATH_PRED}) AS home_paths
FROM introspection.spans FINAL
${spansWhere}
UNION ALL
SELECT 'logs', count(), countIf(${LOG_FORBIDDEN_PRED}),
    countIf(${LOG_LONG_STATUS_PRED}),
    countIf(${LOG_HOME_PATH_PRED})
FROM introspection.logs FINAL
${logsWhere}
UNION ALL
SELECT 'hook_events', count(), countIf(${HOOK_FORBIDDEN_PRED}),
    countIf(${HOOK_LONG_STATUS_PRED}),
    countIf(${HOOK_HOME_PATH_PRED})
FROM introspection.hook_events FINAL
${hooksWhere}
UNION ALL
SELECT 'canonical_events', count(), countIf(${CANONICAL_FORBIDDEN_PRED}),
    countIf(${CANONICAL_LONG_STATUS_PRED}),
    countIf(${CANONICAL_HOME_PATH_PRED})
FROM introspection.canonical_events FINAL
${canonicalWhere}
UNION ALL
-- Aggregate-only SQL SECURITY DEFINER view over raw SigNoz hook/spool logs (zero raw bodies exposed).
SELECT 'signoz_hook_logs',
    toUInt64(sum(rows)),
    toUInt64(sum(forbidden_keys)),
    toUInt64(sum(long_status)),
    toUInt64(sum(home_paths))
FROM introspection.pipeline_raw_sanitization
${rawSanitizationWhere}`;
};

const sanitizationQuery = (
  windowed: boolean,
): string => `SELECT source, sum(rows) AS rows, sum(forbidden_keys) AS forbidden_keys,
    sum(long_status) AS long_status, sum(home_paths) AS home_paths, sum(violations) AS violations
FROM (
    SELECT source, rows, forbidden_keys, long_status, home_paths,
        forbidden_keys + long_status + home_paths AS violations
    FROM (${sanitizationTables(windowed)})
) GROUP BY ROLLUP(source)
ORDER BY indexOf(['spans', 'logs', 'hook_events', 'canonical_events', 'signoz_hook_logs'], source)
SETTINGS max_threads = 2`;

export const SANITIZATION = sanitizationQuery(false);
export const SANITIZATION_WINDOWED = sanitizationQuery(true);

export const SANITIZATION_BY_HARNESS = `WITH
    codex_hook_harnesses AS (
        SELECT attrs_string['conversation.id'] AS session_id, any(harness) AS codex_harness
        FROM introspection.logs FINAL
        WHERE ts >= ${START} AND ts < ${END_PARAM}
            AND harness IN ('codex-app-server', 'codex_cli_rs', 'codex_exec')
            AND attrs_string['conversation.id'] != ''
        GROUP BY session_id
    ),
    per_source AS (
        SELECT
            harness,
            count() AS src_rows,
            countIf(NOT ((${SPAN_FORBIDDEN_PRED}) OR (${SPAN_LONG_STATUS_PRED}) OR (${SPAN_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${SPAN_FORBIDDEN_PRED}) AS src_forbidden_keys,
            countIf(${SPAN_LONG_STATUS_PRED}) AS src_status_over_limit,
            countIf(${SPAN_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.spans FINAL
        WHERE ts >= ${START} AND ts < ${END_PARAM}
        GROUP BY harness
        UNION ALL
        SELECT
            harness,
            count() AS src_rows,
            countIf(NOT ((${LOG_FORBIDDEN_PRED}) OR (${LOG_LONG_STATUS_PRED}) OR (${LOG_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${LOG_FORBIDDEN_PRED}) AS src_forbidden_keys,
            countIf(${LOG_LONG_STATUS_PRED}) AS src_status_over_limit,
            countIf(${LOG_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.logs FINAL
        WHERE ts >= ${START} AND ts < ${END_PARAM}
        GROUP BY harness
        UNION ALL
        SELECT
            multiIf(
                h.producer = 'omp', 'oh-my-pi',
                h.producer = 'claude-code', 'claude-code',
                h.producer = 'antigravity-cli', 'antigravity-cli',
                h.producer = 'codex' AND coalesce(c.codex_harness, '') != '', coalesce(c.codex_harness, ''),
                h.producer = 'codex', 'unresolved',
                if(h.producer != '', h.producer, 'unresolved')
            ) AS harness,
            count() AS src_rows,
            countIf(NOT ((${HOOK_FORBIDDEN_PRED}) OR (${HOOK_LONG_STATUS_PRED}) OR (${HOOK_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${HOOK_FORBIDDEN_PRED}) AS src_forbidden_keys,
            countIf(${HOOK_LONG_STATUS_PRED}) AS src_status_over_limit,
            countIf(${HOOK_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.hook_events AS h FINAL
        LEFT JOIN codex_hook_harnesses AS c
            ON h.producer = 'codex' AND c.session_id = h.session_id
        WHERE h.occurred_at >= ${START} AND h.occurred_at < ${END_PARAM}
        GROUP BY harness
        UNION ALL
        SELECT
            if(harness != '', harness, 'unresolved') AS harness,
            count() AS src_rows,
            countIf(NOT ((${CANONICAL_FORBIDDEN_PRED}) OR (${CANONICAL_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${CANONICAL_FORBIDDEN_PRED}) AS src_forbidden_keys,
            toUInt64(0) AS src_status_over_limit,
            countIf(${CANONICAL_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.canonical_events FINAL
        WHERE ts >= ${START} AND ts < ${END_PARAM}
        GROUP BY harness
    ),
    agg AS (
        SELECT
            s.harness AS harness,
            toUInt64(sum(s.src_rows)) AS total_rows,
            toUInt64(sum(s.src_clean_rows)) AS total_clean_rows,
            toUInt64(sum(s.src_forbidden_keys)) AS total_forbidden_keys,
            toUInt64(sum(s.src_status_over_limit)) AS total_status_over_limit,
            toUInt64(sum(s.src_home_paths)) AS total_home_paths
        FROM per_source AS s
        WHERE ({harness:String} = '' OR s.harness = {harness:String})
        GROUP BY s.harness
    )
SELECT
    a.harness AS harness,
    a.total_rows AS rows,
    a.total_clean_rows AS clean_rows,
    a.total_forbidden_keys AS forbidden_keys,
    a.total_status_over_limit AS status_over_limit,
    a.total_home_paths AS home_paths,
    toUInt64(a.total_forbidden_keys + a.total_status_over_limit + a.total_home_paths) AS violations,
    if(a.total_rows > 0, round(100.0 * toFloat64(a.total_clean_rows) / toFloat64(a.total_rows), 2), NULL) AS clean_rate
FROM agg AS a
ORDER BY violations DESC, rows DESC, harness
SETTINGS max_threads = 2`;

export const sanitizationRows = (
  query: Query,
  params?: Params,
): Promise<Row[]> =>
  params?.["start"] && params?.["end"]
    ? query(SANITIZATION_WINDOWED, {
        start: params["start"],
        end: params["end"],
        harness: params["harness"] ?? "",
      })
    : query(SANITIZATION, { harness: params?.["harness"] ?? "" });
