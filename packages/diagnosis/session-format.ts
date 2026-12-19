/**
 * Usage rollup, task entry, unassigned section, and session summary builders.
 *
 * Parity port of the formatting builders in `src/agent_introspection/diagnosis/session.py`.
 */

import { roundOpt } from "./filters";
import {
  compressPhases,
  toolErrorEntry,
  unassignedCallEntry,
} from "./session-calls";
import {
  type SessionSummaryStats,
  type SessionTaskEntry,
  type SessionTokenTotals,
  type SessionUsageEntry,
  type UnassignedSection,
} from "./session-types";
import { type SqlRow, asInt, asOptFloat, roundHalfEven } from "./sql";

export * from "./session-types";

function rawStr(row: SqlRow, key: string): string {
  const val = row[key];
  return val === undefined || val === null ? "" : String(val);
}

function collectTaskReasoning(taskRows: readonly SqlRow[]): {
  readonly byKey: Map<string, number>;
  readonly byModel: Map<string, number>;
  readonly taskTotal: number;
} {
  const byKey = new Map<string, number>();
  const byModel = new Map<string, number>();
  let taskTotal = 0;
  for (const task of taskRows) {
    const reasoning = asInt(task["reasoning_tokens"]);
    if (reasoning <= 0) continue;
    const model = rawStr(task, "model");
    const effort = rawStr(task, "effort");
    const key = `${model}\u0000${effort}`;
    byKey.set(key, (byKey.get(key) ?? 0) + reasoning);
    byModel.set(model, (byModel.get(model) ?? 0) + reasoning);
    taskTotal += reasoning;
  }
  return { byKey, byModel, taskTotal };
}

function resolveEntryReasoning(
  entry: SessionUsageEntry,
  byKey: ReadonlyMap<string, number>,
  byModel: ReadonlyMap<string, number>,
  modelCounts: ReadonlyMap<string, number>,
): number {
  const exact = byKey.get(`${entry.model}\u0000${entry.effort}`) ?? 0;
  if (exact > 0) return exact;
  return modelCounts.get(entry.model) === 1
    ? (byModel.get(entry.model) ?? 0)
    : 0;
}

export function applyReasoningFallback(
  entries: SessionUsageEntry[],
  taskRows: readonly SqlRow[],
): number {
  const { byKey, byModel, taskTotal } = collectTaskReasoning(taskRows);
  const usageTotal = entries.reduce((sum, e) => sum + e.reasoning_tokens, 0);
  if (usageTotal > 0 || taskTotal === 0) return usageTotal;
  const modelCounts = new Map<string, number>();
  for (const entry of entries) {
    modelCounts.set(entry.model, (modelCounts.get(entry.model) ?? 0) + 1);
  }
  for (const entry of entries) {
    const fallback = resolveEntryReasoning(entry, byKey, byModel, modelCounts);
    if (fallback > 0) entry.reasoning_tokens = fallback;
  }
  return entries.reduce((sum, e) => sum + e.reasoning_tokens, 0) || taskTotal;
}

export function summarizeSessionUsage(
  usageRows: readonly SqlRow[],
  taskRows: readonly SqlRow[],
): readonly [SessionUsageEntry[], SessionTokenTotals] {
  const entries: SessionUsageEntry[] = usageRows.map((row) => {
    const inp = asInt(row["input_tokens"]);
    const out = asInt(row["output_tokens"]);
    return {
      model: rawStr(row, "model"),
      effort: rawStr(row, "effort"),
      operations: asInt(row["operations"]),
      input_tokens: inp,
      cached_input: asInt(row["cached_input"]),
      cache_creation_input: asInt(row["cache_creation_input"]),
      output_tokens: out,
      reasoning_tokens: asInt(row["reasoning_tokens"]),
      total_tokens: inp + out,
    };
  });
  if (entries.length === 0) {
    const inputTokens = taskRows.reduce(
      (s, t) => s + asInt(t["input_tokens"]),
      0,
    );
    const outputTokens = taskRows.reduce(
      (s, t) => s + asInt(t["output_tokens"]),
      0,
    );
    return [
      [],
      {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        cached_input: taskRows.reduce(
          (s, t) => s + asInt(t["cached_input"]),
          0,
        ),
        cache_creation_input: taskRows.reduce(
          (s, t) => s + asInt(t["cache_creation_input"]),
          0,
        ),
        reasoning_tokens: taskRows.reduce(
          (s, t) => s + asInt(t["reasoning_tokens"]),
          0,
        ),
        total_tokens: inputTokens + outputTokens,
      },
    ];
  }
  const usageReasoning = applyReasoningFallback(entries, taskRows);
  const inputTokens = entries.reduce((s, e) => s + e.input_tokens, 0);
  const outputTokens = entries.reduce((s, e) => s + e.output_tokens, 0);
  return [
    entries,
    {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cached_input: entries.reduce((s, e) => s + e.cached_input, 0),
      cache_creation_input: entries.reduce(
        (s, e) => s + e.cache_creation_input,
        0,
      ),
      reasoning_tokens: usageReasoning,
      total_tokens: inputTokens + outputTokens,
    },
  ];
}

