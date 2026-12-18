/**
 * Deterministic synthetic datasets and Python parity runner scripts for
 * `themes`, `theme-builders-rollup`, and `jev-actions`.
 *
 * Pure ES2022 / Node >=18 compatible (no Bun globals).
 */

import type { BucketDataInput, RowRecord } from "./theme-builders-core";

export const PY_THEMES_RUNNER = `
import datetime as dt, json, sys
from agent_introspection.diagnosis import themes, theme_builders_ops
payload = json.loads(sys.stdin.read())
mode = payload["mode"]
make_bucket = lambda raw: themes.BucketData(**raw)
if mode == "bucket":
    b = make_bucket(payload["bucket"])
    gate = themes.make_trend_gate(payload["window_mode"], as_of=dt.date.fromisoformat(payload["as_of"])) if payload.get("window_mode") else None
    jev_runner = (lambda aid, cands: {"action_id": aid, "evaluated": len(cands)}) if payload.get("with_jev_runner") else None
    out = themes.build_bucket_theme_packets(b, trend_gate=gate, jev_runner=jev_runner)
elif mode == "all":
    out = themes.build_all_theme_packets([make_bucket(x) for x in payload["buckets"]])
elif mode == "spike":
    out = [
        theme_builders_ops._th13_fixture_spike(
            case["events"],
            case.get("as_of"),
            safety_daily_rows=case.get("safety_daily_rows", []),
            safety_daily_available=case.get("safety_daily_available", True),
            windows=case.get("windows"),
        )
        for case in payload["cases"]
    ]
print(json.dumps(out))
`;

export const PY_JEV_RUNNER = `
import json, sys
from agent_introspection.diagnosis import jev_actions
from agent_introspection.facts import classify
payload = json.loads(sys.stdin.read())
def fake_post(body: bytes, _key: str):
    req = json.loads(body.decode("utf-8"))
    aid = next(iter(req["questions"]))
    val = next(iter(req["state"].values()))
    if "FAIL_POST" in val:
        raise RuntimeError("boom")
    if "BAD_ANSWER" in val:
        return {"model": classify.JEV_PINNED_MODEL, "answers": {aid: {"type": "wrong"}}, "usage": {"cost": 0.0}}
    if aid == "comment_value":
        return {"model": classify.JEV_PINNED_MODEL, "answers": {aid: {"type": "choice", "choice": "explanatory_why", "confidence": 0.9}}, "usage": {"cost": 0.000012}}
    return {"model": classify.JEV_PINNED_MODEL, "answers": {aid: {"type": "noul", "noul": 0.82}}, "usage": {"cost": 0.000031}}
slices = {}
for aid, items in payload["slices"].items():
    res = jev_actions.evaluate_flagged_slice(aid, items, key="k", post=fake_post, max_items=payload["max_items"])
    for r in res["results"]:
        r["latency_ms"] = 0
    slices[aid] = res
print(json.dumps({
    "question_versions": jev_actions.QUESTION_VERSIONS,
    "slices": slices,
    "state_sample": jev_actions.build_action_state("test_assertion_weakened", payload["state_sample"]),
}))
`;

export const RICH_AST_SNAPSHOTS: readonly RowRecord[] = [
  {
    is_test_file: true,
    mock_to_assertion_ratio: 0.5,
    zero_assertion_tests: 1,
    control_flow_count: 2,
    sleep_wait_markers: 1,
  },
  {
    is_test_file: true,
    mock_to_assertion_ratio: 1.5,
    assertion_count: 0,
    control_flow_count: 0,
    sleep_wait_markers: 0,
  },
  {
    is_test_file: false,
    language: "typescript",
    change_type: "created",
    sloc_after: 120,
    cognitive_after: 8,
    comment_subtypes: { doc_or_explanatory: 4, todo_fixme_hack: 1 },
  },
  {
    is_test_file: false,
    language: "typescript",
    change_type: "modified",
    sloc_delta: 25,
    cognitive_delta: 3,
    comment_subtypes: { suppression_bypass: 1, narration_boilerplate: 2 },
  },
];

export const RICH_FAULT_LINKAGES: readonly RowRecord[] = [
  {
    commit_sha: "aaa111",
    commit_ts: "2026-09-20T00:00:00Z",
    file_path: "/Users/alice/repo/src/a.ts",
    qualified_name: "a.fn",
    fault_7d: true,
    fault_30d: true,
    monotonic_complexity_ratchet: true,
    telemetry_covered: true,
  },
  {
    commit_sha: "bbb222",
    commit_ts: "2026-10-22T00:00:00Z",
    file_path: "/Users/alice/repo/src/b.ts",
    qualified_name: "b.fn",
    fault_7d: false,
    fault_30d: false,
    telemetry_covered: true,
  },
  {
    commit_sha: "ccc333",
    commit_ts: "2026-06-01T00:00:00Z",
    file_path: "/Users/alice/repo/src/c.ts",
    qualified_name: "c.fn",
    fault_7d: false,
    fault_30d: false,
    telemetry_covered: false,
  },
];

