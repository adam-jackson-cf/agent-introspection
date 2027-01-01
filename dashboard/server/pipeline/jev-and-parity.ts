import { type Harness, type Registry } from "../../src/contracts";
import { ENABLED_HARNESSES, HARNESS_FILTER, inWindow } from "../views/sql-base";
import { START } from "./coverage";

export {
  JEV_DECISIONS,
  JEV_FAILURES,
  JEV_JUDGMENTS,
  JEV_RUBRIC_VERSIONS,
  PROBE_RUNS,
  SIDECAR_JUDGES,
} from "./jev";

export const DAILY_ROWS = `SELECT toString(toDate(ts)) AS day, harness, count() AS n FROM (
    SELECT ts, harness, 'spans' AS source FROM introspection.spans FINAL WHERE ${inWindow("ts")}
    UNION ALL
    SELECT ts, harness, 'logs' FROM introspection.logs FINAL WHERE ${inWindow("ts")}
    UNION ALL
    SELECT ts, harness, 'hooks' FROM introspection.hook_rows
    WHERE ts >= ${START} AND ts < {end:DateTime64(3, 'UTC')}
        AND (${HARNESS_FILTER} OR (harness = '' AND {harness:String} = ''))
) GROUP BY day, harness ORDER BY day, harness`;

export const DAILY_ROWS_ROLLUP = `SELECT toString(date) AS day, harness, toUInt64(sum(rows)) AS n
FROM introspection.daily_ingest_counts FINAL
WHERE date >= toDate(${START})
    AND date <= toDate({end:DateTime64(3, 'UTC')} - INTERVAL 1 SECOND)
    AND (
        (harness IN ${ENABLED_HARNESSES} AND ({harness:String} = '' OR harness = {harness:String}))
        OR (harness = '' AND {harness:String} = '')
    )
GROUP BY day, harness
ORDER BY day, harness`;

export const HOST_PARITY = `SELECT
    harness,
    count() AS calls,
    countIf(host_name != '') AS with_host,
    if(calls > 0, 100 * with_host / calls, NULL) AS fill_rate,
    uniqExactIf(host_name, host_name != '') AS distinct_hosts
FROM (
    SELECT harness, toString(host_name) AS host_name
    FROM introspection.tool_calls_snapshot
    WHERE ${inWindow("ts")}
    UNION ALL
    SELECT harness, toString(host_name) AS host_name
    FROM introspection.usage_events_snapshot
    WHERE ${inWindow("ts")}
)
GROUP BY ROLLUP(harness)
ORDER BY harness`;

export const hookEligibleHarnesses = (registry: Registry): Harness[] => {
  const eligible = new Set<Harness>();
  for (const route of registry.routes)
    if (route.source === "hooks") eligible.add(route.harness);
  return [...eligible].toSorted();
};

export function hookOtelParityQuery(registry: Registry): string {
  const eligible = hookEligibleHarnesses(registry);
  const eligibleSql =
    eligible.length > 0 ? eligible.map((h) => `'${h}'`).join(", ") : "''";
  return `WITH
    otel AS (
        SELECT DISTINCT harness, session_id
        FROM (
            SELECT harness, session_id
            FROM introspection.task_diagnostics_snapshot
            WHERE ${inWindow("start_ts")} AND session_id != ''
            UNION ALL
            SELECT
                harness,
                coalesce(
                    nullIf(attrs_string['gen_ai.conversation.id'], ''),
                    nullIf(attrs_string['session.id'], ''),
                    nullIf(attrs_string['conversation.id'], ''),
                    attrs_string['thread.id']
                ) AS session_id
            FROM introspection.spans
            WHERE ${inWindow("ts")}
                AND (
                    attrs_string['gen_ai.conversation.id'] != ''
                    OR attrs_string['session.id'] != ''
                    OR attrs_string['conversation.id'] != ''
                    OR attrs_string['thread.id'] != ''
                )
        )
        WHERE session_id != ''
    ),
    hooks AS (
        SELECT harness, session_id, count() AS hook_events
        FROM introspection.hook_rows
        WHERE ${inWindow("ts")} AND session_id != ''
        GROUP BY harness, session_id
    ),
    combined AS (
        SELECT
            if(o.harness != '', o.harness, h.harness) AS harness,
            toUInt8(o.session_id != '') AS has_otel,
            toUInt8(h.session_id != '') AS has_hook,
            ifNull(h.hook_events, 0) AS hook_events,
            toUInt8(if(o.harness != '', o.harness, h.harness) IN (${eligibleSql})) AS hook_eligible
        FROM otel AS o
        FULL OUTER JOIN hooks AS h
            ON o.harness = h.harness AND o.session_id = h.session_id
    )
SELECT
    harness,
    countIf(has_hook = 1) AS hook_sessions,
    countIf(has_otel = 1) AS otel_sessions,
    countIf(has_hook = 1 AND has_otel = 1) AS matched_sessions,
    countIf(has_hook = 1 AND has_otel = 0) AS hook_only_sessions,
    countIf(has_otel = 1 AND has_hook = 0) AS otel_only_sessions,
    toUInt64(sumIf(hook_events, has_hook = 1 AND has_otel = 0)) AS hook_only_events,
    countIf(hook_eligible = 1) AS eligible_sessions,
    if(
        countIf(hook_eligible = 1) > 0,
        100 * countIf(hook_eligible = 1 AND has_hook = 1 AND has_otel = 1) / countIf(hook_eligible = 1),
        NULL
    ) AS parity_rate,
    if(
        harness != '' AND countIf(hook_eligible = 1) = 0,
        'not_applicable',
        if(countIf(hook_eligible = 1) = 0, 'empty', 'applicable')
    ) AS parity_applicability
FROM combined
GROUP BY ROLLUP(harness)
ORDER BY harness`;
}

