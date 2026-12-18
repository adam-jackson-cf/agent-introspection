/** Mock ClickHouse dataset, SQL router, and synthetic repo fixtures for theme-runner tests. */

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type SqlRunner } from "../core/clickhouse";
import { type SqlRow } from "./sql";
import {
  assertZeroDiffs,
  jsonLines,
  runPythonJson,
} from "./theme-queries-test-fixtures";

export { assertZeroDiffs, runPythonJson };
export const FIXED_GIT_DATE = "2026-06-15T12:00:00Z";

export function makeTempRepo(root: string): string {
  const repo = join(root, "demo-repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(repo, "tests"), { recursive: true });
  const env: Record<string, string> = {
    PATH: process.env["PATH"] ?? "/usr/bin:/bin",
    HOME: root,
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.com",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.com",
    GIT_AUTHOR_DATE: FIXED_GIT_DATE,
    GIT_COMMITTER_DATE: FIXED_GIT_DATE,
  };
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: repo, env, stdio: "pipe" });
  git(["init", "-b", "main"]);
  writeFileSync(join(repo, "AGENTS.md"), "# Rules\n- Run tests.\n", "utf8");
  writeFileSync(
    join(repo, "src", "calc.py"),
    "def double(x: int) -> int:\n    return x * 2\n",
    "utf8",
  );
  writeFileSync(
    join(repo, "tests", "test_calc.py"),
    "from src.calc import double\n\ndef test_double() -> None:\n    assert double(2) == 4\n",
    "utf8",
  );
  git(["add", "."]);
  git(["commit", "-m", "feat: add calc"]);
  return repo;
}

function fill(names: string, value: number | string): SqlRow {
  const out: SqlRow = {};
  for (const key of names.trim().split(/\s+/)) out[key] = value;
  return out;
}

const TASK_ZERO_KEYS =
  "cache_cliff policy_blocked_calls edit_mismatch_errors env_errors mcp_errors " +
  "abandoned_red_verify gate_bypasses has_repeat has_loop has_error_burst " +
  "error_burst_count duplicate_exact_rereads edit_ping_pong_count has_edit_ping_pong " +
  "zero_edit_verify_flakes ended_on_failed_tool interrupted steered errored " +
  "corrected_next unclassified_correction_next proactive_gap_next compaction_count " +
  "inferred_compaction_count is_subagent";

const TASK_ONE_KEYS =
  "delegations failed_tool_calls verify_depth edited_code edited_source_code " +
  "verified_after_last_edit post_edit_vcs_diff labelled sidecar_judge_calls " +
  "is_structural_clean is_clean_interactive";

const TASK_EMPTY_KEYS =
  "dominant_error_category correction_kind_next handoff_intent_next " +
  "friction_target friction_target_next";

const ROLLUP_ZERO_KEYS =
  "abandoned_red_verify_tasks ended_on_failed_tool_tasks error_burst_tasks " +
  "edit_ping_pong_tasks ignored_instruction_tasks missed_context_tasks " +
  "env_friction_next_tasks proactive_gap_next_tasks unclassified_correction_tasks " +
  "zero_edit_verify_flakes duplicate_exact_rereads compaction_count " +
  "inferred_compaction_count sidecar_judge_fired errored_tasks interrupted_tasks " +
  "steered_tasks cache_cliff_tasks delegated_errored_tasks errored_cost_usd " +
  "errored_tokens gate_bypasses gate_bypass_tasks env_failure_calls env_failure_tasks";

const ROLLUP_ONE_KEYS =
  "corrected_next_tasks assistant_friction_next_tasks assistant_correction_next_tasks " +
  "v2_assistant_correction_next_tasks delegated_tasks delegations policy_blocked_calls";

const ROLLUP_FIVE_KEYS =
  "tasks labelled_tasks corrected_next_den proactive_gap_next_den v2_labelled_tasks " +
  "v2_followup_labelled_tasks interrupt_observed_tasks steer_observed_tasks " +
  "cache_write_observed_tasks";

function buildMockTaskRow(): SqlRow {
  return {
    ...fill(TASK_ZERO_KEYS, 0),
    ...fill(TASK_ONE_KEYS, 1),
    ...fill(TASK_EMPTY_KEYS, ""),
    harness: "claude-code",
    session_id: "s1",
    task_id: "t1",
    start_ts: "2026-06-14 10:00:00",
    model: "claude-opus-4-6",
    effort: "high",
    service_tier: "standard",
    project_bucket: "demo-repo",
    bucket_class: "code_repo",
    task_type: "feature",
    duration_seconds: 42.5,
    cost_usd: 0.45,
    subagent_cost_usd: 0.05,
    input_tokens: 12000,
    output_tokens: 800,
    cached_input: 9000,
    cache_creation_input: 1000,
    subagent_tokens: 500,
    peak_input_tokens: 14000,
    min_cache_rate: 0.72,
    cache_creation_5m_tokens: 800,
    cache_creation_1h_tokens: 200,
    instruction_load_calls: 2,
    tool_calls: 6,
    explicit_outcome_calls: 6,
    verify_calls: 2,
    failure_recovery_seconds: 4.0,
    failure_recovery_tokens: 400,
    prompt_specificity: "specific",
    rework_severity_next: "none",
    sidecar_judge_seconds: 1.2,
    sidecar_judge_cost_usd: 0.002,
    behavioral_regime: "steady",
    outcome_state: "completed",
  };
}

