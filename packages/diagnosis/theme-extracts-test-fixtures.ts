/**
 * Test fixtures and Python parity oracle scripts for `theme-drift` and `theme-extracts`.
 */

function makeDriftTask(
  day: string,
  i: number,
  drift: boolean,
): Record<string, unknown> {
  return {
    start_ts: `${day}T10:00:00Z`,
    harness: "claude-code",
    model: "claude-sonnet",
    effort: "high",
    duration_seconds: drift ? 95 + i * 3 : 12 + (i % 4),
    tool_calls: drift ? 55 + i : 10 + (i % 3),
    failed_tool_calls: drift ? 18 : i % 2,
    errored: drift ? 1 : 0,
    cost_usd: drift ? 4.5 : 0.25 + (i % 3) * 0.02,
    peak_input_tokens: drift ? 90000 : 12000 + i * 50,
    min_cache_rate: drift ? 0.1 : 0.8 - (i % 3) * 0.02,
    is_subagent: 0,
  };
}

export function buildDriftTasks(): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (let i = 1; i <= 25; i += 1) {
    rows.push(makeDriftTask(`2026-09-${String(i).padStart(2, "0")}`, i, false));
  }
  for (let i = 1; i <= 10; i += 1) {
    rows.push(makeDriftTask(`2026-10-${String(i).padStart(2, "0")}`, i, true));
  }
  rows.push({
    start_ts: "2026-10-05T10:00:00Z",
    harness: "claude-code",
    model: "claude-sonnet",
    is_subagent: 1,
  });
  return rows;
}

export const DRIFT_PROBE_FIXTURES: readonly Record<string, unknown>[] = [
  {
    probe_id: "p_verify",
    harness: "claude-code",
    response_model: "claude-sonnet",
    effort: "high",
    runs: 10,
    completed_runs: 8,
    timeout_runs: 1,
    error_runs: 1,
    pass_rate: 0.75,
    proactive_pass_rate: 0.5,
    recent_runs: 4,
    recent_pass_rate: 0.5,
    baseline_runs: 4,
    baseline_pass_rate: 0.8,
    last_run_ts: "2026-10-10T01:00:00Z",
  },
  {
    probe_id: "p_other",
    harness: "codex",
    model: "gpt-5",
    runs: 5,
    completed_runs: 5,
    pass_rate: 1.0,
  },
];

export const PY_DRIFT_SCRIPT = `
import datetime as dt, json, sys
from agent_introspection.diagnosis import theme_drift as td
d = json.load(sys.stdin)
obs = dt.date.fromisoformat(d["obs"])
out = {
  "cal": td._compute_bucket_drift_status(d["tasks"], windows_meta={"window_mode": "calendar", "recent_days": 14, "prior_days": 30}, observation_date=obs, probe_rows=d["probes"]),
  "act": td._compute_bucket_drift_status(d["tasks"], windows_meta={"window_mode": "active_days", "recent_days": 10, "prior_days": 20}, observation_date=obs, probe_rows=d["probes"]),
  "reg": td._resolve_drift_overall_status([], td._summarize_bucket_probes(d["tasks"], d["probes"])),
  "timeout": td._resolve_drift_overall_status([], td._summarize_bucket_probes(d["tasks"], [{**d["probes"][0], "completed_runs": 0}])),
}
print(json.dumps(out))
`;

