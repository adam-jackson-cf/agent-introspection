import {
  BEHAVIORAL_REGIMES,
  CORRECTION_KINDS,
  FRICTION_TARGETS,
  HANDOFF_INTENTS,
  OUTCOME_STATES,
} from "../../src/contracts";
import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  NEXT_PROMPT,
  TASK_DIAGNOSTICS_TABLE,
  TASK_TYPE_ORDER,
  cleanInteractiveScope,
  inBucketWindow,
  inCleanRollupWindow,
  orderRank,
  rateOf,
  shareOfTotal,
  type ViewQueries,
} from "./sql-base";
import {
  ASSISTANT_CORRECTION_DEN,
  ASSISTANT_CORRECTION_DEN_INT,
  ASSISTANT_CORRECTION_NUM,
  ASSISTANT_CORRECTION_NUM_INT,
  INTERRUPT_OBSERVED_DEN,
  STEER_OBSERVED_DEN,
} from "./trend-specs";

export const FRICTION_QUERIES: ViewQueries = {
  kpi: `SELECT r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    ${rateOf("sum(r.structural_clean_tasks)", "sum(r.tasks)")} AS structural_clean_rate,
    toUInt64(sum(r.interrupted_tasks)) AS interrupted_tasks,
    toUInt64(${INTERRUPT_OBSERVED_DEN}) AS interrupt_observed_tasks,
    ${rateOf("sum(r.interrupted_tasks)", INTERRUPT_OBSERVED_DEN)} AS interrupted_rate,
    toUInt64(sum(r.steered_tasks)) AS steered_tasks,
    toUInt64(${STEER_OBSERVED_DEN}) AS steer_observed_tasks,
    ${rateOf("sum(r.steered_tasks)", STEER_OBSERVED_DEN)} AS steered_rate,
    toUInt64(sum(r.ended_on_failed_tool_tasks)) AS ended_on_failed_tool_tasks,
    ${rateOf("sum(r.ended_on_failed_tool_tasks)", "sum(r.tasks)")} AS ended_on_failed_tool_rate,
    toUInt64(sum(r.labelled_tasks)) AS labelled_tasks,
    toUInt64(sum(r.v2_labelled_tasks)) AS v2_labelled_tasks,
    toUInt64(sum(r.v2_followup_labelled_tasks)) AS v2_followup_labelled_tasks,
    toUInt64(sum(r.v2_followup_corrected_tasks)) AS v2_followup_corrected_tasks,
    toUInt64(sum(r.corrected_next_tasks)) AS corrected_next_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.corrected_next_tasks)", "sum(r.corrected_next_den)")} AS correction_rate,
    toUInt64(sum(r.assistant_friction_next_tasks)) AS assistant_friction_next_tasks,
    toUInt64(${ASSISTANT_CORRECTION_NUM_INT}) AS assistant_correction_next_tasks,
    toUInt64(${ASSISTANT_CORRECTION_DEN_INT}) AS assistant_correction_den,
    ${rateOf(ASSISTANT_CORRECTION_NUM, ASSISTANT_CORRECTION_DEN)} AS assistant_correction_rate,
    toUInt64(sum(r.env_friction_next_tasks)) AS env_friction_next_tasks,
    ${rateOf("sum(r.env_friction_next_tasks)", "sum(r.corrected_next_den)")} AS env_friction_rate,
    toUInt64(sum(r.proactive_gap_next_tasks)) AS proactive_gap_next_tasks,
    toUInt64(sum(r.proactive_gap_next_den)) AS proactive_gap_next_den,
    ${rateOf("sum(r.proactive_gap_next_tasks)", "sum(r.proactive_gap_next_den)")} AS proactive_gap_rate,
    toUInt64(sum(r.frustrated_next_tasks)) AS frustrated_next_tasks,
    ${rateOf("sum(r.frustrated_next_tasks)", "sum(r.corrected_next_den)")} AS frustrated_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
  daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.corrected_next_tasks)) AS corrected_next_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    toUInt64(sum(r.v2_followup_labelled_tasks)) AS v2_followup_labelled_tasks,
    toUInt64(sum(r.v2_followup_corrected_tasks)) AS v2_followup_corrected_tasks,
    toUInt64(sum(r.assistant_friction_next_tasks)) AS assistant_friction_next_tasks,
    toUInt64(${ASSISTANT_CORRECTION_NUM_INT}) AS assistant_correction_next_tasks,
    toUInt64(${ASSISTANT_CORRECTION_DEN_INT}) AS assistant_correction_den,
    ${rateOf(ASSISTANT_CORRECTION_NUM, ASSISTANT_CORRECTION_DEN)} AS assistant_correction_rate,
    ${rateOf("sum(r.corrected_next_tasks)", "sum(r.corrected_next_den)")} AS correction_rate,
    toUInt64(sum(r.interrupted_tasks)) AS interrupted_tasks,
    toUInt64(${INTERRUPT_OBSERVED_DEN}) AS interrupt_observed_tasks,
    toUInt64(sum(r.steered_tasks)) AS steered_tasks,
    toUInt64(${STEER_OBSERVED_DEN}) AS steer_observed_tasks,
    toUInt64(sum(r.ended_on_failed_tool_tasks)) AS ended_on_failed_tool_tasks,
    toUInt64(sum(r.frustrated_next_tasks)) AS frustrated_next_tasks
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0
ORDER BY r.date ASC`,
  regimes: `SELECT behavioral_regime, outcome_state,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(${NEXT_PROMPT} AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL)`)} AS corrected_rate
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0
GROUP BY behavioral_regime, outcome_state
ORDER BY tasks DESC, ${orderRank(BEHAVIORAL_REGIMES, "behavioral_regime")}, ${orderRank(OUTCOME_STATES, "outcome_state")}`,
  friction_targets: `SELECT friction_target_next AS friction_target,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(corrected_next = 1) AS corrected_n,
    countIf(sentiment_next = 'frustrated') AS frustrated_n
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND ${NEXT_PROMPT} AND friction_target_next != ''
GROUP BY friction_target
ORDER BY ${orderRank(FRICTION_TARGETS, "friction_target")}, tasks DESC`,
  correction_kinds: `SELECT correction_kind_next AS correction_kind,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    round(avgIf(rework_severity_next, rework_severity_next IS NOT NULL), 2) AS avg_rework_severity
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND ${NEXT_PROMPT} AND corrected_next = 1 AND correction_kind_next != ''
GROUP BY correction_kind
ORDER BY tasks DESC, ${orderRank(CORRECTION_KINDS, "correction_kind")}`,
  handoff_and_specificity: `SELECT 'handoff_intent' AS dimension, toString(handoff_intent_next) AS value,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(corrected_next = 1) AS corrected_n,
    countIf(corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf("countIf(corrected_next = 1)", "countIf(corrected_next IS NOT NULL)")} AS corrected_rate
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND ${NEXT_PROMPT} AND handoff_intent_next != ''
GROUP BY value
UNION ALL
SELECT 'prompt_specificity' AS dimension, toString(prompt_specificity) AS value,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(${NEXT_PROMPT} AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL)`)} AS corrected_rate
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND v2_labelled = 1 AND prompt_specificity IS NOT NULL
GROUP BY value
UNION ALL
SELECT 'rework_severity' AS dimension, toString(rework_severity_next) AS value,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(corrected_next = 1) AS corrected_n,
    countIf(corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf("countIf(corrected_next = 1)", "countIf(corrected_next IS NOT NULL)")} AS corrected_rate
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND ${NEXT_PROMPT} AND corrected_next = 1 AND rework_severity_next IS NOT NULL
GROUP BY value
UNION ALL
SELECT 'task_type' AS dimension, toString(task_type) AS value,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(${NEXT_PROMPT} AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL)`)} AS corrected_rate
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND task_type != ''
GROUP BY value
ORDER BY indexOf(['handoff_intent', 'prompt_specificity', 'rework_severity', 'task_type'], dimension),
    if(dimension = 'handoff_intent', ${orderRank(HANDOFF_INTENTS, "value")},
       if(dimension = 'task_type', ${orderRank(TASK_TYPE_ORDER, "value")}, 0)),
    value ASC`,
  tasks: `SELECT harness, session_id, task_id, turn_index, project_bucket, bucket_class,
    model, effort, toString(start_ts) AS started, duration_seconds,
    outcome_state, behavioral_regime, friction_target_next, correction_kind_next,
    rework_severity_next, proactive_gap_next, handoff_intent_next, task_type,
    dominant_error_category, failed_tool_calls,
    count() OVER () AS total_rows
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0
    AND (
        outcome_state IN ('corrected_frustrated', 'corrected', 'interrupted', 'steered', 'errored', 'abandoned_red_verify', 'ended_on_failed_tool', 'frustrated')
        OR coalesce(corrected_next, 0) = 1
    )
ORDER BY (coalesce(corrected_next, 0) = 1 OR friction_target_next NOT IN ('', 'none')) DESC, start_ts DESC
LIMIT 25`,
};
