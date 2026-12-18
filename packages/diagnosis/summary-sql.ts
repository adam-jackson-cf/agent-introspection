/**
 * ClickHouse SQL query builders for `diagnose summary`.
 *
 * Parity port of the SQL builders in `src/agent_introspection/diagnosis/summary.py`.
 */

import { AUTOMATED_TEST_SESSION } from "../facts/project-buckets";
import {
  type FilterSpec,
  bucketClassClauses,
  normalizeFilterSpec,
  rollupWhere,
  toolWhere,
} from "./filters";
import { harnessClause } from "./sql";

export const TREND_LOOKBACK_DAYS = 56;

export function distinctSessionsExpr(alias = ""): string {
  return (
    `toUInt64(uniqExactArray(${alias}session_ids))` +
    ` + toUInt64(sumIf(${alias}sessions, empty(${alias}session_ids)))`
  );
}

export function explicitOutcomeCallsExpr(alias = ""): string {
  return (
    `sum(if(${alias}explicit_outcome_calls > 0 OR ${alias}policy_blocked_calls > 0, ` +
    `${alias}explicit_outcome_calls, ${alias}tool_calls))`
  );
}

export function assistantCorrectionExprs(alias = ""): string {
  const legacy =
    `sum(if(${alias}v2_labelled_tasks > 0, ` +
    `${alias}assistant_correction_next_tasks, ${alias}corrected_next_tasks))`;
  const num =
    `if(sum(${alias}v2_followup_labelled_tasks) > 0, ` +
    `sum(${alias}v2_assistant_correction_next_tasks), ${legacy})`;
  const den =
    `if(sum(${alias}v2_followup_labelled_tasks) > 0, ` +
    `sum(${alias}v2_followup_labelled_tasks), sum(${alias}corrected_next_den))`;
  return `    ${num} AS assistant_corrected_n,\n    ${den} AS assistant_corrected_den,`;
}

export function summaryOverviewSql(spec: FilterSpec): string {
  const norm = normalizeFilterSpec(spec);
  return `
SELECT
    sum(r.tasks) AS tasks,
    ${distinctSessionsExpr("r.")} AS sessions,
    sum(r.structural_clean_tasks) AS structural_clean_tasks,
    sumIf(r.tasks, r.is_clean_interactive = 1) AS clean_interactive_tasks,
    sum(r.labelled_tasks) AS labelled_tasks,
    sum(r.corrected_next_tasks) AS corrected_n,
    sum(r.corrected_next_den) AS corrected_den,
${assistantCorrectionExprs("r.")}
    sum(r.frustrated_next_tasks) AS frustrated_n,
    sum(r.proactive_gap_next_tasks) AS proactive_gap_n,
    sum(r.proactive_gap_next_den) AS proactive_gap_den,
    sum(r.edited_source_tasks) AS edited_source_tasks,
    sum(r.verified_tasks) AS verified_tasks,
    sum(r.abandoned_red_verify_tasks) AS abandoned_red_verify_tasks,
    sum(r.ended_on_failed_tool_tasks) AS ended_on_failed_tool_tasks,
    sum(r.tool_calls) AS tool_calls,
    sum(r.policy_blocked_calls) AS policy_blocked_calls,
    ${explicitOutcomeCallsExpr("r.")} AS explicit_outcome_calls,
    sum(r.failed_tool_calls) AS failed_tool_calls,
    sum(r.cache_cliff_tasks) AS cache_cliff_tasks,
    sum(r.errored_tasks) AS errored_tasks,
    sum(r.interrupted_tasks) AS interrupted_tasks,
    sum(if(r.interrupt_observed_tasks > 0, r.interrupt_observed_tasks,
        if(r.interrupted_tasks > 0, r.tasks, toUInt64(0)))) AS interrupt_observed_tasks,
    sum(r.steered_tasks) AS steered_tasks,
    sum(if(r.steer_observed_tasks > 0, r.steer_observed_tasks,
        if(r.steered_tasks > 0, r.tasks, toUInt64(0)))) AS steer_observed_tasks,
    sum(r.assistant_friction_next_tasks) AS assistant_friction_tasks,
    sum(r.env_friction_next_tasks) AS env_friction_tasks,
    sum(r.input_tokens) AS input_tokens,
    sum(r.output_tokens) AS output_tokens,
    sum(r.input_tokens) + sum(r.output_tokens) AS total_tokens,
    sum(r.subagent_tokens) AS subagent_tokens,
    sum(r.cost_usd) AS cost_usd,
    sum(r.subagent_cost_usd) AS subagent_cost_usd,
    sum(r.duration_seconds) AS total_duration_s,
    sum(r.failure_recovery_seconds) AS failure_recovery_s
FROM ${norm.database}.daily_anchor_rollups AS r FINAL
WHERE ${rollupWhere(norm)}
FORMAT JSONEachRow
`;
}

