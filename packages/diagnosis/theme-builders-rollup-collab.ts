/**
 * Historical rollup-backed deterministic table overlays for TH-06 and TH-07.
 *
 * Parity port of `_overlay_th06` and `_overlay_th07` from
 * `src/agent_introspection/diagnosis/theme_builders_rollup.py`.
 */

import {
  asInt,
  asStr,
  compareStrings,
  rate,
  roundTo,
  type BucketData,
  type MutableRow,
  type RowRecord,
} from "./theme-builders-core";
import {
  pickSnapshot,
  prevSubTable,
  rsumFloat,
  rsumInt,
} from "./theme-builders-rollup-core";

function overlayTh05HarnessRow(
  h: string,
  grp: readonly RowRecord[],
): MutableRow {
  const n = rsumInt(grp, "tasks");
  const hi = rsumInt(grp, "input_tokens");
  const hc = rsumInt(grp, "cached_input");
  return {
    harness: h,
    tasks: n,
    input_tokens: hi,
    cached_input: hc,
    uncached_input: Math.max(0, hi - hc),
    cache_hit_rate: rate(hc, hi),
    cache_creation_input: rsumInt(grp, "cache_creation_input"),
    cache_write_observed_tasks: rsumInt(grp, "cache_write_observed_tasks"),
    cache_creation_5m_tokens: roundTo(
      rsumFloat(grp, "cache_creation_5m_tokens"),
      2,
    ),
    cache_creation_1h_tokens: roundTo(
      rsumFloat(grp, "cache_creation_1h_tokens"),
      2,
    ),
    cache_cliff_rate: rate(rsumInt(grp, "cache_cliff_tasks"), n),
  };
}

export function overlayTh05(
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
): void {
  const rows = bucket.rollup_rows;
  const tasks = rsumInt(rows, "tasks");
  const inTok = rsumInt(rows, "input_tokens");
  const cachedTok = rsumInt(rows, "cached_input");
  const tok5m = rsumFloat(rows, "cache_creation_5m_tokens");
  const tok1h = rsumFloat(rows, "cache_creation_1h_tokens");
  const cliffs = rsumInt(rows, "cache_cliff_tasks");
  const byHarness = new Map<string, RowRecord[]>();
  for (const row of rows) {
    const h = asStr(row["harness"], "") || "unknown";
    const list = byHarness.get(h);
    if (list) list.push(row);
    else byHarness.set(h, [row]);
  }
  tables["cache_ttl_volume"] = {
    input_tokens: inTok,
    cached_input: cachedTok,
    uncached_input: Math.max(0, inTok - cachedTok),
    cache_hit_rate: rate(cachedTok, inTok),
    cache_creation_input: rsumInt(rows, "cache_creation_input"),
    cache_write_observed_tasks: rsumInt(rows, "cache_write_observed_tasks"),
    cache_creation_5m_tokens: roundTo(tok5m, 2),
    cache_creation_1h_tokens: roundTo(tok1h, 2),
    ttl_1h_share: rate(tok1h, tok5m + tok1h),
    by_harness: [...byHarness.entries()]
      .sort((a, b) => compareStrings(a[0], b[0]))
      .map(([h, grp]) => overlayTh05HarnessRow(h, grp)),
  };
  const prevCliffs = prevSubTable(tables, "cache_cliffs");
  tables["cache_cliffs"] = {
    tasks,
    cache_cliff_count: cliffs,
    cache_cliff_rate: rate(cliffs, tasks),
    median_min_cache_rate: pickSnapshot(
      prevCliffs,
      "median_min_cache_rate",
      hasSnapshot,
    ),
    median_peak_input_tokens: pickSnapshot(
      prevCliffs,
      "median_peak_input_tokens",
      hasSnapshot,
    ),
  };
  const prevComp = prevSubTable(tables, "compaction_counts");
  tables["compaction_counts"] = {
    total_compactions: rsumInt(rows, "compaction_count"),
    inferred_compactions: rsumInt(rows, "inferred_compaction_count"),
    tasks_with_compaction: pickSnapshot(
      prevComp,
      "tasks_with_compaction",
      hasSnapshot,
    ),
    duplicate_exact_rereads: rsumInt(rows, "duplicate_exact_rereads"),
  };
}

export function overlayTh06(
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
): void {
  const rows = bucket.rollup_rows;
  const tasks = rsumInt(rows, "tasks");
  const delegated = rsumInt(rows, "delegated_tasks");
  const delErr = rsumInt(rows, "delegated_errored_tasks");
  const totalErr = rsumInt(rows, "errored_tasks");
  const singleTasks = Math.max(0, tasks - delegated);
  const singleErr = Math.max(0, totalErr - delErr);
  const totalUsd = rsumFloat(rows, "cost_usd");
  const subUsd = rsumFloat(rows, "subagent_cost_usd");
  const ppTasks = rsumInt(rows, "edit_ping_pong_tasks");
  const prevPp = prevSubTable(tables, "file_collisions_and_ping_pong");
  tables["delegation_rates"] = {
    total_tasks: tasks,
    delegated_tasks: delegated,
    delegation_rate: rate(delegated, tasks),
    total_delegations: rsumInt(rows, "delegations"),
    delegated_error_rate: rate(delErr, delegated),
    single_agent_error_rate: rate(singleErr, singleTasks),
  };
  tables["subagent_usd_share"] = {
    total_cost_usd: roundTo(totalUsd, 4),
    subagent_cost_usd: roundTo(subUsd, 4),
    subagent_cost_share: rate(subUsd, totalUsd),
  };
  tables["file_collisions_and_ping_pong"] = {
    file_collisions: null,
    edit_ping_pong_count: hasSnapshot
      ? (prevPp["edit_ping_pong_count"] ?? null)
      : null,
    tasks_with_edit_ping_pong: ppTasks,
    edit_ping_pong_rate: rate(ppTasks, tasks),
  };
}

