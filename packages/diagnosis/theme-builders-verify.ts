/**
 * Deterministic Stage 2 theme builders for TH-01 (Verification & Testing)
 * and TH-02 (Instruction, Skill & Rule Effectiveness).
 *
 * Parity port of `_build_th01` and `_build_th02` from
 * `src/agent_introspection/diagnosis/theme_builders.py`.
 */

import { sanitizeText } from "./jev-actions";
import {
  MAX_FLAGGED_EXAMPLES,
  asBool,
  asInt,
  asStr,
  caveat,
  compareStrings,
  correctionKindRate,
  correctionRate,
  fmean,
  isNonCodeBucket,
  num,
  rate,
  roundTo,
  type BucketData,
  type MutableRow,
  type RowRecord,
  type ThemeBuilderResult,
} from "./theme-builders-core";

export function buildTh01(bucket: BucketData): ThemeBuilderResult {
  const rootTasks = bucket.tasks.filter((t) => !asBool(t["is_subagent"]));
  const editedTasks = rootTasks.filter((t) => asBool(t["edited_source_code"]));
  const depthTasks = editedTasks.length > 0 ? editedTasks : rootTasks;
  const byDepth = new Map<string, RowRecord[]>();
  for (const task of depthTasks) {
    const depth = asStr(task["verify_depth"], "") || "V_NONE";
    const list = byDepth.get(depth);
    if (list) list.push(task);
    else byDepth.set(depth, [task]);
  }
  const offsetRows = [...byDepth.entries()]
    .sort((a, b) => compareStrings(a[0], b[0]))
    .map(([depth, rows]) => ({
      verify_depth: depth,
      tasks: rows.length,
      verified_after_last_edit_rate: rate(
        rows.filter((r) => asBool(r["verified_after_last_edit"])).length,
        rows.length,
      ),
      errored_rate: rate(
        rows.filter((r) => asBool(r["errored"])).length,
        rows.length,
      ),
      abandoned_red_verify_count: rows.reduce(
        (s, r) => s + asInt(r["abandoned_red_verify"]),
        0,
      ),
      correction_rate: correctionRate(rows),
    }));
  const flakes = rootTasks.reduce(
    (s, t) => s + asInt(t["zero_edit_verify_flakes"]),
    0,
  );
  const abandoned = rootTasks.reduce(
    (s, t) => s + asInt(t["abandoned_red_verify"]),
    0,
  );
  const testAst = bucket.ast_snapshots.filter((s) => asBool(s["is_test_file"]));
  const ratios = testAst
    .filter(
      (s) =>
        s["mock_to_assertion_ratio"] !== null &&
        s["mock_to_assertion_ratio"] !== undefined,
    )
    .map((s) => num(s["mock_to_assertion_ratio"]));
  const caveats: Record<string, unknown>[] = [];
  if (testAst.length === 0 && !isNonCodeBucket(bucket)) {
    caveats.push(
      caveat(
        "missing_ae15_test_ast",
        "No AE-15 test-file AST snapshots supplied.",
      ),
    );
  }
  const zeroAssertionTotal = testAst.reduce((s, snap) => {
    if (
      snap["zero_assertion_tests"] !== null &&
      snap["zero_assertion_tests"] !== undefined
    ) {
      return s + asInt(snap["zero_assertion_tests"]);
    }
    const assertCount = Object.hasOwn(snap, "assertion_count")
      ? asInt(snap["assertion_count"], 1)
      : 1;
    return s + (assertCount === 0 ? 1 : 0);
  }, 0);
  const verifiedEdited = editedTasks.filter((t) =>
    asBool(t["verified_after_last_edit"]),
  ).length;
  const tables: MutableRow = {
    verify_depth_offset: offsetRows,
    flakes_and_abandoned: {
      total_tasks: rootTasks.length,
      edited_source_tasks: editedTasks.length,
      verified_tasks: verifiedEdited,
      verified_edit_rate: rate(verifiedEdited, editedTasks.length),
      zero_edit_verify_flakes: flakes,
      abandoned_red_verify_count: abandoned,
      abandoned_red_verify_rate: rate(abandoned, rootTasks.length),
      gate_bypasses: rootTasks.reduce(
        (s, t) => s + asInt(t["gate_bypasses"]),
        0,
      ),
    },
    test_ast_quality: {
      test_files_analyzed: testAst.length,
      avg_mock_to_assertion_ratio:
        ratios.length > 0 ? roundTo(fmean(ratios), 4) : null,
      zero_assertion_tests: zeroAssertionTotal,
      in_test_control_flow_count: testAst.reduce(
        (s, snap) => s + asInt(snap["control_flow_count"]),
        0,
      ),
      sleep_wait_markers: testAst.reduce(
        (s, snap) => s + asInt(snap["sleep_wait_markers"]),
        0,
      ),
    },
  };
  const flagged = rootTasks
    .filter(
      (t) =>
        asBool(t["abandoned_red_verify"]) ||
        asInt(t["zero_edit_verify_flakes"]) > 0,
    )
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .map((t) => ({
      task_id: asStr(t["task_id"], ""),
      verify_depth: asStr(t["verify_depth"], "V_NONE"),
      abandoned_red_verify: asInt(t["abandoned_red_verify"]),
      zero_edit_verify_flakes: asInt(t["zero_edit_verify_flakes"]),
    }));
  return [tables, flagged, caveats];
}

