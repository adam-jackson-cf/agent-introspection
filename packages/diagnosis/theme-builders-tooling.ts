/**
 * Deterministic Stage 2 theme builder for TH-03 (Tooling, Command & MCP Reliability).
 *
 * Parity port of `_build_th03` from
 * `src/agent_introspection/diagnosis/theme_builders.py`.
 */

import { sanitizeText } from "./jev-actions";
import {
  MAX_FLAGGED_EXAMPLES,
  asBool,
  asInt,
  asStr,
  callWeight,
  median,
  num,
  rate,
  roundTo,
  type BucketData,
  type MutableRow,
  type RowRecord,
  type ThemeBuilderResult,
} from "./theme-builders-core";

function taskExplicitCalls(task: RowRecord): number {
  if (
    task["explicit_outcome_calls"] !== null &&
    task["explicit_outcome_calls"] !== undefined
  ) {
    const explicit = Math.max(0, asInt(task["explicit_outcome_calls"]));
    if (explicit > 0 || asInt(task["policy_blocked_calls"]) > 0) {
      return explicit;
    }
  }
  return Math.max(0, asInt(task["tool_calls"]));
}

function collectTh03Errors(
  bucket: BucketData,
  rootTasks: readonly RowRecord[],
): Map<string, number> {
  const counts = new Map<string, number>();
  if (bucket.tool_calls.length > 0) {
    for (const call of bucket.tool_calls) {
      if (asStr(call["outcome"], "") === "failed") {
        const cat = asStr(call["error_category"], "") || "other_error";
        counts.set(cat, (counts.get(cat) ?? 0) + callWeight(call));
      }
    }
    return counts;
  }
  for (const task of rootTasks) {
    const cat = asStr(task["dominant_error_category"], "");
    const failed = asInt(task["failed_tool_calls"]);
    if (cat && failed > 0) {
      counts.set(cat, (counts.get(cat) ?? 0) + failed);
    }
  }
  return counts;
}

function clusterCount(c: RowRecord): number {
  return asInt(Object.hasOwn(c, "count") ? c["count"] : c["total_count"]);
}

export function buildTh03(bucket: BucketData): ThemeBuilderResult {
  const rootTasks = bucket.tasks.filter((t) => !asBool(t["is_subagent"]));
  const errCounts = collectTh03Errors(bucket, rootTasks);
  let totalErr = 0;
  for (const cnt of errCounts.values()) totalErr += cnt;
  const pareto = [...errCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([cat, cnt]) => ({
      error_category: cat,
      count: cnt,
      share: rate(cnt, totalErr),
    }));
  const recSecs = rootTasks
    .map((t) => num(t["failure_recovery_seconds"]))
    .filter((v) => v > 0);
  const recToks = rootTasks
    .map((t) => num(t["failure_recovery_tokens"]))
    .filter((v) => v > 0);
  const clusters = [...bucket.error_clusters]
    .sort((a, b) => clusterCount(b) - clusterCount(a))
    .slice(0, 10)
    .map((c) => ({
      cluster_id: asStr(c["cluster_id"], ""),
      count: clusterCount(c),
      representative: sanitizeText(
        asStr(
          c["representative"] || c["exemplar"] || c["normalized_pattern"],
          "",
        ),
      ),
    }));
  const totalCalls = rootTasks.reduce((s, t) => s + asInt(t["tool_calls"]), 0);
  const explicitCalls = rootTasks.reduce((s, t) => s + taskExplicitCalls(t), 0);
  const failedCalls = rootTasks.reduce(
    (s, t) => s + asInt(t["failed_tool_calls"]),
    0,
  );
  const tables: MutableRow = {
    error_category_pareto: pareto,
    unknown_outcome_calls: bucket.tool_calls
      .filter((c) => asStr(c["outcome"], "") === "unknown")
      .reduce((s, c) => s + callWeight(c), 0),
    retry_and_burst_metrics: {
      total_tool_calls: totalCalls,
      explicit_outcome_calls: explicitCalls,
      failed_tool_calls: failedCalls,
      tool_failure_rate: rate(failedCalls, explicitCalls),
      mcp_errors: rootTasks.reduce((s, t) => s + asInt(t["mcp_errors"]), 0),
      edit_mismatch_errors: rootTasks.reduce(
        (s, t) => s + asInt(t["edit_mismatch_errors"]),
        0,
      ),
      repeat_task_rate: rate(
        rootTasks.filter((t) => asBool(t["has_repeat"])).length,
        rootTasks.length,
      ),
      loop_task_rate: rate(
        rootTasks.filter((t) => asBool(t["has_loop"])).length,
        rootTasks.length,
      ),
      error_burst_count: rootTasks.reduce(
        (s, t) => s + asInt(t["error_burst_count"]),
        0,
      ),
      error_burst_task_rate: rate(
        rootTasks.filter((t) => asBool(t["has_error_burst"])).length,
        rootTasks.length,
      ),
      duplicate_exact_rereads: rootTasks.reduce(
        (s, t) => s + asInt(t["duplicate_exact_rereads"]),
        0,
      ),
    },
    failure_recovery_cost: {
      tasks_with_recovery_cost: recSecs.length,
      total_recovery_seconds: roundTo(
        recSecs.reduce((s, v) => s + v, 0),
        2,
      ),
      median_recovery_seconds: median(recSecs),
      total_recovery_tokens: roundTo(
        recToks.reduce((s, v) => s + v, 0),
        2,
      ),
      median_recovery_tokens: median(recToks),
    },
    error_clustering: {
      cluster_count: bucket.error_clusters.length,
      top_clusters: clusters,
    },
  };
  const flagged = rootTasks
    .filter((t) => asBool(t["has_error_burst"]) || asBool(t["has_loop"]))
    .sort(
      (a, b) =>
        num(b["failure_recovery_seconds"]) - num(a["failure_recovery_seconds"]),
    )
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .map((t) => ({
      task_id: asStr(t["task_id"], ""),
      dominant_error_category: asStr(t["dominant_error_category"], ""),
      error_burst_count: asInt(t["error_burst_count"]),
      failure_recovery_seconds: roundTo(num(t["failure_recovery_seconds"]), 2),
    }));
  return [tables, flagged, []];
}
