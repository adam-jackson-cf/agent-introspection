import {
  COMPACTION_ROLLUP_COLS,
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  INSTRUCTION_EVENTS_TABLE,
  TAIL_START,
  bucketScope,
  cleanSessionGuard,
  harnessFilter,
  inCleanRollupWindow,
  rateOf,
  type ViewQueries,
} from "./sql-base";

const INSTRUCTION_EVENTS_WHERE = `il.ts >= ${TAIL_START} AND il.ts < ${END}
    AND ${harnessFilter("il.harness")}
    AND ${bucketScope("il")}
    AND ${cleanSessionGuard("il.harness", "coalesce(nullIf(il.root_session_id, ''), il.session_id)")}`;

export const INSTRUCTION_QUERIES: ViewQueries = {
  kpi: `SELECT r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.instruction_load_calls)) AS instruction_load_calls,
    toUInt64(sum(r.ignored_instruction_tasks)) AS ignored_instruction_tasks,
    toUInt64(sum(r.missed_context_tasks)) AS missed_context_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    ${rateOf("sum(r.missed_context_tasks)", "sum(r.corrected_next_den)")} AS missed_context_rate,
    ${COMPACTION_ROLLUP_COLS}
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
  daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.instruction_load_calls)) AS instruction_load_calls,
    toUInt64(sum(r.ignored_instruction_tasks)) AS ignored_instruction_tasks,
    toUInt64(sum(r.missed_context_tasks)) AS missed_context_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    ${rateOf("sum(r.missed_context_tasks)", "sum(r.corrected_next_den)")} AS missed_context_rate,
    ${COMPACTION_ROLLUP_COLS}
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0 OR instruction_load_calls > 0
ORDER BY r.date ASC`,
  loads_by_kind: `SELECT il.harness AS harness, il.load_kind AS load_kind,
    count() AS loads,
    uniqExactIf(il.session_id, il.session_id != '') AS sessions,
    uniqExactIf(il.target_name, il.target_name != '') AS unique_targets,
    toUInt64(sum(il.context_chars)) AS context_chars
FROM ${INSTRUCTION_EVENTS_TABLE} AS il
WHERE ${INSTRUCTION_EVENTS_WHERE}
GROUP BY il.harness, il.load_kind
ORDER BY loads DESC, harness, load_kind`,
  top_targets: `SELECT il.load_kind AS load_kind, il.target_name AS target_name,
    count() AS loads,
    uniqExactIf(il.session_id, il.session_id != '') AS sessions,
    arrayStringConcat(arraySort(groupUniqArray(il.harness)), ', ') AS harnesses,
    toUInt64(sum(il.context_chars)) AS context_chars, toUInt64(countIf(il.context_chars > 0)) AS chars_emitted_loads,
    if(countIf(il.context_chars > 0) > 0, round(avgIf(il.context_chars, il.context_chars > 0), 1), NULL) AS avg_context_chars,
    toString(max(il.ts)) AS last_seen,
    count() OVER () AS total_rows
FROM ${INSTRUCTION_EVENTS_TABLE} AS il
WHERE ${INSTRUCTION_EVENTS_WHERE} AND il.target_name != ''
GROUP BY il.load_kind, il.target_name
ORDER BY loads DESC, context_chars DESC, target_name ASC
LIMIT 30`,
  by_bucket: `SELECT r.project_bucket AS project_bucket, r.bucket_class AS bucket_class,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.instruction_load_calls)) AS instruction_load_calls,
    if(sum(r.tasks) > 0, sum(r.instruction_load_calls) / sum(r.tasks), NULL) AS loads_per_task,
    toUInt64(sum(r.ignored_instruction_tasks)) AS ignored_instruction_tasks,
    toUInt64(sum(r.missed_context_tasks)) AS missed_context_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    ${rateOf("sum(r.missed_context_tasks)", "sum(r.corrected_next_den)")} AS missed_context_rate,
    toUInt64(sum(r.compaction_count)) AS compaction_count,
    count() OVER () AS total_rows
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.project_bucket, r.bucket_class
HAVING tasks > 0 OR instruction_load_calls > 0
ORDER BY ignored_instruction_tasks DESC, instruction_load_calls DESC, tasks DESC
LIMIT 30`,
};