export function summaryHarnessesSql(spec: FilterSpec): string {
  const norm = normalizeFilterSpec(spec);
  return `
SELECT
    r.harness AS harness,
    sum(r.tasks) AS tasks,
    ${distinctSessionsExpr("r.")} AS sessions,
    sum(r.edited_source_tasks) AS edited_source_tasks,
    sum(r.verified_tasks) AS verified_tasks,
    sum(r.tool_calls) AS tool_calls,
    sum(r.policy_blocked_calls) AS policy_blocked_calls,
    ${explicitOutcomeCallsExpr("r.")} AS explicit_outcome_calls,
    sum(r.failed_tool_calls) AS failed_tool_calls,
    sum(r.corrected_next_tasks) AS corrected_n,
    sum(r.corrected_next_den) AS corrected_den,
${assistantCorrectionExprs("r.")}
    sum(r.input_tokens) + sum(r.output_tokens) AS total_tokens,
    sum(r.subagent_tokens) AS subagent_tokens,
    sum(r.cost_usd) AS cost_usd,
    sum(r.duration_seconds) AS total_duration_s,
    sum(r.failure_recovery_seconds) AS failure_recovery_s
FROM ${norm.database}.daily_anchor_rollups AS r FINAL
WHERE ${rollupWhere(norm, { alias: "r." })} AND r.harness != ''
GROUP BY harness
ORDER BY tasks DESC, harness ASC
FORMAT JSONEachRow
`;
}

export function summaryBucketsSql(spec: FilterSpec): string {
  const norm = normalizeFilterSpec(spec);
  return `
SELECT
    r.project_bucket AS project_bucket,
    r.bucket_class AS bucket_class,
    sum(r.tasks) AS tasks,
    ${distinctSessionsExpr("r.")} AS sessions,
    sum(r.edited_source_tasks) AS edited_source_tasks,
    sum(r.verified_tasks) AS verified_tasks,
    sum(r.tool_calls) AS tool_calls,
    sum(r.policy_blocked_calls) AS policy_blocked_calls,
    ${explicitOutcomeCallsExpr("r.")} AS explicit_outcome_calls,
    sum(r.failed_tool_calls) AS failed_tool_calls,
    sum(r.corrected_next_tasks) AS corrected_n,
    sum(r.corrected_next_den) AS corrected_den,
${assistantCorrectionExprs("r.")}
    sum(r.frustrated_next_tasks) AS frustrated_n,
    sum(r.input_tokens) + sum(r.output_tokens) AS total_tokens,
    sum(r.subagent_tokens) AS subagent_tokens,
    sum(r.cost_usd) AS cost_usd,
    sum(r.duration_seconds) AS total_duration_s,
    sum(r.failure_recovery_seconds) AS failure_recovery_s
FROM ${norm.database}.daily_anchor_rollups AS r FINAL
WHERE ${rollupWhere(norm, { alias: "r." })} AND r.project_bucket != ''
GROUP BY project_bucket, bucket_class
ORDER BY cost_usd DESC, tasks DESC, project_bucket ASC
LIMIT 25
FORMAT JSONEachRow
`;
}

