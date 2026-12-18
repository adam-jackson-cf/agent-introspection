/**
 * Metric specification constants and types for univariate and control-chart drift analysis.
 *
 * Parity port of the spec tables from `src/agent_introspection/diagnosis/drift.py`.
 */

import {
  type CusumResult,
  type EwmaResult,
  type MixAdjustedMedianResult,
  type MixAdjustedRateResult,
  type RateComparisonResult,
} from "../core/stats";
import { type SqlRow, compareCodePoint } from "./sql";

export type DriftSectionName =
  | "operational"
  | "thinking_depth"
  | "epistemic_thoroughness"
  | "proactiveness"
  | "outcome_fidelity";

export type AdverseDirection = "up" | "down";

export const DRIFT_RATE_SPECS: readonly (readonly [
  DriftSectionName,
  string,
  string,
  string,
  AdverseDirection,
])[] = [
  ["operational", "cache_cliff_rate", "cache_cliff_n", "tasks", "up"],
  [
    "epistemic_thoroughness",
    "blind_edit_rate",
    "blind_edit_n",
    "edited_den",
    "up",
  ],
  [
    "proactiveness",
    "verified_after_edit_rate",
    "verified_after_edit_n",
    "edited_den",
    "down",
  ],
  [
    "proactiveness",
    "green_at_stop_rate",
    "green_at_stop_n",
    "green_at_stop_den",
    "down",
  ],
  [
    "proactiveness",
    "continue_tax_rate",
    "continue_tax_n",
    "continue_tax_den",
    "up",
  ],
  ["proactiveness", "ask_user_rate", "ask_user_n", "tasks", "up"],
  [
    "proactiveness",
    "incomplete_correction_rate",
    "incomplete_correction_n",
    "corrected_den",
    "up",
  ],
  [
    "proactiveness",
    "proactive_gap_rate",
    "proactive_gap_n",
    "proactive_gap_den",
    "up",
  ],
  ["outcome_fidelity", "corrected_rate", "corrected_n", "corrected_den", "up"],
  [
    "outcome_fidelity",
    "frustrated_rate",
    "frustrated_n",
    "frustrated_den",
    "up",
  ],
  ["outcome_fidelity", "loop_rate", "loop_n", "tasks", "up"],
];

export const DRIFT_MEDIAN_SPECS: readonly (readonly [
  DriftSectionName,
  string,
  string,
  string,
])[] = [
  ["operational", "min_cache_rate_p50", "min_cache_rate_p50", "tasks"],
  [
    "thinking_depth",
    "reasoning_per_step_p50",
    "reasoning_per_step_p50",
    "tasks",
  ],
  ["thinking_depth", "reasoning_share_p50", "reasoning_share_p50", "tasks"],
  ["thinking_depth", "model_steps_p50", "model_steps_p50", "tasks"],
  [
    "epistemic_thoroughness",
    "read_edit_ratio_p50",
    "read_edit_ratio_p50",
    "edited_den",
  ],
  [
    "epistemic_thoroughness",
    "reads_before_edit_p50",
    "reads_before_edit_p50",
    "edited_den",
  ],
];

export const DAILY_CONTROL_SPECS: readonly (readonly [
  string,
  "tasks" | "calls",
  AdverseDirection,
])[] = [
  ["corrected_rate", "tasks", "up"],
  ["reasoning_per_step_p50", "tasks", "down"],
  ["read_edit_ratio_p50", "tasks", "down"],
  ["verified_after_edit_rate", "tasks", "down"],
  ["ttft_p50", "calls", "up"],
  ["output_rate", "calls", "down"],
];

export const SIGNIFICANT_WATCH_METRICS = new Set<string>([
  "corrected_rate",
  "frustrated_rate",
  "verified_after_edit_rate",
  "blind_edit_rate",
  "cache_cliff_rate",
  "proactive_gap_rate",
]);

export interface ScalarDelta {
  readonly recent: number | null;
  readonly baseline: number | null;
  readonly delta: number | null;
  readonly pct_change: number | null;
}

export type DriftRateMetric = RateComparisonResult & {
  readonly mix_adjusted: MixAdjustedRateResult;
};

export type DriftMetricValue =
  | ScalarDelta
  | RateComparisonResult
  | DriftRateMetric
  | MixAdjustedMedianResult;

export type DriftMetricsSections = Record<
  DriftSectionName,
  Record<string, DriftMetricValue>
>;

export interface DriftControlChart {
  readonly baseline_mean: number | null;
  readonly baseline_std: number | null;
  readonly baseline_days: number;
  readonly recent_days: number;
  readonly cusum: CusumResult;
  readonly ewma: EwmaResult;
}

export type DriftSignal = Record<string, unknown>;

export interface DriftHits {
  readonly pca: DriftSignal[];
  readonly cusum: DriftSignal[];
  readonly ewma: DriftSignal[];
  readonly watch: DriftSignal[];
}

export type WindowRowMap = Record<string, SqlRow>;
export type TaskTypeWindowMap = Map<string, WindowRowMap>;
export type CohortKey = readonly [string, string, string];

export interface DriftIndex {
  readonly cohortKeys: Map<string, CohortKey>;
  readonly cohorts: Map<string, TaskTypeWindowMap>;
  readonly callsByCohort: Map<string, WindowRowMap>;
  readonly dailyTasks: Map<string, SqlRow[]>;
  readonly dailyCalls: Map<string, SqlRow[]>;
}

export interface DriftEntry {
  readonly model: string;
  readonly harness: string;
  readonly effort?: string;
  readonly status: string;
  readonly triggered_signals: DriftSignal[];
  readonly sample_counts: {
    readonly baseline_tasks: number;
    readonly recent_tasks: number;
    readonly baseline_calls: number;
    readonly recent_calls: number;
  };
  readonly metrics: DriftMetricsSections;
  readonly control_charts: Record<string, DriftControlChart>;
}

export function cohortKeyId(key: CohortKey): string {
  return `${key[0]}\u0000${key[1]}\u0000${key[2]}`;
}

export function compareCohortKeys(a: CohortKey, b: CohortKey): number {
  return (
    compareCodePoint(a[0], b[0]) ||
    compareCodePoint(a[1], b[1]) ||
    compareCodePoint(a[2], b[2])
  );
}
