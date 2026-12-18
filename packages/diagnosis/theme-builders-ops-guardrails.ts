/**
 * Deterministic Stage 2 theme builders for TH-10 (Guardrails & Hooks)
 * and TH-11 (Environment & Sandbox Friction).
 *
 * Parity port of `_build_th10` and `_build_th11` from
 * `src/agent_introspection/diagnosis/theme_builders_ops.py`.
 */

import {
  ENV_FAILURE_CATEGORIES,
  MAX_FLAGGED_EXAMPLES,
  asBool,
  asInt,
  asStr,
  callWeight,
  compareStrings,
  correctionRate,
  envFailureCalls,
  median,
  num,
  optNum,
  percentile,
  rate,
  roundTo,
  type BucketData,
  type MutableRow,
  type RowRecord,
  type ThemeBuilderResult,
} from "./theme-builders-core";

const ENV_FAILURE_SET: ReadonlySet<string> = new Set(ENV_FAILURE_CATEGORIES);

function hookLatencyRow(name: string, rows: readonly RowRecord[]): MutableRow {
  const triggers = rows.filter(
    (r) => asBool(r["blocked"]) || asBool(r["triggered"]),
  ).length;
  const latencies: number[] = [];
  for (const r of rows) {
    const val = optNum(r["latency_ms"]);
    if (val !== null) latencies.push(val);
  }
  return {
    hook_source: name,
    invocations: rows.length,
    triggers_or_blocks: triggers,
    block_rate: rate(triggers, rows.length),
    cancelled_count: rows.filter((r) => asBool(r["cancelled"])).length,
    p50_latency_ms: median(latencies),
    p95_latency_ms: percentile(latencies, 95.0),
  };
}

export function buildTh10(bucket: BucketData): ThemeBuilderResult {
  const rootTasks = bucket.tasks.filter((t) => !asBool(t["is_subagent"]));
  const editTasks = rootTasks.filter((t) => asBool(t["edited_source_code"]));
  const scopeTasks = editTasks.length > 0 ? editTasks : rootTasks;
  const bypasses = rootTasks.reduce((s, t) => s + asInt(t["gate_bypasses"]), 0);
  const bypassTasks = rootTasks.filter(
    (t) => asInt(t["gate_bypasses"]) > 0,
  ).length;
  const withDiff = scopeTasks.filter((t) => asBool(t["post_edit_vcs_diff"]));
  const noDiff = scopeTasks.filter((t) => !asBool(t["post_edit_vcs_diff"]));
  const byHook = new Map<string, RowRecord[]>();
  for (const event of bucket.hook_events) {
    const key =
      asStr(event["source"], "") || asStr(event["hook_name"], "") || "unknown";
    const list = byHook.get(key);
    if (list) list.push(event);
    else byHook.set(key, [event]);
  }
  const hookRows = [...byHook.entries()]
    .sort((a, b) => compareStrings(a[0], b[0]))
    .map(([name, rows]) => hookLatencyRow(name, rows));
  const chHookRows = bucket.hook_executions.map((r) => ({
    harness: asStr(r["harness"], ""),
    hook_name: asStr(r["hook_name"], ""),
    hook_event: asStr(r["hook_event"], ""),
    invocations: asInt(r["invocations"]),
    blocks: asInt(r["blocks"]),
    errors: asInt(r["errors"]),
    cancelled_count: asInt(r["cancelled_count"]),
    context_chars: asInt(r["context_chars"]),
    p50_latency_ms: optNum(r["p50_latency_ms"]),
    p95_latency_ms: optNum(r["p95_latency_ms"]),
  }));
  const tables: MutableRow = {
    gate_and_diff_hygiene: {
      total_tasks: rootTasks.length,
      edit_tasks: scopeTasks.length,
      gate_bypasses: bypasses,
      gate_bypass_tasks: bypassTasks,
      gate_bypass_task_rate: rate(bypassTasks, rootTasks.length),
      post_edit_vcs_diff_rate: rate(withDiff.length, scopeTasks.length),
      with_diff_correction_rate: correctionRate(withDiff),
      without_diff_correction_rate: correctionRate(noDiff),
    },
    hook_trigger_and_latency: hookRows,
    hook_executions: chHookRows,
  };
  const flagged = rootTasks
    .filter((t) => asInt(t["gate_bypasses"]) > 0)
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .map((t) => ({
      task_id: asStr(t["task_id"], ""),
      gate_bypasses: asInt(t["gate_bypasses"]),
      post_edit_vcs_diff: asBool(t["post_edit_vcs_diff"]),
    }));
  return [tables, flagged, []];
}

function normalizeEnvCategory(raw: string): string | null {
  return ENV_FAILURE_SET.has(raw) ? raw : null;
}

function countEnvCategories(
  bucket: BucketData,
  rootTasks: readonly RowRecord[],
): Map<string, number> {
  const counts = new Map<string, number>();
  if (bucket.tool_calls.length > 0) {
    for (const call of bucket.tool_calls) {
      if (asStr(call["outcome"], "") !== "failed") continue;
      const cat = normalizeEnvCategory(asStr(call["error_category"], ""));
      if (cat !== null)
        counts.set(cat, (counts.get(cat) ?? 0) + callWeight(call));
    }
    return counts;
  }
  for (const task of rootTasks) {
    const cat = normalizeEnvCategory(
      asStr(task["dominant_error_category"], ""),
    );
    if (cat !== null) {
      counts.set(
        cat,
        (counts.get(cat) ?? 0) + Math.max(1, envFailureCalls(task)),
      );
    }
  }
  return counts;
}

export function buildTh11(bucket: BucketData): ThemeBuilderResult {
  const rootTasks = bucket.tasks.filter((t) => !asBool(t["is_subagent"]));
  const counts = countEnvCategories(bucket, rootTasks);
  const denom =
    bucket.tool_calls.length > 0
      ? bucket.tool_calls.reduce((s, c) => s + callWeight(c), 0)
      : Math.max(
          1,
          rootTasks.reduce((s, t) => s + asInt(t["tool_calls"]), 0),
        );
  const envTasks = rootTasks.filter((t) => envFailureCalls(t) > 0);
  const envFrictionLabels = rootTasks.filter(
    (t) => asStr(t["friction_target_next"], "") === "environment_or_tooling",
  ).length;
  const tables: MutableRow = {
    env_error_breakdown: ENV_FAILURE_CATEGORIES.map((cat) => {
      const count = counts.get(cat) ?? 0;
      return {
        category: cat,
        count,
        rate_per_tool_call: rate(count, denom),
      };
    }),
    env_friction_impact: {
      tasks_with_env_errors: envTasks.length,
      env_friction_rate: rate(envTasks.length, rootTasks.length),
      total_env_errors: rootTasks.reduce((s, t) => s + envFailureCalls(t), 0),
      environment_friction_label_count: envFrictionLabels,
      recovery_seconds_lost: roundTo(
        envTasks.reduce((s, t) => s + num(t["failure_recovery_seconds"]), 0),
        2,
      ),
    },
  };
  const flagged = [...envTasks]
    .sort((a, b) => envFailureCalls(b) - envFailureCalls(a))
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .map((t) => ({
      task_id: asStr(t["task_id"], ""),
      env_errors: envFailureCalls(t),
      dominant_error_category: asStr(t["dominant_error_category"], ""),
    }));
  return [tables, flagged, []];
}
