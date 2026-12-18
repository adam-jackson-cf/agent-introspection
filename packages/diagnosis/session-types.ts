/**
 * Usage, task, unassigned-call, and summary output types for `diagnose session`.
 */

import {
  type PhaseRun,
  type ToolErrorEntry,
  type UnassignedCallEntry,
} from "./session-calls";

export interface SessionUsageEntry {
  readonly model: string;
  readonly effort: string;
  readonly operations: number;
  readonly input_tokens: number;
  readonly cached_input: number;
  readonly cache_creation_input: number;
  readonly output_tokens: number;
  reasoning_tokens: number;
  readonly total_tokens: number;
}

export interface SessionTokenTotals {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cached_input: number;
  readonly cache_creation_input: number;
  readonly reasoning_tokens: number;
  readonly total_tokens: number;
}

export interface SessionTaskEntry {
  readonly task_id: string;
  readonly turn_index: number;
  readonly start_ts: string;
  readonly model: string;
  readonly effort: string;
  readonly repo_key: string;
  readonly project_bucket: string;
  readonly bucket_class: string;
  readonly task_type: string;
  readonly duration_seconds: number | null;
  readonly post_first_error_s: number | null;
  readonly cost_usd: number | null;
  readonly subagent_cost_usd: number | null;
  readonly input_tokens: number;
  readonly cached_input: number;
  readonly cache_creation_input: number;
  readonly output_tokens: number;
  readonly reasoning_tokens: number;
  readonly total_tokens: number;
  readonly phases: string;
  readonly phase_runs: PhaseRun[];
  readonly read_edit_ratio: number | null;
  readonly blind_edited_files: number;
  readonly verify_depth: string;
  readonly verified_after_last_edit: number | null;
  readonly cache_cliff: boolean;
  readonly behavioral_regime: string;
  readonly outcome_state: string;
  readonly is_structural_clean: boolean;
  readonly is_clean_interactive: boolean;
  readonly corrected_next: number | null;
  readonly correction_kind_next: string;
  readonly friction_target_next: string;
  readonly proactive_gap_next: number | null;
  readonly frustrated: boolean;
  readonly tool_errors: ToolErrorEntry[];
  readonly policy_blocked_calls: ToolErrorEntry[];
}

export interface UnassignedSection {
  readonly count: number;
  readonly phases: string;
  readonly phase_runs: PhaseRun[];
  readonly tool_errors: ToolErrorEntry[];
  readonly policy_blocked_calls: ToolErrorEntry[];
  readonly calls: UnassignedCallEntry[];
}

export interface SessionSummaryStats {
  readonly total_duration_s: number;
  readonly total_wasted_post_error_s: number;
  readonly total_cost_usd: number;
  readonly total_subagent_cost_usd: number;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cached_input: number;
  readonly cache_creation_input: number;
  readonly reasoning_tokens: number;
  readonly total_tokens: number;
  readonly corrected_tasks: number;
  readonly frustrated_tasks: number;
  readonly cache_cliff_tasks: number;
  readonly blind_edit_tasks: number;
  readonly unassigned_tool_calls: number;
  readonly unassigned_tool_errors: number;
  readonly policy_blocked_calls: number;
  readonly user_signals: number;
  readonly safety_events: number | null;
}
