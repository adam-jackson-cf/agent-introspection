/**
 * Summary test fixtures for `drift-session-summary.test.ts`.
 */

export interface SummaryFixture {
  readonly overview: Record<string, unknown>[];
  readonly harnesses: Record<string, unknown>[];
  readonly buckets: Record<string, unknown>[];
  readonly daily: Record<string, unknown>[];
  readonly errors: Record<string, unknown>[];
  readonly safetyDaily: Record<string, unknown>[];
  readonly drivers: Record<string, unknown>[];
  readonly workTypes: Record<string, unknown>[];
  readonly attr: Record<string, unknown>[];
}

function makeDailyRows(): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < 20; i += 1) {
    const day = `2026-03-${String(i + 1).padStart(2, "0")}`;
    const isRecent = i >= 12;
    rows.push({
      day,
      project_bucket: "agent-introspection",
      bucket_class: "code_repo",
      tasks: 4,
      abandoned_red_verify_tasks: isRecent ? 2 : 0,
      ignored_instruction_tasks: 1,
      corrected_next_tasks: 2,
      corrected_next_den: 4,
      assistant_correction_next_tasks: 1,
      assistant_friction_next_tasks: 1,
      v2_labelled_tasks: 4,
      unclassified_correction_tasks: 0,
      v2_followup_labelled_tasks: 4,
      v2_assistant_correction_next_tasks: 1,
      tool_calls: 20,
      policy_blocked_calls: 1,
      explicit_outcome_calls: 19,
      failed_tool_calls: isRecent ? 8 : 1,
      errored_tasks: isRecent ? 2 : 0,
      cache_cliff_tasks: 1,
      delegated_tasks: 2,
      delegated_errored_tasks: 0,
      input_tokens: 5000,
      output_tokens: 1000,
      errored_tokens: isRecent ? 2000 : 200,
      cost_usd: 0.4,
      errored_cost_usd: isRecent ? 0.15 : 0.02,
      gate_bypass_tasks: 0,
      gate_bypasses: 0,
      env_failure_tasks: 1,
      subagent_tokens: 500,
      structural_clean_tokens: 4000,
      verified_edit_tokens: 3000,
      failure_recovery_tokens: 300,
      duration_seconds: 100.0,
      failure_recovery_seconds: isRecent ? 30.0 : 5.0,
    });
  }
  return rows;
}

export function makeSummaryFixture(): SummaryFixture {
  return {
    overview: [
      {
        tasks: 80,
        sessions: 12,
        structural_clean_tasks: 75,
        clean_interactive_tasks: 70,
        labelled_tasks: 60,
        corrected_n: 15,
        corrected_den: 60,
        assistant_corrected_n: 10,
        assistant_corrected_den: 50,
        frustrated_n: 6,
        proactive_gap_n: 8,
        proactive_gap_den: 60,
        edited_source_tasks: 40,
        verified_tasks: 24,
        abandoned_red_verify_tasks: 4,
        ended_on_failed_tool_tasks: 3,
        tool_calls: 400,
        policy_blocked_calls: 5,
        explicit_outcome_calls: 395,
        failed_tool_calls: 80,
        cache_cliff_tasks: 6,
        errored_tasks: 10,
        interrupted_tasks: 4,
        interrupt_observed_tasks: 80,
        steered_tasks: 5,
        steer_observed_tasks: 80,
        assistant_friction_tasks: 10,
        env_friction_tasks: 4,
        input_tokens: 100000,
        output_tokens: 20000,
        total_tokens: 120000,
        subagent_tokens: 10000,
        cost_usd: 8.12345,
        subagent_cost_usd: 1.23456,
        total_duration_s: 2000.0,
        failure_recovery_s: 400.0,
      },
    ],
    harnesses: [
      {
        harness: "claude_code",
        tasks: 80,
        sessions: 12,
        edited_source_tasks: 40,
        verified_tasks: 24,
        tool_calls: 400,
        policy_blocked_calls: 5,
        explicit_outcome_calls: 395,
        failed_tool_calls: 80,
        corrected_n: 15,
        corrected_den: 60,
        assistant_corrected_n: 10,
        assistant_corrected_den: 50,
        total_tokens: 120000,
        subagent_tokens: 10000,
        cost_usd: 8.12345,
        total_duration_s: 2000.0,
        failure_recovery_s: 400.0,
      },
    ],
    buckets: [
      {
        project_bucket: "agent-introspection",
        bucket_class: "code_repo",
        tasks: 80,
        sessions: 12,
        edited_source_tasks: 40,
        verified_tasks: 24,
        tool_calls: 400,
        policy_blocked_calls: 5,
        explicit_outcome_calls: 395,
        failed_tool_calls: 80,
        corrected_n: 15,
        corrected_den: 60,
        assistant_corrected_n: 10,
        assistant_corrected_den: 50,
        frustrated_n: 6,
        total_tokens: 120000,
        subagent_tokens: 10000,
        cost_usd: 8.12345,
        total_duration_s: 2000.0,
        failure_recovery_s: 400.0,
      },
    ],
    daily: makeDailyRows(),
    errors: [
      { error_category: "test_failure", calls: 30, tasks: 12, sessions: 5 },
    ],
    safetyDaily: [
      {
        date: "2026-03-19",
        project_bucket: "agent-introspection",
        th13_affected_calls: 2,
        compromise_affected_calls: 1,
        compromise_secret_exposures: 1,
        compromise_sensitive_access: 0,
        fixture_warnings: 0,
      },
    ],
    drivers: [
      {
        tasks: 80,
        total_tokens: 120000,
        cliff_tokens: 12000,
        compaction_tokens: 6000,
        correction_tokens: 18000,
        errored_tokens: 15000,
        recovery_tokens: 4000,
        subagent_tokens: 10000,
        verification_tokens: 30000,
      },
    ],
    workTypes: [{ task_type: "bugfix", tasks: 50, total_tokens: 80000 }],
    attr: [{ harness: "claude_code", tasks: 30, unattributed_tasks: 16 }],
  };
}
