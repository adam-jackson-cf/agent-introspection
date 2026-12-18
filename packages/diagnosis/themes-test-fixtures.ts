/**
 * Deterministic synthetic code-bucket dataset for Python-vs-TypeScript parity
 * tests of `themes`, `theme-builders`, and `jev-actions`.
 *
 * Pure ES2022 / Node >=18 compatible (no Bun globals).
 */

import { JEV_PINNED_MODEL } from "../facts/classify";
import type { BucketDataInput, RowRecord } from "./theme-builders-core";
import {
  RICH_AST_SNAPSHOTS,
  RICH_FAULT_LINKAGES,
  RICH_SAFETY_EVENTS,
} from "./themes-test-rollup-fixtures";

export {
  PY_JEV_RUNNER,
  PY_THEMES_RUNNER,
  buildEdgeCaseBuckets,
  buildRollupOnlyBucket,
} from "./themes-test-rollup-fixtures";

function flag(cond: boolean): number {
  return cond ? 1 : 0;
}

function pick<T>(cond: boolean, whenTrue: T, whenFalse: T): T {
  return cond ? whenTrue : whenFalse;
}

export function fakeJevPost(body: Uint8Array): Record<string, unknown> {
  const req = JSON.parse(new TextDecoder().decode(body)) as {
    questions: Record<string, unknown>;
    state: Record<string, string>;
  };
  const aid = Object.keys(req.questions)[0]!;
  const val = Object.values(req.state)[0]!;
  if (val.includes("FAIL_POST")) throw new Error("boom");
  if (val.includes("BAD_ANSWER")) {
    return {
      model: JEV_PINNED_MODEL,
      answers: { [aid]: { type: "wrong" } },
      usage: { cost: 0.0 },
    };
  }
  if (aid === "comment_value") {
    return {
      model: JEV_PINNED_MODEL,
      answers: {
        [aid]: {
          type: "choice",
          choice: "explanatory_why",
          confidence: 0.9,
        },
      },
      usage: { cost: 0.000012 },
    };
  }
  return {
    model: JEV_PINNED_MODEL,
    answers: { [aid]: { type: "noul", noul: 0.82 } },
    usage: { cost: 0.000031 },
  };
}

function isoDay(
  startYear: number,
  startMonth: number,
  dayOffset: number,
): string {
  const dt = new Date(Date.UTC(startYear, startMonth - 1, 1 + dayOffset));
  return dt.toISOString().slice(0, 10);
}

