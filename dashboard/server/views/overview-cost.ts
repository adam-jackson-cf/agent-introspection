import { type WindowMode } from "../../src/contracts";
import { SNAPSHOT_DAYS } from "../clickhouse";
import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  ENABLED_HARNESSES,
  END,
  START,
  TAIL_START,
  TASK_DIAGNOSTICS_TABLE,
  TOOL_CALLS_TABLE,
  bucketClassFilter,
  bucketScope,
  cleanInteractiveScope,
  harnessFilter,
  harnessRank,
  rateOf,
} from "./sql-base";
import {
  ASSISTANT_CORRECTION_DEN,
  ASSISTANT_CORRECTION_DEN_INT,
  ASSISTANT_CORRECTION_NUM,
  ASSISTANT_CORRECTION_NUM_INT,
  EXPLICIT_OUTCOME_DEN,
} from "./trend-specs";

const COST_PRIOR_START = `greatest(${TAIL_START} - INTERVAL least(42, greatest(14, dateDiff('day', ${TAIL_START}, ${END}) * 3)) DAY, now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY)`;
const ROLLUP_PRIOR_START_DAY = `toDate(${START}) - INTERVAL least(42, greatest(14, dateDiff('day', toDate(${START}), toDate(${END})) * 3)) DAY`;
const REC_ROLLUP = `r.date >= toDate(${START})`;
const PRI_ROLLUP = `r.date < toDate(${START})`;

export const OVERVIEW_COST_DRAG = `SELECT r.project_bucket AS project_bucket,
    argMax(r.bucket_class, r.date) AS bucket_class,
    toUInt64(sumIf(r.tasks, ${REC_ROLLUP})) AS tasks,
    round(sumIf(r.duration_seconds, ${REC_ROLLUP}), 1) AS duration_seconds,
    round(sumIf(r.failure_recovery_seconds, ${REC_ROLLUP}), 1) AS failure_recovery_seconds,
    round(sumIf(r.sidecar_judge_seconds, ${REC_ROLLUP}), 1) AS sidecar_judge_seconds,
    toUInt64(sumIf(r.input_tokens, ${REC_ROLLUP})) AS input_tokens,
    toUInt64(sumIf(r.cached_input, ${REC_ROLLUP})) AS cached_input,
    toUInt64(sumIf(r.cache_creation_input, ${REC_ROLLUP})) AS cache_creation_input,
    toUInt64(sumIf(r.output_tokens, ${REC_ROLLUP})) AS output_tokens,
    toUInt64(sumIf(r.reasoning_tokens, ${REC_ROLLUP})) AS reasoning_tokens,
    toUInt64(sumIf(r.subagent_tokens, ${REC_ROLLUP})) AS subagent_tokens,
    toUInt64(sumIf(r.errored_tokens, ${REC_ROLLUP})) AS errored_tokens,
    toUInt64(sumIf(r.failure_recovery_tokens, ${REC_ROLLUP})) AS failure_recovery_tokens,
    toUInt64(sumIf(r.input_tokens + r.output_tokens, ${REC_ROLLUP})) AS total_tokens,
    toUInt64(sumIf(r.cache_cliff_tasks, ${REC_ROLLUP})) AS cache_cliff_tasks,
    toUInt64(sumIf(r.compaction_count, ${REC_ROLLUP})) AS compactions,
    toUInt64(sumIf(r.instruction_load_calls, ${REC_ROLLUP})) AS instruction_load_calls,
    toUInt64(sumIf(r.verify_calls, ${REC_ROLLUP})) AS verify_calls,
    toUInt64(sumIf(r.duplicate_exact_rereads, ${REC_ROLLUP})) AS duplicate_rereads,
    toUInt64(sumIf(r.edit_ping_pong_tasks, ${REC_ROLLUP})) AS edit_ping_pong_tasks,
    toUInt64(sumIf(r.error_burst_tasks, ${REC_ROLLUP})) AS error_burst_tasks,
    toUInt64(sumIf(r.failed_tool_calls, ${REC_ROLLUP})) AS failed_tool_calls,
    toUInt64(sumIf(if(r.v2_followup_labelled_tasks > 0, r.v2_assistant_correction_next_tasks, if(r.v2_labelled_tasks > 0, r.assistant_correction_next_tasks, r.corrected_next_tasks)), ${REC_ROLLUP})) AS assistant_correction_tasks,
    toUInt64(sumIf(if(r.v2_followup_labelled_tasks > 0, r.v2_followup_labelled_tasks, r.corrected_next_den), ${REC_ROLLUP})) AS assistant_correction_den,
    if(sumIf(r.tasks, ${REC_ROLLUP}) > 0, toFloat64(sumIf(r.input_tokens + r.output_tokens, ${REC_ROLLUP})) / toFloat64(sumIf(r.tasks, ${REC_ROLLUP})), NULL) AS tokens_per_task,
    if(sumIf(r.tasks, ${REC_ROLLUP}) > 0, sumIf(r.duration_seconds, ${REC_ROLLUP}) / toFloat64(sumIf(r.tasks, ${REC_ROLLUP})), NULL) AS seconds_per_task,
    toUInt64(sumIf(r.tasks, ${PRI_ROLLUP})) AS prior_tasks,
    round(sumIf(r.duration_seconds, ${PRI_ROLLUP}), 1) AS prior_duration_seconds,
    round(sumIf(r.failure_recovery_seconds, ${PRI_ROLLUP}), 1) AS prior_recovery_seconds,
    toUInt64(sumIf(r.input_tokens + r.output_tokens, ${PRI_ROLLUP})) AS prior_total_tokens,
    if(sumIf(r.tasks, ${PRI_ROLLUP}) > 0, sumIf(r.duration_seconds, ${PRI_ROLLUP}) / toFloat64(sumIf(r.tasks, ${PRI_ROLLUP})), NULL) AS prior_seconds_per_task
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.date >= ${ROLLUP_PRIOR_START_DAY}
    AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
    AND ${cleanInteractiveScope("r")}
    AND ${harnessFilter("r.harness")}
    AND ${bucketScope("r")}
GROUP BY r.project_bucket
HAVING tasks > 0 OR total_tokens > 0
ORDER BY total_tokens DESC
LIMIT 40`;