export function summaryBucketDailySql(spec: FilterSpec): string {
  const norm = normalizeFilterSpec(spec);
  const trendDays = Math.max(norm.days, TREND_LOOKBACK_DAYS);
  return `
SELECT
    toString(r.date) AS day,
    r.project_bucket AS project_bucket,
    r.bucket_class AS bucket_class,
    sum(r.tasks) AS tasks,
    sum(r.abandoned_red_verify_tasks) AS abandoned_red_verify_tasks,
    sum(r.ignored_instruction_tasks) AS ignored_instruction_tasks,
    sum(r.corrected_next_tasks) AS corrected_next_tasks,
    sum(r.corrected_next_den) AS corrected_next_den,
    sum(r.assistant_correction_next_tasks) AS assistant_correction_next_tasks,
    sum(r.assistant_friction_next_tasks) AS assistant_friction_next_tasks,
    sum(r.v2_labelled_tasks) AS v2_labelled_tasks,
    sum(r.unclassified_correction_tasks) AS unclassified_correction_tasks,
    sum(r.v2_followup_labelled_tasks) AS v2_followup_labelled_tasks,
    sum(r.v2_assistant_correction_next_tasks) AS v2_assistant_correction_next_tasks,
    sum(r.tool_calls) AS tool_calls,
    sum(r.policy_blocked_calls) AS policy_blocked_calls,
    ${explicitOutcomeCallsExpr("r.")} AS explicit_outcome_calls,
    sum(r.failed_tool_calls) AS failed_tool_calls,
    sum(r.errored_tasks) AS errored_tasks,
    sum(r.cache_cliff_tasks) AS cache_cliff_tasks,
    sum(r.delegated_tasks) AS delegated_tasks,
    sum(r.delegated_errored_tasks) AS delegated_errored_tasks,
    sum(r.input_tokens) AS input_tokens,
    sum(r.output_tokens) AS output_tokens,
    sum(r.errored_tokens) AS errored_tokens,
    sum(r.cost_usd) AS cost_usd,
    sum(r.errored_cost_usd) AS errored_cost_usd,
    sum(r.gate_bypass_tasks) AS gate_bypass_tasks,
    sum(r.gate_bypasses) AS gate_bypasses,
    sum(r.env_failure_tasks) AS env_failure_tasks,
    sum(r.subagent_tokens) AS subagent_tokens,
    sum(r.structural_clean_tokens) AS structural_clean_tokens,
    sum(r.verified_edit_tokens) AS verified_edit_tokens,
    sum(r.failure_recovery_tokens) AS failure_recovery_tokens,
    sum(r.duration_seconds) AS duration_seconds,
    sum(r.failure_recovery_seconds) AS failure_recovery_seconds
FROM ${norm.database}.daily_anchor_rollups AS r FINAL
WHERE ${rollupWhere(norm, { days: trendDays, alias: "r." })} AND r.project_bucket != ''
GROUP BY project_bucket, bucket_class, date
ORDER BY project_bucket ASC, date ASC
FORMAT JSONEachRow
`;
}

export function summaryErrorCategoriesSql(
  db: string,
  spec: FilterSpec,
): string {
  return `
SELECT
    error_category,
    count() AS calls,
    uniqExactIf(task_id, task_id != '') AS tasks,
    uniqExactIf(session_id, session_id != '') AS sessions
FROM ${db}.tool_calls_snapshot
WHERE ${toolWhere(spec)} AND outcome = 'failed' AND error_category != ''
GROUP BY error_category
ORDER BY calls DESC, error_category ASC
LIMIT 15
FORMAT JSONEachRow
`;
}

export function summaryCostSnapshotWhere(spec: FilterSpec): string {
  const norm = normalizeFilterSpec(spec);
  return [
    `d.start_ts >= now() - INTERVAL ${norm.days} DAY`,
    harnessClause(norm.harness, norm.database, "d."),
    `NOT match(d.session_id, '${AUTOMATED_TEST_SESSION}')`,
    "d.is_subagent = 0",
    ...bucketClassClauses(norm, { alias: "d.", requireCleanInteractive: true }),
  ].join(" AND ");
}

export function summaryCostDriversSql(spec: FilterSpec): string {
  const norm = normalizeFilterSpec(spec);
  return `
SELECT
    count() AS tasks,
    toUInt64(sum(d.input_tokens + d.output_tokens)) AS total_tokens,
    toUInt64(sumIf(d.input_tokens + d.output_tokens, d.cache_cliff = 1)) AS cliff_tokens,
    toUInt64(sumIf(d.input_tokens + d.output_tokens, d.compaction_count > 0)) AS compaction_tokens,
    toUInt64(sumIf(d.input_tokens + d.output_tokens, coalesce(d.corrected_next, 0) = 1))
        AS correction_tokens,
    toUInt64(sumIf(d.input_tokens + d.output_tokens, d.errored = 1)) AS errored_tokens,
    toUInt64(sum(d.failure_recovery_tokens)) AS recovery_tokens,
    toUInt64(sum(d.subagent_tokens)) AS subagent_tokens,
    toUInt64(sumIf(d.input_tokens + d.output_tokens, d.verify_calls > 0)) AS verification_tokens
FROM ${norm.database}.task_diagnostics_snapshot AS d
WHERE ${summaryCostSnapshotWhere(norm)}
FORMAT JSONEachRow
`;
}

export function summaryWorkTypesSql(spec: FilterSpec): string {
  const norm = normalizeFilterSpec(spec);
  return `SELECT
    if(d.task_type != '', toString(d.task_type), 'unlabelled') AS task_type,
    count() AS tasks,
    toUInt64(sum(d.input_tokens + d.output_tokens)) AS total_tokens
FROM ${norm.database}.task_diagnostics_snapshot AS d
WHERE ${summaryCostSnapshotWhere(norm)}
GROUP BY task_type
ORDER BY total_tokens DESC, task_type ASC
LIMIT 20 FORMAT JSONEachRow`;
}
