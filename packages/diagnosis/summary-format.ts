/**
 * Overview, harness, and bucket row formatters for `diagnose summary`.
 *
 * Parity port of the row formatters in `src/agent_introspection/diagnosis/summary.py`.
 */

import { pct } from "./filters";
import { type SqlRow, asFloat, asInt, roundHalfEven } from "./sql";
import { bucketTrendKey, resolveExplicitCalls } from "./summary-trends";
import {
  type SummaryBucketRow,
  type SummaryBucketTrend,
  type SummaryHarnessRow,
  type SummaryOverview,
} from "./summary-types";

export * from "./summary-trends";
export * from "./summary-types";

export function summaryOverview(row: SqlRow): SummaryOverview {
  const tasks = asInt(row["tasks"]);
  const labelled = asInt(row["labelled_tasks"]);
  const editedSource = asInt(row["edited_source_tasks"]);
  const verified = asInt(row["verified_tasks"]);
  const toolCalls = asInt(row["tool_calls"]);
  const explicitCalls = resolveExplicitCalls(row);
  const failedTools = asInt(row["failed_tool_calls"]);
  const corrDen = asInt(row["corrected_den"]);
  const interrupted = asInt(row["interrupted_tasks"]);
  const steered = asInt(row["steered_tasks"]);
  const totalDur = asFloat(row["total_duration_s"]);
  const recoveryS = asFloat(row["failure_recovery_s"]);
  const inputTokens = asInt(row["input_tokens"]);
  const outputTokens = asInt(row["output_tokens"]);
  return {
    tasks,
    sessions: asInt(row["sessions"]),
    structural_clean_tasks: asInt(row["structural_clean_tasks"]),
    clean_interactive_tasks: asInt(row["clean_interactive_tasks"]),
    labelled_tasks: labelled,
    labelled_share_pct: pct(labelled, tasks),
    corrected_pct: pct(asInt(row["corrected_n"]), corrDen),
    assistant_correction_pct: pct(
      asInt(row["assistant_corrected_n"]),
      asInt(row["assistant_corrected_den"]),
    ),
    frustrated_pct: pct(asInt(row["frustrated_n"]), corrDen || labelled),
    proactive_gap_pct: pct(
      asInt(row["proactive_gap_n"]),
      asInt(row["proactive_gap_den"]) || tasks,
    ),
    edited_source_tasks: editedSource,
    verified_edit_pct: pct(verified, editedSource),
    unverified_edit_pct: pct(
      Math.max(0, editedSource - verified),
      editedSource,
    ),
    abandoned_red_verify_tasks: asInt(row["abandoned_red_verify_tasks"]),
    ended_on_failed_tool_tasks: asInt(row["ended_on_failed_tool_tasks"]),
    tool_calls: toolCalls,
    explicit_outcome_calls: explicitCalls,
    failed_tool_calls: failedTools,
    tool_failure_rate_pct: pct(failedTools, explicitCalls),
    cache_cliff_pct: pct(asInt(row["cache_cliff_tasks"]), tasks),
    errored_tasks: asInt(row["errored_tasks"]),
    interrupted_tasks: interrupted,
    interrupted_pct: pct(interrupted, asInt(row["interrupt_observed_tasks"])),
    steered_tasks: steered,
    steered_pct: pct(steered, asInt(row["steer_observed_tasks"])),
    assistant_friction_tasks: asInt(row["assistant_friction_tasks"]),
    environment_friction_tasks: asInt(row["env_friction_tasks"]),
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: asInt(row["total_tokens"]) || inputTokens + outputTokens,
    subagent_tokens: asInt(row["subagent_tokens"]),
    cost_usd: roundHalfEven(asFloat(row["cost_usd"]), 4),
    subagent_cost_usd: roundHalfEven(asFloat(row["subagent_cost_usd"]), 4),
    total_duration_s: roundHalfEven(totalDur, 2),
    failure_recovery_s: roundHalfEven(recoveryS, 2),
    failure_recovery_share_pct: pct(recoveryS, totalDur),
  };
}

export function formatHarnessRow(row: SqlRow): SummaryHarnessRow {
  const edited = asInt(row["edited_source_tasks"]);
  const explicitCalls = resolveExplicitCalls(row);
  return {
    harness: String(row["harness"]),
    tasks: asInt(row["tasks"]),
    sessions: asInt(row["sessions"]),
    edited_source_tasks: edited,
    verified_edit_pct: pct(asInt(row["verified_tasks"]), edited),
    tool_failure_rate_pct: pct(asInt(row["failed_tool_calls"]), explicitCalls),
    corrected_pct: pct(asInt(row["corrected_n"]), asInt(row["corrected_den"])),
    assistant_correction_pct: pct(
      asInt(row["assistant_corrected_n"]),
      asInt(row["assistant_corrected_den"]),
    ),
    total_tokens: asInt(row["total_tokens"]),
    subagent_tokens: asInt(row["subagent_tokens"]),
    cost_usd: roundHalfEven(asFloat(row["cost_usd"]), 4),
    total_duration_s: roundHalfEven(asFloat(row["total_duration_s"]), 2),
    failure_recovery_s: roundHalfEven(asFloat(row["failure_recovery_s"]), 2),
  };
}

export function formatBucketRow(
  row: SqlRow,
  trendsByKey: ReadonlyMap<string, SummaryBucketTrend>,
): SummaryBucketRow {
  const bucket = String(row["project_bucket"]);
  const bclass = String(row["bucket_class"] ?? "");
  const edited = asInt(row["edited_source_tasks"]);
  const explicitCalls = resolveExplicitCalls(row);
  const corrDen = asInt(row["corrected_den"]);
  const trend = trendsByKey.get(bucketTrendKey(bucket, bclass));
  return {
    project_bucket: bucket,
    bucket_class: bclass,
    tasks: asInt(row["tasks"]),
    sessions: asInt(row["sessions"]),
    edited_source_tasks: edited,
    verified_edit_pct: pct(asInt(row["verified_tasks"]), edited),
    tool_failure_rate_pct: pct(asInt(row["failed_tool_calls"]), explicitCalls),
    corrected_pct: pct(asInt(row["corrected_n"]), corrDen),
    assistant_correction_pct: pct(
      asInt(row["assistant_corrected_n"]),
      asInt(row["assistant_corrected_den"]),
    ),
    frustrated_pct: pct(asInt(row["frustrated_n"]), corrDen),
    total_tokens: asInt(row["total_tokens"]),
    subagent_tokens: asInt(row["subagent_tokens"]),
    cost_usd: roundHalfEven(asFloat(row["cost_usd"]), 4),
    total_duration_s: roundHalfEven(asFloat(row["total_duration_s"]), 2),
    failure_recovery_s: roundHalfEven(asFloat(row["failure_recovery_s"]), 2),
    trend_state: trend ? trend.trend_state : "insufficient_history",
    priority_route: trend ? trend.priority_route : "hold_low_n",
    rate_ratio: trend ? trend.rate_ratio : null,
  };
}