export const USAGE_TO_TASK_PARITY = `WITH
    usage AS (
        SELECT harness,
            count() AS usage_calls,
            uniqExact(session_id) AS usage_sessions,
            toUInt64(sum(greatest(0.0, input_tokens) + greatest(0.0, output_tokens))) AS usage_tokens
        FROM introspection.usage_events_snapshot
        WHERE ${inWindow("ts")}
        GROUP BY harness
    ),
    tasks AS (
        SELECT harness,
            count() AS tasks,
            uniqExact(session_id) AS task_sessions,
            toUInt64(sum(greatest(0.0, toFloat64(input_tokens)) + greatest(0.0, toFloat64(output_tokens)))) AS task_tokens
        FROM introspection.task_diagnostics_snapshot
        WHERE ${inWindow("start_ts")}
        GROUP BY harness
    )
SELECT
    if(u.harness != '', u.harness, t.harness) AS harness,
    ifNull(u.usage_calls, 0) AS usage_calls,
    ifNull(u.usage_sessions, 0) AS usage_sessions,
    ifNull(u.usage_tokens, 0) AS usage_tokens,
    ifNull(t.tasks, 0) AS tasks,
    ifNull(t.task_sessions, 0) AS task_sessions,
    ifNull(t.task_tokens, 0) AS task_tokens,
    greatest(0, toInt64(ifNull(u.usage_tokens, 0)) - toInt64(ifNull(t.task_tokens, 0))) AS unlinked_tokens,
    if(ifNull(u.usage_tokens, 0) > 0,
        round(100.0 * greatest(0, toInt64(ifNull(u.usage_tokens, 0)) - toInt64(ifNull(t.task_tokens, 0))) / toFloat64(ifNull(u.usage_tokens, 0)), 2),
        NULL
    ) AS unlinked_pct
FROM usage AS u
FULL OUTER JOIN tasks AS t ON t.harness = u.harness
WHERE usage_tokens > 0 OR task_tokens > 0
ORDER BY unlinked_tokens DESC, harness`;

export const OUTPUT_LENGTH_PARITY = `SELECT
    harness,
    count() AS calls,
    countIf(output_length IS NOT NULL) AS populated_calls,
    countIf(output_length IS NULL) AS null_calls,
    if(calls > 0, 100 * null_calls / calls, NULL) AS null_rate,
    countIf(output_length IS NOT NULL AND output_length >= 2086) AS truncated_calls,
    if(populated_calls > 0, 100 * truncated_calls / populated_calls, NULL) AS truncation_rate
FROM introspection.tool_calls_snapshot
WHERE ${inWindow("ts")}
GROUP BY ROLLUP(harness)
ORDER BY harness`;

export const UNREGISTERED_SERVICES = `SELECT
    service_name,
    spans,
    logs,
    last_seen
FROM introspection.pipeline_raw_unregistered_services
ORDER BY (spans + logs) DESC, service_name ASC
LIMIT 20`;
