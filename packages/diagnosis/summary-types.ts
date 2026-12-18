/**
 * Output payload types for `diagnose summary`.
 */

export interface SummaryOverview {
  readonly tasks: number;
  readonly sessions: number;
  readonly structural_clean_tasks: number;
  readonly clean_interactive_tasks: number;
  readonly labelled_tasks: number;
  readonly labelled_share_pct: number | null;
  readonly corrected_pct: number | null;
  readonly assistant_correction_pct: number | null;
  readonly frustrated_pct: number | null;
  readonly proactive_gap_pct: number | null;
  readonly edited_source_tasks: number;
  readonly verified_edit_pct: number | null;
  readonly unverified_edit_pct: number | null;
  readonly abandoned_red_verify_tasks: number;
  readonly ended_on_failed_tool_tasks: number;
  readonly tool_calls: number;
  readonly explicit_outcome_calls: number;
  readonly failed_tool_calls: number;
  readonly tool_failure_rate_pct: number | null;
  readonly cache_cliff_pct: number | null;
  readonly errored_tasks: number;
  readonly interrupted_tasks: number;
  readonly interrupted_pct: number | null;
  readonly steered_tasks: number;
  readonly steered_pct: number | null;
  readonly assistant_friction_tasks: number;
  readonly environment_friction_tasks: number;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly total_tokens: number;
  readonly subagent_tokens: number;
  readonly cost_usd: number;
  readonly subagent_cost_usd: number;
  readonly total_duration_s: number;
  readonly failure_recovery_s: number;
  readonly failure_recovery_share_pct: number | null;
}

export interface SummaryBucketTrend {
  readonly project_bucket: string;
  readonly bucket_class: string;
  readonly trend_state: string;
  readonly priority_route: string;
  readonly active_days: number;
  readonly total_tasks: number;
  readonly recent_failure_rate: number | null;
  readonly prior_failure_rate: number | null;
  readonly rate_ratio: number | null;
}

export interface SummaryHarnessRow {
  readonly harness: string;
  readonly tasks: number;
  readonly sessions: number;
  readonly edited_source_tasks: number;
  readonly verified_edit_pct: number | null;
  readonly tool_failure_rate_pct: number | null;
  readonly corrected_pct: number | null;
  readonly assistant_correction_pct: number | null;
  readonly total_tokens: number;
  readonly subagent_tokens: number;
  readonly cost_usd: number;
  readonly total_duration_s: number;
  readonly failure_recovery_s: number;
}

export interface SummaryBucketRow {
  readonly project_bucket: string;
  readonly bucket_class: string;
  readonly tasks: number;
  readonly sessions: number;
  readonly edited_source_tasks: number;
  readonly verified_edit_pct: number | null;
  readonly tool_failure_rate_pct: number | null;
  readonly corrected_pct: number | null;
  readonly assistant_correction_pct: number | null;
  readonly frustrated_pct: number | null;
  readonly total_tokens: number;
  readonly subagent_tokens: number;
  readonly cost_usd: number;
  readonly total_duration_s: number;
  readonly failure_recovery_s: number;
  readonly trend_state: string;
  readonly priority_route: string;
  readonly rate_ratio: number | null;
}

export interface SummaryCostDragRow {
  readonly project_bucket: string;
  readonly tasks: number;
  readonly total_tokens: number;
  readonly errored_tokens: number;
  readonly errored_token_share_pct: number | null;
  readonly subagent_tokens: number;
  readonly subagent_token_share_pct: number | null;
  readonly recovery_tokens: number;
  readonly recovery_time_share_pct: number | null;
}

export interface SummaryErrorCategory {
  readonly error_category: string;
  readonly calls: number;
  readonly tasks: number;
  readonly sessions: number;
  readonly snapshot_horizon_days?: number;
  readonly partial_horizon?: boolean;
}

export interface SummaryErrorHorizon {
  readonly snapshot_horizon_days: number;
  readonly requested_days: number;
  readonly partial_horizon: boolean;
  readonly note?: string;
}

export type SummaryCostDrivers = Record<string, number | null>;

export interface SummaryWorkTypeRow {
  readonly task_type: string;
  readonly tasks: number;
  readonly total_tokens: number;
  readonly token_share_pct: number | null;
}
