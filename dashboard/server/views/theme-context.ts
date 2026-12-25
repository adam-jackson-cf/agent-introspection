import {
  COMPACTION_ROLLUP_COLS,
  DAILY_ANCHOR_ROLLUPS_TABLE,
  TASK_DIAGNOSTICS_TABLE,
  USAGE_EVENTS_TABLE,
  bucketScope,
  cleanInteractiveScope,
  inCleanRollupWindow,
  inSessionWindow,
  inWindow,
  rateOf,
  type ViewQueries,
} from "./sql-base";

export const CONTEXT_QUERIES: ViewQueries = {
  kpi: `SELECT r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.cached_input)) AS cached_input,
    toUInt64(greatest(0, toInt64(sum(r.input_tokens)) - toInt64(sum(r.cached_input)))) AS uncached_input,
    toUInt64(sum(r.cache_creation_input)) AS cache_creation_input,
    toUInt64(sum(r.cache_write_observed_tasks)) AS cache_write_observed_tasks,
    ${rateOf("sum(r.cached_input)", "sum(r.input_tokens)")} AS cache_hit_rate,
    toUInt64(sum(r.cache_cliff_tasks)) AS cache_cliff_tasks,
    ${rateOf("sum(r.cache_cliff_tasks)", "sum(r.tasks)")} AS cache_cliff_rate,
    round(sum(r.cache_creation_5m_tokens), 1) AS cache_creation_5m_tokens,
    round(sum(r.cache_creation_1h_tokens), 1) AS cache_creation_1h_tokens,
    ${COMPACTION_ROLLUP_COLS},
    toUInt64(sum(r.duplicate_exact_rereads)) AS duplicate_exact_rereads
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
  daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.cached_input)) AS cached_input,
    toUInt64(greatest(0, toInt64(sum(r.input_tokens)) - toInt64(sum(r.cached_input)))) AS uncached_input,
    toUInt64(sum(r.cache_creation_input)) AS cache_creation_input,
    toUInt64(sum(r.cache_write_observed_tasks)) AS cache_write_observed_tasks,
    round(sum(r.cache_creation_5m_tokens), 1) AS cache_creation_5m_tokens,
    round(sum(r.cache_creation_1h_tokens), 1) AS cache_creation_1h_tokens,
    ${rateOf("sum(r.cached_input)", "sum(r.input_tokens)")} AS cache_hit_rate,
    toUInt64(sum(r.cache_cliff_tasks)) AS cache_cliff_tasks,
    ${rateOf("sum(r.cache_cliff_tasks)", "sum(r.tasks)")} AS cache_cliff_rate,
    ${COMPACTION_ROLLUP_COLS},
    toUInt64(sum(r.duplicate_exact_rereads)) AS duplicate_exact_rereads
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING input_tokens > 0 OR tasks > 0
ORDER BY r.date ASC`,
  by_model: `SELECT r.harness AS harness,
    if(r.model = '', '(unattributed)', toString(r.model)) AS model,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.cached_input)) AS cached_input,
    toUInt64(greatest(0, toInt64(sum(r.input_tokens)) - toInt64(sum(r.cached_input)))) AS uncached_input,
    ${rateOf("sum(r.cached_input)", "sum(r.input_tokens)")} AS cache_hit_rate,
    toUInt64(sum(r.cache_creation_input)) AS cache_creation_input,
    toUInt64(sum(r.cache_write_observed_tasks)) AS cache_write_observed_tasks,
    round(sum(r.cache_creation_5m_tokens), 1) AS cache_creation_5m_tokens,
    round(sum(r.cache_creation_1h_tokens), 1) AS cache_creation_1h_tokens,
    toUInt64(sum(r.cache_cliff_tasks)) AS cache_cliff_tasks,
    ${rateOf("sum(r.cache_cliff_tasks)", "sum(r.tasks)")} AS cache_cliff_rate,
    ${COMPACTION_ROLLUP_COLS},
    toUInt64(sum(r.duplicate_exact_rereads)) AS duplicate_exact_rereads,
    count() OVER () AS total_rows
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.harness, model
HAVING input_tokens > 0 OR tasks > 0
ORDER BY input_tokens DESC, tasks DESC
LIMIT 40`,
  uncached_sessions: `WITH top_sessions AS (
    SELECT harness, session_id,
        arrayStringConcat(arraySort(groupUniqArray(model)), ', ') AS models,
        count() AS operations, sum(input_tokens) AS input, sum(cached_input) AS cached,
        sum(coalesce(cache_creation_input, 0)) AS creation, sum(output_tokens) AS output,
        input - cached AS uncached,
        ${rateOf("cached", "input")} AS cache_rate,
        toString(min(ts)) AS first_seen, toString(max(ts)) AS last_seen
    FROM ${USAGE_EVENTS_TABLE}
    WHERE ${inSessionWindow(USAGE_EVENTS_TABLE)}
    GROUP BY harness, session_id
    ORDER BY uncached DESC
    LIMIT 20
),
session_meta AS (
    SELECT harness, session_id,
        argMax(project_bucket, start_ts) AS latest_project_bucket,
        toUInt64(countIf(cache_cliff = 1)) AS cache_cliffs
    FROM ${TASK_DIAGNOSTICS_TABLE} FINAL
    WHERE ${inWindow("start_ts")} AND ${bucketScope()} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND session_id != ''
    GROUP BY harness, session_id
)
SELECT s.harness AS harness, s.session_id AS session_id,
    coalesce(m.latest_project_bucket, '') AS project_bucket,
    toUInt64(coalesce(m.cache_cliffs, 0)) AS cache_cliffs,
    s.models AS models, s.operations AS operations,
    s.input AS input, s.cached AS cached, s.creation AS creation,
    s.output AS output, s.uncached AS uncached, s.cache_rate AS cache_rate,
    s.first_seen AS first_seen, s.last_seen AS last_seen
FROM top_sessions AS s
LEFT JOIN session_meta AS m ON m.harness = s.harness AND m.session_id = s.session_id
ORDER BY s.uncached DESC`,
};
