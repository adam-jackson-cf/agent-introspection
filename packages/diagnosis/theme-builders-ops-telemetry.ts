/**
 * Deterministic Stage 2 theme builder for TH-12 (Telemetry Integrity & Sidecar Judge ROI).
 *
 * Parity port of `_build_th12` and helpers from
 * `src/agent_introspection/diagnosis/theme_builders_ops.py`.
 */

import { sanitizeText } from "./jev-actions";
import {
  MAX_FLAGGED_EXAMPLES,
  asBool,
  asInt,
  asStr,
  caveat,
  num,
  optInt,
  rate,
  roundTo,
  type BucketData,
  type MutableRow,
  type RowRecord,
  type ThemeBuilderResult,
} from "./theme-builders-core";

const UNCLASSIFIED_CORR_KINDS: ReadonlySet<string> = new Set([
  "",
  "none",
  "unclassified_correction",
]);

function resolveV2Labelled(
  audit: RowRecord,
  tasks: readonly RowRecord[],
): number | null {
  if (
    audit["v2_labelled_tasks"] !== null &&
    audit["v2_labelled_tasks"] !== undefined
  ) {
    return asInt(audit["v2_labelled_tasks"]);
  }
  if (
    tasks.some(
      (t) =>
        t["classifier_version"] !== null &&
        t["classifier_version"] !== undefined,
    )
  ) {
    return tasks.filter((t) => asInt(t["classifier_version"]) >= 2).length;
  }
  return null;
}

function attributionIntegrityTable(
  audit: RowRecord,
  unattr: number,
  totalTasks: number,
  unclassifiedCorrections: number,
  correctedNextTasks: number,
): MutableRow {
  return {
    unattributed_tasks: unattr,
    unattributed_rate: rate(unattr, totalTasks),
    corrected_next_tasks: correctedNextTasks,
    unclassified_correction_tasks: unclassifiedCorrections,
    unclassified_correction_rate: rate(
      unclassifiedCorrections,
      correctedNextTasks,
    ),
    host_name_fill_rate: audit["host_name_fill_rate"] ?? null,
    hook_sessions: optInt(audit["hook_sessions"]),
    otel_sessions: optInt(audit["otel_sessions"]),
    hook_otel_matched_sessions: optInt(audit["hook_otel_matched_sessions"]),
    hook_otel_parity_rate: audit["hook_otel_parity_rate"] ?? null,
    output_length_null_rate: audit["output_length_null_rate"] ?? null,
    output_length_truncation_rate:
      audit["output_length_truncation_rate"] ?? null,
  };
}

function judgeFireCount(j: RowRecord): number {
  return Object.hasOwn(j, "fire_count")
    ? asInt(j["fire_count"])
    : asBool(j["fired"])
      ? 1
      : 0;
}

function th12SidecarTable(
  judges: readonly RowRecord[],
  tasks: readonly RowRecord[],
  audit: RowRecord,
): MutableRow {
  let sjCalls: number;
  let sjSecs: number;
  let sjUsd: number;
  let sjFires: number;
  if (judges.length > 0) {
    sjCalls = judges.reduce(
      (s, j) => s + asInt(Object.hasOwn(j, "calls") ? j["calls"] : 1),
      0,
    );
    sjSecs = judges.reduce(
      (s, j) =>
        s +
        num(Object.hasOwn(j, "seconds") ? j["seconds"] : j["duration_seconds"]),
      0,
    );
    sjUsd = judges.reduce((s, j) => s + num(j["cost_usd"]), 0);
    sjFires = judges.reduce((s, j) => s + judgeFireCount(j), 0);
  } else {
    sjCalls = tasks.reduce((s, t) => s + asInt(t["sidecar_judge_calls"]), 0);
    sjSecs = tasks.reduce((s, t) => s + num(t["sidecar_judge_seconds"]), 0);
    sjUsd = tasks.reduce((s, t) => s + num(t["sidecar_judge_cost_usd"]), 0);
    sjFires = asInt(
      Object.hasOwn(audit, "sidecar_judge_fires")
        ? audit["sidecar_judge_fires"]
        : 0,
    );
  }
  return {
    calls: sjCalls,
    total_seconds: roundTo(sjSecs, 2),
    total_cost_usd: roundTo(sjUsd, 4),
    fire_count: sjFires,
    fire_rate: rate(sjFires, sjCalls),
  };
}

