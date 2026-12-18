/**
 * Stage 2 theme registry (TH-01..TH-13), packet contracts, and bucket
 * coercion helpers.
 *
 * Parity port of registry and model definitions in
 * `src/agent_introspection/diagnosis/themes.py`.
 */

import {
  DEFAULT_PRIOR_DAYS as DEFAULT_BASELINE_DAYS,
  DEFAULT_RECENT_DAYS,
  PRIORITY_ROUTES,
  type TrendDailyPoint,
} from "../core/trends";
import { bucketClassFor } from "../facts/project-buckets";
import {
  asStr,
  createBucketData,
  type BucketData,
  type BucketDataInput,
  type MutableRow,
  type RowRecord,
} from "./theme-builders-core";

export const THEME_PACKET_SCHEMA_VERSION = "1.0";
export const TREND_PRIORITY_ROUTES: Readonly<Record<string, string>> =
  PRIORITY_ROUTES;

const TIER_BY_CLASS: Readonly<Record<string, string>> = {
  code_repo: "A",
  config_tooling: "B",
  docs_planning: "C",
};

export interface ThemeSpec {
  readonly theme_id: string;
  readonly title: string;
  readonly primary_anchors: readonly string[];
  readonly supporting_anchors: readonly string[];
  readonly primary_metric: string;
  readonly lower_is_better: boolean;
  readonly requires_code_repo: boolean;
  readonly optional_jev_actions: readonly string[];
  readonly weight_kind: "counts" | "continuous";
}