const TOK_EXPR =
  "toFloat64(coalesce(d.input_tokens, 0)) + toFloat64(coalesce(d.output_tokens, 0))";
const REC_DIAG = `d.start_ts >= ${TAIL_START}`;
const PRI_DIAG = `d.start_ts < ${TAIL_START}`;

export const OVERVIEW_COST_BY_WORK_TYPE = `WITH by_type_proj AS (
    SELECT d.task_type AS task_type,
        d.project_bucket AS project_bucket,
        countIf(${REC_DIAG} AND d.is_subagent = 0) AS proj_tasks,
        toUInt64(sumIf(${TOK_EXPR}, ${REC_DIAG})) AS proj_tokens,
        round(sumIf(coalesce(d.duration_seconds, 0.0), ${REC_DIAG} AND d.is_subagent = 0), 1) AS proj_duration,
        countIf(${PRI_DIAG} AND d.is_subagent = 0) AS prior_proj_tasks,
        toUInt64(sumIf(${TOK_EXPR}, ${PRI_DIAG})) AS prior_proj_tokens,
        round(sumIf(coalesce(d.duration_seconds, 0.0), ${PRI_DIAG} AND d.is_subagent = 0), 1) AS prior_proj_duration
    FROM ${TASK_DIAGNOSTICS_TABLE} AS d FINAL
    WHERE d.start_ts >= ${COST_PRIOR_START}
        AND d.start_ts < ${END}
        AND ${cleanInteractiveScope("d")}
        AND ${harnessFilter("d.harness")}
        AND ${bucketScope("d")}
    GROUP BY d.task_type, d.project_bucket
)
SELECT task_type,
    toUInt64(sum(proj_tasks)) AS tasks,
    toUInt64(sum(proj_tokens)) AS total_tokens,
    round(sum(proj_duration), 1) AS duration_seconds,
    if(sum(proj_tasks) > 0, toFloat64(sum(proj_tokens)) / toFloat64(sum(proj_tasks)), NULL) AS tokens_per_task,
    if(sum(proj_tasks) > 0, sum(proj_duration) / toFloat64(sum(proj_tasks)), NULL) AS seconds_per_task,
    argMax(project_bucket, proj_tokens) AS top_project,
    max(proj_tokens) AS top_project_tokens,
    toUInt64(sum(prior_proj_tasks)) AS prior_tasks,
    toUInt64(sum(prior_proj_tokens)) AS prior_tokens,
    round(sum(prior_proj_duration), 1) AS prior_duration_seconds
FROM by_type_proj
GROUP BY task_type
HAVING tasks > 0 OR prior_tasks > 0
ORDER BY total_tokens DESC`;