function buildMockRollupRow(): SqlRow {
  return {
    ...fill(ROLLUP_ZERO_KEYS, 0),
    ...fill(ROLLUP_ONE_KEYS, 1),
    ...fill(ROLLUP_FIVE_KEYS, 5),
    date: "2026-06-14",
    project_bucket: "demo-repo",
    bucket_class: "code_repo",
    harness: "claude-code",
    model: "claude-opus-4-6",
    effort: "high",
    service_tier: "standard",
    edited_source_tasks: 3,
    verified_tasks: 3,
    post_edit_vcs_diff_tasks: 2,
    tool_calls: 30,
    failed_tool_calls: 2,
    explicit_outcome_calls: 30,
    verify_calls: 6,
    sidecar_judge_calls: 2,
    sidecar_judge_seconds: 2.0,
    sidecar_judge_cost_usd: 0.004,
    cost_usd: 2.0,
    subagent_cost_usd: 0.2,
    failure_recovery_seconds: 4.0,
    failure_recovery_tokens: 400,
    cache_creation_5m_tokens: 1000,
    cache_creation_1h_tokens: 200,
    input_tokens: 50000,
    cached_input: 40000,
    cache_creation_input: 1200,
    instruction_load_calls: 4,
    output_tokens: 3000,
    subagent_tokens: 1000,
    structural_clean_tokens: 50000,
    verified_edit_tokens: 30000,
    duration_seconds: 200.0,
  };
}

export function buildMockDataset() {
  const b = "demo-repo";
  return {
    tasks: [buildMockTaskRow()],
    taskOutcomes: [
      {
        ...fill("env_failure_calls unknown_outcome_calls", 0),
        harness: "claude-code",
        task_id: "t1",
      },
    ],
    tools: [
      { project_bucket: b, outcome: "succeeded", error_category: "", calls: 5 },
      {
        project_bucket: b,
        outcome: "failed",
        error_category: "test_failure",
        calls: 1,
      },
    ],
    judges: [
      {
        project_bucket: b,
        judge_name: "jev_stop",
        calls: 1,
        seconds: 1.2,
        cost_usd: 0.002,
        fire_count: 0,
      },
    ],
    auditMain: [{ project_bucket: b, v2_labelled_tasks: 1, total_tasks: 1 }],
    auditTools: [
      {
        ...fill("output_length_null_rows output_length_truncated_rows", 0),
        ...fill("tool_call_rows host_name_filled_rows", 6),
        project_bucket: b,
      },
    ],
    auditParity: [
      {
        ...fill("hook_sessions otel_sessions hook_otel_matched_sessions", 1),
        project_bucket: b,
      },
    ],
    errorClusters: [
      {
        project_bucket: b,
        failure_signature: "pytest failed",
        command_head: "pytest",
        error_category: "test_failure",
        harness: "claude-code",
        calls: 3,
      },
    ],
    instructionLoads: [
      {
        project_bucket: b,
        load_kind: "agents_md",
        target_name: "AGENTS.md",
        loads: 2,
        context_chars: 120,
      },
    ],
    hookExecs: [
      {
        ...fill("blocks errors cancelled_count context_chars", 0),
        project_bucket: b,
        harness: "claude-code",
        hook_name: "pre-commit",
        hook_event: "PreToolUse",
        invocations: 2,
        p50_latency_ms: 45,
        p95_latency_ms: 60,
      },
    ],
    safetyEvents: [
      {
        ts: "2026-06-14 10:02:00",
        harness: "claude-code",
        session_id: "s1",
        event_family: "tool_refusal",
        kind: "policy_blocked",
        surface: "hook",
        tool_name: "bash",
        command_head: "rm",
        detail: "blocked rm",
        snippet: "rm -rf /tmp/x",
        targets: [],
        project_bucket: b,
        bucket_class: "code_repo",
        exposure_tier: "compromise",
        call_id: "c-1",
      },
    ],
    probes: [
      {
        ...fill("runs completed_runs passed_runs", 3),
        probe_id: "p1",
        harness: "claude-code",
        model: "claude-opus-4-6",
        mean_score: 1.0,
      },
    ],
    labelVersions: [
      {
        project_bucket: b,
        day: "2026-06-14",
        classifier_version: 2,
        question_version: "q2",
        label_rows: 1,
      },
    ],
    rollups: [buildMockRollupRow()],
    safetyDaily: [
      {
        ...fill(
          "compromise_affected_calls compromise_secret_exposures compromise_sensitive_access fixture_warnings",
          0,
        ),
        date: "2026-06-14",
        project_bucket: b,
        th13_affected_calls: 1,
      },
    ],
    attribution: [{ harness: "claude-code", tasks: 5, unattributed_tasks: 0 }],
  };
}

export type MockDataset = ReturnType<typeof buildMockDataset>;

export function makeSqlRouter(data: MockDataset): SqlRunner {
  const routes: readonly (readonly [string, readonly SqlRow[]])[] = [
    ["AS unattributed_tasks", data.attribution],
    ["FROM introspection.daily_anchor_rollups", data.rollups],
    ["AS th13_affected_calls", data.safetyDaily],
    ["AS v2_labelled_tasks", data.auditMain],
    ["AS tool_call_rows", data.auditTools],
    ["AS hook_sessions", data.auditParity],
    ["FROM introspection.sidecar_judges", data.judges],
    ["FROM introspection.instruction_loads", data.instructionLoads],
    ["FROM introspection.hook_executions", data.hookExecs],
    ["FROM introspection.probe_runs", data.probes],
    ["FROM introspection.prompt_labels", data.labelVersions],
    ["AS env_failure_calls", data.taskOutcomes],
    ["AS failure_signature", data.errorClusters],
    ["FROM introspection.tool_calls_snapshot", data.tools],
    ["safety_events", data.safetyEvents],
    ["FROM introspection.task_diagnostics_snapshot", data.tasks],
  ];
  return async (sql: string): Promise<string> => {
    for (const [needle, rows] of routes) {
      if (sql.includes(needle)) return jsonLines(rows);
    }
    return "";
  };
}