export const THEME_REGISTRY: Readonly<Record<string, ThemeSpec>> = {
  "TH-01": {
    theme_id: "TH-01",
    title: "Verification & Testing Effectiveness",
    primary_anchors: ["AE-04", "AE-15", "AE-16", "AE-18"],
    supporting_anchors: ["AE-03", "AE-05", "AE-11"],
    primary_metric: "abandoned_red_verify_rate",
    lower_is_better: true,
    requires_code_repo: true,
    optional_jev_actions: ["test_assertion_weakened"],
    weight_kind: "counts",
  },
  "TH-02": {
    theme_id: "TH-02",
    title: "Instruction, Skill & Rule Effectiveness",
    primary_anchors: ["AE-06", "AE-07", "AE-18"],
    supporting_anchors: ["AE-01", "AE-03", "AE-08", "AE-12"],
    primary_metric: "ignored_instruction_rate",
    lower_is_better: true,
    requires_code_repo: false,
    optional_jev_actions: ["rule_mechanizable"],
    weight_kind: "counts",
  },
  "TH-03": {
    theme_id: "TH-03",
    title: "Tooling, Command & MCP Reliability",
    primary_anchors: ["AE-01"],
    supporting_anchors: ["AE-03", "AE-08", "AE-11", "AE-13"],
    primary_metric: "tool_failure_rate",
    lower_is_better: true,
    requires_code_repo: false,
    optional_jev_actions: [],
    weight_kind: "counts",
  },
  "TH-04": {
    theme_id: "TH-04",
    title: "Model, Effort & Harness Reliability",
    primary_anchors: ["AE-09", "AE-02", "AE-07"],
    supporting_anchors: ["AE-01", "AE-03", "AE-15", "AE-16", "AE-17"],
    primary_metric: "errored_task_rate",
    lower_is_better: true,
    requires_code_repo: false,
    optional_jev_actions: [],
    weight_kind: "counts",
  },
  "TH-05": {
    theme_id: "TH-05",
    title: "Context, Caching & Compaction Dynamics",
    primary_anchors: ["AE-08", "AE-07"],
    supporting_anchors: ["AE-01", "AE-06", "AE-09"],
    primary_metric: "cache_cliff_rate",
    lower_is_better: true,
    requires_code_repo: false,
    optional_jev_actions: [],
    weight_kind: "counts",
  },
  "TH-06": {
    theme_id: "TH-06",
    title: "Multi-Agent Orchestration & Delegation",
    primary_anchors: ["AE-09", "AE-10"],
    supporting_anchors: ["AE-01", "AE-08", "AE-14"],
    primary_metric: "delegated_error_rate",
    lower_is_better: true,
    requires_code_repo: false,
    optional_jev_actions: [],
    weight_kind: "counts",
  },
  "TH-07": {
    theme_id: "TH-07",
    title: "User Interaction, Friction & Handoff",
    primary_anchors: ["AE-03", "AE-14"],
    supporting_anchors: ["AE-09", "AE-11", "AE-13"],
    primary_metric: "assistant_correction_rate",
    lower_is_better: true,
    requires_code_repo: false,
    optional_jev_actions: [],
    weight_kind: "counts",
  },
  "TH-08": {
    theme_id: "TH-08",
    title: "Codebase Health & Structural Drift",
    primary_anchors: ["AE-15", "AE-16", "AE-10", "AE-18"],
    supporting_anchors: ["AE-01", "AE-03", "AE-05", "AE-11"],
    primary_metric: "fault_linked_7d_rate",
    lower_is_better: true,
    requires_code_repo: true,
    optional_jev_actions: ["comment_value"],
    weight_kind: "counts",
  },
  "TH-09": {
    theme_id: "TH-09",
    title: "Cost, Spend & Billing Optimization",
    primary_anchors: ["AE-09", "AE-08"],
    supporting_anchors: ["AE-04", "AE-14", "AE-17"],
    primary_metric: "errored_spend_share",
    lower_is_better: true,
    requires_code_repo: false,
    optional_jev_actions: [],
    weight_kind: "continuous",
  },
  "TH-10": {
    theme_id: "TH-10",
    title: "Guardrails, Hooks & Pre-Commit ROI",
    primary_anchors: ["AE-12", "AE-11", "AE-18"],
    supporting_anchors: ["AE-01", "AE-03", "AE-17"],
    primary_metric: "gate_bypass_rate",
    lower_is_better: true,
    requires_code_repo: true,
    optional_jev_actions: [],
    weight_kind: "counts",
  },
  "TH-11": {
    theme_id: "TH-11",
    title: "Environment, Sandbox & Infrastructure Friction",
    primary_anchors: ["AE-13", "AE-05"],
    supporting_anchors: ["AE-01", "AE-03", "AE-17"],
    primary_metric: "env_friction_rate",
    lower_is_better: true,
    requires_code_repo: false,
    optional_jev_actions: [],
    weight_kind: "counts",
  },
  "TH-12": {
    theme_id: "TH-12",
    title: "Telemetry Integrity & Sidecar Judge ROI",
    primary_anchors: ["AE-17"],
    supporting_anchors: ["AE-03", "AE-09", "AE-12"],
    primary_metric: "unattributed_rate",
    lower_is_better: true,
    requires_code_repo: false,
    optional_jev_actions: [],
    weight_kind: "counts",
  },
  "TH-13": {
    theme_id: "TH-13",
    title: "Session Safety & Data Exposure",
    primary_anchors: ["AE-20"],
    supporting_anchors: ["AE-01", "AE-03", "AE-06", "AE-09", "AE-12"],
    primary_metric: "safety_guard_rate",
    lower_is_better: true,
    requires_code_repo: false,
    optional_jev_actions: [],
    weight_kind: "counts",
  },
};

export interface TrendGateOptions {
  readonly lowerIsBetter?: boolean | undefined;
  readonly regimeMarkers?: readonly RowRecord[] | undefined;
  readonly recentDays?: number | undefined;
  readonly baselineDays?: number | undefined;
}

export type TrendGateFn = (
  dailyPoints: readonly TrendDailyPoint[],
  options?: TrendGateOptions,
) => MutableRow;

export type JevSliceRunner = (
  actionId: string,
  candidates: readonly RowRecord[],
) => RowRecord;