const SUBAGENT_TOK_EXPR = `toFloat64(coalesce(d.subagent_tokens, 0))`;

const costDriversSelect = (recExpr: string, priExpr: string): string => `SELECT
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0)) AS total_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr})) AS total_tokens,
    round(sumIf(coalesce(d.duration_seconds, 0.0), ${recExpr} AND d.is_subagent = 0), 1) AS total_duration_seconds,
    toUInt64(countIf(${priExpr} AND d.is_subagent = 0)) AS prior_total_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr})) AS prior_total_tokens,
    round(sumIf(coalesce(d.duration_seconds, 0.0), ${priExpr} AND d.is_subagent = 0), 1) AS prior_total_duration_seconds,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.cache_cliff = 1)) AS cliff_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.cache_cliff = 1)) AS cliff_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.cache_cliff = 1)) AS prior_cliff_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.cache_cliff = 0)) AS no_cliff_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.cache_cliff = 0)) AS no_cliff_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.compaction_count > 0)) AS compacted_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.compaction_count > 0)) AS compacted_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.compaction_count > 0)) AS prior_compacted_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.compaction_count = 0)) AS no_compact_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.compaction_count = 0)) AS no_compact_tokens,
    toUInt64(countIf(${recExpr} AND ((d.is_subagent = 0 AND coalesce(d.subagent_tokens, 0) > 0) OR d.is_subagent = 1))) AS subagent_tasks,
    toUInt64(sumIf(if(d.is_subagent = 1, ${TOK_EXPR}, ${SUBAGENT_TOK_EXPR}), ${recExpr})) AS subagent_tokens,
    toUInt64(sumIf(if(d.is_subagent = 1, ${TOK_EXPR}, ${SUBAGENT_TOK_EXPR}), ${priExpr})) AS prior_subagent_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.instruction_load_calls > 0)) AS instr_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.instruction_load_calls > 0)) AS instr_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.instruction_load_calls > 0)) AS prior_instr_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.instruction_load_calls = 0)) AS no_instr_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.instruction_load_calls = 0)) AS no_instr_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.corrected_next = 1)) AS corr_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.corrected_next = 1)) AS corr_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.corrected_next = 1)) AS prior_corr_tokens,
    toUInt64(sumIf(coalesce(d.failure_recovery_tokens, 0), ${recExpr} AND d.is_subagent = 0)) AS recovery_tokens,
    toUInt64(sumIf(coalesce(d.failure_recovery_tokens, 0), ${priExpr} AND d.is_subagent = 0)) AS prior_recovery_tokens,
    round(sumIf(coalesce(d.failure_recovery_seconds, 0.0), ${recExpr} AND d.is_subagent = 0), 1) AS recovery_seconds,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.errored = 1)) AS errored_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.errored = 1)) AS errored_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.errored = 1)) AS prior_errored_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.verify_calls > 0)) AS verify_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.verify_calls > 0)) AS verify_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.verify_calls > 0)) AS prior_verify_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.verify_calls = 0)) AS no_verify_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.verify_calls = 0)) AS no_verify_tokens`;

