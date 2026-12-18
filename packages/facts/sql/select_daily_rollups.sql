WITH new_groups AS (
    SELECT
        toDate(start_ts, 'UTC') AS date,
        project_bucket,
        bucket_class,
        harness,
        model,
        effort,
        service_tier,
        is_clean_interactive,
        toUInt64(countIf(is_subagent = 0)) AS tasks,
        toUInt64(uniqExactIf(session_id, is_subagent = 0)) AS sessions,
        toUInt64(countIf(is_subagent = 0 AND is_structural_clean = 1)) AS structural_clean_tasks,
        toUInt64(countIf(is_subagent = 0 AND edited_source_code = 1)) AS edited_source_tasks,
        toUInt64(countIf(
            is_subagent = 0 AND edited_source_code = 1 AND verified_after_last_edit = 1
        )) AS verified_tasks,
        toUInt64(countIf(is_subagent = 0 AND abandoned_red_verify = 1))
            AS abandoned_red_verify_tasks,
        toUInt64(countIf(is_subagent = 0 AND ended_on_failed_tool = 1))
            AS ended_on_failed_tool_tasks,
        toUInt64(countIf(is_subagent = 0 AND edited_source_code = 1 AND post_edit_vcs_diff = 1))
            AS post_edit_vcs_diff_tasks,
        toUInt64(countIf(is_subagent = 0 AND has_error_burst = 1)) AS error_burst_tasks,
        toUInt64(countIf(is_subagent = 0 AND has_edit_ping_pong = 1)) AS edit_ping_pong_tasks,
        toUInt64(sumIf(tool_calls, is_subagent = 0)) AS tool_calls,
        toUInt64(sumIf(failed_tool_calls, is_subagent = 0)) AS failed_tool_calls,
        toUInt64(sumIf(verify_calls, is_subagent = 0)) AS verify_calls,
        toUInt64(sumIf(zero_edit_verify_flakes, is_subagent = 0)) AS zero_edit_verify_flakes,
        toUInt64(sumIf(duplicate_exact_rereads, is_subagent = 0)) AS duplicate_exact_rereads,
        toUInt64(sumIf(compaction_count, is_subagent = 0)) AS compaction_count,
        toUInt64(sumIf(inferred_compaction_count, is_subagent = 0)) AS inferred_compaction_count,
        toUInt64(sumIf(sidecar_judge_calls, is_subagent = 0)) AS sidecar_judge_calls,
        toFloat64(sumIf(sidecar_judge_seconds, is_subagent = 0)) AS sidecar_judge_seconds,
        toFloat64(sumIf(sidecar_judge_cost_usd, is_subagent = 0)) AS sidecar_judge_cost_usd,
        toFloat64(sum(d.cost_usd)) AS cost_usd,
        toFloat64(sum(if(is_subagent = 1, d.cost_usd, subagent_cost_usd))) AS subagent_cost_usd,
        toFloat64(sumIf(failure_recovery_seconds, is_subagent = 0)) AS failure_recovery_seconds,
        toFloat64(sumIf(failure_recovery_tokens, is_subagent = 0)) AS failure_recovery_tokens,
        toFloat64(sum(cache_creation_5m_tokens)) AS cache_creation_5m_tokens,
        toFloat64(sum(cache_creation_1h_tokens)) AS cache_creation_1h_tokens,
        toUInt64(countIf(is_subagent = 0 AND labelled = 1)) AS labelled_tasks,
        toUInt64(countIf(is_subagent = 0 AND coalesce(corrected_next, 0) = 1))
            AS corrected_next_tasks,
        toUInt64(countIf(is_subagent = 0 AND corrected_next IS NOT NULL)) AS corrected_next_den,
        toUInt64(countIf(is_subagent = 0 AND friction_target_next = 'assistant'))
            AS assistant_friction_next_tasks,
        toUInt64(countIf(is_subagent = 0 AND friction_target_next = 'environment_or_tooling'))
            AS env_friction_next_tasks,
        toUInt64(countIf(is_subagent = 0 AND coalesce(proactive_gap_next, 0.0) >= 0.5))
            AS proactive_gap_next_tasks,
        toUInt64(countIf(is_subagent = 0 AND proactive_gap_next IS NOT NULL))
            AS proactive_gap_next_den,
        now64(3) AS refreshed_at,
        toUInt64(countIf(is_subagent = 0 AND coalesce(errored, 0) = 1)) AS errored_tasks,
        toUInt64(countIf(is_subagent = 0 AND coalesce(interrupted, 0) = 1)) AS interrupted_tasks,
        toUInt64(countIf(is_subagent = 0 AND coalesce(steered, 0) = 1)) AS steered_tasks,
        toUInt64(countIf(is_subagent = 0 AND sentiment_next = 'frustrated'))
            AS frustrated_next_tasks,
        toUInt64(countIf(is_subagent = 0 AND correction_kind_next = 'ignored_instruction'))
            AS ignored_instruction_tasks,
        toUInt64(countIf(is_subagent = 0 AND correction_kind_next = 'missed_context'))
            AS missed_context_tasks,
        toUInt64(sumIf(instruction_load_calls, is_subagent = 0)) AS instruction_load_calls,
        toUInt64(countIf(is_subagent = 0 AND cache_cliff = 1)) AS cache_cliff_tasks,
        toUInt64(sum(d.input_tokens)) AS input_tokens,
        toUInt64(sum(d.cached_input)) AS cached_input,
        toUInt64(sum(d.cache_creation_input)) AS cache_creation_input,
        toUInt64(countIf(is_subagent = 0 AND d.delegations > 0)) AS delegated_tasks,
        toUInt64(countIf(is_subagent = 0 AND d.delegations > 0 AND coalesce(errored, 0) = 1))
            AS delegated_errored_tasks,
        toUInt64(sumIf(d.delegations, is_subagent = 0)) AS delegations,
        toFloat64(sumIf(d.cost_usd, coalesce(errored, 0) = 1)) AS errored_cost_usd,
        toFloat64(sumIf(d.cost_usd, is_subagent = 0 AND is_structural_clean = 1))
            AS structural_clean_cost_usd,
        toFloat64(sumIf(
            d.cost_usd,
            is_subagent = 0 AND edited_source_code = 1 AND verified_after_last_edit = 1
        )) AS verified_edit_cost_usd,
        toUInt64(sumIf(d.gate_bypasses, is_subagent = 0)) AS gate_bypasses,
        toUInt64(countIf(is_subagent = 0 AND d.gate_bypasses > 0)) AS gate_bypass_tasks,
        toUInt64(sumIf(policy_blocked_calls, is_subagent = 0)) AS policy_blocked_calls,
        toUInt64(sumIf(env_errors, is_subagent = 0)) AS env_failure_calls,
        toUInt64(countIf(is_subagent = 0 AND env_errors > 0)) AS env_failure_tasks,
        toUInt64(sumIf(build_compile_errors, is_subagent = 0)) AS build_compile_errors,
        toUInt64(sumIf(sidecar_judge_fired, is_subagent = 0)) AS sidecar_judge_fired,
        toUInt64(countIf(is_subagent = 0 AND v2_labelled = 1)) AS v2_labelled_tasks,
        toUInt64(countIf(is_subagent = 0 AND unclassified_correction_next = 1))
            AS unclassified_correction_tasks,
        toFloat64(sumIf(duration_seconds, is_subagent = 0)) AS duration_seconds,
        toUInt64(sumIf(model_steps, is_subagent = 0)) AS model_steps,
        toUInt64(sum(greatest(0.0, toFloat64(coalesce(d.reasoning_tokens, 0))))) AS reasoning_tokens,
        toUInt64(sumIf(runtime_errors, is_subagent = 0)) AS runtime_errors,
        toUInt64(countIf(
            is_subagent = 0
            AND coalesce(corrected_next, 0) = 1
            AND friction_target_next NOT IN ('environment_or_tooling', 'external_or_user')
        )) AS assistant_correction_next_tasks,
        toUInt64(sum(greatest(0.0, toFloat64(coalesce(d.output_tokens, 0))))) AS output_tokens,
        toUInt64(sum(if(
            is_subagent = 1,
            d.input_tokens + toUInt64(greatest(0.0, toFloat64(coalesce(d.output_tokens, 0)))),
            d.subagent_tokens
        ))) AS subagent_tokens,
        toUInt64(sumIf(
            d.input_tokens + toUInt64(greatest(0.0, toFloat64(coalesce(d.output_tokens, 0)))),
            coalesce(errored, 0) = 1
        )) AS errored_tokens,
        toUInt64(sumIf(
            d.input_tokens + toUInt64(greatest(0.0, toFloat64(coalesce(d.output_tokens, 0)))),
            is_subagent = 0 AND is_structural_clean = 1
        )) AS structural_clean_tokens,
        toUInt64(sumIf(
            d.input_tokens + toUInt64(greatest(0.0, toFloat64(coalesce(d.output_tokens, 0)))),
            is_subagent = 0 AND edited_source_code = 1 AND verified_after_last_edit = 1
        )) AS verified_edit_tokens,
        toUInt64(sumIf(explicit_outcome_calls, is_subagent = 0)) AS explicit_outcome_calls,
        toUInt64(countIf(is_subagent = 0 AND steered IS NOT NULL)) AS steer_observed_tasks,
        toUInt64(countIf(is_subagent = 0 AND interrupted IS NOT NULL)) AS interrupt_observed_tasks,
        toUInt64(countIf(is_subagent = 0 AND cache_write_observed = 1)) AS cache_write_observed_tasks,
        toUInt64(countIf(is_subagent = 0 AND v2_followup_labelled = 1)) AS v2_followup_labelled_tasks,
        toUInt64(countIf(
            is_subagent = 0 AND coalesce(corrected_next, 0) = 1 AND v2_followup_labelled = 1
        )) AS v2_followup_corrected_tasks,
        toUInt64(countIf(
            is_subagent = 0
            AND coalesce(corrected_next, 0) = 1
            AND v2_followup_labelled = 1
            AND friction_target_next NOT IN ('environment_or_tooling', 'external_or_user')
        )) AS v2_assistant_correction_next_tasks,
        groupUniqArrayIf(session_id, is_subagent = 0) AS session_ids
    FROM {source_view} AS d
    {where_clause}
    GROUP BY
        date,
        project_bucket,
        bucket_class,
        harness,
        model,
        effort,
        service_tier,
        is_clean_interactive
)
SELECT * FROM new_groups
UNION ALL
SELECT
    existing.date AS date,
    existing.project_bucket AS project_bucket,
    existing.bucket_class AS bucket_class,
    existing.harness AS harness,
    existing.model AS model,
    existing.effort AS effort,
    existing.service_tier AS service_tier,
    existing.is_clean_interactive AS is_clean_interactive,
    toUInt64(0) AS tasks,
    toUInt64(0) AS sessions,
    toUInt64(0) AS structural_clean_tasks,
    toUInt64(0) AS edited_source_tasks,
    toUInt64(0) AS verified_tasks,
    toUInt64(0) AS abandoned_red_verify_tasks,
    toUInt64(0) AS ended_on_failed_tool_tasks,
    toUInt64(0) AS post_edit_vcs_diff_tasks,
    toUInt64(0) AS error_burst_tasks,
    toUInt64(0) AS edit_ping_pong_tasks,
    toUInt64(0) AS tool_calls,
    toUInt64(0) AS failed_tool_calls,
    toUInt64(0) AS verify_calls,
    toUInt64(0) AS zero_edit_verify_flakes,
    toUInt64(0) AS duplicate_exact_rereads,
    toUInt64(0) AS compaction_count,
    toUInt64(0) AS inferred_compaction_count,
    toUInt64(0) AS sidecar_judge_calls,
    toFloat64(0) AS sidecar_judge_seconds,
    toFloat64(0) AS sidecar_judge_cost_usd,
    toFloat64(0) AS cost_usd,
    toFloat64(0) AS subagent_cost_usd,
    toFloat64(0) AS failure_recovery_seconds,
    toFloat64(0) AS failure_recovery_tokens,
    toFloat64(0) AS cache_creation_5m_tokens,
    toFloat64(0) AS cache_creation_1h_tokens,
    toUInt64(0) AS labelled_tasks,
    toUInt64(0) AS corrected_next_tasks,
    toUInt64(0) AS corrected_next_den,
    toUInt64(0) AS assistant_friction_next_tasks,
    toUInt64(0) AS env_friction_next_tasks,
    toUInt64(0) AS proactive_gap_next_tasks,
    toUInt64(0) AS proactive_gap_next_den,
    now64(3) AS refreshed_at,
    toUInt64(0) AS errored_tasks,
    toUInt64(0) AS interrupted_tasks,
    toUInt64(0) AS steered_tasks,
    toUInt64(0) AS frustrated_next_tasks,
    toUInt64(0) AS ignored_instruction_tasks,
    toUInt64(0) AS missed_context_tasks,
    toUInt64(0) AS instruction_load_calls,
    toUInt64(0) AS cache_cliff_tasks,
    toUInt64(0) AS input_tokens,
    toUInt64(0) AS cached_input,
    toUInt64(0) AS cache_creation_input,
    toUInt64(0) AS delegated_tasks,
    toUInt64(0) AS delegated_errored_tasks,
    toUInt64(0) AS delegations,
    toFloat64(0) AS errored_cost_usd,
    toFloat64(0) AS structural_clean_cost_usd,
    toFloat64(0) AS verified_edit_cost_usd,
    toUInt64(0) AS gate_bypasses,
    toUInt64(0) AS gate_bypass_tasks,
    toUInt64(0) AS policy_blocked_calls,
    toUInt64(0) AS env_failure_calls,
    toUInt64(0) AS env_failure_tasks,
    toUInt64(0) AS build_compile_errors,
    toUInt64(0) AS sidecar_judge_fired,
    toUInt64(0) AS v2_labelled_tasks,
    toUInt64(0) AS unclassified_correction_tasks,
    toFloat64(0) AS duration_seconds,
    toUInt64(0) AS model_steps,
    toUInt64(0) AS reasoning_tokens,
    toUInt64(0) AS runtime_errors,
    toUInt64(0) AS assistant_correction_next_tasks,
    toUInt64(0) AS output_tokens,
    toUInt64(0) AS subagent_tokens,
    toUInt64(0) AS errored_tokens,
    toUInt64(0) AS structural_clean_tokens,
    toUInt64(0) AS verified_edit_tokens,
    toUInt64(0) AS explicit_outcome_calls,
    toUInt64(0) AS steer_observed_tasks,
    toUInt64(0) AS interrupt_observed_tasks,
    toUInt64(0) AS cache_write_observed_tasks,
    toUInt64(0) AS v2_followup_labelled_tasks,
    toUInt64(0) AS v2_followup_corrected_tasks,
    toUInt64(0) AS v2_assistant_correction_next_tasks,
    emptyArrayString() AS session_ids
FROM (
    SELECT
        date,
        project_bucket,
        bucket_class,
        harness,
        model,
        effort,
        service_tier,
        is_clean_interactive
    FROM introspection.daily_anchor_rollups FINAL
    WHERE {rollup_date_filter} AND {non_empty_predicate}
) AS existing
LEFT ANTI JOIN new_groups
    ON existing.date = new_groups.date
    AND existing.project_bucket = new_groups.project_bucket
    AND existing.bucket_class = new_groups.bucket_class
    AND existing.harness = new_groups.harness
    AND existing.model = new_groups.model
    AND existing.effort = new_groups.effort
    AND existing.service_tier = new_groups.service_tier
    AND existing.is_clean_interactive = new_groups.is_clean_interactive