function makeRichTask(i: number): RowRecord {
  const day = isoDay(2026, 10, i);
  const harness = pick(
    i % 5 === 0,
    "oh-my-pi",
    pick(i % 7 === 0, "codex_cli_rs", "claude-code"),
  );
  return {
    task_id: `t-${i}`,
    session_id: `sess-${i % 4}`,
    start_day: day,
    start_ts: `${day}T10:00:00Z`,
    end_ts: `${day}T10:20:00Z`,
    harness,
    model: pick(harness === "claude-code", "claude-opus-4-6", "gpt-5.4"),
    effort: pick(i % 2 === 0, "high", "medium"),
    task_type: pick(i % 3 === 0, "bugfix", "feature"),
    service_tier: pick(
      i % 3 === 0,
      "priority",
      pick(i % 4 === 0, "", "standard"),
    ),
    project_bucket: "agent-introspection",
    is_subagent: 0,
    verify_depth: pick(i % 2 === 0, "V_UNIT", "V_NONE"),
    verified_after_last_edit: flag(i % 2 === 0),
    abandoned_red_verify: flag(i % 6 === 0),
    zero_edit_verify_flakes: flag(i % 8 === 0),
    gate_bypasses: flag(i === 2),
    post_edit_vcs_diff: flag(i % 2 === 0),
    edited_source_code: 1,
    is_structural_clean: flag(i % 2 === 0),
    tool_calls: 10,
    explicit_outcome_calls: pick(i === 1, 8, 10),
    unknown_outcome_calls: pick(i === 1, 2, 0),
    policy_blocked_calls: flag(i === 3),
    failed_tool_calls: pick(i % 4 === 0, 2, 0),
    mcp_errors: flag(i % 6 === 0),
    edit_mismatch_errors: flag(i % 5 === 0),
    env_failure_calls: flag(i % 7 === 0),
    dominant_error_category: pick(
      i % 7 === 0,
      "permission_sandbox",
      "edit_mismatch",
    ),
    has_repeat: flag(i % 5 === 0),
    has_loop: flag(i === 4),
    error_burst_count: pick(i === 4, 2, 0),
    has_error_burst: flag(i === 4),
    duplicate_exact_rereads: pick(i % 3 === 0, 2, 0),
    failure_recovery_seconds: pick(i % 4 === 0, 18.5, 0.0),
    failure_recovery_tokens: pick(i % 4 === 0, 2400.0, 0.0),
    compaction_count: pick(i === 12, 2, flag(i % 6 === 0)),
    inferred_compaction_count: flag(i === 12),
    input_tokens: 1_500_000,
    output_tokens: 50_000,
    cached_input: 1_100_000,
    cache_creation_input: pick(harness === "codex_cli_rs", 0, 20_000),
    cache_creation_5m_tokens: 5_000.0,
    cache_creation_1h_tokens: 15_000.0,
    cache_cliff: flag(i % 6 === 0),
    min_cache_rate: pick(i % 6 === 0, 0.65, 0.92),
    peak_input_tokens: 90_000.0,
    delegations: pick(i % 4 === 0, 2, 0),
    edit_ping_pong_count: flag(i === 8),
    has_edit_ping_pong: flag(i === 8),
    cost_usd: pick(i === 0, 10.0, 1.25),
    subagent_cost_usd: pick(i % 4 === 0, 0.4, 0.0),
    subagent_tokens: pick(i % 4 === 0, 10_000, 0),
    duration_seconds: pick(i === 0, 2000.0, 45.0),
    errored: flag(i % 6 === 0),
    interrupted: flag(i === 5),
    steered: flag(i === 6),
    ended_on_failed_tool: flag(i === 7),
    labelled: 1,
    classifier_version: 2,
    corrected_next: flag(i % 5 === 0),
    correction_kind_next: pick(
      i === 5,
      "ignored_instruction",
      pick(i === 10, "missed_context", ""),
    ),
    proactive_gap_next: pick(i % 6 === 0, 0.8, 0.1),
    handoff_intent_next: pick(i % 5 === 0, "redirect_fix", "approve_continue"),
    prompt_specificity: 1,
    rework_severity_next: pick(i === 5, 2, 0),
    friction_target_next: pick(
      i === 10,
      "environment_or_tooling",
      pick(i % 5 === 0, "assistant", "none"),
    ),
    instruction_load_calls: flag(i % 3 === 0),
    sidecar_judge_calls: 2,
    sidecar_judge_seconds: 1.5,
    sidecar_judge_cost_usd: 0.01,
    prompt: "RAW SECRET PROMPT token=abc12345 /Users/adam/secret.txt",
  };
}

function makeRichTasks(): RowRecord[] {
  const tasks: RowRecord[] = [];
  for (let i = 0; i < 24; i += 1) tasks.push(makeRichTask(i));
  tasks.push({
    task_id: "sub-1",
    session_id: "sess-0",
    start_day: "2026-10-10",
    harness: "claude-code",
    model: "claude-haiku-subagent",
    effort: "low",
    task_type: "investigate",
    is_subagent: 1,
    errored: 1,
    input_tokens: 100_000,
    output_tokens: 5_000,
    cached_input: 50_000,
    cost_usd: 0.2,
  });
  return tasks;
}