function th07ObservedDenom(
  rows: readonly RowRecord[],
  obsKey: string,
  eventKey: string,
): number {
  let total = 0;
  for (const r of rows) {
    const obs = Math.max(0, asInt(r[obsKey]));
    if (obs > 0) total += obs;
    else if (asInt(r[eventKey]) > 0) total += Math.max(0, asInt(r["tasks"]));
  }
  return total;
}

function th07AssistantCorrectionCounts(
  rows: readonly RowRecord[],
  corrDen: number,
): [number, number] {
  const v2FuDen = rsumInt(rows, "v2_followup_labelled_tasks");
  if (v2FuDen > 0) {
    return [rsumInt(rows, "v2_assistant_correction_next_tasks"), v2FuDen];
  }
  let asstCorrN = 0;
  for (const r of rows) {
    asstCorrN +=
      asInt(r["v2_labelled_tasks"]) > 0
        ? Math.max(0, asInt(r["assistant_correction_next_tasks"]))
        : Math.max(0, asInt(r["corrected_next_tasks"]));
  }
  return [asstCorrN, corrDen];
}

export function overlayTh07(
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
): void {
  const rows = bucket.rollup_rows;
  const tasks = rsumInt(rows, "tasks");
  const corrDen = rsumInt(rows, "corrected_next_den");
  const corrN = rsumInt(rows, "corrected_next_tasks");
  const [asstCorrN, asstCorrDen] = th07AssistantCorrectionCounts(rows, corrDen);
  const pgDen = rsumInt(rows, "proactive_gap_next_den");
  const pgN = rsumInt(rows, "proactive_gap_next_tasks");
  const prevV2 = prevSubTable(tables, "v2_label_rates");
  tables["v2_label_rates"] = {
    total_tasks: tasks,
    correction_labelled_tasks: corrDen,
    correction_count: corrN,
    correction_rate: rate(corrN, corrDen),
    assistant_correction_count: asstCorrN,
    assistant_correction_labelled_tasks: asstCorrDen,
    assistant_correction_rate: rate(asstCorrN, asstCorrDen),
    proactive_gap_labelled_tasks: pgDen,
    proactive_gap_flagged_rate: rate(pgN, pgDen),
    proactive_gap_mean: pickSnapshot(prevV2, "proactive_gap_mean", hasSnapshot),
    handoff_intent_labelled_tasks: pickSnapshot(
      prevV2,
      "handoff_intent_labelled_tasks",
      hasSnapshot,
    ),
    handoff_intent_distribution: pickSnapshot(
      prevV2,
      "handoff_intent_distribution",
      hasSnapshot,
      {},
    ),
    prompt_specificity_distribution: pickSnapshot(
      prevV2,
      "prompt_specificity_distribution",
      hasSnapshot,
      {},
    ),
    rework_severity_labelled_tasks: pickSnapshot(
      prevV2,
      "rework_severity_labelled_tasks",
      hasSnapshot,
    ),
    rework_severity_distribution: pickSnapshot(
      prevV2,
      "rework_severity_distribution",
      hasSnapshot,
      {},
    ),
  };
  const prevFt = prevSubTable(tables, "friction_target_split");
  tables["friction_target_split"] = {
    labelled_tasks: pickSnapshot(prevFt, "labelled_tasks", hasSnapshot),
    assistant: rsumInt(rows, "assistant_friction_next_tasks"),
    environment_or_tooling: rsumInt(rows, "env_friction_next_tasks"),
    external_or_user: pickSnapshot(prevFt, "external_or_user", hasSnapshot),
    none: pickSnapshot(prevFt, "none", hasSnapshot),
    assistant_share_of_friction: pickSnapshot(
      prevFt,
      "assistant_share_of_friction",
      hasSnapshot,
    ),
    environment_share_of_friction: pickSnapshot(
      prevFt,
      "environment_share_of_friction",
      hasSnapshot,
    ),
  };
  const intDen = th07ObservedDenom(
    rows,
    "interrupt_observed_tasks",
    "interrupted_tasks",
  );
  const steerDen = th07ObservedDenom(
    rows,
    "steer_observed_tasks",
    "steered_tasks",
  );
  tables["interaction_anchors"] = {
    interrupt_observed_tasks: intDen,
    interrupted_rate: rate(rsumInt(rows, "interrupted_tasks"), intDen),
    steer_observed_tasks: steerDen,
    steered_rate: rate(rsumInt(rows, "steered_tasks"), steerDen),
    ended_on_failed_tool_rate: rate(
      rsumInt(rows, "ended_on_failed_tool_tasks"),
      tasks,
    ),
  };
}