const OVERVIEW_COST_DRIVERS = `WITH
diag_base AS (
    SELECT d.*, if(${REC_DIAG}, 1, 0) AS is_rec
    FROM ${TASK_DIAGNOSTICS_TABLE} AS d FINAL
    WHERE d.start_ts >= ${COST_PRIOR_START}
        AND d.start_ts < ${END}
        AND ${cleanInteractiveScope("d")}
        AND ${harnessFilter("d.harness")}
        AND ${bucketScope("d")}
),
diag_drivers AS (
${costDriversSelect("d.is_rec = 1", "d.is_rec = 0")}
FROM diag_base AS d
),
eligible_tasks AS (
    SELECT harness, task_id, is_rec
    FROM diag_base
    WHERE is_subagent = 0 AND task_id != ''
),
verify_dur AS (
    SELECT
        round(sumIf(greatest(0.0, coalesce(tc.duration_ms, 0.0)), t.is_rec = 1) / 1000.0, 1) AS verify_seconds,
        round(sumIf(greatest(0.0, coalesce(tc.duration_ms, 0.0)), t.is_rec = 0) / 1000.0, 1) AS prior_verify_seconds
    FROM ${TOOL_CALLS_TABLE} AS tc
    INNER JOIN eligible_tasks AS t
        ON t.harness = tc.harness AND t.task_id = tc.task_id
    WHERE tc.ts >= ${COST_PRIOR_START}
        AND tc.ts < ${END} + INTERVAL 1 DAY
        AND tc.action_kind = 'verify'
        AND ${harnessFilter("tc.harness")}
)
SELECT dd.*, vd.verify_seconds AS verify_seconds, vd.prior_verify_seconds AS prior_verify_seconds
FROM diag_drivers AS dd
CROSS JOIN verify_dur AS vd`;

export const overviewCostDriversQuery = (windowMode: WindowMode): string => {
  if (windowMode === "calendar") return OVERVIEW_COST_DRIVERS;
  return `WITH ranked_days AS (
    SELECT d_date, row_number() OVER (ORDER BY d_date DESC) AS rn
    FROM (
        SELECT DISTINCT toDate(d.start_ts) AS d_date
        FROM ${TASK_DIAGNOSTICS_TABLE} AS d FINAL
        WHERE d.start_ts < ${END}
            AND ${cleanInteractiveScope("d")}
            AND ${harnessFilter("d.harness")}
            AND ${bucketScope("d")}
    )
),
windowed AS (
    SELECT
        d.*,
        if(rd.rn <= greatest(1, least(90, dateDiff('day', toDate(${START}), toDate(${END})))), 1, 0) AS is_rec
    FROM ${TASK_DIAGNOSTICS_TABLE} AS d FINAL
    INNER JOIN ranked_days AS rd ON toDate(d.start_ts) = rd.d_date
    WHERE rd.rn <= greatest(1, least(90, dateDiff('day', toDate(${START}), toDate(${END}))))
        + least(42, greatest(14, dateDiff('day', toDate(${START}), toDate(${END})) * 3))
        AND d.start_ts < ${END}
        AND ${cleanInteractiveScope("d")}
        AND ${harnessFilter("d.harness")}
        AND ${bucketScope("d")}
),
diag_drivers AS (
${costDriversSelect("d.is_rec = 1", "d.is_rec = 0")}
FROM windowed AS d
),
eligible_tasks AS (
    SELECT harness, task_id, is_rec
    FROM windowed
    WHERE is_subagent = 0 AND task_id != ''
),
verify_dur AS (
    SELECT
        round(sumIf(greatest(0.0, coalesce(tc.duration_ms, 0.0)), t.is_rec = 1) / 1000.0, 1) AS verify_seconds,
        round(sumIf(greatest(0.0, coalesce(tc.duration_ms, 0.0)), t.is_rec = 0) / 1000.0, 1) AS prior_verify_seconds
    FROM ${TOOL_CALLS_TABLE} AS tc
    INNER JOIN eligible_tasks AS t
        ON t.harness = tc.harness AND t.task_id = tc.task_id
    WHERE tc.ts < ${END} + INTERVAL 1 DAY
        AND tc.action_kind = 'verify'
        AND ${harnessFilter("tc.harness")}
)
SELECT dd.*, vd.verify_seconds AS verify_seconds, vd.prior_verify_seconds AS prior_verify_seconds
FROM diag_drivers AS dd
CROSS JOIN verify_dur AS vd`;
};