export const RICH_SAFETY_EVENTS: readonly RowRecord[] = [
  {
    ts: "2026-10-20T10:05:00Z",
    harness: "claude-code",
    session_id: "sess-0",
    event_family: "secret_exposure",
    kind: "prefixed_key",
    surface: "tool_output",
    exposure_tier: "compromise",
    tool_name: "Bash",
    command_head: "cat",
    call_id: "call-1",
    snippet: "sk-[REDACTED]",
    targets: ["~/.env"],
  },
  {
    ts: "2026-10-21T10:05:00Z",
    harness: "claude-code",
    session_id: "sess-1",
    event_family: "secret_exposure",
    kind: "kv_secret",
    surface: "prompt",
    exposure_tier: "test_fixture_warning",
    tool_name: "Read",
    call_id: "call-2",
    snippet: "fixture=[REDACTED]",
    targets: ["tests/fixture.py"],
  },
  {
    ts: "2026-10-22T10:05:00Z",
    harness: "claude-code",
    session_id: "sess-0",
    event_family: "tool_refusal",
    kind: "policy_blocked",
    surface: "tool_arguments",
    tool_name: "Bash",
    command_head: "rm",
    call_id: "call-3",
  },
];

export function buildRollupOnlyBucket(): BucketDataInput {
  return {
    project_bucket: "agent-introspection",
    bucket_class: "code_repo",
    tier: "A",
    windows: { recent_days: 14, baseline_days: 42 },
    rollup_rows: [
      {
        harness: "claude-code",
        model: "claude-opus-4-6",
        effort: "high",
        service_tier: "priority",
        tasks: 30,
        edited_source_tasks: 20,
        verified_tasks: 15,
        zero_edit_verify_flakes: 2,
        abandoned_red_verify_tasks: 3,
        gate_bypasses: 2,
        gate_bypass_tasks: 2,
        post_edit_vcs_diff_tasks: 14,
        corrected_next_den: 25,
        corrected_next_tasks: 5,
        v2_followup_labelled_tasks: 20,
        v2_assistant_correction_next_tasks: 3,
        ignored_instruction_tasks: 2,
        missed_context_tasks: 1,
        instruction_load_calls: 12,
        tool_calls: 300,
        explicit_outcome_calls: 280,
        failed_tool_calls: 28,
        error_burst_tasks: 4,
        duplicate_exact_rereads: 9,
        failure_recovery_seconds: 120.5,
        failure_recovery_tokens: 15_000,
        errored_tasks: 6,
        cost_usd: 42.5,
        errored_cost_usd: 8.5,
        subagent_cost_usd: 5.25,
        input_tokens: 4_000_000,
        output_tokens: 200_000,
        cached_input: 3_000_000,
        subagent_tokens: 300_000,
        errored_tokens: 500_000,
        cache_creation_input: 120_000,
        cache_write_observed_tasks: 20,
        cache_creation_5m_tokens: 30_000,
        cache_creation_1h_tokens: 90_000,
        cache_cliff_tasks: 3,
        compaction_count: 5,
        inferred_compaction_count: 1,
        delegated_tasks: 8,
        delegations: 16,
        delegated_errored_tasks: 2,
        edit_ping_pong_tasks: 2,
        proactive_gap_next_den: 20,
        proactive_gap_next_tasks: 4,
        assistant_friction_next_tasks: 3,
        env_friction_next_tasks: 2,
        interrupt_observed_tasks: 20,
        interrupted_tasks: 2,
        steer_observed_tasks: 20,
        steered_tasks: 1,
        ended_on_failed_tool_tasks: 3,
        env_failure_tasks: 4,
        env_failure_calls: 7,
        labelled_tasks: 28,
        v2_labelled_tasks: 25,
        unclassified_correction_tasks: 1,
        sidecar_judge_calls: 10,
        sidecar_judge_seconds: 4.5,
        sidecar_judge_cost_usd: 0.05,
        sidecar_judge_fired: 2,
      },
    ],
  };
}

export function buildEdgeCaseBuckets(): BucketDataInput[] {
  return [
    {
      project_bucket: "edge-fallbacks",
      bucket_class: "code_repo",
      tier: "A",
      tasks: [
        {
          task_id: "e1",
          session_id: "s1",
          harness: "claude-code",
          start_day: "2026-10-10",
          start_ts: "2026-10-10T09:00:00Z",
          end_ts: "2026-10-10T09:30:00Z",
          tool_calls: 5,
          failed_tool_calls: 2,
          env_failure_calls: 2,
          dominant_error_category: "network_timeout",
          sidecar_judge_calls: 3,
          sidecar_judge_seconds: 1.2,
          sidecar_judge_cost_usd: 0.004,
          cost_usd: 2.0,
        },
      ],
      fault_telemetry_available: false,
      fault_linkages: [
        {
          commit_sha: "abc1",
          commit_ts: "2026-10-01T00:00:00Z",
          file_path: "src/x.ts",
          qualified_name: "x.fn",
          fault_7d: true,
        },
      ],
      safety_events: [
        {
          ts: "2026-10-10T09:15:00Z",
          harness: "claude-code",
          session_id: "s1",
          event_family: "secret_exposure",
          kind: "prefixed_key",
          surface: "prompt",
          exposure_tier: "compromise",
          tool_name: "Read",
        },
      ],
      daily_series: {
        "TH-09": [
          { date: "2026-10-10", numerator: 0.5, denominator: 2.0, tasks: 1 },
        ],
      },
    },
    {
      project_bucket: "edge-rollup-v1",
      bucket_class: "code_repo",
      tier: "A",
      rollup_rows: [
        {
          harness: "codex_cli_rs",
          model: "gpt-5.4",
          effort: "",
          service_tier: "default",
          tasks: 12,
          corrected_next_den: 10,
          corrected_next_tasks: 3,
          v2_labelled_tasks: 0,
          interrupted_tasks: 2,
          steered_tasks: 1,
          tool_calls: 60,
          failed_tool_calls: 6,
          cost_usd: 15.0,
        },
      ],
    },
  ];
}
