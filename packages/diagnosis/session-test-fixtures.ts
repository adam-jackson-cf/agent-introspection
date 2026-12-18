/**
 * Session test fixtures for `drift-session-summary.test.ts`.
 */

export interface SessionFixture {
  readonly tasks: Record<string, unknown>[];
  readonly preHorizon: Record<string, unknown>[];
  readonly bounds: Record<string, unknown>[];
  readonly calls: Record<string, unknown>[];
  readonly usage: Record<string, unknown>[];
  readonly signals: Record<string, unknown>[];
  readonly safetySummary: Record<string, unknown>[];
  readonly safetyEvents: Record<string, unknown>[];
}

export function makeSessionFixture(): SessionFixture {
  return {
    tasks: [
      {
        task_id: "t1",
        turn_index: 1,
        start_ts: "2026-03-10 10:00:00.000000000",
        end_ts: "2026-03-10 10:01:00.000000000",
        model: "claude-sonnet",
        effort: "high",
        repo_key: "agent-introspection",
        project_bucket: "agent-introspection",
        bucket_class: "code_repo",
        task_type: "feature",
        duration_seconds: 60.123,
        post_first_error_s: 12.456,
        cost_usd: 0.1234567,
        subagent_cost_usd: 0.01,
        input_tokens: 1000,
        cached_input: 500,
        cache_creation_input: 100,
        output_tokens: 250,
        reasoning_tokens: 80,
        read_edit_ratio: 1.5,
        blind_edited_files: 1,
        edited_code: 1,
        verify_depth: "unit",
        verified_after_last_edit: 1,
        cache_cliff: 0,
        behavioral_regime: "steady",
        outcome_state: "clean",
        is_structural_clean: 1,
        is_clean_interactive: 1,
        corrected_next: 1,
        correction_kind_next: "incomplete",
        friction_target_next: "assistant",
        proactive_gap_next: 0.65,
        sentiment_next: "frustrated",
      },
    ],
    preHorizon: [{ has_pre_horizon_data: 1 }],
    bounds: [
      {
        found: 1,
        min_ts: "2026-03-10 09:00:00.000000000",
        max_ts: "2026-03-10 11:00:00.000000000",
      },
    ],
    calls: [
      {
        ts: "2026-03-10 10:00:10",
        task_id: "t1",
        tool: "Read",
        tool_family: "read",
        action_kind: "explore_read",
        outcome: "succeeded",
        command_head: "",
        command_sub: "",
        error_category: "",
        failure_class: "",
        exit_code: null,
        duration_ms: 15.5,
      },
      {
        ts: "2026-03-10 10:00:30",
        task_id: "",
        tool: "Bash",
        tool_family: "shell",
        action_kind: "verify",
        outcome: "failed",
        command_head: "pytest",
        command_sub: "",
        error_category: "test_failure",
        failure_class: "assertion",
        exit_code: 1,
        duration_ms: 210.25,
      },
      {
        ts: "2026-03-10 10:05:00",
        task_id: "",
        tool: "Bash",
        tool_family: "shell",
        action_kind: "exec",
        outcome: "policy_blocked",
        command_head: "rm",
        command_sub: "",
        error_category: "policy",
        failure_class: "blocked",
        exit_code: 126,
        duration_ms: 4.0,
      },
    ],
    usage: [
      {
        model: "claude-sonnet",
        effort: "high",
        operations: 3,
        input_tokens: 1000,
        cached_input: 500,
        cache_creation_input: 100,
        output_tokens: 250,
        reasoning_tokens: 0,
      },
    ],
    signals: [{ signal: "interrupt", n: 2 }],
    safetySummary: [
      {
        event_family: "secret_exposure",
        kind: "api_key",
        exposure_tier: "compromise",
        n: 3,
        project_bucket: "agent-introspection",
        bucket_class: "code_repo",
      },
    ],
    safetyEvents: [
      {
        ts: "2026-03-10 10:00:15",
        event_family: "secret_exposure",
        kind: "api_key",
        surface: "tool_input",
        tool_name: "Bash",
        command_head: "-bad",
        detail: "token",
        snippet: "sk-...",
        targets: ["a", ""],
        project_bucket: "agent-introspection",
        bucket_class: "code_repo",
        exposure_tier: "compromise",
        rule_id: "r1",
      },
    ],
  };
}
