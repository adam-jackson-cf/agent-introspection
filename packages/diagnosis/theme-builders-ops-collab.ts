/**
 * Deterministic Stage 2 theme builders for TH-06 (Multi-Agent Orchestration)
 * and TH-07 (User Interaction, Friction & Handoff).
 *
 * Parity port of `_build_th06` and `_build_th07` from
 * `src/agent_introspection/diagnosis/theme_builders_ops.py`.
 */

import {
  MAX_FLAGGED_EXAMPLES,
  asBool,
  asInt,
  asStr,
  caveat,
  compareStrings,
  fmean,
  isAssistantCorrection,
  isDelegatingTask,
  num,
  rate,
  roundTo,
  subagentSpendUsd,
  type BucketData,
  type MutableRow,
  type RowRecord,
  type ThemeBuilderResult,
} from "./theme-builders-core";

function incrementCount(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function sortedCountDict(counts: Map<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  const entries = [...counts.entries()].sort((a, b) =>
    compareStrings(a[0], b[0]),
  );
  for (const [k, v] of entries) {
    out[k] = v;
  }
  return out;
}

function sumCounts(counts: Map<string, number>): number {
  let total = 0;
  for (const v of counts.values()) total += v;
  return total;
}

export function buildTh06(bucket: BucketData): ThemeBuilderResult {
  const roots = bucket.tasks.filter((t) => !asBool(t["is_subagent"]));
  const delegated = roots.filter((t) => isDelegatingTask(t));
  const single = roots.filter((t) => !isDelegatingTask(t));
  const totalUsd = bucket.tasks.reduce((s, t) => s + num(t["cost_usd"]), 0);
  const subUsd = bucket.tasks.reduce((s, t) => s + subagentSpendUsd(t), 0);
  const pingPong = roots.reduce(
    (s, t) => s + asInt(t["edit_ping_pong_count"]),
    0,
  );
  const pingPongTasks = roots.filter((t) =>
    asBool(t["has_edit_ping_pong"]),
  ).length;
  const tables: MutableRow = {
    delegation_rates: {
      total_tasks: roots.length,
      delegated_tasks: delegated.length,
      delegation_rate: rate(delegated.length, roots.length),
      total_delegations: roots.reduce((s, t) => s + asInt(t["delegations"]), 0),
      delegated_error_rate: rate(
        delegated.filter((t) => asBool(t["errored"])).length,
        delegated.length,
      ),
      single_agent_error_rate: rate(
        single.filter((t) => asBool(t["errored"])).length,
        single.length,
      ),
    },
    subagent_usd_share: {
      total_cost_usd: roundTo(totalUsd, 4),
      subagent_cost_usd: roundTo(subUsd, 4),
      subagent_cost_share: rate(subUsd, totalUsd),
    },
    file_collisions_and_ping_pong: {
      file_collisions: null,
      edit_ping_pong_count: pingPong,
      tasks_with_edit_ping_pong: pingPongTasks,
      edit_ping_pong_rate: rate(pingPongTasks, roots.length),
    },
  };
  const flagged = bucket.tasks
    .filter(
      (t) =>
        (!asBool(t["is_subagent"]) &&
          isDelegatingTask(t) &&
          asBool(t["errored"])) ||
        asBool(t["has_edit_ping_pong"]),
    )
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .map((t) => ({
      task_id: asStr(t["task_id"], ""),
      delegations: asInt(t["delegations"]),
      subagent_cost_usd: roundTo(subagentSpendUsd(t), 4),
      edit_ping_pong_count: asInt(t["edit_ping_pong_count"]),
    }));
  const caveats = [
    caveat(
      "file_collisions_unavailable",
      "Concurrent-agent file collision telemetry is not collected; collisions are unknown.",
    ),
  ];
  return [tables, flagged, caveats];
}

function th07InteractionAnchors(rootTasks: readonly RowRecord[]): MutableRow {
  const interruptObserved = rootTasks.filter(
    (t) => t["interrupted"] !== null && t["interrupted"] !== undefined,
  );
  const steerObserved = rootTasks.filter(
    (t) => t["steered"] !== null && t["steered"] !== undefined,
  );
  return {
    interrupt_observed_tasks: interruptObserved.length,
    interrupted_rate: rate(
      interruptObserved.filter((t) => asBool(t["interrupted"])).length,
      interruptObserved.length,
    ),
    steer_observed_tasks: steerObserved.length,
    steered_rate: rate(
      steerObserved.filter((t) => asBool(t["steered"])).length,
      steerObserved.length,
    ),
    ended_on_failed_tool_rate: rate(
      rootTasks.filter((t) => asBool(t["ended_on_failed_tool"])).length,
      rootTasks.length,
    ),
  };
}

interface Th07Accumulators {
  handoffCounts: Map<string, number>;
  specCounts: Map<string, number>;
  reworkCounts: Map<string, number>;
  targetCounts: Map<string, number>;
  proactiveScores: number[];
}

function hasValue(val: unknown): boolean {
  return val !== null && val !== undefined;
}

function accumulateTh07Task(acc: Th07Accumulators, task: RowRecord): void {
  const hi = asStr(task["handoff_intent_next"], "");
  if (hi) incrementCount(acc.handoffCounts, hi);
  const labelledVal = Object.hasOwn(task, "labelled") ? task["labelled"] : true;
  if (hasValue(task["prompt_specificity"]) && asBool(labelledVal)) {
    incrementCount(acc.specCounts, String(asInt(task["prompt_specificity"])));
  }
  if (
    hasValue(task["corrected_next"]) &&
    hasValue(task["rework_severity_next"])
  ) {
    incrementCount(
      acc.reworkCounts,
      String(asInt(task["rework_severity_next"])),
    );
  }
  const ft = asStr(task["friction_target_next"], "");
  if (ft) incrementCount(acc.targetCounts, ft);
  if (hasValue(task["proactive_gap_next"])) {
    acc.proactiveScores.push(num(task["proactive_gap_next"]));
  }
}

export function buildTh07(bucket: BucketData): ThemeBuilderResult {
  const rootTasks = bucket.tasks.filter((t) => !asBool(t["is_subagent"]));
  const acc: Th07Accumulators = {
    handoffCounts: new Map(),
    specCounts: new Map(),
    reworkCounts: new Map(),
    targetCounts: new Map(),
    proactiveScores: [],
  };
  for (const task of rootTasks) accumulateTh07Task(acc, task);
  const asstTarget = acc.targetCounts.get("assistant") ?? 0;
  const envTarget = acc.targetCounts.get("environment_or_tooling") ?? 0;
  const extTarget = acc.targetCounts.get("external_or_user") ?? 0;
  const noneTarget = acc.targetCounts.get("none") ?? 0;
  const attributedFriction = asstTarget + envTarget + extTarget;
  const correctionKnown = rootTasks.filter(
    (t) => t["corrected_next"] !== null && t["corrected_next"] !== undefined,
  );
  const corrected = correctionKnown.filter((t) =>
    asBool(t["corrected_next"]),
  ).length;
  const assistantCorrected = correctionKnown.filter((t) =>
    isAssistantCorrection(t),
  ).length;
  const tables: MutableRow = {
    v2_label_rates: {
      total_tasks: rootTasks.length,
      correction_labelled_tasks: correctionKnown.length,
      correction_count: corrected,
      correction_rate: rate(corrected, correctionKnown.length),
      assistant_correction_count: assistantCorrected,
      assistant_correction_rate: rate(
        assistantCorrected,
        correctionKnown.length,
      ),
      proactive_gap_labelled_tasks: acc.proactiveScores.length,
      proactive_gap_flagged_rate: rate(
        acc.proactiveScores.filter((s) => s >= 0.5).length,
        acc.proactiveScores.length,
      ),
      proactive_gap_mean:
        acc.proactiveScores.length > 0
          ? roundTo(fmean(acc.proactiveScores), 4)
          : null,
      handoff_intent_labelled_tasks: sumCounts(acc.handoffCounts),
      handoff_intent_distribution: sortedCountDict(acc.handoffCounts),
      prompt_specificity_distribution: sortedCountDict(acc.specCounts),
      rework_severity_labelled_tasks: sumCounts(acc.reworkCounts),
      rework_severity_distribution: sortedCountDict(acc.reworkCounts),
    },
    friction_target_split: {
      labelled_tasks: sumCounts(acc.targetCounts),
      assistant: asstTarget,
      environment_or_tooling: envTarget,
      external_or_user: extTarget,
      none: noneTarget,
      assistant_share_of_friction: rate(asstTarget, attributedFriction),
      environment_share_of_friction: rate(envTarget, attributedFriction),
    },
    interaction_anchors: th07InteractionAnchors(rootTasks),
  };
  const flagged = rootTasks
    .filter((t) => isAssistantCorrection(t))
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .map((t) => ({
      task_id: asStr(t["task_id"], ""),
      friction_target: asStr(t["friction_target_next"], ""),
      correction_kind_next: asStr(t["correction_kind_next"], ""),
      rework_severity_next: asInt(t["rework_severity_next"]),
    }));
  return [tables, flagged, []];
}