export function buildRichCodeBucket(): BucketDataInput {
  return {
    project_bucket: "agent-introspection",
    bucket_class: "code_repo",
    tier: "A",
    windows: {
      recent_days: 14,
      baseline_days: 42,
      start_date: "2026-10-01",
      end_date: "2026-10-24",
      as_of: "2026-10-24",
      days: 56,
      safety_daily_baseline_days: 56,
    },
    ae18_baseline: {
      has_agents_md: true,
      has_claude_md: false,
      skills_count: 3,
      total_instruction_bytes: 12_400,
      pre_commit_present: true,
      ci_present: true,
    },
    regime_markers: [
      {
        date: "2026-10-12",
        kind: "config_change",
        label: "Updated /Users/alice/repo rules",
        secret: "drop-me",
      },
    ],
    tasks: makeRichTasks(),
    tool_calls: [
      { outcome: "failed", error_category: "edit_mismatch", calls: 4 },
      { outcome: "failed", error_category: "permission_sandbox", calls: 3 },
      { outcome: "failed", error_category: "network_timeout", calls: 1 },
      { outcome: "unknown", calls: 2 },
      { outcome: "succeeded", calls: 40 },
    ],
    ast_snapshots: RICH_AST_SNAPSHOTS,
    fault_linkages: RICH_FAULT_LINKAGES,
    fault_observation_cutoff: "2026-10-24T00:00:00Z",
    hook_events: [
      { source: "pre-commit", blocked: true, latency_ms: 120 },
      {
        source: "pre-commit",
        triggered: false,
        cancelled: true,
        latency_ms: 80,
      },
    ],
    hook_executions: [
      {
        harness: "claude-code",
        hook_name: "pre-tool",
        hook_event: "PreToolUse",
        invocations: 12,
        blocks: 2,
        errors: 0,
        cancelled_count: 1,
        context_chars: 640,
        p50_latency_ms: 45.2,
        p95_latency_ms: 90.5,
      },
    ],
    instruction_loads: [
      {
        load_kind: "skill",
        target_name: "/Users/alice/.agents/skills/test/SKILL.md",
        loads: 4,
        context_chars: 3200,
      },
      {
        load_kind: "agents_md",
        target_name: "/Users/alice/repo/AGENTS.md",
        loads: 8,
        context_chars: 1800,
      },
    ],
    error_clusters: [
      {
        cluster_id: "c1",
        count: 5,
        representative: "failed at /Users/alice/repo token=mysecret1234567890",
      },
    ],
    drift_status: { status: "stable", strata: [{ stratum: "opus", q: 1.2 }] },
    sidecar_judges: [
      {
        judge_name: "safety-guard",
        calls: 4,
        seconds: 2.1,
        cost_usd: 0.02,
        fire_count: 0,
      },
      {
        judge_name: "lint-judge",
        calls: 2,
        duration_seconds: 1.0,
        cost_usd: 0.01,
        fired: true,
      },
    ],
    safety_events: RICH_SAFETY_EVENTS,
    safety_daily_rows: [
      { date: "2026-09-15", fixture_warnings: 1, th13_affected_calls: 1 },
      { date: "2026-10-18", fixture_warnings: 3, th13_affected_calls: 2 },
      { date: "2026-10-22", fixture_warnings: 3, th13_affected_calls: 1 },
    ],
    telemetry_audit: {
      host_name_fill_rate: 0.98,
      hook_sessions: 10,
      otel_sessions: 10,
      hook_otel_matched_sessions: 9,
      hook_otel_parity_rate: 0.9,
      output_length_null_rate: 0.02,
      output_length_truncation_rate: 0.05,
      question_version_tasks: 20,
      friction_target_tasks: 18,
    },
    jev_slices: {
      "TH-01": [
        {
          action_id: "test_assertion_weakened",
          evaluated: 1,
          raw_diff: "drop",
        },
      ],
    },
    jev_candidates: {
      rule_mechanizable: [
        { item_id: "r1", rule_text: "Never use pip; always use uv." },
      ],
    },
    extra_caveats: ["Context note for /Users/alice/repo"],
  };
}