function th02InstructionLoadsTable(
  bucket: BucketData,
  rootTasks: readonly RowRecord[],
): MutableRow {
  const byKind = new Map<string, { loads: number; contextChars: number }>();
  const topTargets: {
    load_kind: string;
    target_name: string;
    loads: number;
    context_chars: number;
  }[] = [];
  for (const row of bucket.instruction_loads) {
    const kind = asStr(row["load_kind"], "") || "unknown";
    const loads = asInt(row["loads"], 1);
    const chars = asInt(row["context_chars"]);
    const acc = byKind.get(kind);
    if (acc) {
      acc.loads += loads;
      acc.contextChars += chars;
    } else {
      byKind.set(kind, { loads, contextChars: chars });
    }
    topTargets.push({
      load_kind: kind,
      target_name: sanitizeText(asStr(row["target_name"], "")),
      loads,
      context_chars: chars,
    });
  }
  topTargets.sort(
    (a, b) => b.loads - a.loads || compareStrings(a.target_name, b.target_name),
  );
  const loadsByKind = [...byKind.entries()]
    .sort((a, b) => b[1].loads - a[1].loads || compareStrings(a[0], b[0]))
    .map(([k, v]) => ({
      load_kind: k,
      loads: v.loads,
      context_chars: v.contextChars,
    }));
  return {
    instruction_load_calls: rootTasks.reduce(
      (s, t) => s + asInt(t["instruction_load_calls"]),
      0,
    ),
    loads_by_kind: loadsByKind,
    top_targets: topTargets.slice(0, 15),
  };
}

export function buildTh02(bucket: BucketData): ThemeBuilderResult {
  const rootTasks = bucket.tasks.filter((t) => !asBool(t["is_subagent"]));
  const base = bucket.ae18_baseline;
  const compact = rootTasks.filter((t) => asInt(t["compaction_count"]) > 0);
  const nonCompact = rootTasks.filter(
    (t) => asInt(t["compaction_count"]) === 0,
  );
  const evaluated = rootTasks.filter(
    (t) => t["corrected_next"] !== null && t["corrected_next"] !== undefined,
  );
  const ignoredAll = evaluated.filter(
    (t) => asStr(t["correction_kind_next"], "") === "ignored_instruction",
  ).length;
  const missedAll = evaluated.filter(
    (t) => asStr(t["correction_kind_next"], "") === "missed_context",
  ).length;
  const caveats: Record<string, unknown>[] = [];
  if (Object.keys(base).length === 0) {
    caveats.push(
      caveat(
        "missing_ae18_baseline",
        "AE-18 governance baseline snapshot not supplied.",
      ),
    );
  }
  const tables: MutableRow = {
    governance_footprint: {
      has_agents_md: asBool(base["has_agents_md"]),
      has_claude_md: asBool(base["has_claude_md"]),
      skills_count: asInt(base["skills_count"]),
      total_instruction_bytes: asInt(base["total_instruction_bytes"]),
      pre_commit_present: asBool(base["pre_commit_present"]),
      ci_present: asBool(base["ci_present"]),
    },
    post_compaction_drift: {
      compacted_tasks: compact.length,
      non_compacted_tasks: nonCompact.length,
      compacted_ignored_instruction_rate: correctionKindRate(
        compact,
        "ignored_instruction",
      ),
      non_compacted_ignored_instruction_rate: correctionKindRate(
        nonCompact,
        "ignored_instruction",
      ),
      compacted_avg_failed_tools: rate(
        compact.reduce((s, t) => s + asInt(t["failed_tool_calls"]), 0),
        compact.length,
      ),
      non_compacted_avg_failed_tools: rate(
        nonCompact.reduce((s, t) => s + asInt(t["failed_tool_calls"]), 0),
        nonCompact.length,
      ),
    },
    instruction_compliance: {
      evaluated_tasks: evaluated.length,
      ignored_instruction_count: ignoredAll,
      ignored_instruction_rate: rate(ignoredAll, evaluated.length),
      missed_context_count: missedAll,
      missed_context_rate: rate(missedAll, evaluated.length),
    },
    instruction_loads: th02InstructionLoadsTable(bucket, rootTasks),
  };
  const flagged = rootTasks
    .filter((t) => {
      const kind = asStr(t["correction_kind_next"], "");
      return kind === "ignored_instruction" || kind === "missed_context";
    })
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .map((t) => ({
      task_id: asStr(t["task_id"], ""),
      correction_kind_next: asStr(t["correction_kind_next"], ""),
      compaction_count: asInt(t["compaction_count"]),
    }));
  return [tables, flagged, caveats];
}