export function buildExtractFixture(): Record<string, unknown> {
  return {
    project_bucket: "repo:app",
    window: { until: "2026-10-20T00:00:00Z" },
    ae18: {
      latest_baseline: {
        commit_sha: "fut1234567890",
        commit_ts: "2026-10-18T00:00:00Z",
        governance_files: {
          "AGENTS.md": 100,
          ".agents/skills/s/SKILL.md": 50,
        },
        total_governance_bytes: 150,
        gates: { pre_commit: true, ci: true },
      },
      baseline_history: [
        {
          commit_sha: "old1111111111",
          commit_ts: "2026-10-05T00:00:00Z",
          governance_files: { "CLAUDE.md": 80 },
          total_governance_bytes: 80,
          gates: { agents_md: true, pre_commit: false, ci: true },
        },
      ],
      changepoints: [
        {
          commit_sha: "old1111111111",
          commit_ts: "2026-10-05T00:00:00Z",
          categories: ["rules", "ci"],
          subject: "Add /Users/alice/rule",
        },
        {
          commit_sha: "fut1234567890",
          commit_ts: "2026-10-18T00:00:00Z",
          categories: ["hooks"],
          subject: "Future",
        },
      ],
    },
    git: {
      commits: [
        {
          commit_sha: "c1",
          commit_ts: "2026-10-08T00:00:00Z",
          comments_added: { why: 2 },
          comment_excerpts: [],
          added_comments: ["# Why this works"],
        },
        {
          commit_sha: "c2",
          commit_ts: "2026-10-09T00:00:00Z",
          comments_added: { todo: 1 },
        },
        {
          commit_sha: "fut1234567890",
          commit_ts: "2026-10-18T00:00:00Z",
          comments_added: { why: 5 },
        },
      ],
      test_deltas: [
        {
          commit_sha: "c1",
          commit_ts: "2026-10-08T00:00:00Z",
          file_path: "t.py",
          language: "python",
          delta_assertion_count: -2,
          delta_skip_xfail_count: 1,
          delta_mock_count: 1,
          after: {
            assertion_count: 3,
            mock_to_assertion_ratio: 0.5,
            in_test_control_flow: 1,
            sleep_wait_markers: 0,
            zero_assertion_tests: 0,
            test_count: 2,
          },
        },
        {
          commit_sha: "fut1234567890",
          commit_ts: "2026-10-18T00:00:00Z",
          file_path: "t.py",
          after: { assertion_count: 9 },
        },
      ],
      symbol_deltas: [
        {
          commit_sha: "c1",
          commit_ts: "2026-10-08T00:00:00Z",
          file_path: "a.py",
          language: "python",
          change_type: "modified",
          after_sloc: 40,
          after_cognitive: 5,
          delta_sloc: 10,
          delta_cognitive: 2,
        },
        {
          commit_sha: "fut1234567890",
          file_path: "b.py",
          sloc_after: 20,
          delta_sloc: 5,
        },
      ],
    },
    fault_linkage: {
      observation_cutoff: "2026-10-20T00:00:00Z",
      telemetry_coverage_start: "2026-10-01T00:00:00Z",
      telemetry_coverage_end: "2026-10-15T00:00:00Z",
      records: [
        {
          commit_sha: "c1",
          commit_ts: "2026-10-08T00:00:00Z",
          file_path: "a.py",
          qualified_name: "fn",
          complexity_ratchet_streak: 2,
          windows: { "7d": { tool_failures: 1 }, "30d": {} },
        },
        {
          commit_sha: "fut1234567890",
          commit_ts: "2026-10-18T00:00:00Z",
          file_path: "b.py",
          qualified_name: "g",
          windows: {},
        },
      ],
    },
    jev_candidates: {
      rule_mechanizable: [
        { item_id: "CLAUDE.md:L1", rule_text: "Always run uv" },
        { item_id: "AGENTS.md:L1", rule_text: "Future rule" },
      ],
    },
    bridges: {
      agent_rails: {
        events: [
          {
            ts: "2026-10-08T01:00:00Z",
            rule_id: "R1",
            decision: "block",
            latency_ms: 12.5,
          },
          {
            ts: "2026-10-09T01:00:00Z",
            project_bucket: "repo:other",
            hook_event: "Pre",
            decision: "cancel",
          },
        ],
      },
      jev_guard: {
        events: [
          {
            ts: "2026-10-08T02:00:00Z",
            policy: "P1",
            decision: "allow",
            latency_ms: 4,
          },
        ],
      },
    },
    caveats: [{ code: "c1", severity: "info", message: "ok" }],
  };
}

export const PY_EXTRACTS_SCRIPT = `
import datetime as dt, json, sys
from agent_introspection.diagnosis import theme_extracts as te
ex = json.load(sys.stdin)
idx, all_ex = te._index_extract_inputs(ex, {"repo:app": ex})
print(json.dumps({
    "none": list(te._extract_fields_for_bucket(None)),
    "full": list(te._extract_fields_for_bucket(ex, observation_date=None)),
    "cut": list(te._extract_fields_for_bucket(ex, observation_date=dt.date(2026, 10, 12))),
    "hooks_app": te._collect_hook_events(all_ex, "repo:app", observation_date=dt.date(2026, 10, 12)),
    "hooks_other": te._collect_hook_events(all_ex, "repo:other", observation_date=dt.date(2026, 10, 12)),
    "bridge_buckets": sorted(te._extract_bridge_buckets(ex)),
    "indexed_keys": sorted(idx.keys()),
    "all_count": len(all_ex),
    "git_only": te._fault_telemetry_available({"fault_linkage": {"summary": {"fault_evidence": "git_only"}}}),
}))
`;