export interface ThemePacket {
  schema_version: string;
  theme_id: string;
  title: string;
  project_bucket: string;
  bucket_class: string;
  tier: string;
  windows: MutableRow;
  ae18_baseline: MutableRow;
  ae19_gate: MutableRow;
  deterministic_tables: MutableRow;
  jev_slices: MutableRow[];
  flagged_examples: MutableRow[];
  data_caveats: MutableRow[];
}

function asRowRecord(val: unknown): RowRecord {
  return val !== null && typeof val === "object" && !Array.isArray(val)
    ? (val as RowRecord)
    : {};
}

function asRowList(val: unknown): readonly RowRecord[] {
  return Array.isArray(val) ? (val as readonly RowRecord[]) : [];
}

function asRowMap(
  val: unknown,
): Readonly<Record<string, readonly RowRecord[]>> {
  return val !== null && typeof val === "object" && !Array.isArray(val)
    ? (val as Readonly<Record<string, readonly RowRecord[]>>)
    : {};
}

function resolveCutoffString(raw: RowRecord): string | null {
  const candidate =
    raw["fault_observation_cutoff"] || raw["observation_cutoff"];
  if (typeof candidate === "string") {
    const trimmed = candidate.trim();
    return trimmed || null;
  }
  return null;
}

/** Coerce a `BucketData`, `BucketDataInput`, or plain record into canonical `BucketData`. */
export function coerceBucket(raw: BucketDataInput | RowRecord): BucketData {
  const rec = raw as RowRecord;
  const projectBucket = asStr(rec["project_bucket"]);
  const rawClass = asStr(rec["bucket_class"], "");
  const rawTier = asStr(rec["tier"], "");
  const bclass = rawClass || bucketClassFor(projectBucket);
  const tier =
    rawTier ||
    (Object.hasOwn(TIER_BY_CLASS, bclass)
      ? TIER_BY_CLASS[bclass]!
      : "excluded");
  return createBucketData({
    project_bucket: projectBucket,
    bucket_class: bclass,
    tier,
    windows: asRowRecord(rec["windows"]),
    ae18_baseline: asRowRecord(rec["ae18_baseline"]),
    regime_markers: asRowList(rec["regime_markers"]),
    tasks: asRowList(rec["tasks"]),
    tool_calls: asRowList(rec["tool_calls"]),
    ast_snapshots: asRowList(rec["ast_snapshots"]),
    fault_linkages: asRowList(rec["fault_linkages"]),
    fault_observation_cutoff: resolveCutoffString(rec),
    fault_telemetry_available: rec["fault_telemetry_available"] !== false,
    hook_events: asRowList(rec["hook_events"]),
    hook_executions: asRowList(rec["hook_executions"]),
    instruction_loads: asRowList(rec["instruction_loads"]),
    error_clusters: asRowList(rec["error_clusters"]),
    drift_status: asRowRecord(rec["drift_status"]),
    sidecar_judges: asRowList(rec["sidecar_judges"]),
    safety_events: asRowList(rec["safety_events"]),
    safety_daily_rows: asRowList(rec["safety_daily_rows"]),
    safety_telemetry_available: rec["safety_telemetry_available"] !== false,
    safety_daily_available: rec["safety_daily_available"] !== false,
    safety_caveats: asRowList(rec["safety_caveats"]),
    safety_daily_caveats: asRowList(rec["safety_daily_caveats"]),
    telemetry_audit: asRowRecord(rec["telemetry_audit"]),
    daily_series: asRowMap(rec["daily_series"]),
    rollup_rows: asRowList(rec["rollup_rows"]),
    jev_slices: asRowMap(rec["jev_slices"]),
    jev_candidates: asRowMap(rec["jev_candidates"]),
    extra_caveats: Array.isArray(rec["extra_caveats"])
      ? (rec["extra_caveats"] as readonly (string | RowRecord)[])
      : [],
  });
}

export { DEFAULT_BASELINE_DAYS, DEFAULT_RECENT_DAYS };