function isUnclassifiedCorrectionTask(t: RowRecord): boolean {
  if (asBool(t["is_subagent"])) return false;
  if (asBool(t["unclassified_correction_next"])) return true;
  return (
    asBool(t["corrected_next"]) &&
    UNCLASSIFIED_CORR_KINDS.has(asStr(t["correction_kind_next"], ""))
  );
}

function auditIntOr(audit: RowRecord, key: string, fallback: number): number {
  return asInt(Object.hasOwn(audit, key) ? audit[key] : fallback);
}

function optionalRate(value: unknown, total: number): number | null {
  return value !== null && value !== undefined
    ? rate(asInt(value), total)
    : null;
}

export function buildTh12(bucket: BucketData): ThemeBuilderResult {
  const audit = bucket.telemetry_audit;
  const totalTasks = auditIntOr(audit, "total_tasks", bucket.tasks.length);
  const labelled = auditIntOr(
    audit,
    "labelled_tasks",
    bucket.tasks.filter((t) => asBool(t["labelled"])).length,
  );
  const v2Labelled = resolveV2Labelled(audit, bucket.tasks);
  const unattr = auditIntOr(
    audit,
    "unattributed_tasks",
    bucket.tasks.filter(
      (t) => asStr(t["project_bucket"], "") === "unattributed",
    ).length,
  );
  const correctedNextTasks = bucket.tasks.filter(
    (t) => !asBool(t["is_subagent"]) && asBool(t["corrected_next"]),
  ).length;
  const unclassifiedCorrections = bucket.tasks.filter((t) =>
    isUnclassifiedCorrectionTask(t),
  ).length;
  const tables: MutableRow = {
    labeler_v2_coverage: {
      total_tasks: totalTasks,
      labelled_tasks: labelled,
      labelled_rate: rate(labelled, totalTasks),
      v2_labelled_tasks: v2Labelled,
      v2_coverage_rate:
        v2Labelled !== null ? rate(v2Labelled, totalTasks) : null,
      question_version_coverage_rate: optionalRate(
        audit["question_version_tasks"],
        totalTasks,
      ),
      friction_target_coverage_rate: optionalRate(
        audit["friction_target_tasks"],
        totalTasks,
      ),
    },
    attribution_integrity: attributionIntegrityTable(
      audit,
      unattr,
      totalTasks,
      unclassifiedCorrections,
      correctedNextTasks,
    ),
    sidecar_judges: th12SidecarTable(
      bucket.sidecar_judges,
      bucket.tasks,
      audit,
    ),
  };
  const caveats: Record<string, unknown>[] = [];
  if (v2Labelled === null && totalTasks > 0) {
    caveats.push(
      caveat(
        "missing_classifier_provenance",
        "Classifier version provenance was unavailable; v2 labeler coverage is unknown.",
      ),
    );
  }
  const flagged = bucket.sidecar_judges
    .filter(
      (j) =>
        asInt(Object.hasOwn(j, "calls") ? j["calls"] : 1) > 0 &&
        judgeFireCount(j) === 0,
    )
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .map((j) => ({
      judge_name: sanitizeText(asStr(j["judge_name"], "unknown")),
      calls: asInt(Object.hasOwn(j, "calls") ? j["calls"] : 1),
      cost_usd: roundTo(num(j["cost_usd"]), 4),
      fire_count: judgeFireCount(j),
    }));
  return [tables, flagged, caveats];
}
