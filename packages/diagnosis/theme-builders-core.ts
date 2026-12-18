/**
 * Shared models and bucket-level helpers for deterministic Stage 2 theme builders.
 *
 * Parity port of `src/agent_introspection/diagnosis/theme_builders_core.py`.
 */

import { ENV_FAILURE_CATEGORIES } from "../facts/project-buckets.ts";
import {
  asBool,
  asInt,
  asStr,
  num,
  parseIsoUtc,
  type RowRecord,
} from "./theme-builders-core-math";

export { ENV_FAILURE_CATEGORIES };
export * from "./theme-builders-core-math";

export const MAX_FLAGGED_EXAMPLES = 10;

const CODE_ELIGIBLE_CLASSES: ReadonlySet<string> = new Set([
  "code_repo",
  "config_tooling",
]);

const NON_ASSISTANT_FRICTION_TARGETS: ReadonlySet<string> = new Set([
  "environment_or_tooling",
  "external_or_user",
]);

export interface BucketData {
  readonly project_bucket: string;
  readonly bucket_class: string;
  readonly tier: string;
  readonly windows: RowRecord;
  readonly ae18_baseline: RowRecord;
  readonly regime_markers: readonly RowRecord[];
  readonly tasks: readonly RowRecord[];
  readonly tool_calls: readonly RowRecord[];
  readonly ast_snapshots: readonly RowRecord[];
  readonly fault_linkages: readonly RowRecord[];
  readonly fault_observation_cutoff: string | null;
  readonly fault_telemetry_available: boolean;
  readonly hook_events: readonly RowRecord[];
  readonly hook_executions: readonly RowRecord[];
  readonly instruction_loads: readonly RowRecord[];
  readonly error_clusters: readonly RowRecord[];
  readonly drift_status: RowRecord;
  readonly sidecar_judges: readonly RowRecord[];
  readonly safety_events: readonly RowRecord[];
  readonly safety_daily_rows: readonly RowRecord[];
  readonly safety_telemetry_available: boolean;
  readonly safety_daily_available: boolean;
  readonly safety_caveats: readonly RowRecord[];
  readonly safety_daily_caveats: readonly RowRecord[];
  readonly telemetry_audit: RowRecord;
  readonly daily_series: Readonly<Record<string, readonly RowRecord[]>>;
  readonly rollup_rows: readonly RowRecord[];
  readonly jev_slices: Readonly<Record<string, readonly RowRecord[]>>;
  readonly jev_candidates: Readonly<Record<string, readonly RowRecord[]>>;
  readonly extra_caveats: readonly (string | RowRecord)[];
}

export type BucketDataInput = Partial<BucketData> & {
  readonly project_bucket: string;
};

const DEFAULT_BUCKET_DATA: Omit<BucketData, "project_bucket"> = {
  bucket_class: "",
  tier: "",
  windows: {},
  ae18_baseline: {},
  regime_markers: [],
  tasks: [],
  tool_calls: [],
  ast_snapshots: [],
  fault_linkages: [],
  fault_observation_cutoff: null,
  fault_telemetry_available: true,
  hook_events: [],
  hook_executions: [],
  instruction_loads: [],
  error_clusters: [],
  drift_status: {},
  sidecar_judges: [],
  safety_events: [],
  safety_daily_rows: [],
  safety_telemetry_available: true,
  safety_daily_available: true,
  safety_caveats: [],
  safety_daily_caveats: [],
  telemetry_audit: {},
  daily_series: {},
  rollup_rows: [],
  jev_slices: {},
  jev_candidates: {},
  extra_caveats: [],
};

/** Create a fully populated `BucketData` with canonical defaults. */
export function createBucketData(input: BucketDataInput): BucketData {
  const merged: Record<string, unknown> = {
    ...DEFAULT_BUCKET_DATA,
    project_bucket: input.project_bucket,
  };
  for (const [key, val] of Object.entries(input)) {
    if (val !== undefined) {
      merged[key] = val;
    }
  }
  return merged as unknown as BucketData;
}

export function isNonCodeBucket(bucket: BucketData): boolean {
  return (
    bucket.tier.toUpperCase() === "C" ||
    !CODE_ELIGIBLE_CLASSES.has(bucket.bucket_class)
  );
}

export function isDelegatingTask(task: RowRecord): boolean {
  return asInt(task["delegations"]) > 0 || asBool(task["has_delegation"]);
}

export function subagentSpendUsd(task: RowRecord): number {
  if (asBool(task["is_subagent"])) {
    return Math.max(0.0, num(task["cost_usd"]));
  }
  return Math.max(0.0, num(task["subagent_cost_usd"]));
}

export function isAssistantCorrection(task: RowRecord): boolean {
  return (
    asBool(task["corrected_next"]) &&
    !NON_ASSISTANT_FRICTION_TARGETS.has(asStr(task["friction_target_next"], ""))
  );
}

export function resolveFaultCutoff(bucket: BucketData): string | null {
  const candidates = [
    bucket.fault_observation_cutoff,
    bucket.windows["fault_observation_cutoff"],
    bucket.windows["observation_cutoff"],
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

export function faultWindowComplete(
  row: RowRecord,
  cutoffEpoch: number | null,
  windowDays: number,
): boolean {
  const explicitKey = `window_${windowDays}d_complete`;
  if (row[explicitKey] !== null && row[explicitKey] !== undefined) {
    return asBool(row[explicitKey]);
  }
  const effectiveCutoff =
    cutoffEpoch !== null ? cutoffEpoch : parseIsoUtc(row["observation_cutoff"]);
  if (effectiveCutoff === null) return true;
  const commitEpoch = parseIsoUtc(row["commit_ts"] || row["ts"] || row["date"]);
  if (commitEpoch === null) return true;
  return commitEpoch + windowDays * 86_400 <= effectiveCutoff;
}

export function splitTelemetryCoverage(
  bucket: BucketData,
): [RowRecord[], RowRecord[]] {
  const measured: RowRecord[] = [];
  const uncovered: RowRecord[] = [];
  for (const row of bucket.fault_linkages) {
    const unmeasured =
      bucket.fault_telemetry_available && row["telemetry_covered"] === false;
    (unmeasured ? uncovered : measured).push(row);
  }
  return [measured, uncovered];
}