export function sessionTaskEntry(
  task: SqlRow,
  taskCalls: readonly SqlRow[],
): SessionTaskEntry {
  const [phasesText, phaseRuns] = compressPhases(taskCalls);
  const errors = taskCalls
    .filter((c) => String(c["outcome"]) === "failed")
    .map(toolErrorEntry);
  const blocked = taskCalls
    .filter((c) => String(c["outcome"]) === "policy_blocked")
    .map(toolErrorEntry);
  const inputTokens = asInt(task["input_tokens"]);
  const outputTokens = asInt(task["output_tokens"]);
  const corrRaw = task["corrected_next"];
  return {
    task_id: String(task["task_id"]),
    turn_index: asInt(task["turn_index"]),
    start_ts: rawStr(task, "start_ts"),
    model: rawStr(task, "model"),
    effort: rawStr(task, "effort"),
    repo_key: rawStr(task, "repo_key"),
    project_bucket: rawStr(task, "project_bucket"),
    bucket_class: rawStr(task, "bucket_class"),
    task_type: rawStr(task, "task_type"),
    duration_seconds: roundOpt(asOptFloat(task["duration_seconds"])),
    post_first_error_s: roundOpt(asOptFloat(task["post_first_error_s"])),
    cost_usd: roundOpt(asOptFloat(task["cost_usd"]), 6),
    subagent_cost_usd: roundOpt(asOptFloat(task["subagent_cost_usd"]), 6),
    input_tokens: inputTokens,
    cached_input: asInt(task["cached_input"]),
    cache_creation_input: asInt(task["cache_creation_input"]),
    output_tokens: outputTokens,
    reasoning_tokens: asInt(task["reasoning_tokens"]),
    total_tokens: inputTokens + outputTokens,
    phases: phasesText,
    phase_runs: phaseRuns,
    read_edit_ratio: roundOpt(asOptFloat(task["read_edit_ratio"])),
    blind_edited_files: asInt(task["blind_edited_files"]),
    verify_depth: rawStr(task, "verify_depth"),
    verified_after_last_edit:
      asInt(task["edited_code"]) === 1
        ? asInt(task["verified_after_last_edit"])
        : null,
    cache_cliff: asInt(task["cache_cliff"]) !== 0,
    behavioral_regime: rawStr(task, "behavioral_regime"),
    outcome_state: rawStr(task, "outcome_state"),
    is_structural_clean: asInt(task["is_structural_clean"]) !== 0,
    is_clean_interactive: asInt(task["is_clean_interactive"]) !== 0,
    corrected_next:
      corrRaw !== null && corrRaw !== undefined ? asInt(corrRaw) : null,
    correction_kind_next: rawStr(task, "correction_kind_next"),
    friction_target_next: rawStr(task, "friction_target_next"),
    proactive_gap_next: roundOpt(asOptFloat(task["proactive_gap_next"]), 4),
    frustrated: rawStr(task, "sentiment_next") === "frustrated",
    tool_errors: errors,
    policy_blocked_calls: blocked,
  };
}

export function buildUnassignedSection(
  unassignedCalls: readonly SqlRow[],
): UnassignedSection {
  const [phases, runs] = compressPhases(unassignedCalls);
  const errors = unassignedCalls
    .filter((c) => String(c["outcome"]) === "failed")
    .map(toolErrorEntry);
  const blocked = unassignedCalls
    .filter((c) => String(c["outcome"]) === "policy_blocked")
    .map(toolErrorEntry);
  return {
    count: unassignedCalls.length,
    phases,
    phase_runs: runs,
    tool_errors: errors,
    policy_blocked_calls: blocked,
    calls: unassignedCalls.map(unassignedCallEntry),
  };
}

export interface BuildSessionSummaryCounts {
  readonly safetyEvents: number | null;
  readonly userSignals: number;
}

export function buildSessionSummary(
  annotated: readonly SessionTaskEntry[],
  unassigned: UnassignedSection,
  tokenTotals: SessionTokenTotals,
  counts: BuildSessionSummaryCounts,
): SessionSummaryStats {
  const taskBlocked = annotated.reduce(
    (s, t) => s + t.policy_blocked_calls.length,
    0,
  );
  const durSum = annotated.reduce((s, t) => s + (t.duration_seconds ?? 0.0), 0);
  const errSum = annotated.reduce(
    (s, t) => s + (t.post_first_error_s ?? 0.0),
    0,
  );
  const costSum = annotated.reduce((s, t) => s + (t.cost_usd ?? 0.0), 0);
  const subCostSum = annotated.reduce(
    (s, t) => s + (t.subagent_cost_usd ?? 0.0),
    0,
  );
  return {
    total_duration_s: roundHalfEven(durSum, 2),
    total_wasted_post_error_s: roundHalfEven(errSum, 2),
    total_cost_usd: roundHalfEven(costSum, 6),
    total_subagent_cost_usd: roundHalfEven(subCostSum, 6),
    input_tokens: tokenTotals.input_tokens,
    output_tokens: tokenTotals.output_tokens,
    cached_input: tokenTotals.cached_input,
    cache_creation_input: tokenTotals.cache_creation_input,
    reasoning_tokens: tokenTotals.reasoning_tokens,
    total_tokens: tokenTotals.total_tokens,
    corrected_tasks: annotated.filter((t) => t.corrected_next === 1).length,
    frustrated_tasks: annotated.filter((t) => t.frustrated).length,
    cache_cliff_tasks: annotated.filter((t) => t.cache_cliff).length,
    blind_edit_tasks: annotated.filter((t) => t.blind_edited_files > 0).length,
    unassigned_tool_calls: unassigned.count,
    unassigned_tool_errors: unassigned.tool_errors.length,
    policy_blocked_calls: taskBlocked + unassigned.policy_blocked_calls.length,
    user_signals: counts.userSignals,
    safety_events: counts.safetyEvents,
  };
}
