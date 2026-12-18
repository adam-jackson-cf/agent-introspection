/**
 * Historical rollup-backed deterministic table overlay helpers and
 * TH-01..TH-05 overlays for ranges beyond the snapshot horizon.
 *
 * Parity port of `src/agent_introspection/diagnosis/theme_builders_rollup.py`.
 */

import {
  asBool,
  asInt,
  asStr,
  compareStringTuples,
  num,
  rate,
  roundTo,
  type BucketData,
  type MutableRow,
  type RowRecord,
} from "./theme-builders-core";

export function rsumInt(rows: readonly RowRecord[], key: string): number {
  let total = 0;
  for (const r of rows) total += Math.max(0, asInt(r[key]));
  return total;
}

export function rsumFloat(rows: readonly RowRecord[], key: string): number {
  let total = 0.0;
  for (const r of rows) total += Math.max(0.0, num(r[key]));
  return total;
}

export function rsumExplicitCalls(rows: readonly RowRecord[]): number {
  let total = 0;
  for (const row of rows) {
    const explicit = Math.max(0, asInt(row["explicit_outcome_calls"]));
    if (explicit > 0 || Math.max(0, asInt(row["policy_blocked_calls"])) > 0) {
      total += explicit;
    } else {
      total += Math.max(0, asInt(row["tool_calls"]));
    }
  }
  return total;
}

export function prevSubTable(tables: MutableRow, key: string): MutableRow {
  const raw = tables[key];
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    return { ...(raw as MutableRow) };
  }
  return {};
}

export function pickSnapshot(
  prev: MutableRow,
  key: string,
  hasSnapshot: boolean,
  fallback: unknown = null,
): unknown {
  if (!hasSnapshot) return fallback;
  return prev[key] !== undefined ? prev[key] : fallback;
}

export function shouldUseRollupTables(bucket: BucketData): boolean {
  if (bucket.rollup_rows.length === 0) return false;
  const rollupTasks = rsumInt(bucket.rollup_rows, "tasks");
  if (rollupTasks <= 0) return false;
  if (bucket.tasks.length === 0) return true;
  const rootSnapshotTasks = bucket.tasks.filter(
    (t) => !asBool(t["is_subagent"]),
  ).length;
  return rollupTasks > rootSnapshotTasks;
}

export function overlayTh01(
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
): void {
  const rows = bucket.rollup_rows;
  const tasks = rsumInt(rows, "tasks");
  const abandoned = rsumInt(rows, "abandoned_red_verify_tasks");
  const edited = rsumInt(rows, "edited_source_tasks");
  const verified = rsumInt(rows, "verified_tasks");
  tables["flakes_and_abandoned"] = {
    total_tasks: tasks,
    edited_source_tasks: edited,
    verified_tasks: verified,
    verified_edit_rate: rate(verified, edited),
    zero_edit_verify_flakes: rsumInt(rows, "zero_edit_verify_flakes"),
    abandoned_red_verify_count: abandoned,
    abandoned_red_verify_rate: rate(abandoned, tasks),
    gate_bypasses: rsumInt(rows, "gate_bypasses"),
  };
  if (!hasSnapshot) {
    tables["verify_depth_offset"] = [];
  }
}

export function overlayTh02(
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
): void {
  const rows = bucket.rollup_rows;
  const denom = rsumInt(rows, "corrected_next_den");
  const ignored = rsumInt(rows, "ignored_instruction_tasks");
  const missed = rsumInt(rows, "missed_context_tasks");
  tables["instruction_compliance"] = {
    evaluated_tasks: denom,
    ignored_instruction_count: ignored,
    ignored_instruction_rate: rate(ignored, denom),
    missed_context_count: missed,
    missed_context_rate: rate(missed, denom),
  };
  const prevLoads = prevSubTable(tables, "instruction_loads");
  tables["instruction_loads"] = {
    instruction_load_calls: rsumInt(rows, "instruction_load_calls"),
    loads_by_kind: hasSnapshot ? (prevLoads["loads_by_kind"] ?? []) : [],
    top_targets: hasSnapshot ? (prevLoads["top_targets"] ?? []) : [],
  };
  if (!hasSnapshot) {
    tables["post_compaction_drift"] = {
      compacted_tasks: null,
      non_compacted_tasks: null,
      compacted_ignored_instruction_rate: null,
      non_compacted_ignored_instruction_rate: null,
      compacted_avg_failed_tools: null,
      non_compacted_avg_failed_tools: null,
    };
  }
}

