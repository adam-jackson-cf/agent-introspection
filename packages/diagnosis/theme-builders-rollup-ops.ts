/**
 * Historical rollup-backed deterministic table overlays for TH-09, TH-10,
 * TH-11, and TH-12.
 *
 * Parity port of `_overlay_th09`..`_overlay_th12` from
 * `src/agent_introspection/diagnosis/theme_builders_rollup.py`.
 */

import {
  ENV_FAILURE_CATEGORIES,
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

function overlayTh09Tiers(
  rows: readonly RowRecord[],
  totalUsd: number,
): MutableRow[] {
  const byTier = new Map<string, RowRecord[]>();
  for (const row of rows) {
    const rawTier = asStr(row["service_tier"], "").trim().toLowerCase();
    const tier =
      rawTier === "" || rawTier === "normal" || rawTier === "default"
        ? "standard"
        : rawTier;
    const list = byTier.get(tier);
    if (list) list.push(row);
    else byTier.set(tier, [row]);
  }
  return [...byTier.entries()]
    .sort((a, b) => compareStrings(a[0], b[0]))
    .map(([tier, grp]) => {
      const tierUsd = rsumFloat(grp, "cost_usd");
      return {
        service_tier: tier,
        tasks: rsumInt(grp, "tasks"),
        total_cost_usd: roundTo(tierUsd, 4),
        cost_share: rate(tierUsd, totalUsd),
      };
    });
}

export function overlayTh09(
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
): void {
  const rows = bucket.rollup_rows;
  const tasks = rsumInt(rows, "tasks");
  const totalUsd = rsumFloat(rows, "cost_usd");
  const subUsd = rsumFloat(rows, "subagent_cost_usd");
  const errUsd = rsumFloat(rows, "errored_cost_usd");
  const inTok = rsumInt(rows, "input_tokens");
  const outTok = rsumInt(rows, "output_tokens");
  const subTok = rsumInt(rows, "subagent_tokens");
  const totalTok = inTok + outTok;
  const errTok = rsumInt(rows, "errored_tokens");
  const verifiedEdits = rsumInt(rows, "verified_tasks");
  const prevSpend = prevSubTable(tables, "spend_concentration");
  tables["spend_concentration"] = {
    tasks,
    total_cost_usd: roundTo(totalUsd, 4),
    input_tokens: inTok,
    output_tokens: outTok,
    cached_input: rsumInt(rows, "cached_input"),
    subagent_tokens: subTok,
    root_tokens: Math.max(0, totalTok - subTok),
    total_tokens: totalTok,
    tokens_per_task: tasks > 0 ? roundTo(totalTok / tasks, 1) : null,
    tokens_per_verified_edit:
      verifiedEdits > 0 ? roundTo(totalTok / verifiedEdits, 1) : null,
    mean_cost_usd: tasks > 0 ? roundTo(totalUsd / tasks, 4) : null,
    median_cost_usd: pickSnapshot(prevSpend, "median_cost_usd", hasSnapshot),
    p95_cost_usd: pickSnapshot(prevSpend, "p95_cost_usd", hasSnapshot),
    gini_coefficient: pickSnapshot(prevSpend, "gini_coefficient", hasSnapshot),
    top_10pct_spend_share: pickSnapshot(
      prevSpend,
      "top_10pct_spend_share",
      hasSnapshot,
    ),
    errored_spend_usd: roundTo(errUsd, 4),
    errored_spend_share: rate(errUsd, totalUsd),
    errored_tokens: errTok,
    errored_token_share: rate(errTok, totalTok),
  };
  tables["subagent_share"] = {
    subagent_cost_usd: roundTo(subUsd, 4),
    root_cost_usd: roundTo(Math.max(0.0, totalUsd - subUsd), 4),
    subagent_cost_share: rate(subUsd, totalUsd),
    subagent_tokens: subTok,
    subagent_token_share: rate(subTok, totalTok),
  };
  tables["service_tier_breakdown"] = overlayTh09Tiers(rows, totalUsd);
  const tok5m = rsumFloat(rows, "cache_creation_5m_tokens");
  const tok1h = rsumFloat(rows, "cache_creation_1h_tokens");
  tables["ttl_spend"] = {
    cache_creation_5m_tokens: roundTo(tok5m, 2),
    cache_creation_1h_tokens: roundTo(tok1h, 2),
    ttl_1h_share: rate(tok1h, tok5m + tok1h),
  };
}

export function overlayTh10(
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
): void {
  const rows = bucket.rollup_rows;
  const tasks = rsumInt(rows, "tasks");
  const editTasks = rsumInt(rows, "edited_source_tasks") || tasks;
  const bypassTasks = rsumInt(rows, "gate_bypass_tasks");
  const prevGd = prevSubTable(tables, "gate_and_diff_hygiene");
  tables["gate_and_diff_hygiene"] = {
    total_tasks: tasks,
    edit_tasks: editTasks,
    gate_bypasses: rsumInt(rows, "gate_bypasses"),
    gate_bypass_tasks: bypassTasks,
    gate_bypass_task_rate: rate(bypassTasks, tasks),
    post_edit_vcs_diff_rate: rate(
      rsumInt(rows, "post_edit_vcs_diff_tasks"),
      editTasks,
    ),
    with_diff_correction_rate: hasSnapshot
      ? (prevGd["with_diff_correction_rate"] ?? null)
      : null,
    without_diff_correction_rate: hasSnapshot
      ? (prevGd["without_diff_correction_rate"] ?? null)
      : null,
  };
}

export function overlayTh11(
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
): void {
  const rows = bucket.rollup_rows;
  const tasks = rsumInt(rows, "tasks");
  const envTasks = rsumInt(rows, "env_failure_tasks");
  const prevImp = prevSubTable(tables, "env_friction_impact");
  tables["env_friction_impact"] = {
    tasks_with_env_errors: envTasks,
    env_friction_rate: rate(envTasks, tasks),
    total_env_errors: rsumInt(rows, "env_failure_calls"),
    environment_friction_label_count: rsumInt(rows, "env_friction_next_tasks"),
    recovery_seconds_lost: hasSnapshot
      ? (prevImp["recovery_seconds_lost"] ?? null)
      : null,
  };
  if (!hasSnapshot && bucket.tool_calls.length === 0) {
    tables["env_error_breakdown"] = ENV_FAILURE_CATEGORIES.map((cat) => ({
      category: cat,
      count: null,
      rate_per_tool_call: null,
    }));
  }
}

export function overlayTh12(
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
): void {
  const rows = bucket.rollup_rows;
  const tasks = rsumInt(rows, "tasks");
  const labelled = rsumInt(rows, "labelled_tasks");
  const v2Labelled = rsumInt(rows, "v2_labelled_tasks");
  const unattr = bucket.project_bucket === "unattributed" ? tasks : 0;
  const prevCov = prevSubTable(tables, "labeler_v2_coverage");
  tables["labeler_v2_coverage"] = {
    total_tasks: tasks,
    labelled_tasks: labelled,
    labelled_rate: rate(labelled, tasks),
    v2_labelled_tasks: v2Labelled,
    v2_coverage_rate: rate(v2Labelled, tasks),
    question_version_coverage_rate: hasSnapshot
      ? (prevCov["question_version_coverage_rate"] ?? null)
      : null,
    friction_target_coverage_rate: hasSnapshot
      ? (prevCov["friction_target_coverage_rate"] ?? null)
      : null,
  };
  const corrN = rsumInt(rows, "corrected_next_tasks");
  const unclassN = rsumInt(rows, "unclassified_correction_tasks");
  const attr = prevSubTable(tables, "attribution_integrity");
  attr["unattributed_tasks"] = unattr;
  attr["unattributed_rate"] = rate(unattr, tasks);
  attr["corrected_next_tasks"] = corrN;
  attr["unclassified_correction_tasks"] = unclassN;
  attr["unclassified_correction_rate"] = rate(unclassN, corrN);
  tables["attribution_integrity"] = attr;
  if (bucket.sidecar_judges.length === 0) {
    const sjCalls = rsumInt(rows, "sidecar_judge_calls");
    const sjFires = rsumInt(rows, "sidecar_judge_fired");
    tables["sidecar_judges"] = {
      calls: sjCalls,
      total_seconds: roundTo(rsumFloat(rows, "sidecar_judge_seconds"), 2),
      total_cost_usd: roundTo(rsumFloat(rows, "sidecar_judge_cost_usd"), 4),
      fire_count: sjFires,
      fire_rate: rate(sjFires, sjCalls),
    };
  }
}
