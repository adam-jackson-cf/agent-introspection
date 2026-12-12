-- Longitudinal daily anchor rollups (365d+ retention; never capped by SNAPSHOT_DAYS = 90
-- and never dropped on re-install).
CREATE TABLE IF NOT EXISTS introspection.daily_anchor_rollups
(
    date Date,
    project_bucket LowCardinality(String),
    bucket_class LowCardinality(String),
    harness LowCardinality(String),
    model LowCardinality(String),
    effort LowCardinality(String),
    service_tier LowCardinality(String),
    is_clean_interactive UInt8,
    tasks UInt64,
    sessions UInt64,
    structural_clean_tasks UInt64,
    edited_source_tasks UInt64,
    verified_tasks UInt64,
    abandoned_red_verify_tasks UInt64,
    ended_on_failed_tool_tasks UInt64,
    post_edit_vcs_diff_tasks UInt64,
    error_burst_tasks UInt64,
    edit_ping_pong_tasks UInt64,
    tool_calls UInt64,
    failed_tool_calls UInt64,
    verify_calls UInt64,
    zero_edit_verify_flakes UInt64,
    duplicate_exact_rereads UInt64,
    compaction_count UInt64,
    inferred_compaction_count UInt64,
    sidecar_judge_calls UInt64,
    sidecar_judge_seconds Float64,
    sidecar_judge_cost_usd Float64,
    cost_usd Float64,
    subagent_cost_usd Float64,
    failure_recovery_seconds Float64,
    failure_recovery_tokens Float64,
    cache_creation_5m_tokens Float64,
    cache_creation_1h_tokens Float64,
    labelled_tasks UInt64,
    corrected_next_tasks UInt64,
    corrected_next_den UInt64,
    assistant_friction_next_tasks UInt64,
    env_friction_next_tasks UInt64,
    proactive_gap_next_tasks UInt64,
    proactive_gap_next_den UInt64,
    refreshed_at DateTime64(3, 'UTC') DEFAULT now64(3),
    errored_tasks UInt64 DEFAULT 0,
    interrupted_tasks UInt64 DEFAULT 0,
    steered_tasks UInt64 DEFAULT 0,
    frustrated_next_tasks UInt64 DEFAULT 0,
    ignored_instruction_tasks UInt64 DEFAULT 0,
    missed_context_tasks UInt64 DEFAULT 0,
    instruction_load_calls UInt64 DEFAULT 0,
    cache_cliff_tasks UInt64 DEFAULT 0,
    input_tokens UInt64 DEFAULT 0,
    cached_input UInt64 DEFAULT 0,
    cache_creation_input UInt64 DEFAULT 0,
    delegated_tasks UInt64 DEFAULT 0,
    delegated_errored_tasks UInt64 DEFAULT 0,
    delegations UInt64 DEFAULT 0,
    errored_cost_usd Float64 DEFAULT 0,
    structural_clean_cost_usd Float64 DEFAULT 0,
    verified_edit_cost_usd Float64 DEFAULT 0,
    gate_bypasses UInt64 DEFAULT 0,
    gate_bypass_tasks UInt64 DEFAULT 0,
    policy_blocked_calls UInt64 DEFAULT 0,
    env_failure_calls UInt64 DEFAULT 0,
    env_failure_tasks UInt64 DEFAULT 0,
    build_compile_errors UInt64 DEFAULT 0,
    sidecar_judge_fired UInt64 DEFAULT 0,
    v2_labelled_tasks UInt64 DEFAULT 0,
    unclassified_correction_tasks UInt64 DEFAULT 0,
    duration_seconds Float64 DEFAULT 0,
    model_steps UInt64 DEFAULT 0,
    reasoning_tokens UInt64 DEFAULT 0,
    runtime_errors UInt64 DEFAULT 0,
    assistant_correction_next_tasks UInt64 DEFAULT 0,
    output_tokens UInt64 DEFAULT 0,
    subagent_tokens UInt64 DEFAULT 0,
    errored_tokens UInt64 DEFAULT 0,
    structural_clean_tokens UInt64 DEFAULT 0,
    verified_edit_tokens UInt64 DEFAULT 0,
    explicit_outcome_calls UInt64 DEFAULT 0,
    steer_observed_tasks UInt64 DEFAULT 0,
    interrupt_observed_tasks UInt64 DEFAULT 0,
    cache_write_observed_tasks UInt64 DEFAULT 0,
    v2_followup_labelled_tasks UInt64 DEFAULT 0,
    v2_followup_corrected_tasks UInt64 DEFAULT 0,
    v2_assistant_correction_next_tasks UInt64 DEFAULT 0,
    session_ids Array(String) DEFAULT []
)
ENGINE = ReplacingMergeTree(refreshed_at)
PARTITION BY toYYYYMM(date)
ORDER BY (
    date,
    project_bucket,
    bucket_class,
    harness,
    model,
    effort,
    service_tier,
    is_clean_interactive
);

ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS errored_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS interrupted_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS steered_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS frustrated_next_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS ignored_instruction_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS missed_context_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS instruction_load_calls UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS cache_cliff_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS input_tokens UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS cached_input UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS cache_creation_input UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS delegated_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS delegated_errored_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS delegations UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS errored_cost_usd Float64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS structural_clean_cost_usd Float64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS verified_edit_cost_usd Float64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS gate_bypasses UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS gate_bypass_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS policy_blocked_calls UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS env_failure_calls UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS env_failure_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS build_compile_errors UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS sidecar_judge_fired UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS v2_labelled_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS unclassified_correction_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS duration_seconds Float64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS model_steps UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS reasoning_tokens UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS runtime_errors UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS assistant_correction_next_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS output_tokens UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS subagent_tokens UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS errored_tokens UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS structural_clean_tokens UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS verified_edit_tokens UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS explicit_outcome_calls UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS steer_observed_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS interrupt_observed_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS cache_write_observed_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS v2_followup_labelled_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS v2_followup_corrected_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS v2_assistant_correction_next_tasks UInt64 DEFAULT 0;
ALTER TABLE introspection.daily_anchor_rollups ADD COLUMN IF NOT EXISTS session_ids Array(String) DEFAULT [];