export const OVERVIEW_PROJECT_PROFILES = `SELECT r.project_bucket AS project_bucket,
    argMax(r.bucket_class, r.date) AS bucket_class,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    round(sum(r.duration_seconds), 1) AS duration_seconds,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task,
    if(sum(r.tasks) > 0, sum(r.duration_seconds) / toFloat64(sum(r.tasks)), NULL) AS seconds_per_task,
    ${rateOf("sum(r.failed_tool_calls)", EXPLICIT_OUTCOME_DEN)} AS tool_failure_rate,
    ${rateOf("sum(r.env_failure_calls)", EXPLICIT_OUTCOME_DEN)} AS env_failure_rate,
    ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verify_rate,
    ${rateOf("sum(r.abandoned_red_verify_tasks + r.gate_bypass_tasks)", "sum(r.tasks)")} AS verify_issue_rate,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    ${rateOf("sum(r.corrected_next_tasks)", "sum(r.corrected_next_den)")} AS correction_rate,
    ${rateOf(ASSISTANT_CORRECTION_NUM_INT, ASSISTANT_CORRECTION_DEN_INT)} AS assistant_correction_rate,
    toUInt64(${ASSISTANT_CORRECTION_DEN_INT}) AS assistant_correction_den,
    ${rateOf("sum(r.cache_cliff_tasks)", "sum(r.tasks)")} AS cache_cliff_rate,
    ${rateOf("sum(r.errored_tasks)", "sum(r.tasks)")} AS errored_task_rate,
    ${rateOf("sum(r.failure_recovery_seconds)", "sum(r.duration_seconds)")} AS recovery_share_pct
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.date >= toDate(${START}) AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
    AND ${harnessFilter("r.harness")}
    AND ${bucketClassFilter("r.bucket_class")}
    AND ${cleanInteractiveScope("r")}
GROUP BY r.project_bucket
HAVING tasks >= 5 OR (r.project_bucket = {project_bucket:String} AND tasks > 0)
ORDER BY (r.project_bucket = {project_bucket:String}) DESC, tasks DESC
LIMIT 30`;

export const OVERVIEW_BY_HARNESS = `SELECT
    r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.tool_calls)) AS tool_calls,
    toUInt64(${EXPLICIT_OUTCOME_DEN}) AS explicit_outcome_calls,
    toUInt64(sum(r.failed_tool_calls)) AS failed_tool_calls,
    ${rateOf("sum(r.failed_tool_calls)", EXPLICIT_OUTCOME_DEN)} AS failure_rate,
    toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verify_rate,
    toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify_tasks,
    toUInt64(${ASSISTANT_CORRECTION_NUM_INT}) AS assistant_correction_tasks,
    toUInt64(${ASSISTANT_CORRECTION_DEN_INT}) AS assistant_correction_den,
    ${rateOf(ASSISTANT_CORRECTION_NUM, ASSISTANT_CORRECTION_DEN)} AS assistant_correction_rate,
    toUInt64(sum(r.ignored_instruction_tasks)) AS ignored_instruction_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    toUInt64(sum(r.cache_cliff_tasks)) AS cache_cliff_tasks,
    ${rateOf("sum(r.cache_cliff_tasks)", "sum(r.tasks)")} AS cache_cliff_rate,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.date >= toDate(${START})
    AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
    AND r.harness IN ${ENABLED_HARNESSES}
    AND ${bucketScope("r")}
    AND ${cleanInteractiveScope("r")}
GROUP BY r.harness
HAVING tasks > 0 OR total_tokens > 0
ORDER BY tasks DESC, ${harnessRank("r.harness")}`;