export function overlayTh03(
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
): void {
  const rows = bucket.rollup_rows;
  const tasks = rsumInt(rows, "tasks");
  const toolCalls = rsumInt(rows, "tool_calls");
  const explicitCalls = rsumExplicitCalls(rows);
  const failedCalls = rsumInt(rows, "failed_tool_calls");
  const burstTasks = rsumInt(rows, "error_burst_tasks");
  const prevRetry = prevSubTable(tables, "retry_and_burst_metrics");
  tables["retry_and_burst_metrics"] = {
    total_tool_calls: toolCalls,
    explicit_outcome_calls: explicitCalls,
    failed_tool_calls: failedCalls,
    tool_failure_rate: rate(failedCalls, explicitCalls),
    mcp_errors: pickSnapshot(prevRetry, "mcp_errors", hasSnapshot),
    edit_mismatch_errors: pickSnapshot(
      prevRetry,
      "edit_mismatch_errors",
      hasSnapshot,
    ),
    repeat_task_rate: pickSnapshot(prevRetry, "repeat_task_rate", hasSnapshot),
    loop_task_rate: pickSnapshot(prevRetry, "loop_task_rate", hasSnapshot),
    error_burst_count: pickSnapshot(
      prevRetry,
      "error_burst_count",
      hasSnapshot,
    ),
    error_burst_task_rate: rate(burstTasks, tasks),
    duplicate_exact_rereads: rsumInt(rows, "duplicate_exact_rereads"),
  };
  const prevRec = prevSubTable(tables, "failure_recovery_cost");
  tables["failure_recovery_cost"] = {
    tasks_with_recovery_cost: pickSnapshot(
      prevRec,
      "tasks_with_recovery_cost",
      hasSnapshot,
    ),
    total_recovery_seconds: roundTo(
      rsumFloat(rows, "failure_recovery_seconds"),
      2,
    ),
    median_recovery_seconds: pickSnapshot(
      prevRec,
      "median_recovery_seconds",
      hasSnapshot,
    ),
    total_recovery_tokens: roundTo(
      rsumFloat(rows, "failure_recovery_tokens"),
      2,
    ),
    median_recovery_tokens: pickSnapshot(
      prevRec,
      "median_recovery_tokens",
      hasSnapshot,
    ),
  };
  if (!hasSnapshot && bucket.tool_calls.length === 0) {
    tables["unknown_outcome_calls"] = null;
  }
}

export function overlayTh04(
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
): void {
  const rows = bucket.rollup_rows;
  const totalTasks = rsumInt(rows, "tasks");
  const grouped = new Map<
    string,
    { key: readonly [string, string, string]; rows: RowRecord[] }
  >();
  for (const row of rows) {
    const key: readonly [string, string, string] = [
      asStr(row["harness"], "") || "unknown",
      asStr(row["model"], "") || "unknown",
      asStr(row["effort"], "") || "default",
    ];
    const mapKey = key.join("\0");
    const existing = grouped.get(mapKey);
    if (existing) existing.rows.push(row);
    else grouped.set(mapKey, { key, rows: [row] });
  }
  const strata = [...grouped.values()]
    .sort((a, b) => compareStringTuples(a.key, b.key))
    .map(({ key: [h, m, e], rows: grp }) => {
      const n = rsumInt(grp, "tasks");
      return {
        harness: h,
        model: m,
        effort: e,
        task_type: "all_rollup",
        tasks: n,
        errored_rate: rate(rsumInt(grp, "errored_tasks"), n),
        tool_failure_rate: rate(
          rsumInt(grp, "failed_tool_calls"),
          rsumExplicitCalls(grp),
        ),
        correction_rate: rate(
          rsumInt(grp, "corrected_next_tasks"),
          rsumInt(grp, "corrected_next_den"),
        ),
        median_duration_s: null,
        total_cost_usd: roundTo(rsumFloat(grp, "cost_usd"), 4),
      };
    });
  const prevRoot = prevSubTable(tables, "root_only_filter");
  const prevComp = prevSubTable(tables, "compaction_drops");
  tables["root_only_filter"] = {
    root_tasks: totalTasks,
    excluded_subagent_rows: hasSnapshot
      ? (prevRoot["excluded_subagent_rows"] ?? null)
      : null,
  };
  tables["stratum_breakdown"] = strata;
  tables["compaction_drops"] = {
    total_compactions: rsumInt(rows, "compaction_count"),
    inferred_compactions: rsumInt(rows, "inferred_compaction_count"),
    distribution: hasSnapshot ? (prevComp["distribution"] ?? null) : null,
  };
}
